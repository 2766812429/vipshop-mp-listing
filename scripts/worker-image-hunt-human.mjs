// ============================================================================
// 真人化搜图 worker（2026-12-22 第9次重写，用户明确指点：像真人一样操作）
// 核心原则：绝不 goto 首页快进快出；点搜索→弹出结果页→停在结果页→真实点开候选→慢慢看→下载→关掉→回结果页
//
// 【phase=search】图搜一次（真实点击上传+点搜索），弹出结果页后停住不关，读候选列表写到 result。
// 【phase=collect】主Agent 目视选好 chosen 后：在结果页用 p.click 真实点开候选卡片 →
//                  humanBrowseAndDownload 慢速浏览+下载 → 关闭商品页 → 回结果页 → 下一款。每步 10-20s。
//
// 配置区：复制本文件到工作目录改 HELPER/BASE/SPACE/SEARCH_PAGE/RESULT_PAGE
//   SEARCH_PAGE = 图搜起始页(淘宝首页)标签，如 p2
//   RESULT_PAGE = 图搜弹出的结果页会在 tabs 里自动识别（URL 含 s.taobao.com/search）
// ============================================================================
const fs = await import("node:fs/promises");
const path = await import("node:path");

// -------------------- 配置区 --------------------
const HELPER = "file:///C:/Users/27668/.gemini/config/skills/vipshop-mp-listing/scripts/vip-helpers.mjs";
const BASE = "<改成工作目录>";
const IMG = BASE + "/product-images";
const SPACE = "<任务空间名>";
const SEARCH_PAGE = "p2";
// 真人停顿（毫秒）：可在 cfg 里覆盖
const PAUSE = { afterSearch: [5000, 9000], afterOpen: [4000, 8000], afterClose: [3000, 6000], betweenItems: [10000, 20000] };
// --------------------------------------------------------------------

const H = await import(HELPER);
const cfg = JSON.parse(await fs.readFile(BASE + "/image-hunt-cfg.json", "utf8"));
const resultPath = BASE + "/image-hunt-result.json";
const phase = String(cfg.phase || "search").toLowerCase();
const rnd = (a, b) => a + Math.round(Math.random() * (b - a));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pause = (rng) => sleep(rnd(rng[0], rng[1]));

let task;
try { task = await useTaskSpace(SPACE); }
catch (e) { console.log("SPACE_MISSING", String(e).slice(0, 200)); process.exit(0); }

async function readResult() { try { return JSON.parse(await fs.readFile(resultPath, "utf8")); } catch { return {}; } }
let __chain = Promise.resolve();
function persist(obj) {
  __chain = __chain.then(() => fs.writeFile(resultPath, JSON.stringify(obj, null, 1), "utf8")).catch(() => {});
  return __chain;
}

// 找到图搜结果页（s.taobao.com/search 且 URL 带 localImgKey/imgfile）
async function findResultPage(excludeLabels = []) {
  const tabs = await task.tabs().catch(() => []);
  for (const t of tabs) {
    if (excludeLabels.includes(t.label)) continue;
    const u = t.url || "";
    if (/s\.taobao\.com\/search/.test(u) && /localImgKey|imgfile|image/i.test(u)) return t.label;
  }
  return null;
}

// ---------- phase=search：图搜一次，弹出结果页后停住 ----------
async function doSearch() {
  const result = await readResult();
  const sp = task.page(SEARCH_PAGE);
  for (const w of cfg.workers) {
    const prev = result[w.name] || {};
    if (prev.candidates && prev.candidates.length && !cfg.forceSearch) {
      console.log("HUMAN-SKIP-SEARCH", w.name, "已有候选", prev.candidates.length);
      continue;
    }
    if (!w.tableImage) { result[w.name] = { ...prev, note: "无表格图" }; await persist(result); continue; }
    try {
      // 真人：打开淘宝首页，先停一下看看
      await sp.goto("https://www.taobao.com/");
      await pause([2500, 4500]);
      const notLogin = await sp.evaluate(() => (document.body.innerText || "").includes("亲，请登录"));
      if (notLogin) { console.log("TAOBAO_NOT_LOGGED_IN"); return; }
      const before = await task.tabs().then((ts) => ts.map((t) => t.label));
      // 图搜（真实点击上传+点搜索，helper 内已加等待新标签稳定）
      const r = await H.taobaoImageSearch(sp, task, w.tableImage);
      // 点搜索会弹出结果页——停住，不关！等它加载稳定
      await pause(PAUSE.afterSearch);
      const resultLabel = await findResultPage(before);
      if (!resultLabel) { console.log("HUMAN-SEARCH", w.name, "未捕获结果页", r.note || ""); }
      const rp = resultLabel ? task.page(resultLabel) : sp;
      // 结果页候选（读一次即可，不做批量扫描）
      const cand = await H.collectTaobaoSearchCandidates(rp);
      // 2026-12-22：候选=0 且页面有风控文字（网络信号走丢/访问异常）→ 立即停整批，不再连开下一款
      const pageTxt = await rp.evaluate(() => (document.body.innerText || "")).catch(() => "");
      const risk = /访问异常提示|系统检测到当前访问存在异常|网络信号走丢啦|哎呀，网络/.test(pageTxt);
      if (cand.count === 0 && risk) {
        result[w.name] = { ...prev, note: "风控停批：结果页显示异常且候选=0（网络信号走丢/访问异常），请冷却 10-20 分钟", riskStop: true };
        await persist(result);
        console.log("HUMAN-RISK-STOP", w.name, "结果页风控且候选=0，停止整批，请冷却 10-20 分钟再续跑");
        break;
      }
      // 下载候选主图到本地供目视筛选（缩略图，串行+停顿）
      const cdir = path.join(IMG, w.name, "candidates");
      await fs.mkdir(cdir, { recursive: true });
      for (const f of await fs.readdir(cdir).catch(() => [])) { try { await fs.rm(path.join(cdir, f), { force: true }); } catch {} }
      let n = 0;
      for (let i = 0; i < (cand.candidates || []).slice(0, 10).length; i++) {
        const c = cand.candidates[i];
        if (!c.img) continue;
        const dest = path.join(cdir, `cand-${String(i + 1).padStart(2, "0")}.jpg`);
        try { await rp.fetch(c.img, { saveAs: dest }); n++; } catch {}
        await pause([400, 900]);
      }
      result[w.name] = {
        ...prev, ok: r.ok, note: r.note || "", resultUrl: rp.url(),
        resultLabel: resultLabel || SEARCH_PAGE,
        candidates: (cand.candidates || []).slice(0, 10), chosen: prev.chosen || "",
        candDownloaded: n, collected: false,
      };
      console.log("HUMAN-SEARCH", w.name, r.ok ? "OK" : "FAIL", "候选", cand.count, "本地主图", n, "结果页", resultLabel || SEARCH_PAGE);
      await persist(result);
      // 真人：看完一款，停一会再看下一款
      await pause(PAUSE.betweenItems);
    } catch (e) {
      result[w.name] = { ...prev, note: "图搜异常: " + String(e).slice(0, 160) };
      console.log("HUMAN-SEARCH", w.name, "ERR", String(e).slice(0, 160));
      await persist(result);
    }
  }
  console.log("HUMAN-SEARCH-DONE → 生成候选拼图，主Agent目视选 chosen 填入 result，再跑 collect");
}

