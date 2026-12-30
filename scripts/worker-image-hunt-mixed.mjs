// ============================================================================
// 交替混合搜图 worker（2026-12-22 新增；淘宝 + 1688 交替，两平台频次减半，防风控最强）
// 基于 worker-image-hunt-safe.mjs 的防风控经验：
//   ① 淘宝/1688 按款号交替（cfg.mixed.startWith 决定起始平台），也可 cfg.sourceOverride 指定某款平台
//   ② 每个平台独立限次（cfg.maxSearchesPerPlatform，默认各2次/批）+ 独立冷却状态
//   ③ 某平台风控 → 自动切另一个平台续搜（不硬撞）
//   ④ 同款复用（cfg.sharedGroups）、真实鼠标轨迹、软硬风控分级、指数退避冷却 全部沿用
// phase=search / collect 与 safe 版一致；collect 按 result[PXX].source 选对应平台采集。
// ============================================================================
const fs = await import("node:fs/promises");
const path = await import("node:path");

// -------------------- 配置区 --------------------
const HELPER = "file:///C:/Users/27668/.gemini/config/skills/vipshop-mp-listing/scripts/vip-helpers.mjs";
const BASE = "<改成工作目录>";
const IMG = BASE + "/product-images";
const SPACE = "<任务空间名>";
const SEARCH_PAGE = "p2";                  // 淘宝/1688 首页共用的起始标签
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
const MAX_PER_PLATFORM = Number(cfg.maxSearchesPerPlatform || 2);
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
async function markRisk(state, platform, kind) {
  state.lastRiskAt = Date.now();
  state.backoffLevel = Math.min(4, (state.backoffLevel || 0) + 1);
  state.lastRiskPlatform = platform; state.lastRiskKind = kind;
  await writeState(state);
  console.log("RISK-RECORDED", platform, kind, "退避级别", state.backoffLevel, "冷却", Math.round(COOL_BASE_MIN * Math.pow(2, state.backoffLevel)), "分钟");
}
// 决定某款用哪个平台
function platformFor(w, idx) {
  const ov = (cfg.sourceOverride || {})[w.name];
  if (ov) return ov;
  const start = cfg.startWith || "taobao";
  const platforms = ["taobao", "1688"];
  const order = start === "1688" ? ["1688", "taobao"] : platforms;
  return order[idx % 2];
}

// 下载候选缩略图（通用）
async function downloadCandidates(rp, cands, name) {
  const cdir = path.join(IMG, name, "candidates");
  await fs.mkdir(cdir, { recursive: true });
  for (const f of await fs.readdir(cdir).catch(() => [])) { try { await fs.rm(path.join(cdir, f), { force: true }); } catch {} }
  let n = 0;
  for (let i = 0; i < cands.slice(0, 10).length; i++) {
    const c = cands[i];
    if (!c.img) continue;
    const dest = path.join(cdir, `cand-${String(i + 1).padStart(2, "0")}.jpg`);
    try { await rp.fetch(c.img, { saveAs: dest }); n++; } catch {}
    await pause([500, 1100]);
  }
  return n;
}

