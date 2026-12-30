// ============================================================================
// 无外链自动图搜采图 worker（2026-12-20 新增；2026-12-21 提速改造）
//   场景：上架表某商品「外网连接」为空 → 用表格产品图去淘宝以图搜图，自己找同款素材。
//   2026-12-21 提速点：
//     ① 自动匹配候选：按 hint 里的型号/容量（如 HW8 2000mAh / 650ml 10607 / 570ml 2105）+
//        关键词 + SKU 图数量过滤，排名靠前的候选逐个扫，第一个精确匹配就停，不再人工扫一堆候选页；
//        未命中才把候选清单留给人选（chosen 留空）。
//     ② 并行：图搜本身串行（避免淘宝结果标签串台），候选扫描/采集/下载按 pool（默认 3）多标签并行；
//        单页内图片下载并发 5（saveTaobaoMedia opts.concurrency）。
//     ③ 缓存：按款号（cacheKey）把选中的链接 + 素材缓存到 ~/.vipshop-listing-cache/hunt/<key>/，
//        下次遇到同款（同款号）直接复用，不再图搜/下载（--no-cache 或 cfg.noCache 可禁用）。
//     ④ 详情图只取过滤后的前 maxDetail 张（默认 18），不再整页全下；不再给详情图做拼图（只拼 main/sku）。
//     ⑤ 阶段选择可用 cfg.phase（ego -e 模式下 argv 可能拿不到）：search / collect / auto。
//
// 【用法】
//   1) 准备 image-hunt-cfg.json：
//      { "phase": "search", "pool": 1, "itemDelayMs": 4000,
//        "workers": [{ name, tableImage, hint?, url?, cacheKey?, match?: {must?, any?, anyMin?, minSku?, maxDetail?, maxScan?} }] }
//        name       = 商品名（同时是 product-images 子目录名）
//        tableImage = 表格对应行的产品图绝对路径（.jpg）
//        hint       = 型号/容量/角色关键词（如 "凯蒂猫 酷洛米 暖手宝 充电 2000 hw8"）
//        url        = 已知同款链接（填了跳过图搜直接采集）
//        cacheKey   = 款号缓存键（table-to-config 自动生成，如 hw8 / 10607 / 2105）
//        match      = 可选；不填则从 hint 自动推导（带数字的英文/型号 token 作为 must，中文词作为 any）
//   2) 搜索+自动匹配：ego-browser nodejs -e "await import('file:///.../worker-image-hunt.mjs')"
//      （等价于 phase=search；命中后会自动下载素材并写缓存，result 里 chosen/autoMatched/collected 为 true）
//   3) 采集（未自动命中的，人工把候选 url 填进 result 的 chosen 后）：
//      把 cfg.phase 改成 "collect"（或 auto）再跑；输出 image-hunt-manifest.json。
//   4) 拼图确认：py -3 hunt-sheets.py "<BASE>"（只生成 main/sku 拼图，详情图不做拼图）
//      下一步：table-to-config.py 重建配置（自动带 tb 图）→ validate-cfg.mjs → worker-one-shot.mjs
//
// 【核对规则（必须遵守）】
//   - 自动匹配只是提速，命中结果写在 image-hunt-result.json 的 chosen/autoMatched/scanned；
//     自动命中也要抽看一眼主图/SKU 拼图，确认型号/结构一致再上架；首图/列表图仍用表格对应 SKU 实物。
//   - 找不到可用同款素材的商品跳过，并在上架表备注写明原因。
// ============================================================================
const fs = await import("node:fs/promises");
const path = await import("node:path");
const os = await import("node:os");

// -------------------- 配置区（每次复用改这里） --------------------
const HELPER = "file:///C:/Users/27668/.gemini/config/skills/vipshop-mp-listing/scripts/vip-helpers.mjs";
const BASE = "<改成工作目录>";            // 含 image-hunt-cfg.json / product-images
const IMG = BASE + "/product-images";      // 图片根目录
const SPACE = "<任务空间名>";              // 如 vip-listing-1221
const SEARCH_PAGE = "p7";                  // 图搜/采集所在 tab 标签（⚠️不要用 p2：p2 通常是唯品会列表页占位）
// --------------------------------------------------------------------

