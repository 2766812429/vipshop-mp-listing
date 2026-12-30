import { timed } from './listing-timing.mjs';
import { auditSavedImages } from "./verify-saved-images.mjs";
// ============================================================================
// 保存后列表核对 SPU / 价格 / 库存 / 状态（2026-12-28 重构为 ?cfg= 参数化，不再改源码）
//   1) 自动合并 multisize-results.json 里的 finalCodes / 批次信息（编码换前缀也能核对）
//   2) 查询优先级：已知 spu（#prodSpuIdSet） → 批次号 osn（#vendorOsnSet） → 商家编码（#vendorBarcodeSet）
//   3) 跨轮合并结果（列表异步刷新不会丢前面已命中的款）；库存短时少计时自动重查（最多 4 轮）
//   4) 输出与 backfill-table.py 兼容的 <workDir>/verify-result.json（字段 spu/price/stock/status/listStatus/ok）
//   5) 仅当 cfg.backfill === true（且未传 --no-backfill）时才调用 backfill-table.py，输出到 cfg.out
//      自动把合并了 finalCodes 的 cfg 写到 workDir/verify-merged-cfg.json 供 backfill / 成本导出读取
//
// 用法（ego-browser）：
//   ego-browser nodejs -e "await import('file:///<skill>/scripts/verify-spu.mjs?cfg=' + encodeURIComponent('C:/.../verify-cfg.json'))"
// verify-cfg.json：
//   {
//     "space": "vip-listing-xxx", "page": "p2", "store": "优奇玩具专营店",
//     "workDir": "C:/.../work", "imgRoot": "C:/.../product-images",
//     "workers": [...],                 // 可选；与 cfgPath 二选一
//     "cfgPath": "C:/.../all-workers.json", // 可选，读取其中 .workers
//     "out": "C:/.../原表_已上架.xlsx", "xlsx": "C:/.../原表.xlsx",
//     "backfill": false                 // 默认 false，仅写 verify-result.json
//   }
// ============================================================================
const fs = await import("node:fs/promises");
const path = await import("node:path");
const { spawnSync } = await import("node:child_process");
const { fileURLToPath } = await import("node:url");

const selfUrl = new URL(import.meta.url);
const cfgArg = selfUrl.searchParams.get("cfg")
  || (process.argv || []).find((a) => typeof a === "string" && a.endsWith(".json") && !a.includes("="));
const cfgPath = cfgArg ? path.resolve(decodeURIComponent(cfgArg)) : path.join(process.cwd(), "verify-cfg.json");
const cfg = JSON.parse(await fs.readFile(cfgPath, "utf8"));
const H = await import(cfg.helperUrl || new URL("./vip-helpers.mjs", selfUrl).href);
const SCRIPTS_DIR = path.dirname(fileURLToPath(new URL(import.meta.url)));

const SPACE = cfg.space || "vip-listing";
const PAGE_LABEL = cfg.page || "p2";
const STORE = cfg.store || "";
const WORK_DIR = path.resolve(cfg.workDir || path.dirname(cfgPath));
await fs.mkdir(WORK_DIR, { recursive: true });
const timingDir=cfg.timingDir || path.join(WORK_DIR,"timing");

let workers = Array.isArray(cfg.workers) && cfg.workers.length ? cfg.workers : null;
if (!workers && cfg.cfgPath) {
  const sub = JSON.parse(await fs.readFile(path.resolve(cfg.cfgPath), "utf8"));
  workers = sub.workers || sub;
}
if (!Array.isArray(workers) || !workers.length) throw new Error("verify-cfg 缺少 workers 或 cfgPath");

// 合并 multisize-results.json（finalCodes 优先）
const msPath = path.join(WORK_DIR, "multisize-results.json");
let msResults = {};
try { msResults = JSON.parse(await fs.readFile(msPath, "utf8")); } catch (e) {}
for (const dir of cfg.resultDirs || []) {
  const extra = JSON.parse(await fs.readFile(path.join(dir, "multisize-results.json"), "utf8"));
  Object.assign(msResults, extra);
}
const mergedWorkers = workers.map((w) => {
  const m = msResults[w.name];
  const out = { ...w };
  if (m) {
    if (Array.isArray(m.imagePlan) && m.imagePlan.length) out.imagePlan = m.imagePlan;
    if (Array.isArray(m.finalCodes) && m.finalCodes.length) {
      out.finalCodes = m.finalCodes;
      out.skus = (w.skus || []).map((s, i) => ({ ...s, code: m.finalCodes[i] || s.code }));
    }
    if (!out.title && m.title) out.title = m.title;
    if (!out.osn && m.osn) out.osn = m.osn;
  }
  return out;
});