// ---------- phase=search ----------
async function doSearch() {
  const result = await readResult();
  const state = await readState();
  const today = new Date().toISOString().slice(0, 10);
  if (state.date !== today) { state.date = today; state.searchesToday = 0; state.platformSearches = {}; }
  const left = H.cooldownRemaining(state, COOL_BASE_MIN);
  if (left > 0) { console.log("COOLDOWN-NOT-OVER 还需", Math.ceil(left / 60000), "分钟"); return; }
  const sp = task.page(SEARCH_PAGE);
  const platformCounts = state.platformSearches || {};
  let idx = 0;
  for (const w of cfg.workers) {
    const prev = result[w.name] || {};
    if ((prev.candidates && prev.candidates.length || prev.collected) && !cfg.forceSearch) {
      console.log("MIXED-SKIP", w.name, "已有候选/已采集"); idx++; continue;
    }
    // 同款复用
    const group = (cfg.sharedGroups || []).find(g => g.members.includes(w.name));
    if (group) {
      const rep = group.members.find(m => m !== w.name && result[m] && result[m].candidates && result[m].candidates.length);
      if (rep) {
        result[w.name] = { ...prev, ok: true, reusedFrom: rep, source: result[rep].source,
          candidates: result[rep].candidates.slice(0, 10), resultUrl: result[rep].resultUrl,
          resultLabel: result[rep].resultLabel, chosen: prev.chosen || "", collected: false,
          note: "同款复用：" + rep + "，图搜0次" };
        await persist(result);
        console.log("MIXED-REUSE", w.name, "<-", rep); idx++; continue;
      }
    }
    let platform = platformFor(w, idx);
    // 该平台已达上限 → 切另一个
    if ((platformCounts[platform] || 0) >= MAX_PER_PLATFORM) {
      const other = platform === "taobao" ? "1688" : "taobao";
      if ((platformCounts[other] || 0) < MAX_PER_PLATFORM) { console.log("MIXED-SWITCH", w.name, platform, "已满→切", other); platform = other; }
      else { result[w.name] = { ...prev, note: "两平台本批图搜均达上限，下批再搜" }; await persist(result); console.log("MIXED-LIMIT 两平台达上限，停止"); break; }
    }
    if (!w.tableImage) { result[w.name] = { ...prev, note: "无表格图" }; await persist(result); idx++; continue; }
    try {
      let r, cand, risk = false, hard = false;
      const before = (await task.tabs()).map(t => t.label);
      if (platform === "taobao") {
        await sp.goto("https://www.taobao.com/");
        await pause([3000, 5500]);
        r = await H.taobaoImageSearch(sp, task, w.tableImage);
        await pause(PAUSE.afterSearch);
        const lbl = (await task.tabs()).find(t => !before.includes(t.label) && /s\.taobao\.com\/search/.test(t.url || "") && /localImgKey|imgfile|image/i.test(t.url || ""));
        const rp = lbl ? task.page(lbl.label) : sp;
        const txt = await rp.evaluate(() => (document.body.innerText || "")).catch(() => "");
        risk = RISK_RE.test(txt); hard = HARD_RISK_RE.test(txt);
        cand = await H.collectTaobaoSearchCandidates(rp);
        result[w.name] = { ...prev, resultLabel: lbl ? lbl.label : SEARCH_PAGE, candidates: (cand.candidates || []).slice(0, 10), resultUrl: rp.url() || rp.url };
        // 下载候选缩略图
        result[w.name].candDownloaded = await downloadCandidates(rp, (cand.candidates || []).slice(0, 10), w.name);
      } else {
        r = await H.imageSearch1688(sp, task, w.tableImage);
        if (r.ok) {
          const rp = task.page(r.resultLabel);
          cand = await H.collect1688Candidates(rp);
          result[w.name] = { ...prev, resultLabel: r.resultLabel, candidates: (cand.candidates || []).slice(0, 10), resultUrl: r.resultUrl };
          result[w.name].candDownloaded = await downloadCandidates(rp, (cand.candidates || []).slice(0, 10), w.name);
        } else cand = { count: 0, candidates: [] };
      }
      platformCounts[platform] = (platformCounts[platform] || 0) + 1;
      state.platformSearches = platformCounts; state.searchesToday = (state.searchesToday || 0) + 1;
      await writeState(state);
      // 风控处理：切平台重试一次
      if ((risk || cand.count === 0) && !hard) {
        const other = platform === "taobao" ? "1688" : "taobao";
        console.log("MIXED-RISK", w.name, platform, "失败/风控 → 切", other, "重试");
        await markRisk(state, platform, "soft");
        if ((platformCounts[other] || 0) < MAX_PER_PLATFORM) {
          // 用另一平台重搜（简化：改 platform 重跑一次该款）
          platform = other;
          const before2 = (await task.tabs()).map(t => t.label);
          if (platform === "taobao") {
            await sp.goto("https://www.taobao.com/"); await pause([3000, 5500]);
            r = await H.taobaoImageSearch(sp, task, w.tableImage); await pause(PAUSE.afterSearch);
            const lbl = (await task.tabs()).find(t => !before2.includes(t.label) && /s\.taobao\.com\/search/.test(t.url || "") && /localImgKey|imgfile|image/i.test(t.url || ""));
            const rp = lbl ? task.page(lbl.label) : sp;
            cand = await H.collectTaobaoSearchCandidates(rp);
            result[w.name] = { ...prev, resultLabel: lbl ? lbl.label : SEARCH_PAGE, candidates: (cand.candidates || []).slice(0, 10), resultUrl: rp.url() || rp.url };
            result[w.name].candDownloaded = await downloadCandidates(rp, (cand.candidates || []).slice(0, 10), w.name);
          } else {
            r = await H.imageSearch1688(sp, task, w.tableImage);
            if (r.ok) { const rp = task.page(r.resultLabel); cand = await H.collect1688Candidates(rp);
              result[w.name] = { ...prev, resultLabel: r.resultLabel, candidates: (cand.candidates || []).slice(0, 10), resultUrl: r.resultUrl };
              result[w.name].candDownloaded = await downloadCandidates(rp, (cand.candidates || []).slice(0, 10), w.name); }
          }
          platformCounts[platform] = (platformCounts[platform] || 0) + 1;
          state.platformSearches = platformCounts; await writeState(state);
        }
      } else if (hard) {
        await markRisk(state, platform, "hard");
        console.log("MIXED-HARD-RISK 硬风控，停整批"); break;
      }
      const finalCand = result[w.name].candidates || [];
      Object.assign(result[w.name], {
        ok: finalCand.length > 0, source: platform, note: r.note || "",
        chosen: prev.chosen || "", collected: false,
      });
      await persist(result);
      console.log("MIXED-SEARCH", w.name, "平台", platform, finalCand.length > 0 ? "OK" : "FAIL", "候选", finalCand.length);
      await pause(PAUSE.betweenItems);
    } catch (e) {
      result[w.name] = { ...prev, note: "搜图异常: " + String(e).slice(0, 160) };
      await persist(result);
      console.log("MIXED-SEARCH", w.name, "ERR", String(e).slice(0, 160));
    }
    idx++;
  }
  console.log("MIXED-SEARCH-DONE 平台计数", JSON.stringify(platformCounts), "→ 生成拼图选款后跑 collect");
}

