// ============================================================================
// 防风控搜图 worker（2026-12-22 第10次优化；在 human 版基础上叠加多层防风控）
// 核心防风控：
//   ① 图搜次数硬上限（cfg.maxSearchesPerRun，默认4）：达到就停，不硬撞风控
//   ② 风控冷却检查（work/hunt-risk-state.json）：冷却未到直接停，指数退避
//   ③ 同款复用（cfg.sharedGroups）：同型号组只图搜代表款，其余款复用候选/商品页素材
//   ④ 真实鼠标轨迹（H.humanMouseClick）：CDP 曲线移动点击，替代瞬移 click
//   ⑤ 风控软硬分级：软风控(网络信号走丢)记退避；硬风控(登录/滑块)立即停
//
// phase=search / collect 与 human 版一致；配置区多读 maxSearchesPerRun / sharedGroups。
// ============================================================================
const fs = await import("node:fs/promises");
const path = await import("node:path");

// -------------------- 配置区 --------------------
const HELPER = "file:///C:/Users/27668/.gemini/config/skills/vipshop-mp-listing/scripts/vip-helpers.mjs";
const BASE = "<改成工作目录>";
const IMG = BASE + "/product-images";
const SPACE = "<任务空间名>";
const SEARCH_PAGE = "p2";
const STATE_PATH = BASE + "/work/hunt-risk-state.json";
const PAUSE = { afterSearch: [6000, 11000], afterOpen: [5000, 9000], afterClose: [4000, 7000], betweenItems: [15000, 25000] };
// --------------------------------------------------------------------

const H = await import(HELPER);
const cfg = JSON.parse(await fs.readFile(BASE + "/image-hunt-cfg.json", "utf8"));
const resultPath = BASE + "/image-hunt-result.json";
const phase = String(cfg.phase || "search").toLowerCase();
const rnd = (a, b) => a + Math.round(Math.random() * (b - a));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pause = (rng) => sleep(rnd(rng[0], rng[1]));
const MAX_SEARCH = Number(cfg.maxSearchesPerRun || 4);
const COOL_BASE_MIN = Number(cfg.cooldownBaseMin || 15);
const RISK_RE = /访问异常提示|系统检测到当前访问存在异常|网络信号走丢啦|哎呀，网络|请输入验证码|滑动验证|请完成安全验证/;
const HARD_RISK_RE = /请输入验证码|滑动验证|请完成安全验证|亲，请登录/;

let task;
try { task = await useTaskSpace(SPACE); }
catch (e) { console.log("SPACE_MISSING", String(e).slice(0, 200)); process.exit(0); }

async function readResult() { try { return JSON.parse(await fs.readFile(resultPath, "utf8")); } catch { return {}; } }
let __chain = Promise.resolve();
function persist(obj) {
  __chain = __chain.then(() => fs.writeFile(resultPath, JSON.stringify(obj, null, 1), "utf8")).catch(() => {});
  return __chain;
}
async function readState() { return H.readRiskState(STATE_PATH); }
async function writeState(s) { return H.writeRiskState(STATE_PATH, s); }

async function findResultPage(excludeLabels = []) {
  const tabs = await task.tabs().catch(() => []);
  for (const t of tabs) {
    if (excludeLabels.includes(t.label)) continue;
    const u = t.url || "";
    if (/s\.taobao\.com\/search/.test(u) && /localImgKey|imgfile|image/i.test(u)) return t.label;
  }
  return null;
}

// 记录风控并计算退避
async function markRisk(state, kind) {
  state.lastRiskAt = Date.now();
  state.backoffLevel = Math.min(4, (state.backoffLevel || 0) + 1);
  state.lastRiskKind = kind;
  await writeState(state);
  const waitMin = Math.round(COOL_BASE_MIN * Math.pow(2, state.backoffLevel) * 10) / 10;
  console.log("RISK-RECORDED", kind, "backoffLevel=", state.backoffLevel, "下次需冷却", waitMin, "分钟");
}