function codesOf(w) {
  if (Array.isArray(w.finalCodes) && w.finalCodes.length) return w.finalCodes;
  if (Array.isArray(w.skus) && w.skus.length) return w.skus.map((s) => s.code).filter(Boolean);
  return (w.colors || []).map((c) => c[1] || c.alias).filter(Boolean);
}
function expectedStock(w) {
  if (Array.isArray(w.skus) && w.skus.length) return w.skus.reduce((n, s) => n + Number(s.inv ?? 100), 0);
  const nSizes = Array.isArray(w.sizes) && w.sizes.length ? w.sizes.length : 1;
  return (w.colors || []).length * nSizes * Number((w.sku || {}).inv ?? 100);
}
function parseRow(text) {
  const spu = (text.match(/SPU-[0-9A-F]+/) || [""])[0];
  const m = text.match(/健康度\d+%\s+([\d.]+(?:-[\d.]+)?)\s+(\d+)\s+(\S+)\s+(\S+)/);
  return {
    spu,
    price: m ? m[1] : "",
    stock: m ? Number(m[2]) : null,
    status: m ? m[3] : "",
    listStatus: m ? m[4] : "",
    text,
  };
}

async function getTask() {
  const s = await listTaskSpaces();
  const e = s.find((x) => x.name === SPACE);
  if (!e) throw new Error("找不到任务空间 " + SPACE);
  return e.ownership === "user" ? await claimTaskSpace(SPACE)
    : e.ownership === "agentDelegatedToUser" ? await takeOverTaskSpace(SPACE)
    : await useTaskSpace(e.id);
}
async function ensureStore(p) {
  if (!STORE) return;
  const cur = await H.getStore(p).catch(() => "");
  if (cur === STORE) return;
  if (cfg.stageCoordDir) throw new Error("分片复查店铺不符："+STORE);
  const r = await H.switchStore(p, STORE);
  if (!r.ok) throw new Error("切换店铺失败 " + JSON.stringify(r));
  await p.goto("https://store.vip.com/index#/pos-mp/product/toQueryProductList");
  await p.waitForTimeout(3000);
}

async function queryOnce(p, q = {}) {
  const listUrl = "https://store.vip.com/index#/pos-mp/product/toQueryProductList";
  if (!(await p.url()).includes("product/toQueryProductList")) await p.goto(listUrl);
  let ctx;
  for (let attempt=0;attempt<40;attempt++) {
    try {
      ctx=await H.frameCtxId(p,"product/toQueryProductList");
      if (await H.ev(p,"!!document.getElementById('prodSpuIdSet')",ctx)) break;
    } catch {}
    ctx=undefined;
    await p.waitForTimeout(200);
  }
  if (!ctx) throw new Error("商品查询表单未加载");
  if (STORE && await H.getStore(p) !== STORE) throw new Error("商品查询前店铺变化");
  const fieldId = q.spu ? "prodSpuIdSet" : q.osn ? "vendorOsnSet" : "vendorBarcodeSet";
  const val = q.spu || q.osn || (q.codes || []).join("\n");
  if (!val) return [];
  const result = await H.ev(p, `(() => {
    for (const k of ['vendorOsnSet','prodSpuIdSet','productName','vendorBarcodeSet']) { const e=document.getElementById(k); if(e){ e.value=''; e.dispatchEvent(new Event('input',{bubbles:true})); } }
    const ta=document.getElementById(${JSON.stringify(fieldId)}); if(!ta) return 'no-field';
    ta.value=${JSON.stringify(val)}; ta.dispatchEvent(new Event('input',{bubbles:true}));
    const b=[...document.querySelectorAll('button, a')].find(x=>(x.innerText||'').trim()==='查询');
    if (!b) return 'no-btn';
    window.__vipListingObserver?.disconnect();
    window.__vipListingResultChanged=false;
    const observer = new MutationObserver(records=>{
      if (records.some(r=>r.target.parentElement?.closest('table tbody') ||
          [...r.addedNodes].some(n=>n.nodeType===1 && (n.matches('tbody,tr') || n.querySelector('table tbody')))))
        window.__vipListingResultChanged=true;
    });
    observer.observe(document.body,{childList:true,subtree:true,characterData:true});
    window.__vipListingObserver=observer;
    b.click();
    return 'clicked';
  })()`, ctx);
  if (result !== 'clicked') throw new Error("商品查询未触发："+result);
  try {
    const rows = await H.waitFor(p,ctx,`(() => {
      if (!window.__vipListingResultChanged) return null;
      const rows=[...document.querySelectorAll('table tbody tr')].filter(tr=>tr.querySelectorAll('td').length>4 && /SPU-/.test(tr.innerText)).map(tr=>tr.innerText.replace(/\\s+/g,' '));
      return rows.length ? rows : null;
    })()`,6500,250);
    return (rows || []).map(parseRow);
  } finally {
    await H.ev(p, "window.__vipListingObserver?.disconnect()",ctx).catch(()=>{});
  }
}

