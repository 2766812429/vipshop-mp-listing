// ============================================================================
// 已保存草稿「只改图不重建」worker（2026-12-28 通用化，源自 12.28 玉元坊 5 组 30 色返工实测）
//   - 在列表页按 SPU 精确查询 → 点击 a[onclick*="/product/edit"] → 打开独立新标签页 /product/edit（非内嵌 iframe）
//   - 只改显式指定的图片面板：默认只改商品展示图（款图 panel-main + 各色 panel-main-<cid>），列表图/透明底图绝不动
//   - 门禁：详情图（若未指定替换）张数不变无破图、透明底图 n>=1 无破图、SKU 编码/价格/库存前后完全一致
//   - 保存识别「更新商品成功」/「商品id为」弹窗或 URL 含 /product/jump/，绝不重复盲点；
//     仅对「商品资料不全/处理失败」弹窗等待 20 秒重试一次
//   - 输出 <workDir>/edit-result-<name>.json，结束关闭编辑标签页；多子代理并行须各自独立 space + workDir + names
//
// 用法：
//   ego-browser nodejs -e "await import('file:///<skill>/scripts/worker-edit-images.mjs?cfg=' + encodeURIComponent('C:/.../edit-cfg.json'))"
// cfg.json：
//   {
//     "space": "vip-edit-a", "page": "p2", "store": "优奇玩具专营店",
//     "workDir": "C:/.../work-edit-a", "stopOnError": false,
//     "names": ["P01-C01", "P01-C02"],            // 可选，只跑指定 name
//     "workers": [                               // 也可放 "manifestPath": "xxx.json"（{name:item} 或 {workers:[item]}）
//       {
//         "name": "P01-C01", "spu": "SPU-...", "osn": "玉元坊-全棉新批1", "title": "可选校验标题",
//         "expectedCodes": ["...72个编码..."],     // 可选；省略则只校验 SKU 前后不变
//         "expectedSkuCount": 72,                  // 可选，默认按 expectedCodes 长度或页面实际行数
//         "mainFiles": ["C:/.../m01.jpg"],         // 可选：款图 panel-main 清单；不填默认取 colors[0].mainFiles
//         "colors": [{ "alias": "玩偶美乐蒂", "mainFiles": ["C:/.../1.jpg"] }], // alias 按页面 input-alias 匹配（去空格后相等或包含）
//         "replaceDetail": false,                  // 可选：true 且提供 detailFiles / colors[].detailFiles 时才替换详情图
//         "detailFiles": []                        // 可选：替换共用详情图（未提供则各色用 colors[i].detailFiles）
//       }
//     ]
//   }
// ============================================================================
const fs = await import("node:fs/promises");
const path = await import("node:path");

const selfUrl = new URL(import.meta.url);
const cfgArg = selfUrl.searchParams.get("cfg");
const cfgPath = cfgArg ? path.resolve(decodeURIComponent(cfgArg)) : path.join(process.cwd(), "edit-images-cfg.json");
const cfg = JSON.parse(await fs.readFile(cfgPath, "utf8"));
const H = await import(cfg.helperUrl || new URL("./vip-helpers.mjs", selfUrl).href);

const SPACE = cfg.space;
const PAGE_LABEL = cfg.page || "p2";
const STORE = cfg.store || "";
const WORK_DIR = path.resolve(cfg.workDir || path.dirname(cfgPath));
const STOP_ON_ERROR = cfg.stopOnError === true;
await fs.mkdir(WORK_DIR, { recursive: true });

let workers = Array.isArray(cfg.workers) ? cfg.workers.slice() : null;
if (!workers && cfg.manifestPath) {
  const raw = JSON.parse(await fs.readFile(cfg.manifestPath, "utf8"));
  workers = Array.isArray(raw) ? raw : raw.workers || Object.entries(raw).map(([k, v]) => ({ name: k, ...v }));
}
if (!Array.isArray(workers) || !workers.length) throw new Error("edit-images cfg 缺少 workers / manifestPath");
if (Array.isArray(cfg.names) && cfg.names.length) workers = workers.filter((w) => cfg.names.includes(w.name));
const BY_NAME = Object.fromEntries(workers.map((w) => [w.name, w]));