const H = await import(HELPER);
const cfgPath = BASE + "/image-hunt-cfg.json";
const resultPath = BASE + "/image-hunt-result.json";
const manifestPath = BASE + "/image-hunt-manifest.json";
const cfg = JSON.parse(await fs.readFile(cfgPath, "utf8"));
const argv = process.argv.slice(2);
const argOf = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : undefined; };
const phase = String(argOf("--phase") || cfg.phase || argv.find((x) => ["search", "collect", "auto"].includes(x)) || "search").toLowerCase();
const POOL = Math.max(1, Math.min(6, Number(argOf("--pool") || cfg.pool || 1) | 0));
const ITEM_DELAY_MS = Math.max(0, Number(argOf("--delay") || cfg.itemDelayMs || 4000));
const NO_CACHE = argv.includes("--no-cache") || cfg.noCache === true;
const DOWNLOAD_CONC = Math.max(1, Math.min(8, Number(cfg.downloadConcurrency || 5) | 0));
const MAX_DETAIL = Math.max(0, Number(cfg.maxDetail ?? 18));
const AUTO_SCAN = cfg.autoScan !== false;
const CACHE_ROOT = process.env.VIP_HUNT_CACHE || path.join(os.homedir(), ".vipshop-listing-cache", "hunt");

let task;
try { task = await useTaskSpace(SPACE); }
catch (e) { console.log("SPACE_MISSING", String(e).slice(0, 200)); process.exit(0); }

// 命中关键词的候选排前面（hint 词用空格分隔，任一命中即算；型号/容量 token 权重更高）
function rankCandidates(cands, hint) {
  if (!hint) return cands;
  const words = hint.split(/\s+/).filter(Boolean);
  const weight = (w) => (/[a-z]/i.test(w) && /\d/.test(w) ? 3 : /\d{3,}/.test(w) ? 2 : 1);
  return [...cands].sort((a, b) => {
    const sa = words.reduce((n, w) => n + ((a.title || "").toLowerCase().includes(w.toLowerCase()) ? weight(w) : 0), 0);
    const sb = words.reduce((n, w) => n + ((b.title || "").toLowerCase().includes(w.toLowerCase()) ? weight(w) : 0), 0);
    return sb - sa;
  });
}

function cleanItemUrl(u) {
  const m = String(u || "").match(/[?&]id=(\d+)/);
  if (!m) return String(u || "").split("&ns=1")[0];
  const host = /tmall\.com/.test(u) ? "https://detail.tmall.com/item.htm?id=" : "https://item.taobao.com/item.htm?id=";
  return host + m[1];
}

// -------------------- 缓存（按款号） --------------------
function normKey(s) {
  return String(s || "").toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
}
function deriveCacheKey(w) {
  if (w.cacheKey) return normKey(w.cacheKey);
  const toks = String(w.hint || "").split(/\s+/).filter(Boolean);
  const strong = toks.find((t) => /[a-z]/i.test(t) && /\d/.test(t)) || toks.find((t) => /\d{3,}/.test(t));
  if (strong) return normKey(strong);
  return normKey(w.name || path.basename(String(w.tableImage || "item"), path.extname(String(w.tableImage || ""))));
}
async function cacheCounts(dir) {
  const cnt = async (sub) => {
    try { return (await fs.readdir(path.join(dir, sub))).filter((f) => /\.(jpe?g)$/i.test(f)).length; } catch { return 0; }
  };
  return { main: await cnt("main"), sku: await cnt("sku"), detail: await cnt("detail") };
}
async function cacheGet(key) {
  if (NO_CACHE) return null;
  try {
    const dir = path.join(CACHE_ROOT, key);
    const meta = JSON.parse(await fs.readFile(path.join(dir, "meta.json"), "utf8"));
    if (!meta.url) return null;
    const counts = await cacheCounts(path.join(dir, "media"));
    if (counts.main < 1) return null;
    return { ...meta, counts };
  } catch { return null; }
}
async function cachePut(key, meta, mediaDir) {
  try {
    const dir = path.join(CACHE_ROOT, key);
    const mdir = path.join(dir, "media");
    await fs.mkdir(dir, { recursive: true });
    for (const sub of ["main", "sku", "detail"]) {
      await fs.rm(path.join(mdir, sub), { recursive: true, force: true });
      try { await fs.cp(path.join(mediaDir, sub), path.join(mdir, sub), { recursive: true }); } catch {}
    }
    await fs.writeFile(path.join(dir, "meta.json"), JSON.stringify({ ...meta, key, updatedAt: new Date().toISOString() }, null, 1), "utf8");
    console.log("HUNT-CACHE-PUT", key, meta.url);
  } catch (e) { console.log("HUNT-CACHE-PUT-ERR", key, String(e).slice(0, 120)); }
}
async function copyCacheMedia(key, destTb) {
  const mdir = path.join(CACHE_ROOT, key, "media");
  for (const sub of ["main", "sku", "detail"]) {
    await fs.rm(path.join(destTb, sub), { recursive: true, force: true });
    try { await fs.cp(path.join(mdir, sub), path.join(destTb, sub), { recursive: true }); } catch {}
  }
  return cacheCounts(destTb);
}