function matchRow(w, rows, knownSpu) {
  if (knownSpu) return rows.find((r) => r.spu === knownSpu) || null;
  // 优先同时含 title 与 osn，其次只含 osn，最后只含 title
  return rows.find((r) => w.title && r.text.includes(w.title) && (!w.osn || r.text.includes(w.osn)))
      || rows.find((r) => w.osn && r.text.includes(w.osn))
      || rows.find((r) => w.title && r.text.includes(w.title))
      || null;
}
function mapHit(w, hit, via) {
  const exp = expectedStock(w);
  return {
    spu: hit.spu, title: w.title, price: hit.price, stock: hit.stock,
    status: hit.status, listStatus: hit.listStatus,
    expectedStock: exp, ok: !!hit.spu && hit.stock === exp,
    found: !!hit.spu,
    stockMismatch: hit.stock !== null && hit.stock !== exp,
    via, raw: hit.text,
  };
}

const task = await getTask();
const p = task.page(PAGE_LABEL);
await ensureStore(p);
const prevPath = path.join(WORK_DIR, "verify-result.json");
let prev = {};
try { prev = JSON.parse(await fs.readFile(prevPath, "utf8")); } catch (e) {}

let best = {};
for (let attempt = 1; attempt <= 4; attempt++) {
  for (const w of mergedWorkers) {
    if (best[w.name]?.ok) continue;
    const knownSpu = w.spu || best[w.name]?.spu || prev[w.name]?.spu || "";
    let rows = [];
    let via = "";
    if (knownSpu) { rows = await queryOnce(p, { spu: knownSpu }); via = "spu"; }
    else if (w.osn) { rows = await queryOnce(p, { osn: w.osn }); via = "osn"; }
    if (!matchRow(w, rows, knownSpu)) {
      rows = await queryOnce(p, { codes: codesOf(w).slice(0, 20) });
      via = "barcode-batch";
    }
    if (!matchRow(w, rows, knownSpu) && codesOf(w)[0]) {
      rows = await queryOnce(p, { codes: [codesOf(w)[0]] });
      via = "barcode-single";
    }
    const hit = matchRow(w, rows, knownSpu);
    // 跨轮合并；若已命中过且本次库存更接近预期（或相等），更新之
    if (hit) {
      const mapped = mapHit(w, hit, via);
      const cur = best[w.name];
      if (!cur || mapped.ok || !cur.ok) best[w.name] = mapped;
    }
  }
  const bad = mergedWorkers.filter((w) => !best[w.name] || !best[w.name].ok);
  console.log(`VERIFY round=${attempt} matched=${Object.keys(best).length}/${mergedWorkers.length}` + (bad.length ? " pending=" + bad.map((w) => w.name).join(",") : " ALL-OK"));
  if (!bad.length) break;
  if (attempt < 4) await timed(timingDir,"backend-sync",null,() => p.waitForTimeout(6000));
}