async function getTask() {
  const s = await listTaskSpaces();
  const e = s.find((x) => x.name === SPACE);
  if (!e) throw new Error("找不到任务空间 " + SPACE + "（请先用 ego-browser 创建并打开页面）");
  return e.ownership === "user" ? await claimTaskSpace(SPACE)
    : e.ownership === "agentDelegatedToUser" ? await takeOverTaskSpace(SPACE)
    : await useTaskSpace(e.id);
}

async function ensureStore(p) {
  if (!STORE) return;
  const cur = await H.getStore(p).catch(() => "");
  if (cur === STORE) return;
  const r = await H.switchStore(p, STORE);
  if (!r.ok) throw new Error("切店失败 " + JSON.stringify(r));
  await p.goto("https://store.vip.com/index#/pos-mp/product/toQueryProductList");
  await p.waitForTimeout(3000);
}

async function closeAllDialogs(ep) {
  const ctx = await H.frameCtxId(ep, "pos-mp-admin.vip.com/product").catch(() => null);
  if (ctx) await H.dismissDialogs(ep, ctx, 4).catch(() => {});
}

async function openEditPage(task, p2, g) {
  await ensureStore(p2);
  await p2.goto("https://store.vip.com/index#/pos-mp/product/toQueryProductList");
  await p2.waitForTimeout(3500);
  const ctx = await H.frameCtxId(p2, "product/toQueryProductList");
  await H.ev(p2, `(() => {
    for (const id of ['vendorOsnSet','productName','vendorBarcodeSet','prodSpuIdSet']) {
      const e = document.getElementById(id); if (e) { e.value=''; e.dispatchEvent(new Event('input',{bubbles:true})); }
    }
    const e = document.getElementById('prodSpuIdSet'); e.value = ${JSON.stringify(g.spu)}; e.dispatchEvent(new Event('input',{bubbles:true}));
    const b = [...document.querySelectorAll('button, a')].find(x => (x.innerText||'').trim() === '查询'); if (b) b.click();
  })()`, ctx);
  await p2.waitForTimeout(6000);
  const ctx2 = await H.frameCtxId(p2, "product/toQueryProductList");
  const beforeLabels = (await task.tabs()).map((t) => t.label);
  const clicked = await H.ev(p2, `(() => {
    const spu = ${JSON.stringify(g.spu)};
    const a = [...document.querySelectorAll('a')].find(a => a.getAttribute('onclick')?.includes('/product/edit') && a.getAttribute('onclick').includes(spu));
    if (!a) return false; a.click(); return true;
  })()`, ctx2);
  if (!clicked) throw new Error("列表中未找到该 SPU 的编辑按钮: " + g.spu);

  for (let i = 0; i < 25; i++) {
    await p2.waitForTimeout(1000);
    const tabs = await task.tabs();
    const nt = tabs.find((t) => !beforeLabels.includes(t.label) && (t.url || "").includes("pos-mp-admin.vip.com/product"));
    if (nt) {
      const ep = task.page(nt.label);
      for (let j = 0; j < 40; j++) {
        try {
          const ready = await H.ev(ep, `!!document.getElementById('title')?.value && document.getElementById('title').value.length > 0`, await H.frameCtxId(ep, "pos-mp-admin.vip.com/product"));
          if (ready) return ep;
        } catch (e) {}
        await ep.waitForTimeout(1000);
      }
      try { await ep.close(); } catch (e) {}
      throw new Error("编辑页加载超时 " + nt.label);
    }
  }
  throw new Error("点击编辑后未出现新标签页");
}

function resolveFiles(list, w) {
  const base = w.prepDir || (cfg.imgRoot ? path.join(cfg.imgRoot, w.name, "prepared") : path.dirname(cfgPath));
  return (list || []).map((f) => path.isAbsolute(f) ? f : path.join(base, f));
}