// -------------------- 自动匹配 --------------------
function tokenVariants(t) {
  const s = String(t).toLowerCase().replace(/\s+/g, "");
  const v = new Set([s]);
  const ml = s.match(/^(\d+(?:\.\d+)?)ml$/);
  if (ml) { v.add(ml[1] + "毫升"); v.add(ml[1] + "ml"); }
  const mah = s.match(/^(\d+(?:\.\d+)?)mah$/);
  if (mah) { v.add(mah[1] + "毫安"); v.add(mah[1] + "mah"); }
  return [...v];
}
function deriveMatch(w) {
  const m = w.match || {};
  const hint = String(w.hint || "");
  const toks = hint.split(/\s+/).map((t) => t.trim()).filter(Boolean);
  let must = Array.isArray(m.must) ? m.must.slice() : [];
  let any = Array.isArray(m.any) ? m.any.slice() : [];
  if (!must.length && !any.length) {
    for (const t of toks) {
      if (/[a-z]/i.test(t) && /\d/.test(t)) must.push(t);          // hw8 / 650ml / 10607 / 2000mAh
      else if (/^\d{3,}$/.test(t)) must.push(t);                    // 2000
      else if (/[\u4e00-\u9fa5]{2,}/.test(t)) any.push(t);          // 迪士尼 / 疯狂动物城 …
    }
  }
  return {
    must: [...new Set(must.map(String))],
    any: [...new Set(any.map(String))],
    anyMin: m.anyMin ?? Math.min(2, [...new Set(any)].length),
    minSku: m.minSku ?? w.minSku ?? 1,
    minDetail: m.minDetail ?? w.minDetail ?? 3,
    maxScan: Math.max(1, Math.min(6, Number(m.maxScan ?? w.maxScan ?? 3))),
  };
}
function evaluateMatch(w, info, media) {
  const m = deriveMatch(w);
  const text = [info.title || "", info.h1 || "", (info.params || []).join(" "), media.title || ""]
    .join(" ").toLowerCase().replace(/\s+/g, "");
  const missMust = m.must.filter((t) => !tokenVariants(t).some((v) => text.includes(v)));
  const hitAny = m.any.filter((t) => text.includes(String(t).toLowerCase().replace(/\s+/g, "")));
  const skuN = (media.sku || []).length;
  const thumbN = (media.thumb || []).length;
  const detN = H.filterDetailImages(media.det || []).length;
  const reasons = [];
  if (missMust.length) reasons.push("缺型号/容量:" + missMust.join(","));
  if (hitAny.length < m.anyMin) reasons.push(`关键词命中${hitAny.length}/${m.anyMin}`);
  if (m.minSku > 1 && skuN < m.minSku) reasons.push(`SKU图${skuN}<${m.minSku}`);
  if (thumbN < 1) reasons.push("无主图");
  if (detN < m.minDetail) reasons.push(`详情图${detN}<${m.minDetail}`);
  return {
    ok: reasons.length === 0,
    score: hitAny.length * 2 + (m.must.length - missMust.length) * 3 + Math.min(skuN, 6),
    missMust, hitAny, skuN, thumbN, detN, reasons,
  };
}

async function readResult() {
  try { return JSON.parse(await fs.readFile(resultPath, "utf8")); } catch { return {}; }
}
let __persistChain = Promise.resolve();
function persistResult(obj) {
  __persistChain = __persistChain.then(() => fs.writeFile(resultPath, JSON.stringify(obj, null, 1), "utf8")).catch(() => {});
  return __persistChain;
}