try { await p.screenshot({ path: path.join(WORK_DIR, "verify-list.png") }); } catch (e) {}
for (const w of mergedWorkers) {
  if (!best[w.name]?.spu || !w.imagePlan?.length) continue;
  const v = best[w.name];
  try {
    const rows = await queryOnce(p, {spu: v.spu});
    if (!rows.some(row => row.spu === v.spu) || (STORE && await H.getStore(p) !== STORE)) {
      throw new Error("复查前未找到对应店铺中的 SPU");
    }
    v.imageAudit = await timed(timingDir,"saved-image-audit",w.name,
      () => auditSavedImages(task,p,H,w,v.spu,cfg.cacheDir), result => result.ok ? "ok" : "failed");
  } catch (error) {
    v.imageAudit = {ok: false, error: String(error)};
  }
  v.ok = v.ok && v.imageAudit.ok;
  console.log("VERIFY-IMAGE", w.name, v.imageAudit.ok ? "OK" : JSON.stringify(v.imageAudit));
}
await fs.writeFile(prevPath, JSON.stringify(best, null, 1), "utf8");
for (const w of mergedWorkers) {
  const v = best[w.name];
  console.log("VERIFY", w.name, v ? `${v.spu} ¥${v.price} 库存${v.stock}/${v.expectedStock} ${v.status} ${v.listStatus} ${v.ok ? "OK" : "CHECK"}` : "NOT-FOUND");
}
const stockBad = mergedWorkers.filter((w) => best[w.name]?.stockMismatch);
if (stockBad.length) {
  console.log("WARN-STOCK-MISMATCH", stockBad.map((w) => `${w.name}(${best[w.name].spu}: ${best[w.name].stock}/${best[w.name].expectedStock})`).join(", ") + " → 新保存草稿列表库存聚合有延迟，可稍后重跑 verify-spu.mjs");
}
console.log("VERIFY-SAVED", prevPath);

// ---- 可选自动回填（显式 backfill:true 才执行，绝不默认覆盖原表目录文件） ----
if (cfg.backfill === true && mergedWorkers.some(w => w.imagePlan?.length && !best[w.name]?.imageAudit?.ok)) {
  console.log("BACKFILL-SKIP 有商品的保存后图片复查未通过");
} else if (cfg.backfill === true && !(process.argv || []).includes("--no-backfill")) {
  const mergedCfgPath = path.join(WORK_DIR, "verify-merged-cfg.json");
  await fs.writeFile(mergedCfgPath, JSON.stringify({ ...cfg, workers: mergedWorkers }, null, 1), "utf8");
  let xlsx = cfg.xlsx || "";
  if (!xlsx) {
    try {
      const dir = cfg.sourceDir || process.cwd();
      const files = (await fs.readdir(dir)).filter((f) => /\.xlsx$/i.test(f) && !/已上架|商家编码成本/.test(f) && !/^~\$/.test(f));
      xlsx = files.length ? path.join(dir, files[0]) : "";
    } catch (e) {}
  }
  if (!xlsx) {
    console.log("BACKFILL-SKIP 未指定 xlsx（可在 cfg.xlsx 指定原表路径）");
  } else {
    const outPath = cfg.out || path.join(path.dirname(xlsx), path.basename(xlsx, path.extname(xlsx)) + "_已上架.xlsx");
    const script = path.join(SCRIPTS_DIR, "backfill-table.py");
    const candidates = [["py", ["-3"]], ["python", []]];
    let ok = false;
    for (const [cmd, prefix] of candidates) {
      const r = spawnSync(cmd, [...prefix, script, xlsx, "--cfg", mergedCfgPath, "--verify", prevPath, "--work", WORK_DIR, "--out", outPath], { encoding: "utf8" });
      if (r.error) continue;
      console.log(r.stdout || "");
      if (r.stderr) console.log("BACKFILL-STDERR", r.stderr.slice(0, 400));
      console.log("BACKFILL", r.status === 0 ? "OK" : "FAIL rc=" + r.status, outPath);
      ok = r.status === 0;
      break;
    }
    if (!ok) console.log("BACKFILL-SKIP 未找到 Python 或执行失败");
  }
}
console.log("VERIFY-DONE");