// ---------- phase=collect：真实点开候选→慢速浏览→下载→关掉→回结果页 ----------
async function doCollect() {
  const result = await readResult();
  for (const w of cfg.workers) {
    const entry = result[w.name] || {};
    if (entry.collected) { console.log("HUMAN-SKIP-COLLECT", w.name, "已采集"); continue; }
    const chosen = entry.chosen || w.url || "";
    if (!chosen) { console.log("HUMAN-SKIP", w.name, "未选候选"); continue; }
    const resultLabel = entry.resultLabel || SEARCH_PAGE;
    const rp = task.page(resultLabel);
    const outDir = path.join(IMG, w.name, "tb");
    try {
      // 真人：回到结果页，停一下，滚动找候选卡片，真实点击
      await rp.evaluate(() => window.scrollTo({ top: 0, behavior: "smooth" }));
      await pause([2000, 4000]);
      const idm = chosen.match(/id=(\d+)/);
      const id = idm ? idm[1] : "";
      let opened = null;
      const before = await task.tabs().then((ts) => ts.map((t) => t.label));
      // 真实点击候选卡片（href 含该 id）
      const sel = id ? `loc=css:a[href*="id=${id}"]` : "";
      if (sel) {
        try { await rp.click(sel, { timeout: 8000 }); } catch (e) { console.log("HUMAN-CLICK-FAIL", w.name, String(e).slice(0, 100)); }
      }
      await pause(PAUSE.afterOpen);
      const tabs = await task.tabs().catch(() => []);
      const nt = tabs.find((t) => !before.includes(t.label) && /taobao\.com|tmall\.com/.test(t.url || "") && !/s\.taobao\.com\/search/.test(t.url || ""));
      if (nt) opened = task.page(nt.label);
      if (!opened) {
        // 点开失败（可能被拦截/同一标签跳转）：记 fail，不强行 goto，避免风控
        entry.collectFail = "真实点击未打开商品页（可能被拦截），结果页标签=" + resultLabel;
        console.log("HUMAN-COLLECT-FAIL", w.name, entry.collectFail);
        await persist(result);
        await pause(PAUSE.betweenItems);
        continue;
      }
      // 商品页：真人化慢速浏览 + 下载
      const dl = await H.humanBrowseAndDownload(opened, outDir, { maxDetail: 18 });
      entry.collected = true;
      entry.saved = dl.saved; entry.failed = dl.failed; entry.dirs = dl.dirs;
      entry.abnormal = dl.abnormal; entry.tbTitle = dl.title;
      console.log("HUMAN-COLLECT", w.name, dl.abnormal ? "ABNORMAL" : "OK", "main", dl.dirs.main, "sku", dl.dirs.sku, "detail", dl.dirs.detail);
      await persist(result);
      // 关掉商品页，回到结果页
      try { await opened.close(); } catch {}
      await pause(PAUSE.afterClose);
      if (dl.abnormal) {
        console.log("HUMAN-RISK-STOP 检测到访问异常提示，停止整批，请冷却 10-20 分钟后再续跑");
        break;
      }
    } catch (e) {
      entry.error = String(e).slice(0, 200);
      console.log("HUMAN-COLLECT", w.name, "ERR", String(e).slice(0, 160));
      await persist(result);
    }
    await pause(PAUSE.betweenItems);
  }
  console.log("HUMAN-COLLECT-DONE → hunt-sheets.py 拼图 → table-to-config.py → validate → worker-one-shot");
}

if (phase === "search") await doSearch();
else if (phase === "collect") await doCollect();
else console.log("未知阶段:", phase, "用 search / collect");