// ---------- phase=search ----------
async function doSearch() {
  const result = await readResult();
  const state = await readState();
  // 日切重置每日计数
  const today = new Date().toISOString().slice(0, 10);
  if (state.date !== today) { state.date = today; state.searchesToday = 0; }
  // 冷却检查
  const left = H.cooldownRemaining(state, COOL_BASE_MIN);
  if (left > 0) {
    console.log("COOLDOWN-NOT-OVER 还需等待", Math.ceil(left / 60000), "分钟（上次风控退避级别", state.backoffLevel, "）");
    return;
  }
  const sp = task.page(SEARCH_PAGE);
  let searched = 0;
  for (const w of cfg.workers) {
    const prev = result[w.name] || {};
    // 已有候选或已采集，跳过
    if ((prev.candidates && prev.candidates.length || prev.collected) && !cfg.forceSearch) {
      console.log("SAFE-SKIP", w.name, "已有候选/已采集"); continue;
    }
    // 同款复用：找到该款所属组里已搜过的代表款，复用其候选和 resultLabel
    const sharedGroups = cfg.sharedGroups || [];
    const group = sharedGroups.find(g => g.members.includes(w.name));
    if (group) {
      const rep = group.members.find(m => m !== w.name && result[m] && result[m].candidates && result[m].candidates.length);
      if (rep) {
        result[w.name] = {
          ...prev, ok: true, reusedFrom: rep,
          candidates: result[rep].candidates.slice(0, 10),
          resultUrl: result[rep].resultUrl, resultLabel: result[rep].resultLabel,
          chosen: prev.chosen || "", collected: false,
          note: "同款复用：" + rep + "（同型号组 " + group.label + "），图搜0次",
        };
        await persist(result);
        console.log("SAFE-REUSE", w.name, "<-", rep, "图搜0次");
        continue;
      }
    }
    // 图搜次数硬上限
    if (searched >= MAX_SEARCH) {
      result[w.name] = { ...prev, note: "本批次图搜已达上限 " + MAX_SEARCH + " 次，下批再搜" };
      await persist(result);
      console.log("SAFE-LIMIT 本批已搜", searched, "次达上限，停止图搜（剩余款下批续）");
      break;
    }
    if (!w.tableImage) { result[w.name] = { ...prev, note: "无表格图" }; await persist(result); continue; }
    try {
      await sp.goto("https://www.taobao.com/");
      await pause([3000, 5500]);
      const notLogin = await sp.evaluate(() => (document.body.innerText || "").includes("亲，请登录"));
      if (notLogin) { await markRisk(state, "hard-login"); console.log("TAOBAO_NOT_LOGGED_IN 请登录"); return; }
      const before = (await task.tabs()).map(t => t.label);
      const r = await H.taobaoImageSearch(sp, task, w.tableImage);
      searched++; state.searchesToday++; await writeState(state);
      await pause(PAUSE.afterSearch);
      const resultLabel = await findResultPage(before);
      const rp = resultLabel ? task.page(resultLabel) : sp;
      const pageTxt = await rp.evaluate(() => (document.body.innerText || "")).catch(() => "");
      const risk = RISK_RE.test(pageTxt);
      const cand = await H.collectTaobaoSearchCandidates(rp);
      if (cand.count === 0 && risk) {
        const hard = HARD_RISK_RE.test(pageTxt);
        result[w.name] = { ...prev, note: risk ? "风控：" + pageTxt.slice(0, 40) : "候选0" };
        await persist(result);
        await markRisk(state, hard ? "hard" : "soft");
        console.log("SAFE-RISK-STOP", w.name, hard ? "硬风控" : "软风控", "停止整批，请冷却后再续");
        break;
      }
      // 下载候选缩略图
      const cdir = path.join(IMG, w.name, "candidates");
      await fs.mkdir(cdir, { recursive: true });
      for (const f of await fs.readdir(cdir).catch(() => [])) { try { await fs.rm(path.join(cdir, f), { force: true }); } catch {} }
      let n = 0;
      for (let i = 0; i < (cand.candidates || []).slice(0, 10).length; i++) {
        const c = cand.candidates[i];
        if (!c.img) continue;
        const dest = path.join(cdir, `cand-${String(i + 1).padStart(2, "0")}.jpg`);
        try { await rp.fetch(c.img, { saveAs: dest }); n++; } catch {}
        await pause([500, 1100]);
      }
      result[w.name] = {
        ...prev, ok: r.ok, note: r.note || "", resultUrl: rp.url(),
        resultLabel: resultLabel || SEARCH_PAGE,
        candidates: (cand.candidates || []).slice(0, 10), chosen: prev.chosen || "",
        candDownloaded: n, collected: false,
      };
      await persist(result);
      console.log("SAFE-SEARCH", w.name, r.ok ? "OK" : "FAIL", "候选", cand.count, "本地主图", n);
      await pause(PAUSE.betweenItems);
    } catch (e) {
      result[w.name] = { ...prev, note: "图搜异常: " + String(e).slice(0, 160) };
      await persist(result);
      console.log("SAFE-SEARCH", w.name, "ERR", String(e).slice(0, 160));
    }
  }
  console.log("SAFE-SEARCH-DONE 本批图搜", searched, "次（上限", MAX_SEARCH, "）→ 生成候选拼图选款后跑 collect");
}