// 采集候选页：滚动加载 → 媒体 + 标题/参数
async function scanCandidate(ep, url, w) {
  await ep.goto(url);
  await ep.waitForTimeout(1800);
  const media = await H.collectTaobaoMedia(ep);
  const infoRaw = await ep.evaluate(() => {
    const txt = document.body.innerText || "";
    const pick = (re) => { const m = txt.match(re); return m ? m[0].slice(0, 120) : ""; };
    const params = [];
    for (const el of document.querySelectorAll("li, tr, div")) {
      const t = (el.innerText || "").replace(/\s+/g, " ").trim();
      if (t.length < 100 && /(容量|货号|型号|材质|品名|品牌|执行标准|生产许可证|产地|规格|毫升|mAh|电池)/i.test(t)) params.push(t);
      if (params.length > 50) break;
    }
    return JSON.stringify({
      title: document.title || "",
      h1: (document.querySelector("h1")?.innerText || "").replace(/\s+/g, " ").slice(0, 140),
      price: pick(/¥\s?\d+(\.\d+)?/),
      params: [...new Set(params)].slice(0, 30),
    });
  });
  const info = JSON.parse(infoRaw);
  const match = evaluateMatch(w, info, media);
  return { url, title: (info.title || media.title || "").slice(0, 120), h1: info.h1, price: info.price, params: info.params, media, match };
}
function summaryOf(scan) {
  return {
    url: scan.url, title: scan.title, h1: scan.h1, price: scan.price,
    match: scan.match,
    nThumb: (scan.media.thumb || []).length, nSku: (scan.media.sku || []).length,
    nDet: H.filterDetailImages(scan.media.det || []).length,
  };
}

// 运行并发 lane（每个 lane 一个标签页；lane0 复用已有 SEARCH_PAGE）
async function runLanes(items, workerFn, tag) {
  if (!items.length) return;
  const n = Math.min(POOL, items.length);
  const lanes = [];
  for (let k = 0; k < n; k++) {
    let pg;
    if (k === 0) pg = task.page(SEARCH_PAGE);
    else { try { pg = await task.newPage(); } catch (e) { console.log("HUNT-NEWPAGE-FAIL", String(e).slice(0, 80)); continue; } }
    lanes.push(pg);
  }
  let cursor = 0;
  const run = async (pg) => {
    let first = true;
    while (true) {
      const i = cursor++;
      if (i >= items.length) return;
      if (!first && ITEM_DELAY_MS > 0) {
        await new Promise((r) => setTimeout(r, ITEM_DELAY_MS));
      }
      first = false;
      try { await workerFn(pg, items[i], i); }
      catch (e) { console.log(tag, "ERR", items[i]?.name || i, String(e).slice(0, 200)); }
    }
  };
  await Promise.all(lanes.map(run));
  for (let k = 1; k < lanes.length; k++) { try { await lanes[k].close(); } catch (e) {} }
}