// ---------- phase=collect ----------
async function doCollect() {
  const result = await readResult();
  const state = await readState();
  const left = H.cooldownRemaining(state, COOL_BASE_MIN);
  if (left > 0) { console.log("COOLDOWN-NOT-OVER 还需", Math.ceil(left / 60000), "分钟"); return; }
  for (const w of cfg.workers) {
    const entry = result[w.name] || {};
    if (entry.collected) { console.log("MIXED-SKIP-COLLECT", w.name, "已采集"); continue; }
    const chosen = entry.chosen || w.url || "";
    if (!chosen) { console.log("MIXED-SKIP", w.name, "未选候选"); continue; }
    const platform = entry.source || "taobao";
    const resultLabel = entry.resultLabel || SEARCH_PAGE;
    let rp; try { rp = task.page(resultLabel); } catch (e) { console.log("MIXED-NO-PAGE", w.name, resultLabel); continue; }
    const outDir = path.join(IMG, w.name, "tb");
    try {
      await rp.evaluate(() => window.scrollTo({ top: 0, behavior: "smooth" }));
      await pause([2500, 4500]);
      const before = (await task.tabs()).map(t => t.label);
      // 真实点击候选卡片
      const idm = chosen.match(/id=(\d+)/); // 淘宝 id= / 1688 offer/数字
      const offerm = chosen.match(/offer\/(\d+)/);
      const key = offerm ? offerm[1] : (idm ? idm[1] : "");
      if (key) { try { await H.humanMouseClick(rp, `a[href*="${key}"]`); } catch (e) { console.log("MIXED-CLICK-FAIL", w.name, String(e).slice(0, 90)); } }
      await pause(PAUSE.afterOpen);
      const nt = (await task.tabs()).find(t => !before.includes(t.label) && /item\.taobao\.com|detail\.tmall\.com|detail\.1688\.com/.test(t.url || ""));
      if (!nt) { entry.collectFail = "真实点击未打开商品页（不强行 goto 避免风控）"; await persist(result); console.log("MIXED-COLLECT-FAIL", w.name); await pause(PAUSE.betweenItems); continue; }
      const np = task.page(nt.label);
      const dl = platform === "1688"
        ? await H.humanBrowse1688(np, outDir, { maxDetail: 18 })
        : await H.humanBrowseAndDownload(np, outDir, { maxDetail: 18 });
      Object.assign(entry, { collected: true, saved: dl.saved, failed: dl.failed, dirs: dl.dirs, abnormal: dl.abnormal, tbTitle: dl.title });
      await persist(result);
      console.log("MIXED-COLLECT", w.name, platform, dl.abnormal ? "ABNORMAL" : "OK", JSON.stringify(dl.dirs));
      try { await np.close(); } catch {}
      await pause(PAUSE.afterClose);
      if (dl.abnormal) { await markRisk(state, platform, "detail-abnormal"); console.log("MIXED-RISK-STOP 详情异常，停整批"); break; }
    } catch (e) {
      entry.error = String(e).slice(0, 200); await persist(result);
      console.log("MIXED-COLLECT", w.name, "ERR", String(e).slice(0, 160));
    }
    await pause(PAUSE.betweenItems);
  }
  console.log("MIXED-COLLECT-DONE → hunt-sheets.py → table-to-config.py → validate → worker-one-shot");
}

if (phase === "search") await doSearch();
else if (phase === "collect") await doCollect();
else console.log("未知阶段:", phase, "用 search / collect");