// ---------- phase=collect ----------
async function doCollect() {
  const result = await readResult();
  const state = await readState();
  const left = H.cooldownRemaining(state, COOL_BASE_MIN);
  if (left > 0) { console.log("COOLDOWN-NOT-OVER 还需", Math.ceil(left / 60000), "分钟"); return; }
  for (const w of cfg.workers) {
    const entry = result[w.name] || {};
    if (entry.collected) { console.log("SAFE-SKIP-COLLECT", w.name, "已采集"); continue; }
    const chosen = entry.chosen || w.url || "";
    if (!chosen) { console.log("SAFE-SKIP", w.name, "未选候选"); continue; }
    const resultLabel = entry.resultLabel || SEARCH_PAGE;
    let rp;
    try { rp = task.page(resultLabel); } catch (e) { console.log("SAFE-NO-RESULT-PAGE", w.name, resultLabel); continue; }
    const outDir = path.join(IMG, w.name, "tb");
    try {
      await rp.evaluate(() => window.scrollTo({ top: 0, behavior: "smooth" }));
      await pause([2500, 4500]);
      const idm = chosen.match(/id=(\d+)/);
      const id = idm ? idm[1] : "";
      const before = (await task.tabs()).map(t => t.label);
      let opened = null;
      if (id) {
        try { await H.humanMouseClick(rp, `a[href*="id=${id}"]`); } catch (e) { console.log("SAFE-CLICK-FAIL", w.name, String(e).slice(0, 100)); }
      }
      await pause(PAUSE.afterOpen);
      const nt = (await task.tabs()).find(t => !before.includes(t.label) && /item\.taobao\.com|detail\.tmall\.com/.test(t.url || "") && !/s\.taobao\.com\/search/.test(t.url || ""));
      if (nt) opened = task.page(nt.label);
      if (!opened) {
        entry.collectFail = "真实点击未打开商品页（可能被拦截），不强行 goto 避免风控";
        console.log("SAFE-COLLECT-FAIL", w.name, entry.collectFail);
        await persist(result);
        await pause(PAUSE.betweenItems);
        continue;
      }
      const dl = await H.humanBrowseAndDownload(opened, outDir, { maxDetail: 18 });
      entry.collected = true; entry.saved = dl.saved; entry.failed = dl.failed;
      entry.dirs = dl.dirs; entry.abnormal = dl.abnormal; entry.tbTitle = dl.title;
      await persist(result);
      console.log("SAFE-COLLECT", w.name, dl.abnormal ? "ABNORMAL" : "OK", "main", dl.dirs.main, "sku", dl.dirs.sku, "detail", dl.dirs.detail);
      try { await opened.close(); } catch {}
      await pause(PAUSE.afterClose);
      if (dl.abnormal) { await markRisk(state, "detail-abnormal"); console.log("SAFE-RISK-STOP 详情异常，停整批冷却"); break; }
    } catch (e) {
      entry.error = String(e).slice(0, 200);
      await persist(result);
      console.log("SAFE-COLLECT", w.name, "ERR", String(e).slice(0, 160));
    }
    await pause(PAUSE.betweenItems);
  }
  console.log("SAFE-COLLECT-DONE → hunt-sheets.py → table-to-config.py → validate → worker-one-shot");
}

if (phase === "search") await doSearch();
else if (phase === "collect") await doCollect();
else console.log("未知阶段:", phase, "用 search / collect");