// -------------------- 阶段1：图搜候选 + 自动匹配 + 自动下载 --------------------
async function doSearch() {
  const result = await readResult();
  const searchPage = task.page(SEARCH_PAGE);
  const needScan = [];

  // 1) 串行图搜（避免并发图搜时淘宝结果标签串台），缓存命中直接跳过
  for (const w of cfg.workers) {
    const prev = result[w.name] || {};
    const cacheKey = deriveCacheKey(w);
    if (w.url) {
      result[w.name] = { ...prev, chosen: w.url, candidates: prev.candidates || [], note: "已给定 url，跳过图搜", cacheKey };
      continue;
    }
    if (prev.chosen && !cfg.forceSearch) {
      result[w.name] = { ...prev, cacheKey: prev.cacheKey || cacheKey, note: prev.note || "已有 chosen，跳过图搜" };
      continue;
    }
    const cached = await cacheGet(cacheKey);
    if (cached) {
      result[w.name] = {
        ...prev, ok: true, chosen: cached.url, cacheHit: true, autoMatched: true,
        cacheKey, hint: w.hint || "", tableImage: w.tableImage || "",
        candidates: prev.candidates || [], note: `缓存命中：款号 ${cacheKey} → ${cached.url}`,
      };
      console.log("HUNT-CACHE-HIT", w.name, cacheKey, cached.url, JSON.stringify(cached.counts));
      await persistResult(result);
      continue;
    }
    if (!w.tableImage) { result[w.name] = { ...prev, note: "无表格图，无法图搜", cacheKey }; continue; }
    try {
      await searchPage.goto("https://www.taobao.com/");
      await searchPage.waitForTimeout(2000);
      // 预检淘宝登录态：未登录直接中止，避免整批白跑 5 分钟（2026-12-21 优化）
      const notLoggedIn = await searchPage.evaluate(() => (document.body.innerText || "").includes("亲，请登录"));
      if (notLoggedIn) {
        console.log("TAOBAO_NOT_LOGGED_IN 请先在浏览器登录淘宝账号后重试图搜");
        return;
      }
      let hasIcon = false;
      for (let i = 0; i < 8 && !hasIcon; i++) {
        hasIcon = await searchPage.evaluate(() => !!document.querySelector(".image-search-icon-outerMode"));
        if (!hasIcon) await searchPage.waitForTimeout(700);
      }
      if (!hasIcon) {
        await searchPage.goto("https://s.taobao.com/search?q=" + encodeURIComponent("同款"));
        await searchPage.waitForTimeout(3500);
      }
      const r = await H.taobaoImageSearch(searchPage, task, w.tableImage);
      if (r.resultLabel && r.resultLabel !== SEARCH_PAGE) { try { await task.page(r.resultLabel).close(); } catch (e) {} }
      const ranked = rankCandidates(r.candidates, w.hint);
      result[w.name] = {
        ...prev, ok: r.ok, note: r.note, resultUrl: r.resultUrl,
        candidates: ranked.slice(0, 12),
        chosen: prev.chosen || "",
        hint: w.hint || "", tableImage: w.tableImage, cacheKey,
        match: deriveMatch(w), scanned: prev.scanned || [],
      };
      console.log("HUNT-SEARCH", w.name, r.ok ? "OK" : "FAIL", "候选", ranked.length, r.note || "");
    } catch (e) {
      result[w.name] = { ...prev, note: "图搜异常: " + String(e).slice(0, 160), cacheKey };
      console.log("HUNT-SEARCH", w.name, "ERR", String(e).slice(0, 200));
    }
    await persistResult(result);
    if (result[w.name].ok && !result[w.name].chosen && AUTO_SCAN) needScan.push(w);
  }
  await persistResult(result);

  // 2) 并行自动扫候选：第一个精确匹配即停，并立即下载素材 + 写缓存
  if (needScan.length) {
    await runLanes(needScan, async (pg, w) => {
      const entry = result[w.name];
      const m = deriveMatch(w);
      const cands = entry.candidates || [];
      const triedUrls = new Set((entry.scanned || []).map((s) => s.url));
      let hit = null;
      for (let i = 0; i < cands.length && i < m.maxScan; i++) {
        const url = cleanItemUrl(cands[i].url);
        if (!url || triedUrls.has(url)) continue;
        triedUrls.add(url);
        let scan;
        try {
          scan = await scanCandidate(pg, url, w);
        } catch (e) {
          entry.scanned = [...(entry.scanned || []), { url, err: String(e).slice(0, 160) }];
          console.log("HUNT-SCAN-ERR", w.name, i, String(e).slice(0, 120));
          await persistResult(result);
          continue;
        }
        const sm = summaryOf(scan);
        entry.scanned = [...(entry.scanned || []), sm];
        console.log("HUNT-SCAN", w.name, i, "match=" + (scan.match.ok ? "OK" : "NO"), "score=" + scan.match.score,
          "sku=" + sm.nSku, "det=" + sm.nDet, scan.match.reasons.join("|") || "-", "|", (scan.title || "").slice(0, 50));
        await persistResult(result);
        if (scan.match.ok) { hit = { scan, idx: i }; break; }
      }
      if (!hit) {
        entry.note = (entry.note || "") + "；自动匹配未命中（已扫 " + (entry.scanned || []).length + " 个候选），请人工从候选里选 chosen";
        console.log("HUNT-AUTO-MISS", w.name, "请人工从候选选 chosen 后跑 collect");
        await persistResult(result);
        return;
      }
      const { scan, idx } = hit;
      entry.chosen = scan.url;
      entry.autoMatched = true;
      entry.autoPicked = { idx, url: scan.url, title: scan.title, match: scan.match };
      const outDir = IMG + "/" + w.name + "/tb";
      const saved = await H.saveTaobaoMedia(scan.media, outDir, { concurrency: DOWNLOAD_CONC, maxDetail: MAX_DETAIL });
      entry.collected = true;
      entry.saved = { saved: saved.saved, failed: saved.failed, dirs: saved.dirs };
      console.log("HUNT-AUTO-HIT", w.name, scan.url, "下载", saved.saved.length + "张", saved.failed.length ? "(失败" + saved.failed.length + ")" : "");
      await persistResult(result);
      await cachePut(entry.cacheKey || deriveCacheKey(w), {
        url: scan.url, title: scan.title, hint: w.hint || "", cacheKey: entry.cacheKey || deriveCacheKey(w),
        autoMatched: true, match: scan.match, source: "taobao-auto",
      }, outDir);
    }, "HUNT-SCAN");
  }
  console.log("HUNT-SEARCH-DONE ->", resultPath, needScan.length ? "自动匹配完成；未命中的请人工填 chosen 后跑 collect" : "请目视核对候选，把对的 url 填进 chosen 后跑 collect");
}