async function processGroup(task, p2, name) {
  const g = BY_NAME[name];
  if (!g || !g.spu) throw new Error("缺少 worker.spu: " + name);
  const ep = await openEditPage(task, p2, g);
  try {
    const getCtx = async () => await H.frameCtxId(ep, "pos-mp-admin.vip.com/product");
    let ctx = await getCtx();

    // 1. 身份与 SKU 基线核验
    const info = await H.ev(ep, `(() => {
      const rows = [...document.querySelectorAll('#color-size-tbody tr input[id^="bc-"]')].map(bc => {
        const k = bc.id.slice(3); const gr = id => document.getElementById(id)?.value || '';
        return { code: gr('bc-'+k), vps: gr('vps-'+k), mps: gr('mps-'+k), inv: gr('inv-'+k) };
      });
      const cis = [...document.querySelectorAll('#color-selected-wrap .color-item')].map(e => ({
        cid: e.getAttribute('data-cid'),
        alias: (e.querySelector('input.input-alias')?.value || e.querySelector('em')?.innerText || e.innerText || '').trim()
      }));
      return { title: document.getElementById('title')?.value, osn: document.getElementById('vendorOsn')?.value, rows, cis };
    })()`, ctx);
    if (g.title && info.title !== g.title) throw new Error(`编辑页标题不符 exp=${g.title} got=${info.title}`);
    if (g.osn && info.osn !== g.osn) throw new Error(`编辑页货号不符 exp=${g.osn} got=${info.osn}`);
    if (Array.isArray(g.expectedCodes) && g.expectedCodes.length && JSON.stringify(info.rows.map((r) => r.code)) !== JSON.stringify(g.expectedCodes)) {
      throw new Error("商家编码与预期不一致，拒绝改动");
    }
    if (g.expectedSkuCount && info.rows.length !== g.expectedSkuCount) throw new Error(`SKU 行数异常 ${info.rows.length} != ${g.expectedSkuCount}`);

    const mColors = Array.isArray(g.colors) ? g.colors : [];
    const cids = [];
    const usedCids = new Set();
    if (mColors.length) {
      for (const mc of mColors) {
        const ma = String(mc.alias || "").replace(/\s+/g, "");
        const found = info.cis.find((x) => !usedCids.has(x.cid) && (x.alias.replace(/\s+/g, "") === ma || x.alias.includes(mc.alias)));
        if (!found) throw new Error("找不到颜色别名对应的 cid: " + mc.alias + " 当前=" + JSON.stringify(info.cis));
        usedCids.add(found.cid);
        cids.push(found.cid);
      }
    } else {
      // 未给 colors 且给了 mainFiles 时只改款图；若要改各色必须给 colors.alias 以精确定位
      console.log(name, "WARN 未提供 colors[].alias，仅处理款图/显式 detailFiles");
    }

    // 2. 基线：详情图与透明底图
    const doReplaceDetail = g.replaceDetail === true;
    const detailIds = ["panel-detail", ...cids.map((c) => `panel-detail-${c}`)];
    const bottomIds = ["panel-bottom", ...cids.map((c) => `panel-bottom-${c}`)];
    const detailBefore = {};
    for (const id of detailIds) detailBefore[id] = (await H.panelImageState(ep, ctx, id)).n;

    // 3. 构造面板替换计划（main / detail 两类）
    const plans = [];
    if (g.mainFiles || mColors.length) {
      const spuFiles = resolveFiles(g.mainFiles || mColors[0]?.mainFiles, g);
      if (spuFiles.length) plans.push({ kind: "main", cid: null, id: "panel-main", files: spuFiles.slice(0, 12) });
      for (let i = 0; i < mColors.length; i++) {
        const mf = resolveFiles(mColors[i].mainFiles || g.mainFiles, g);
        if (mf.length) plans.push({ kind: "main", cid: cids[i], id: `panel-main-${cids[i]}`, files: mf.slice(0, 12) });
      }
    }
    if (doReplaceDetail) {
      const sharedDet = resolveFiles(g.detailFiles, g);
      const d0 = sharedDet.length ? sharedDet : resolveFiles(mColors[0]?.detailFiles, g);
      if (d0.length) plans.push({ kind: "detail", cid: null, id: "panel-detail", files: d0 });
      for (let i = 0; i < mColors.length; i++) {
        const df = resolveFiles(mColors[i].detailFiles, g);
        const use = df.length ? df : sharedDet;
        if (use.length) plans.push({ kind: "detail", cid: cids[i], id: `panel-detail-${cids[i]}`, files: use });
      }
    }
    if (!plans.length) throw new Error("没有任何要替换的图片计划");

    // 校验本地文件存在且 ≤3MB
    for (const pl of plans) {
      for (const f of pl.files) {
        const st = await fs.stat(f).catch(() => null);
        if (!st) throw new Error("图片文件不存在: " + f);
        if (st.size > 3 * 1024 * 1024) throw new Error("图片超过 3MB: " + f);
      }
    }

    // 4. 上传 + 最多 3 轮修复
    for (const pl of plans) {
      ctx = await getCtx();
      await H.showImagePanel(ep, pl.kind, pl.cid);
      ctx = await getCtx();
      await H.removeAllImages(ep, ctx, pl.id);
      let st = await H.panelImageState(ep, ctx, pl.id);
      if (st.n !== 0) { await H.removeAllImages(ep, ctx, pl.id); }
      const r = await H.uploadPanelImages(ep, await getCtx(), pl.kind, pl.cid, pl.files, { batch: false, attempts: 6, pollMs: 200 });
      await closeAllDialogs(ep);
      console.log(name, pl.id, "UPLOAD", r.n + "/" + pl.files.length, "ok=" + r.ok);
    }
    const expected = Object.fromEntries(plans.map((pl) => [pl.id, pl.files.length]));
    const allIds = plans.map((pl) => pl.id);
    for (let round = 0; round < 3; round++) {
      const v = await H.verifyPanels(ep, await getCtx(), allIds, expected);
      if (v.allOk) break;
      for (const pl of plans) {
        const st = v.panels[pl.id];
        if (st.n === expected[pl.id] && st.broken.length === 0) continue;
        await H.showImagePanel(ep, pl.kind, pl.cid);
        if (st.n > expected[pl.id]) {
          await H.removeAllImages(ep, await getCtx(), pl.id);
          await H.uploadPanelImages(ep, await getCtx(), pl.kind, pl.cid, pl.files, { batch: false, attempts: 6 });
        } else {
          await H.uploadPanelImages(ep, await getCtx(), pl.kind, pl.cid, pl.files, { batch: false, fillExisting: true, attempts: 6 });
        }
      }
    }
    const vFinal = await H.verifyPanels(ep, await getCtx(), allIds, expected);
    if (!vFinal.allOk) throw new Error("图片最终校验未通过 " + JSON.stringify(vFinal.panels));

    // 5. 门禁：未改详情图不减少无破图、透明底图齐全、SKU 未变
    ctx = await getCtx();
    for (const id of detailIds) {
      if (doReplaceDetail && expected[id] !== undefined) continue;
      const st = await H.panelImageState(ep, ctx, id);
      if (st.n !== detailBefore[id] || st.broken.length) throw new Error(`详情图异常变动 ${id}: before=${detailBefore[id]} now=${st.n} broken=${st.broken}`);
    }
    for (const id of bottomIds) {
      const st = await H.panelImageState(ep, ctx, id);
      if (st.n < 1 || st.broken.length) throw new Error(`透明底图异常 ${id}: ${JSON.stringify(st)}`);
    }
    const skuAfter = await H.ev(ep, `JSON.stringify([...document.querySelectorAll('#color-size-tbody tr input[id^="bc-"]')].map(bc => {
      const k = bc.id.slice(3); const gr = id => document.getElementById(id)?.value || '';
      return { code: gr('bc-'+k), vps: gr('vps-'+k), mps: gr('mps-'+k), inv: gr('inv-'+k) };
    }))`, ctx);
    if (JSON.stringify(JSON.parse(skuAfter)) !== JSON.stringify(info.rows)) throw new Error("SKU 价格/编码/库存在上传后被改动");

    // 6. 保存前等待所有面板图片加载完成（防 getSquareImages/getProductImages 上报 0x0 误报「方图尺寸不符合规格」）
    for (let wi = 0; wi < 20; wi++) {
      ctx = await getCtx();
      const pending = await H.ev(ep, `(() => {
        const imgs = [...document.querySelectorAll('[id^="panel-main"] img, [id^="panel-list"] img, [id^="panel-bottom"] img, [id^="panel-detail"] img')];
        return imgs.filter(i => !i.complete || i.naturalWidth === 0).length;
      })()`, ctx);
      if (pending === 0) break;
      await ep.waitForTimeout(1000);
    }

    // 7. 保存（识别「更新商品成功」或 /product/jump/，绝不重复盲点）
    await closeAllDialogs(ep);
    let saved = false, lastInfo = "";
    for (let attempt = 0; attempt < 2 && !saved; attempt++) {
      if (attempt > 0) await ep.waitForTimeout(20000);
      ctx = await getCtx();
      await H.ev(ep, `(() => {
        const bs = [...document.querySelectorAll('button')].filter(b => /^保存$/.test((b.innerText||'').trim()));
        const b = bs[bs.length-1] || bs[0]; if (b) { b.scrollIntoView({block:'center'}); b.click(); } return !!b;
      })()`, ctx);
      const t0 = Date.now();
      while (Date.now() - t0 < 90000 && !saved) {
        await ep.waitForTimeout(1500);
        const u = await ep.url().catch(() => "");
        if (u.includes("/product/jump/")) { saved = true; break; }
        let dlgs = [];
        try { dlgs = await H.visibleDialogs(ep, await getCtx()); } catch (e) {}
        if (dlgs && dlgs.length) {
          lastInfo = dlgs.join(" | ");
          if (dlgs.find((t) => t.includes("更新商品成功") || t.includes("商品id为"))) {
            await closeAllDialogs(ep);
            saved = true;
            break;
          }
          if (dlgs.some((t) => /商品资料不全|处理失败/.test(t))) {
            await closeAllDialogs(ep);
            break;
          }
          if (dlgs.some((t) => /异常|失败|不符合|不能为空|必填/.test(t))) throw new Error("保存被拦截: " + lastInfo);
          await closeAllDialogs(ep);
        }
      }
      if (saved) break;
    }
    if (!saved) {
      const u = await ep.url().catch(() => "");
      if (!u.includes("/product/jump/")) throw new Error("保存超时未确认成功 lastDialog=" + lastInfo + " url=" + u);
    }
    const result = {
      ok: true, spu: g.spu, osn: info.osn, title: info.title,
      panelCounts: expected, detailBefore, skuCount: info.rows.length,
      colorAliases: mColors.map((c) => c.alias), at: new Date().toISOString(),
    };
    await fs.writeFile(path.join(WORK_DIR, `edit-result-${name}.json`), JSON.stringify(result, null, 1), "utf8");
    console.log("EDIT-GROUP-DONE", name, g.spu);
    return result;
  } catch (e) {
    const msg = String((e && e.stack) || e).slice(0, 1200);
    await ep.screenshot({ path: path.join(WORK_DIR, `fail-edit-${name}.png`) }).catch(() => {});
    const result = { ok: false, spu: g.spu, osn: g.osn, error: msg, at: new Date().toISOString() };
    await fs.writeFile(path.join(WORK_DIR, `edit-result-${name}.json`), JSON.stringify(result, null, 1), "utf8");
    console.log("EDIT-GROUP-FAIL", name, msg);
    return result;
  } finally {
    await ep.close().catch(() => {});
  }
}

const task = await getTask();
const p2 = task.page(PAGE_LABEL);
let failCount = 0;
for (const w of workers) {
  const name = w.name;
  console.log("======== EDIT START", name, "========");
  try {
    const r = await processGroup(task, p2, name);
    if (!r.ok) { failCount++; if (STOP_ON_ERROR) break; }
  } catch (e) {
    failCount++;
    console.log("EDIT-FATAL", name, String(e).slice(0, 500));
    if (STOP_ON_ERROR) throw e;
  }
}
console.log(`EDIT-RUNNER-FINISHED total=${workers.length} fail=${failCount}`);