// -------------------- 阶段2：采集 + 下载（缓存命中直接复制；未采集的并行采集） --------------------
async function doCollect() {
  const result = await readResult();
  let manifest = {};
  try { Object.assign(manifest, JSON.parse(await fs.readFile(manifestPath, "utf8"))); } catch {}
  const pending = [];
  for (const w of cfg.workers) {
    const entry = result[w.name] || {};
    const url = entry.chosen || w.url || "";
    if (!url) { console.log("HUNT-SKIP", w.name, "未选定候选 url"); continue; }
    const outDir = IMG + "/" + w.name + "/tb";
    const cacheKey = entry.cacheKey || deriveCacheKey(w);
    const hasTb = async () => {
      try { const c = await cacheCounts(outDir); return c.main > 0; } catch { return false; }
    };
    if (entry.collected && await hasTb()) {
      const counts = await cacheCounts(outDir);
      manifest[w.name] = { url, title: (entry.autoPicked && entry.autoPicked.title) || "", hint: w.hint || "", cacheKey, source: "auto", saved: entry.saved?.saved || [], failed: entry.saved?.failed || [], dirs: counts };
      console.log("HUNT-REUSE", w.name, "已自动采集", counts);
      continue;
    }
    const cached = await cacheGet(cacheKey);
    if (cached && cached.url === url) {
      const counts = await copyCacheMedia(cacheKey, outDir);
      manifest[w.name] = { url, title: cached.title || "", hint: w.hint || "", cacheKey, source: "cache", saved: [], failed: [], dirs: counts };
      console.log("HUNT-CACHE-COPY", w.name, cacheKey, JSON.stringify(counts));
      continue;
    }
    pending.push({ w, url, outDir, cacheKey });
  }
  if (pending.length) {
    await runLanes(pending, async (pg, item) => {
      const { w, url, outDir, cacheKey } = item;
      try {
        await pg.goto(url);
        await pg.waitForTimeout(4000);
        const media = await H.collectTaobaoMedia(pg);
        const saved = await H.saveTaobaoMedia(media, outDir, { concurrency: DOWNLOAD_CONC, maxDetail: MAX_DETAIL });
        manifest[w.name] = { url, title: media.title, hint: w.hint || "", cacheKey, source: "taobao", ...saved };
        console.log("HUNT-DONE", w.name, "OK", saved.saved.length + "张", "main", saved.dirs.main, "sku", saved.dirs.sku, "detail", saved.dirs.detail,
          saved.failed.length ? "(失败" + saved.failed.length + ")" : "");
        await cachePut(cacheKey, { url, title: media.title, hint: w.hint || "", cacheKey, source: "taobao" }, outDir);
      } catch (e) {
        console.log("HUNT-FAIL", w.name, String(e).slice(0, 300));
      }
    }, "HUNT-COLLECT");
  }
  await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 1), "utf8");
  console.log("HUNT-COLLECT-DONE ->", manifestPath, "下一步: hunt-sheets.py 拼图(只看 main/sku) → table-to-config.py → validate-cfg → worker-one-shot");
}

if (phase === "search") await doSearch();
else if (phase === "collect") await doCollect();
else if (phase === "auto") { await doSearch(); await doCollect(); }
else console.log("未知阶段:", phase, "用 search / collect / auto");
