import { compareImages, identifyUploaded } from "./vip-image-compare.mjs";
// 唯品会商家后台（store.vip.com / pos-mp-admin.vip.com）ego-browser 辅助模块
//
// 用法（ego-browser nodejs 脚本顶层支持 await；import 必须用绝对 file:// URL，
// 相对路径会被解析到 ego lite 安装目录导致 ERR_MODULE_NOT_FOUND）：
//
//   const H = await import("file:///C:/Users/27668/.gemini/config/skills/vipshop-mp-listing/scripts/vip-helpers.mjs");
//   const task = await useTaskSpace("vip-listing");
//   const p = task.page("p2");
//   const ctx = await H.frameCtxId(p);            // 默认匹配 pos-mp-admin.vip.com/product
//   console.log(await H.ev(p, "location.href", ctx));

/** 在页面中按 URL 片段查找 iframe，创建隔离世界并返回 executionContextId */
export async function frameCtxId(p, urlPart = "pos-mp-admin.vip.com/product") {
  const tree = await p.cdp("Page.getFrameTree");
  let target = null;
  (function walk(ft) {
    if (!target && ft.frame.url.includes(urlPart)) target = ft.frame.id;
    (ft.childFrames || []).forEach(walk);
  })(tree.frameTree);
  if (!target) throw new Error("iframe not found for " + urlPart);
  const w = await p.cdp("Page.createIsolatedWorld", {
    frameId: target,
    worldName: "ego-vip-helper",
    grantUniveralAccess: true,
  });
  return w.executionContextId;
}

// ============================================================================
// 多店铺账号：store.vip.com 右上角是账号切换下拉（input[name="name"]）。
// 重要：所有标签共享同一登录会话，切换店铺会影响整个浏览器里的所有标签。
// ============================================================================

/** 读取当前店铺名（顶层页面右上角账号下拉的值）；切换期间先等它稳定 */
export async function getStore(p) {
  return await p.evaluate(() => document.querySelector('input[name="name"]')?.value || "");
}

/**
 * 切换店铺（幂等）。按表选店：上架表有店铺列按列；没有列则按表名/用户确认，
 * 并在开添加页前调用本函数。切完会跳 #/store/homePage，调用方需重新 goto 列表/添加页。
 * @returns {Promise<{ok:boolean, before:string, after:string, options?:string[]}>}
 */
export async function switchStore(p, target) {
  const before = await getStore(p);
  if (before === target) return { ok: true, before, after: before };
  await p.click('loc=css:input[name="name"]');
  await p.waitForTimeout(1200);
  const options = await p.evaluate(() =>
    [...document.querySelectorAll(".el-select-dropdown__item")]
      .filter((e) => e.offsetParent !== null)
      .map((e) => (e.innerText || "").trim()),
  );
  if (!options.includes(target)) {
    await p.keyboard.press("Escape").catch(() => {});
    return { ok: false, before, after: await getStore(p), options };
  }
  await p.click(`text="${target}"`);
  for (let i = 0; i < 20; i++) {
    await p.waitForTimeout(500);
    const cur = await getStore(p);
    if (cur === target) {
      await p.waitForTimeout(2500); // 等切换后的页面/会话刷新
      return { ok: true, before, after: target, options };
    }
  }
  return { ok: false, before, after: await getStore(p), options };
}

/** 在 iframe 上下文执行 JS 表达式并返回值（returnByValue） */
export async function ev(p, expression, ctxId) {
  const ctx = ctxId || (await frameCtxId(p));
  const r = await p.cdp("Runtime.evaluate", {
    contextId: ctx,
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (r.exceptionDetails) {
    throw new Error("eval exception: " + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
  }
  return r.result ? r.result.value : undefined;
}

/** 同 ev，但把返回的 JSON 字符串解析成对象 */
export async function evj(p, expression, ctxId) {
  const v = await ev(p, expression, ctxId);
  return typeof v === "string" ? JSON.parse(v) : v;
}

/** 以 full_page 快照定位 iframe，再取 iframe 子树快照（纯文本） */
export async function snapshotFrame(p, urlPart = "pos-mp-admin.vip.com/product") {
  const top = await p.snapshot({ scope: "full_page" });
  for (const line of top.split("\n")) {
    if (line.includes("iframe") && line.includes(urlPart)) {
      const m = line.match(/\[ref=(\d+)/);
      if (m) return await p.snapshot({ scope: "subtree", root: "@" + m[1] });
    }
  }
  return top;
}

/** 当前可见的 jQuery UI 弹窗文本列表 */
export async function visibleDialogs(p, ctxId) {
  return evj(
    p,
    `JSON.stringify([...document.querySelectorAll('.ui-dialog')].filter(d => d.getBoundingClientRect().width > 0).map(d => (d.innerText || '').replace(/\\s+/g, ' ').slice(0, 300)))`,
    ctxId,
  );
}

/** 点击最上层可见 .ui-dialog 的按钮（text 为空则点第一个按钮），返回描述字符串 */
export async function clickDialogButton(p, ctxId, text = "") {
  const t = JSON.stringify(text);
  return ev(
    p,
    `(() => {
      const dlgs = [...document.querySelectorAll('.ui-dialog')].filter(d => d.getBoundingClientRect().width > 0);
      if (!dlgs.length) return 'no dialog';
      const dlg = dlgs[dlgs.length - 1];
      const btns = [...dlg.querySelectorAll('.ui-dialog-buttonpane button')];
      const want = ${t};
      const b = want ? btns.find(x => (x.innerText || '').trim() === want) : btns[0];
      if (!b) return 'no button; buttons=' + btns.map(x => (x.innerText || '').trim()).join(',');
      b.click();
      return 'clicked: ' + (b.innerText || '').trim();
    })()`,
    ctxId,
  );
}

/** 轮询直到 JS 表达式为真，返回该值；超时返回 null */
export async function waitFor(p, ctxId, expr, timeoutMs = 30000, intervalMs = 800) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const v = await ev(p, expr, ctxId);
    if (v) return v;
    await p.waitForTimeout(intervalMs);
  }
  return null;
}

/** 轮询某区域内图片数量达到 expected（或出现弹窗/超时） */
export async function waitForImages(p, ctxId, selector, expected, timeoutMs = 40000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const n = await ev(p, `document.querySelectorAll(${JSON.stringify(selector)}).length`, ctxId);
    if (n >= expected) return n;
    await p.waitForTimeout(800);
  }
  return await ev(p, `document.querySelectorAll(${JSON.stringify(selector)}).length`, ctxId);
}

/** 读取表单当前状态（用于填写后核对、保存前验证） */
export async function getFormState(p, ctxId) {
  return evj(
    p,
    `(() => {
      const q = (sel) => { const e = document.querySelector(sel); return e ? e.value : null; };
      const byId = (id) => document.getElementById(id)?.value ?? null;
      const res = {};
      // 编辑页 /product/edit 没有品牌下拉（只显示文本），这里必须做空值保护
      // 编辑页 /product/edit 的 #brandId 可能不是 select（纯文本展示节点，无 options）→ 必须同时防 s.options 不存在
      res.brand = (() => { const s = document.querySelector('#brandId'); if (!s) return null; if (s.tagName === 'SELECT') return { value: s.value, label: s.options?.[s.selectedIndex]?.textContent?.trim() ?? null }; return { value: (s.value ?? (s.textContent || '').trim()), label: (s.textContent || '').trim() || null }; })();
      res.title = q('#title'); res.vendorOsn = q('#vendorOsn'); res.subTitle = q('#subTitle'); res.area = q('#areaOutput');
      res.checked = [...document.querySelectorAll('input[type=checkbox]:checked')].filter(c => c.name !== 'supportPriceProtection').map(c => c.name + '=' + c.value);
      res.checkboxAlias = {};
      for (const inp of document.querySelectorAll('input.my_checkbox-attr-alias-input')) { if (inp.value) res.checkboxAlias[inp.id] = inp.value; }
      res.selects = [...document.querySelectorAll('select[name="desc-select"]')].map(s => (s.options[s.selectedIndex]?.textContent || '').trim());
      res.descTexts = [...document.querySelectorAll('input[name="desc-text"]')].filter(i => i.offsetParent !== null).map(i => (i.placeholder || '') + '=' + i.value);
      res.colors = [...document.querySelectorAll('#color-selected-wrap .color-item')].map(e => e.getAttribute('data-cid') + ':' + (e.querySelector('em')?.innerText || '').trim());
      res.sizes = [...document.querySelectorAll('#size-selected-wrap .size-item')].map(e => e.getAttribute('data-sid') + ':' + (e.querySelector('em')?.innerText || '').trim());
      res.sku = {};
      for (const tr of document.querySelectorAll('#color-size-tbody tr')) {
        const cid = tr.querySelector('td[data-cid]')?.getAttribute('data-cid');
        const sid = tr.querySelector('td[data-sid]')?.getAttribute('data-sid');
        if (!cid || !sid) continue;
        const k = '[' + cid + ']-[' + sid + ']';
        res.sku[k] = {
          barcode: byId('bc-' + k), marketPrice: byId('mps-' + k), vipPrice: byId('vps-' + k),
          inv: byId('inv-' + k), outerUrl1: byId('ou1-' + k), outerUrl2: byId('ou2-' + k),
        };
      }
      res.images = {};
      for (const id of ['panel-main', 'panel-list', 'panel-detail']) {
        const pn = document.getElementById(id);
        res.images[id] = pn ? pn.querySelectorAll('img').length : -1;
      }
      for (const el of document.querySelectorAll('.panel-sku-main')) {
        res.images[el.id] = {};
        for (const sub of el.querySelectorAll('.image-sub-tab')) {
          if (sub.id) res.images[el.id][sub.id] = sub.querySelectorAll('img').length;
        }
      }
      return JSON.stringify(res);
    })()`,
    ctxId,
  );
}

/** 解析 JPEG buffer 的宽高（不依赖第三方库） */
export function jpegSize(buf) {
  let i = 2;
  while (i < buf.length) {
    if (buf[i] !== 0xff) { i++; continue; }
    const m = buf[i + 1];
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
    }
    i += 2 + buf.readUInt16BE(i + 2);
  }
  return null;
}

/**
 * 把任意比例图片转成 1:1 方图（封面放大 + 模糊铺满背景，前景按高居中），返回 dataURL。
 * 需在任意可控页面（如外网的 ext 页）执行：await makeSquareDataUrl(ext, dataUrl)
 * 输出 JPEG 体积较大时把 quality 降到 0.82/0.78，保证单张 ≤1024KB。
 */
export async function makeSquareDataUrl(p, dataUrl, W = 1920, H = 1920, quality = 0.88, blur = 36) {
  return await p.evaluate(
    async ({ dataUrl, W, H, quality, blur }) => {
      const img = new Image();
      await new Promise((ok, err) => { img.onload = ok; img.onerror = err; img.src = dataUrl; });
      const cv = document.createElement("canvas");
      cv.width = W; cv.height = H;
      const c = cv.getContext("2d");
      const s = Math.max(W / img.width, H / img.height);
      const dw = img.width * s, dh = img.height * s;
      c.filter = "blur(" + blur + "px)";
      c.drawImage(img, (W - dw) / 2, (H - dh) / 2, dw, dh);
      c.filter = "none";
      const fw = Math.round(img.width * (H / img.height));
      c.drawImage(img, Math.round((W - fw) / 2), 0, fw, H);
      return cv.toDataURL("image/jpeg", quality);
    },
    { dataUrl, W, H, quality, blur },
  );
}

/** 用 Node fetch 下载图片到本地（带 Referer 便于抓 alicdn/tmall 图） */
export async function downloadImage(url, destPath, referer = "https://detail.tmall.com/") {
  const fs = await import("node:fs/promises");
  const r = await fetch(url, {
    headers: {
      Referer: referer,
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36",
    },
  });
  if (!r.ok) throw new Error("download failed " + r.status + " " + url.slice(0, 120));
  const ct = r.headers.get("content-type") || "";
  const buf = Buffer.from(await r.arrayBuffer());
  await fs.writeFile(destPath, buf);
  return { bytes: buf.length, contentType: ct };
}

/** 关闭最上层错误弹窗（循环点确定，最多 n 次） */
export async function dismissDialogs(p, ctxId, max = 3) {
  let n = 0;
  for (let i = 0; i < max; i++) {
    const d = await visibleDialogs(p, ctxId);
    if (!d.length) break;
    await clickDialogButton(p, ctxId, "确定");
    n++;
    await p.waitForTimeout(600);
  }
  return n;
}

// ============================================================================
// 以下为 2026-12 新增：添加页进入/选类目、SKU 字段、逐张上传+破图重传、保存、淘宝采图
// ============================================================================

/** 轮询 frame tree 直到出现 urlPart 子 frame */
async function waitFrameUrl(p, urlPart, timeoutMs = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const tree = await p.cdp("Page.getFrameTree");
    let found = false;
    (function walk(ft) {
      if (ft.frame.url.includes(urlPart)) found = true;
      (ft.childFrames || []).forEach(walk);
    })(tree.frameTree);
    if (found) return true;
    await p.waitForTimeout(500);
  }
  return false;
}

/**
 * 进入商品添加页（选类目页）。
 * 坑：保存成功后顶部 URL 的 hash 仍是 #/pos-mp/product/add，但 iframe 停在 /product/jump/save；
 * 同 hash 直接 goto 不会重载 iframe → 必须先到商品列表页再回添加页。
 * @returns {Promise<number>} 选类目 iframe (/product/add) 的 executionContextId
 */
export async function openAddPage(p, timeoutMs = 25000) {
  // 2026-12-22 复盘：并发/页面慢时偶发「add page iframe not ready」，失败自动重开一次
  for (let attempt = 0; attempt < 2; attempt++) {
    await p.goto("https://store.vip.com/index#/pos-mp/product/toQueryProductList");
    await p.waitForTimeout(2200);
    await p.goto("https://store.vip.com/index#/pos-mp/product/add");
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      try {
        const ctx = await frameCtxId(p, "pos-mp-admin.vip.com/product/add");
        const n = await ev(p, "document.querySelectorAll('ul li').length", ctx);
        if (n > 0) return ctx;
      } catch (e) {}
      await p.waitForTimeout(600);
    }
  }
  throw new Error("add page iframe not ready");
}

/**
 * 新建一个并行上架 worker：新标签页 + 打开添加页（多商品并行时每个 worker 一个 page，互不干扰）。
 * 实测（2026-12-17）：2 个 tab 并发 pickCategory/fill 正常；同一 space 最多 5 页（含列表页 p2），建议并发 2~3。
 * 注意：一个商品只归一个 tab（同一 SPU 不要两个 tab 同时编辑/保存）；同 tab 保存后接下一单要先 openAddPage(page) 重进。
 * @returns {Promise<{page:any, ctx:number}>}
 */
export async function newAddWorker(task) {
  const page = await task.newPage();
  const ctx = await openAddPage(page);
  return { page, ctx };
}

/**
 * 逐级选择类目并进入商品编辑页（/product/addProduct）。
 * 用法：const ctx = await pickCategory(p, "母婴用品", "喂养洗护", "儿童水杯");
 * @returns {Promise<number>} 商品编辑 iframe 的 executionContextId
 */
export async function pickCategory(p, l1, l2, l3, timeoutMs = 25000) {
  const q = (s) => 'text="' + s + '"';
  for (const name of [l1, l2, l3]) {
    await p.click(q(name));
    await p.waitForTimeout(900);
  }
  let ctx = await frameCtxId(p, "pos-mp-admin.vip.com/product/add");
  const chosen = await ev(p, "(document.body.innerText.match(/选择的分类[^\\n]*/)||[''])[0]", ctx);
  const want = [l1, l2, l3].join(" > ");
  if (!chosen.includes(want)) throw new Error("类目未选中：" + chosen + " （期望 " + want + "）");
  await p.click('loc=role:button[name="下一步，填写资料"]');
  const ok = await waitFrameUrl(p, "pos-mp-admin.vip.com/product/addProduct", timeoutMs);
  if (!ok) throw new Error("未进入 addProduct 页");
  await p.waitForTimeout(1500);
  return await frameCtxId(p);
}

/** 按 id 给 SKU 输入框赋值（避开方括号 CSS 转义问题）：k 形如 "[1654_0]-[9246_0]"，field 为 bc/mps/vps/inv/ou1/ou2 */
export async function setSkuField(p, ctxId, k, field, value) {
  const id = field + "-" + k;
  return ev(
    p,
    `(() => { const e = document.getElementById(${JSON.stringify(id)}); if (!e) return false; e.value = ${JSON.stringify(String(value))}; e.dispatchEvent(new Event('input', {bubbles:true})); e.dispatchEvent(new Event('change', {bubbles:true})); return e.value; })()`,
    ctxId,
  );
}

/** 读取某个图片面板的状态：图片数量、每张 naturalWidth、破图 index 列表（naturalWidth===0 即上传失败/破图） */
export async function panelImageState(p, ctxId, panelId) {
  return evj(
    p,
    `(() => { const el = document.getElementById(${JSON.stringify(panelId)}); const imgs = el ? [...el.querySelectorAll('img')] : []; return JSON.stringify({ exists: !!el, n: imgs.length, nw: imgs.map(i => i.naturalWidth), broken: imgs.map((i, idx) => (i.naturalWidth === 0 ? idx : -1)).filter(i => i >= 0) }); })()`,
    ctxId,
  );
}

/** 删除某面板内所有破图（naturalWidth===0）：点该缩略图项的 .remove-pic（removePic(this)，无确认框）。返回删除数量 */
export async function removeBrokenImages(p, ctxId, panelId) {
  const n = await ev(
    p,
    `(() => {
      const el = document.getElementById(${JSON.stringify(panelId)});
      if (!el) return 0;
      let n = 0;
      for (const it of [...el.querySelectorAll('.col-sm-6')]) {
        const img = it.querySelector('img');
        if (img && img.naturalWidth === 0) { const r = it.querySelector('.remove-pic'); if (r) { r.click(); n++; } }
      }
      return n;
    })()`,
    ctxId,
  );
  await p.waitForTimeout(800);
  return n;
}

/** 删除某面板内全部图片 */
export async function removeAllImages(p, ctxId, panelId) {
  const n = await ev(
    p,
    `(() => { const el = document.getElementById(${JSON.stringify(panelId)}); if (!el) return 0; const rs = [...el.querySelectorAll('.remove-pic')]; rs.forEach(r => r.click()); return rs.length; })()`,
    ctxId,
  );
  await p.waitForTimeout(1200);
  return n;
}

/** 删除某面板内最后一张图（用于重传破图前清理） */
export async function removeLastImage(p, ctxId, panelId) {
  const n = await ev(
    p,
    `(() => { const el = document.getElementById(${JSON.stringify(panelId)}); if (!el) return 0; const items = [...el.querySelectorAll('.col-sm-6')]; const last = items[items.length - 1]; const r = last ? last.querySelector('.remove-pic') : null; if (r) { r.click(); return 1; } return 0; })()`,
    ctxId,
  );
  await p.waitForTimeout(700);
  return n;
}

/** 删除某面板指定索引(0起)的单张图：只删这一张，不动其它已成功的图。2026-12-22 用户要求：批量上传失败只删失败项重传，绝不整批删除。 */
export async function removeImageAt(p, ctxId, panelId, index) {
  const n = await ev(
    p,
    `(() => { const el = document.getElementById(${JSON.stringify(panelId)}); if (!el) return 0; const items = [...el.querySelectorAll('.col-sm-6')]; const it = items[${Number(index)}]; const r = it && it.querySelector('.remove-pic'); if (r) { r.click(); return 1; } return 0; })()`,
    ctxId,
  );
  await p.waitForTimeout(400);
  return n;
}

/**
 * 把某面板末尾那张图拖到指定位置（0 起）。唯品会图片面板支持拖拽排序（2026-12-22 实测）。
 * 补传的图会追加到末尾，需拖回原位以保持顺序。kind+cid 决定面板 DOM id。
 * @param {number} toIndex 目标位置（0 起）；若 >= 当前末索引则不动
 */
export async function reorderImageTo(p, kind, cid, toIndex, opts = {}) {
  const pid = `panel-${kind}${cid ? "-" + cid : ""}`;
  toIndex = Math.max(0, Number(toIndex) | 0);
  const st = await panelImageState(p, await frameCtxId(p), pid);
  const last = opts.fromIndex ?? st.n - 1;
  if (last <= 0 || toIndex >= last) return { ok: true, moved: false, n: st.n };
  const src = `loc=css:#${pid} .col-sm-6 >> nth=${last}`;
  const dst = `loc=css:#${pid} .col-sm-6 >> nth=${toIndex}`;
  try {
    await p.dragAndDrop(src, dst, { timeout: opts.timeout || 8000 });
    await p.waitForTimeout(400);
    return { ok: true, moved: true, from: last, to: toIndex };
  } catch (e) {
    return { ok: false, moved: false, error: String(e).slice(0, 120) };
  }
}

/**
 * 切换到某个图片面板（确保可见后 setInputFiles 才有效）。
 * kind: "main" | "list" | "detail"；cid: 色图 "<colorId>_<index>"（如 "1654_0"），款图传 null/""
 */
export async function showImagePanel(p, kind, cid) {
  const ctx = await frameCtxId(p);
  const suffix = cid ? '-'+cid : '';
  const visible = id => `document.getElementById(${JSON.stringify(id)})?.getClientRects().length > 0`;
  async function activate(id) {
    const condition = visible(id);
    if (await ev(p,condition,ctx)) return;
    const selector = `a[href="#${id}"]`;
    try {
      await p.click("loc=css:"+selector);
    } catch {
      await ev(p,`document.querySelector(${JSON.stringify(selector)})?.click()`,ctx);
    }
    if (!await waitFor(p,ctx,condition,6000,150)) throw new Error("图片面板未展开："+id);
  }
  await activate(cid ? 'panel-sku-'+cid : 'panel-spu-main');
  await activate('panel-'+kind+suffix);
}

/**
 * 同款不同色提速：在颜色 tab 点「使用款图图片」，把款图整套（展示/列表/详情）套用到该色面板。
 * 用户 2026-12-21 指点：套用后只需改该色首图，详情图不用重传。
 * @returns {Promise<{ok:boolean, mainN:number, detailN:number, error?:string}>}
 */
export async function useSpuImages(p, ctxId, cid, opts = {}) {
  if (!cid) return { ok: false, error: "only-for-color" };
  const expectDetail = opts.expectDetail !== false;
  await showImagePanel(p, "main", cid);
  const r = await ev(
    p,
    `(() => { const els=[...document.querySelectorAll('a,button,span,div')].filter(e => (e.innerText||'').trim() === '使用款图图片' && e.offsetParent !== null); if(!els.length) return 'no-btn'; els[els.length-1].click(); return 'clicked'; })()`,
    ctxId,
  );
  if (r !== "clicked") return { ok: false, error: r, mainN: 0, detailN: 0 };
  const deadline = Date.now()+12000;
  let previous, mainN=0, detailN=0;
  while (Date.now()<deadline) {
    const main=await panelImages(p,ctxId,`panel-main-${cid}`);
    const details=expectDetail ? await panelImages(p,ctxId,`panel-detail-${cid}`) : [];
    mainN=main.length;
    detailN=details.length;
    const countOk=opts.expectedDetail === undefined ? detailN>0 : detailN===opts.expectedDetail;
    if (mainN && main.every(i=>i.width) && (!expectDetail || (countOk && details.every(i=>i.width)))) {
      const signature=JSON.stringify([main,details]);
      if (signature===previous) return {ok:true,mainN,detailN};
      previous=signature;
    } else {
      previous=undefined;
    }
    await p.waitForTimeout(200);
  }
  return {ok:false,error:"copy-not-stable",mainN,detailN};
}

export async function panelImages(p, ctxId, id) {
  return ev(p, `[...document.querySelectorAll('#'+CSS.escape(${JSON.stringify(id)})+' img')]
    .map(i=>({src:i.currentSrc||i.src,width:i.naturalWidth}))`, ctxId);
}

/**
 * 上传图片并校验破图自动重传（唯品会图片接口偶发失败 → 图 URL 404 / 破图；保存时报「方图尺寸不符合规格」）。
 * - 空展示图/详情图面板优先批传。回读内容后只补缺图或修正顺序。
 * - list 面板仍逐张（要弹裁剪抽屉）；opts.batch:false 可强制逐张。
 * - 破图：removeLastImage 后重试，最多 opts.attempts 次（默认 5）
 * - kind === "list" 自动处理 Element UI 裁剪抽屉：.el-drawer__container.el-drawer__open → button.el-button--primary
 * 调用前确保已 showImagePanel(kind, cid)；空面板上传前也可先 removeAllImages。
 * @returns {Promise<{panel:string, ok:boolean, n:number, expected:number, broken:number[], retries:number, fails:number, batch:boolean}>}
 */
export async function uploadPanelImages(p, ctxId, kind, cid, files, opts = {}) {
  const attempts = opts.attempts ?? 5;
  const pollMs = opts.pollMs ?? 150;   // 条件轮询，达到数量且 naturalWidth 正常立即继续
  const pid = `panel-${kind}${cid ? "-" + cid : ""}`;
  const iid =
    ({ main: "uploadMainImage", list: "uploadListImage", detail: "uploadDetailImage", transparent: "uploadTransparentImage" }[kind] || "uploadMainImage") +
    (cid ? "__" + cid : "");
  const initial = await panelImageState(p, ctxId, pid);
  if (!initial.exists) throw new Error("找不到图片面板：" + pid);
  // fillExisting：面板已有 initial.n 张，files 是完整清单；只补缺失项，不删已有图（2026-12-22 用户要求）
  const fillExisting = opts.fillExisting === true;
  const expected = fillExisting ? files.length : initial.n + files.length;
  let fails = 0;
  let retries = 0;

  // 等待图片真正加载完成：数量达标且所有图 naturalWidth>0（2026-12-22 改：解决 300ms 太短误判破图）
  // 返回稳定后的 panelImageState
  async function waitStable(targetN, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    let cur = null;
    let stableZero = 0;
    while (Date.now() < deadline) {
      const error = (await visibleDialogs(p, ctxId)).find(text => /预览图无法加载|图片上传失败/.test(text));
      if (error) {
        console.log("UPLOAD-IMAGE-ERROR", pid, error);
        await clickDialogButton(p, ctxId, "确定");
      }
      cur = await panelImageState(p, ctxId, pid);
      if (cur.n >= targetN && !cur.broken.length) {
        // 连续两次稳定才认为加载完成（防中途 naturalWidth 抖动）
        stableZero++;
        if (stableZero >= 2) return cur;
      } else {
        stableZero = 0;
      }
      await p.waitForTimeout(pollMs);
    }
    return cur || await panelImageState(p, ctxId, pid);
  }

  const isGallery = kind === "main" || kind === "detail";
  const batch = isGallery && !initial.n && files.length > 1 && opts.batch !== false &&
    await ev(p, `document.getElementById(${JSON.stringify(iid)})?.multiple === true`, ctxId);
  if (batch || (isGallery && fillExisting)) {
    if (batch) {
      try {
        await p.setInputFiles("loc=css:input#" + iid, files);
      } catch (error) {
        console.log("批传返回异常，先检查面板", pid, String(error));
      }
      await waitStable(files.length, opts.batchTimeoutMs ?? 45000);
    }
    const read = () => panelImages(p, ctxId, pid);
    const check = (images, matrix = false) =>
      compareImages([{id: pid, kind, files, images}], matrix, opts.cacheDir, {memo:true})[0];
    let images = await read();
    const unchanged = async () => {
      if (JSON.stringify(images) !== JSON.stringify(await read())) {
        throw new Error(pid + " 图片仍在变化，保留面板供复查");
      }
    };
    const uploaded = check(images, true);
    if (!uploaded.ok) {
      const order = identifyUploaded(uploaded.items);
      await unchanged();
      for (let i = order.length - 1; i >= 0; i--) {
        if (order[i] !== -1) continue;
        if (!await removeImageAt(p, ctxId, pid, i)) throw new Error(pid + " 无法移除破图");
        order.splice(i, 1);
      }
      for (let i = 0; i < files.length; i++) {
        if (order.includes(i)) continue;
        const before = await read();
        // 单次补传后重新读回内容，避免网络迟到时重复追加。
        await p.setInputFiles("loc=css:input#" + iid, [files[i]]);
        await waitStable(before.length + 1, 15000);
        const after = await read();
        if (after.length !== before.length + 1 ||
            JSON.stringify(after.slice(0, -1)) !== JSON.stringify(before) ||
            !compareImages([{id: pid, kind, files: [files[i]], images: after.slice(-1)}], false, opts.cacheDir)[0].ok) {
          throw new Error(`${pid} 第 ${i + 1} 张补传结果不明确，保留面板`);
        }
        retries++;
        order.push(i);
      }
      images = await read();
      for (let i = 0; i < order.length; i++) {
        const from = order.indexOf(i);
        if (from === i) continue;
        await unchanged();
        const moved = await reorderImageTo(p, kind, cid, i, {fromIndex: from});
        if (!moved.ok) throw new Error(pid + " 调整顺序失败：" + moved.error);
        const expectedImages = [...images];
        expectedImages.splice(i, 0, ...expectedImages.splice(from, 1));
        images = await read();
        if (JSON.stringify(images) !== JSON.stringify(expectedImages)) {
          throw new Error(pid + " 拖动结果与计划不一致，保留面板");
        }
        order.splice(i, 0, ...order.splice(from, 1));
      }
    }
    const final = check(await read());
    if (!final.ok) throw new Error(pid + " 图片核对未通过：" + JSON.stringify(final.issues));
    return {panel: pid, ok: true, n: files.length, expected: files.length, broken: [], retries, fails: 0, batch};
  }

  if (fillExisting) {
    // 对照完整清单，只修有问题的位置；正常图一律保留
    for (let k = 0; k < files.length; k++) {
      let st = await panelImageState(p, ctxId, pid);
      if (st.n > k && st.nw[k] > 0) continue; // 该位置正常，保留
      if (st.n > k && st.nw[k] === 0) { await removeImageAt(p, ctxId, pid, k); st = await panelImageState(p, ctxId, pid); }
      const before = st.n;
      let ok = false;
      for (let a = 0; a < attempts && !ok; a++) {
        await p.setInputFiles("loc=css:input#" + iid, [files[k]]);
        const after = await waitStable(before + 1, 8000);
        const lastN = after.nw[after.nw.length - 1];
        if (after.n === before + 1 && lastN > 0) ok = true;
        else if (after.n === before + 1 && lastN === 0) { retries++; await removeLastImage(p, ctxId, pid); }
        else retries++;
      }
      if (!ok) { fails++; console.log("[uploadPanelImages] fillExisting 失败:", pid, files[k]); continue; }
      const now = await panelImageState(p, ctxId, pid);
      if (now.n - 1 > k) await reorderImageTo(p, kind, cid, k);
    }
    const fin = await panelImageState(p, ctxId, pid);
    return { panel: pid, ok: fin.n === expected && !fin.broken.length && fails === 0, n: fin.n, expected, broken: fin.broken, retries, fails, batch: false, fillExisting: true };
  }

  // ---- 逐张上传（list 或单张 / batch:false） ----
  for (const f of files) {
    let ok = false;
    for (let a = 0; a < attempts && !ok; a++) {
      const before = (await panelImageState(p, ctxId, pid)).n;
      await p.setInputFiles("loc=css:input#" + iid, [f]);
      if (kind === "list") {
        const drawer = await waitFor(
          p,
          ctxId,
          "document.querySelectorAll('.el-drawer__container.el-drawer__open').length",
          15000,
          500,
        );
        if (drawer) {
          await p.click("loc=css:.el-drawer__container.el-drawer__open button.el-button--primary").catch(() => {});
        }
      }
      const after = await waitStable(before + 1, 8000);
      const last = after.nw[after.nw.length - 1];
      if (after.n > before + 1) throw new Error("图片面板数量异常：" + pid);
      if (after.n === before + 1 && last > 0) ok = true;
      else if (after.n === before + 1 && last === 0) {
        retries++;
        await removeLastImage(p, ctxId, pid);
      } else {
        retries++;
      }
    }
    if (!ok) {
      fails++;
      console.log("[uploadPanelImages] 上传失败:", pid, f);
    }
  }
  const fin = await panelImageState(p, ctxId, pid);
  return { panel: pid, ok: fin.exists && fails === 0 && fin.n === expected && fin.broken.length === 0, n: fin.n, expected, broken: fin.broken, retries, fails, batch: false };
}

/** 复查破图，并按提供的预期张数核对必查面板 */
export async function verifyPanels(p, ctxId, panelIds, expectedCounts = {}) {
  const out = {};
  let allOk = true;
  for (const id of panelIds) {
    const st = await panelImageState(p, ctxId, id);
    out[id] = { n: st.n, broken: st.broken };
    if (st.broken.length) allOk = false;
    if (Object.hasOwn(expectedCounts, id)) {
      out[id].expected = expectedCounts[id];
      if (!st.exists || st.n !== expectedCounts[id]) allOk = false;
    }
  }
  return { allOk, panels: out };
}

/** 以审核过的文件清单和页面上真实的商家 SKU 生成款图、色图上传顺序 */
export async function listingImagePanels(w0, sku) {
  const path = await import("node:path");
  const w = { ...w0 };
  // 别名色模式兼容：没写 colors 时从 skus 派生（[alias, code]）；没写 colorSkuFiles 时默认 sku-01..0N
  if ((!Array.isArray(w.colors) || !w.colors.length) && Array.isArray(w.skus) && w.skus.length) {
    w.colors = w.skus.map((s) => [s.alias, s.code]);
  }
  if (Array.isArray(w.colors) && w.colors.length && (!Array.isArray(w.colorSkuFiles) || !w.colorSkuFiles.length)) {
    w.colorSkuFiles = w.colors.map((_, i) => "sku-" + String(i + 1).padStart(2, "0") + ".jpg");
  }
  if (!Array.isArray(w.colors) || !w.colors.length ||
      !Array.isArray(w.colorSkuFiles) || w.colorSkuFiles.length !== w.colors.length) {
    throw new Error("colorSkuFiles 必须与 colors 按顺序一一对应（别名模式须给 skus 或 colors）");
  }
  const hasLists = w.displayFiles !== undefined || w.detailFiles !== undefined;
  if (hasLists && (!Array.isArray(w.displayFiles) || !Array.isArray(w.detailFiles))) {
    throw new Error("displayFiles 与 detailFiles 必须一起提供，缺图时用空数组");
  }
  if (!hasLists && (!["main", "square"].includes(w.mainDir) ||
      !Number.isInteger(w.details ?? 0) || (w.details ?? 0) < 0 || (w.details ?? 0) > 50)) {
    throw new Error("旧配置的 mainDir 或 details 无效");
  }
  const toRelative = (folder, file) => {
    if (typeof file !== "string" || !file.trim() || /:/.test(file)) {
      throw new Error("无效的图片路径：" + file);
    }
    const parts = file.split(/[\\/]/);
    if (parts.some(part => !part || part === "." || part === "..")) {
      throw new Error("图片路径须位于配置对应的目录内：" + file);
    }
    return path.join(folder, ...parts);
  };
  const folder = hasLists ? "prepared" : "";
  const skuFiles = w.colorSkuFiles.map(file => {
    if (typeof file !== "string" || /[\\/]/.test(file) || !file.trim()) {
      throw new Error("colorSkuFiles 应填写 sku 目录下的文件名：" + file);
    }
    return path.join(folder, "sku", toRelative("", file));
  });
  const display = hasLists
    ? w.displayFiles.map(file => toRelative(folder, file))
    : Array.from({ length: 5 }, (_, i) => path.join(w.mainDir, `main-0${i + 1}.jpg`));
  const detail = hasLists
    ? w.detailFiles.map(file => toRelative(folder, file))
    : Array.from({ length: w.details ?? 0 }, (_, i) => path.join("detail", `detail-${String(i + 1).padStart(2, "0")}.jpg`));
  const unique = files => {
    const seen = new Set();
    return files.filter(file => {
      const key = process.platform === "win32" ? file.toLowerCase() : file;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  };
  const rows = Object.entries(sku);
  const cids = w.colors.map(([, code]) => {
    const matches = rows.filter(([, row]) => row.barcode === code);
    const cid = matches.length === 1 ? matches[0][0].match(/^\[([^\]]+)\]-\[/)?.[1] : null;
    if (!cid) throw new Error("无法从页面唯一定位商家 SKU：" + code);
    return cid;
  });
  if (rows.length !== cids.length || new Set(cids).size !== cids.length) {
    throw new Error("页面 SKU 与配置的色图未能一一对应");
  }
  const details = unique(detail);
  if (details.length > 50) throw new Error("详情图超过每个面板 50 张上限");
  return ["", ...cids].flatMap((cid, i) => {
    const first = skuFiles[Math.max(i - 1, 0)];
    const mains = unique([first, ...display]);
    if (mains.length > 12) throw new Error("展示图超过每个面板 12 张上限：" + (cid || "款图"));
    // detailOnColorPanels:false → 详情图只上款图面板（色图面板 detail 留空），可大幅减少上传量（详情图选填）
    const det = (cid && w.detailOnColorPanels === false) ? [] : details;
    return Object.entries({ main: mains, list: [first], detail: det }).map(([kind, files]) => ({
      id: `panel-${kind}${cid ? "-" + cid : ""}`, kind, cid, files,
    }));
  });
}

/**
 * 点「保存」并等待结果弹窗（新增商品成功 / 异常信息）。
 * @returns {Promise<{ok:boolean, id?:string, text?:string, error?:string}>}
 */
export async function saveProduct(p, ctxId, timeoutMs = 45000) {
  // 2026-12-22：保存按钮可能在 viewport 外（y>视口高度）导致 click 超时；在 iframe 内把它滚入视口
  try {
    const c = (await frameCtxId(p, "pos-mp-admin.vip.com/product")) || ctxId;
    await ev(p, `(() => { const bs=[...document.querySelectorAll('button')].filter(b=>/^保存$/.test((b.innerText||'').trim())); const b=bs[bs.length-1]||bs[0]; if(b) b.scrollIntoView({block:'center'}); return !!b; })()`, c);
  } catch (e) {}
  await p.click('loc=role:button[name="保存"]');
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    let c = ctxId;
    let d = [];
    try {
      c = await frameCtxId(p);
      d = await visibleDialogs(p, c);
    } catch (e) {}
    if (d.length) {
      const succ = d.find((t) => t.includes("新增商品成功") || t.includes("更新商品成功"));
      if (succ) {
        const m = succ.match(/商品id为\s*(\d+)/);
        await clickDialogButton(p, c, "确定");
        return { ok: true, id: m ? m[1] : null, text: succ };
      }
      // 2026-12-28：补上「重复/已存在」类弹窗（尤其商家编码重复），避免明确被拒却干等60s后返回误导性的 timeout
      const bad = d.find((t) => /异常|失败|不符合|不能为空|必填|请填写|重复|已存在|已被使用|已被占用/.test(t));
      if (bad) {
        const isDup = /重复|已存在|已被使用|已被占用/.test(bad) && /编码|barcode|SKU|条码/i.test(bad);
        return { ok: false, code: isDup ? "BARCODE_DUP" : undefined, error: bad };
      }
    }
    await p.waitForTimeout(350);
  }
  return { ok: false, error: "timeout" };
}

/**
 * 采集淘宝/天猫商品页主图/SKU图/详情图（先滚到底触发 lazyload 再回顶）。
 * @returns {Promise<{title:string, thumb:string[], sku:string[], det:{url:string,w:number,h:number}[]}>}
 */
export async function collectTaobaoMedia(ep) {
  let lastH = 0, idle = 0, noDetailDom = false, abnormal = false;
  for (let i = 0; i < 16; i++) {
    const state = await ep.evaluate(() => {
      window.scrollBy(0, 1400);
      const txt = document.body.innerText || "";
      const abn = txt.includes("访问异常提示") || txt.includes("系统检测到当前访问存在异常") || txt.includes("网络信号走丢啦") || txt.includes("哎呀，网络");
      const hasDet = !!document.querySelector('img.descV8-singleImage-image, img.richImg, #description, .desc-root, [class*="descV8"], [class*="detail-desc"]');
      return { h: document.body.scrollHeight || 0, hasDet, abn };
    });
    // 2026-12-22：淘宝风控「访问异常提示」→ 详情区不渲染，立即停手，不要继续滚动/批量开页
    if (state.abn) { abnormal = true; break; }
    const h = state.h;
    if (h === lastH) {
      idle++;
      // 桌面端有时在「加入购物车」后直接结束、未渲染图文详情区：快速降级，避免无意义长滚动
      if (!state.hasDet && idle >= 2 && i >= 3) { noDetailDom = true; break; }
      if (idle >= 3 && i >= 6) break;
    } else {
      idle = 0;
      lastH = h;
    }
    await ep.waitForTimeout(250);
  }
  await ep.evaluate(() => window.scrollTo(0, 0));
  await ep.waitForTimeout(400);
  const json = await ep.evaluate(() => {
    const uniq = (a) => Array.from(new Set(a));
    const thumb = uniq([...document.querySelectorAll('img[class*="thumbnailPic"]')].map((i) => i.currentSrc || i.src).filter(Boolean));
    const sku = uniq([...document.querySelectorAll('img[class*="valueItemImg"]')].map((i) => i.currentSrc || i.src).filter(Boolean));
    const detEls = [...document.querySelectorAll("img.descV8-singleImage-image, img.richImg")].filter((i) => !(i.src || "").includes("s.gif"));
    const seen = new Set();
    const det = [];
    for (const i of detEls) {
      const u = i.currentSrc || i.src || "";
      if (!u || seen.has(u)) continue;
      seen.add(u);
      det.push({ url: u, w: i.naturalWidth, h: i.naturalHeight });
    }
    return JSON.stringify({ title: document.title, thumb, sku, det });
  });
  const out = JSON.parse(json);
  if (abnormal) out.abnormal = true;
  if (noDetailDom && (!out.det || !out.det.length)) out.noDetailDom = true;
  return out;
}

/** 淘宝/天猫图片 URL 变体：orig=原图（去 _q50.jpg / _.webp），q50=压缩版（只去 _.webp） */
export function aliCdnVariants(u) {
  const jpg = String(u).replace(/_\.webp$/, "");
  const orig = jpg.replace(/_q50\.jpg$/, "");
  return { orig, q50: jpg };
}

/** 详情图去切片：去掉 ~crop,x,y,w,h~ 得到未裁原图（下载失败则退回切片 URL） */
export function uncropAliUrl(u) {
  return String(u).replace(/~crop,[^~]*~/, "");
}

/** 过滤详情图里的平台装饰图（6000000002284 / 6000000000914 的 tps png）、高度 <200 的切片细条、以及超宽横幅条 */
export function filterDetailImages(det, minH = 200) {
  return det.filter((d) => {
    const u = d.url || "";
    if (/6000000002284-2-tps-|6000000000914-2-tps-/.test(u)) return false;
    if (d.h && d.h < minH) return false;
    if (d.w && d.h && d.h < d.w * 0.16) return false;   // 超宽横幅条（平台补贴条/活动条）多为装饰，自动剔除
    return true;
  });
}

// ============================================================================
// 透明底图（从商品图生成）流程封装（2026-12-17 新增）
//   用法（单 tab）：
//     await H.startTransparentGen(p, ctx, cid)   // cid: 色图 "<colorId>_<index>"，款图 null/""；自动选商品展示图第 1 张并点「开始生成」
//     const r = await H.waitTransparentResult(p, ctx)   // 等 10~40s，出现 3 个候选 + 「使用此图」
//     await H.zoomCandidateShot(p, ctx, "cand.png")     // CDP clip 放大截候选区 → 用 read_image 看大图选 idx
//     await H.useTransparentCandidate(p, ctx, idx, cid) // 点第 idx 个「使用此图」→ 等 panel-bottom* 出 1 张图
//   多 tab：对每个 tab 的 page/ctx 各跑一遍 start，再各自 wait（Promise.all），互不干扰。
// ============================================================================

/** 打开「生成透明图」抽屉、切「商品展示图」tab、选第 1 张原图并点「开始生成」。返回 { ok, items } */
export async function startTransparentGen(p, ctxId, cid) {
  await showImagePanel(p, "bottom", cid);
  const pid = "panel-bottom" + (cid ? "-" + cid : "");
  const r = await ev(
    p,
    `(() => { const el = document.getElementById(${JSON.stringify(pid)}); const b = el && el.querySelector('.cut-out-btn button'); if (!b) return 'no-cut-out-btn'; b.click(); return 'clicked'; })()`,
    ctxId,
  );
  if (r !== "clicked") return { ok: false, error: r };
  const drawer = "document.querySelector('.cut-out-select-drawer')";
  const tabReady = `(() => {const d=${drawer};const t=d?.querySelector('#tab-main');return !!t?.getClientRects().length})()`;
  if (!await waitFor(p,ctxId,tabReady,10000,200)) return {ok:false,error:"drawer-not-visible"};
  await ev(p, `${drawer}.querySelector('#tab-main').click()`, ctxId);
  const firstReady = `(() => {const i=${drawer}?.querySelector('.imgs-content .choose-item img');return i?.naturalWidth>0 && i.getClientRects().length>0})()`;
  if (!await waitFor(p,ctxId,firstReady,10000,200)) return {ok:false,error:"no-source-image"};
  const items = await ev(p, `[...${drawer}.querySelectorAll('.imgs-content .choose-item img')].map(i=>i.src.slice(-60))`,ctxId);
  await p.click("loc=css:.cut-out-select-drawer .imgs-content .choose-item >> nth=0");
  const findButton = `[...${drawer}.querySelectorAll('button')].find(b=>b.innerText.trim()==='开始生成' && !b.disabled && b.getClientRects().length)`;
  if (!await waitFor(p,ctxId,`!!(${findButton})`,8000,200)) return {ok:false,error:"no-generate-btn"};
  const g = await ev(p,`(() => {const b=${findButton};if(!b)return 'not-ready';b.click();return 'clicked'})()`,ctxId);
  return { ok: g === "clicked", items };
}

/** 等透明图生成结果：出现「使用此图」按钮且不在「生成中」→ { ok:true, useBtns, text }；失败/超时 → { ok:false, ... } */
export async function waitTransparentResult(p, ctxId, timeoutMs = 180000) {
  const t0 = Date.now();
  let st = { useBtns: 0, text: "" };
  while (Date.now() - t0 < timeoutMs) {
    st = await evj(
      p,
      `(() => { const d = document.querySelector('.cut-out-select-drawer'); if (!d || !d.getClientRects().length) return JSON.stringify({ useBtns: 0, text: '', gone: true }); const text = d.innerText.replace(/\\s+/g, ' '); const useBtns = [...d.querySelectorAll('button')].filter(b => (b.innerText || '').trim() === '使用此图' && !b.disabled && b.getClientRects().length).length; return JSON.stringify({ useBtns, text: text.slice(0, 200) }); })()`,
      ctxId,
    );
    if (st.useBtns > 0 && !/生成中/.test(st.text || "")) return { ok: true, ...st };
    if (/失败|错误|超时|异常/.test(st.text || "")) return { ok: false, ...st };
    await p.waitForTimeout(500);
  }
  return { ok: false, timeout: true, ...st };
}

/** 把透明图抽屉的候选结果区用 CDP clip 放大截图（整页 screenshot 缩太小看不清），存 png 供 read_image 选候选 */
export async function zoomCandidateShot(p, ctxId, outPath) {
  const rect = await evj(
    p,
    `(() => { const d = document.querySelector('.cut-out-select-drawer'); if (!d) return 'null'; const body = d.querySelector('.el-drawer__body') || d; const r = body.getBoundingClientRect(); return JSON.stringify({ x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }); })()`,
    ctxId,
  );
  if (!rect) throw new Error("no transparent drawer");
  const shot = await p.cdp("Page.captureScreenshot", {
    format: "png",
    clip: {
      x: rect.x,
      y: Math.round(rect.y + Math.max(0, rect.h * 0.35)),
      width: rect.w,
      height: Math.min(Math.round(rect.h * 0.65), 520),
      scale: 1,
    },
  });
  const fs = await import("node:fs/promises");
  await fs.writeFile(outPath, Buffer.from(shot.data, "base64"));
  return outPath;
}

/** 点第 idx 个「使用此图」→ 等 panel-bottom[-cid] 出现 1 张图（naturalWidth>0）→ { ok, state } */
export async function useTransparentCandidate(p, ctxId, idx = 0, cid = null) {
  const r = await ev(
    p,
    `(() => { const d = document.querySelector('.cut-out-select-drawer'); if (!d) return 'no drawer'; const bs = [...d.querySelectorAll('button')].filter(b => (b.innerText || '').trim() === '使用此图'); if (bs.length <= ${idx}) return 'not enough buttons: ' + bs.length; bs[${idx}].click(); return 'clicked'; })()`,
    ctxId,
  );
  if (r !== "clicked") return { ok: false, error: r };
  const pid = "panel-bottom" + (cid ? "-" + cid : "");
  const deadline = Date.now()+24000;
  let st, consecutive=0;
  while (Date.now()<deadline) {
    st=await panelImageState(p,ctxId,pid);
    consecutive=st.n>=1 && !st.broken.length ? consecutive+1 : 0;
    if (consecutive>=2) return {ok:true,state:st};
    await p.waitForTimeout(200);
  }
  return {ok:false,state:st};
}

// ============================================================================
// 淘宝以图搜图（拍立淘）：表格无「外网连接」时自己找同款（2026-12-20 新增）
//   流程：taobaoImageSearch(p, task, 表格图) → 上传图并触发搜同款 → 定位结果页
//         → collectTaobaoSearchCandidates(结果页) → 候选 [{url,title,img}]
//         → 逐个 goto 候选 → collectTaobaoMedia → saveTaobaoMedia 下载到本地
//   注意：图搜结果只是「候选」，必须打开商品页切到对应 SKU 目视核对型号/角色/容量/结构，
//         确认同型号后才收图；首图/列表图仍用表格对应 SKU 实物。
// ============================================================================

/** 关闭淘宝页可能遮挡图搜按钮的优惠券/弹层（返回关闭数量） */
export async function closeTaobaoOverlay(p) {
  let n = 0;
  for (let i = 0; i < 3; i++) {
    const hit = await p.evaluate(() => {
      const sels = [
        ".coupon-pop-close", ".dialog-close", ".close-btn",
        '[class*="coupon"] [class*="close"]',
        ".image-search-context-wrapper .close",
        'button[aria-label="关闭"]',
      ];
      for (const s of sels) {
        for (const el of document.querySelectorAll(s)) {
          if (el.offsetParent !== null) { try { el.click(); return s; } catch {} }
        }
      }
      return "";
    });
    if (!hit) break;
    n++;
    await p.waitForTimeout(500);
  }
  return n;
}

/** 从图搜结果页收集候选商品链接（去重，返回 url/title/img） */
export async function collectTaobaoSearchCandidates(p) {
  const json = await p.evaluate(() => {
    const seen = new Set();
    const out = [];
    const sels = [
      'a[href*="item.taobao.com"]', 'a[href*="detail.tmall.com"]',
      'a[href*="tmall.com/item.htm"]', 'a[href*="taobao.com/item.htm"]',
    ];
    for (const a of document.querySelectorAll(sels.join(","))) {
      const href = a.href || "";
      if (!href || seen.has(href)) continue;
      seen.add(href);
      const img = a.querySelector("img");
      let title = (a.innerText || a.getAttribute("title") || "").replace(/\s+/g, " ").trim();
      if (!title) {
        let el = a;
        for (let i = 0; i < 4 && el; i++) {
          el = el.parentElement;
          const t = (el?.innerText || "").replace(/\s+/g, " ").trim();
          if (t && t.length < 160) { title = t; break; }
        }
      }
      out.push({ url: href, title: title.slice(0, 160), img: (img?.currentSrc || img?.src || "").slice(0, 300) });
    }
    return JSON.stringify({ url: location.href, title: document.title, count: out.length, candidates: out.slice(0, 40) });
  });
  return JSON.parse(json);
}

/**
 * 淘宝以图搜图：在已打开的淘宝首页上传本地产品图，触发搜同款并定位结果页。
 * @param p 淘宝首页 page（调用方先 goto https://www.taobao.com/）
 * @param task task space（用于检测新开的结果标签）
 * @param imagePath 本地表格产品图绝对路径
 * @returns {Promise<{ok,uploaded,clicked,resultLabel,resultUrl,candidates,count,note}>}
 */
export async function taobaoImageSearch(p, task, imagePath, opts = {}) {
  const timeoutMs = opts.timeoutMs ?? 45000;
  const before = await task.tabs().then((ts) => ts.map((t) => t.label));
  await closeTaobaoOverlay(p);
  // 2026-12-20 实测真实流程（首页/搜索页通用）：
  //   1) 点搜索框旁「搜同款」图标(.image-search-icon-outerMode) → 面板出现「上传图片」按钮
  //   2) 点 #image-search-upload-button 触发文件选择器 → chooser.setFiles(图片)
  //   3) 上传完成后面板预览图 + 按钮文本变「搜索」(class 含 upload-button-active)
  //   4) 再点 #image-search-upload-button → 当前标签跳到图搜结果页(URL 带 localImgKey)
  const panelState = async () => {
    try {
      return await p.evaluate(() => {
        const w = document.querySelector(".image-search-context-wrapper");
        const b = document.querySelector("#image-search-upload-button");
        const img = w && w.querySelector(".image-search-success-img-wrapper img");
        let active = false, vis = "hidden", tip = "", btn = "", btnText = "", hasImg = false;
        if (w) { const cs = getComputedStyle(w); vis = cs.visibility; active = (w.className || "").includes("-active"); }
        if (b) { btn = b.className || ""; btnText = (b.innerText || "").trim(); }
        const t = document.querySelector(".image-search-tip-text"); if (t) tip = t.innerText || "";
        hasImg = !!(img && (img.src || "").length > 200);
        return { has: !!w, vis, active, tip, btn, btnText, hasImg };
      });
    } catch (e) { return { has: false }; }
  };
  // 1) 打开面板
  let ps = await panelState();
  if (!ps.has || !ps.active || ps.vis !== "visible") {
    try { await p.click("loc=css:.image-search-icon-outerMode"); }
    catch (e) { await p.evaluate(() => document.querySelector(".image-search-icon-outerMode")?.click()); }
    await p.waitForTimeout(900);
    ps = await panelState();
  }
  if (!ps.has || !ps.active) return { ok: false, uploaded: false, clicked: false, candidates: [], count: 0, note: "图搜面板未打开(找不到搜同款入口或页面未加载完成)" };
  // 2)+3) 通过文件选择器上传（隐藏 input 直接 setInputFiles 在部分页面不触发上传）
  let uploaded = false;
  for (let attempt = 0; attempt < 2 && !uploaded; attempt++) {
    try {
      const cp = p.waitForFileChooser({ timeout: 8000 });
      await p.click("loc=css:#image-search-upload-button");
      const chooser = await cp;
      await chooser.setFiles(imagePath);
    } catch (e) {
      return { ok: false, uploaded, clicked: false, candidates: [], count: 0, note: "上传图片按钮/文件选择器失败: " + String(e).slice(0, 160) };
    }
    const t1 = Date.now();
    while (Date.now() - t1 < 8000) {
      await p.waitForTimeout(600);
      ps = await panelState();
      if (ps.btnText === "搜索" && ps.hasImg) { uploaded = true; break; }
    }
  }
  if (!uploaded) return { ok: false, uploaded: false, clicked: false, candidates: [], count: 0, note: "图片上传后未出现预览/「搜索」按钮" };
  // 2026-12-22 修复：uploaded 已是「按钮变搜索+有预览图」的确认，说明图片真的传好了。
  // 原来这里还傻等 tip 文字不再是「正在上传图片」(最多15s)，但 tip 常常不消失 → 白等十几秒不点搜索。
  // 真人上传完看一眼就点搜索：只等一个很短的随机停顿(0.8-1.5s)让按钮可点，立刻点。
  await new Promise((r) => setTimeout(r, 800 + Math.floor(Math.random() * 700)));
  // 4) 点「搜索」→ 淘宝会弹出新标签页（不是同标签跳）；像真人一样等新页面加载稳定后再读候选
  let clicked = false;
  try { await p.click("loc=css:#image-search-upload-button"); clicked = true; } catch (e) {}
  // 点搜索后先等新标签出现并加载（真人会等页面打开）
  await new Promise((r) => setTimeout(r, 2200 + Math.floor(Math.random() * 1500)));
  const t0 = Date.now();
  let resultLabel = null, resultUrl = "", sample = null;
  let lastCount = 0, stableTicks = 0;
  while (Date.now() - t0 < timeoutMs) {
    const tabs = await task.tabs().catch(() => []);
    for (const t of tabs.filter((x) => !before.includes(x.label))) {
      if (/taobao\.com|tmall\.com/.test(t.url || "")) {
        try {
          const q = task.page(t.label);
          const r = await collectTaobaoSearchCandidates(q);
          if (r.count > 0) {
            // 候选数稳定 2 次（不再增长）才认为页面加载完，避免一出来就抓到半加载列表
            if (r.count === lastCount) stableTicks++; else { stableTicks = 0; lastCount = r.count; }
            if (stableTicks >= 1) { resultLabel = t.label; resultUrl = t.url; sample = r; break; }
          }
        } catch {}
      }
    }
    if (sample) break;
    try {
      const r = await collectTaobaoSearchCandidates(p);
      if (r.count > 0 && (r.url.includes("localImgKey") || r.url.includes("imgfile") || r.url.includes("image"))) {
        if (r.count === lastCount) stableTicks++; else { stableTicks = 0; lastCount = r.count; }
        if (stableTicks >= 1) { resultUrl = r.url; sample = r; break; }
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 1800 + Math.floor(Math.random() * 1200)));
  }
  return {
    ok: !!sample, uploaded, clicked, resultLabel, resultUrl,
    candidates: sample?.candidates || [], count: sample?.count || 0,
    note: sample ? "" : "未捕获图搜结果页：可能需要人工确认登录/弹层，或该图无同款",
  };
}

/**
 * 把采集到的淘宝媒体下载到本地 product-images/<商品>/{main,sku,detail}/。
 * detail 默认过滤平台装饰图并只取前 maxDetail 张（默认 18，够用且省下载时间）；
 * 下载并发默认 5（opts.concurrency 可调 1~8）；每张尝试原图→压缩图→去切片，任一成功即止。
 * @returns {Promise<{saved:string[], failed:string[], dirs:{main:number,sku:number,detail:number}}>}
 */
export async function saveTaobaoMedia(media, outDir, opts = {}) {
  const fs = await import("node:fs/promises");
  const path = await import("node:path");
  await fs.mkdir(outDir, { recursive: true });
  // 清掉旧素材，避免上一次多出来的图混进本次清单
  for (const sub of ["main", "sku", "detail"]) {
    try { await fs.rm(path.join(outDir, sub), { recursive: true, force: true }); } catch {}
  }
  let det = opts.filterDetail === false ? (media.det || []) : filterDetailImages(media.det || []);
  const maxDetail = opts.maxDetail ?? 18;
  if (maxDetail > 0) det = det.slice(0, maxDetail);
  const plan = [
    ...(media.thumb || []).map((u, i) => ({ u, sub: "main", n: i + 1 })),
    ...(media.sku || []).map((u, i) => ({ u, sub: "sku", n: i + 1 })),
    ...det.map((d, i) => ({ u: d.url, sub: "detail", n: i + 1 })),
  ];
  const results = new Array(plan.length);
  const conc = Math.max(1, Math.min(8, Number(opts.concurrency || 5) | 0));
  let cursor = 0;
  async function lane() {
    while (true) {
      const i = cursor++;
      if (i >= plan.length) return;
      const it = plan[i];
      const sub = path.join(outDir, it.sub);
      await fs.mkdir(sub, { recursive: true });
      const dest = path.join(sub, `${it.sub}-${String(it.n).padStart(2, "0")}.jpg`);
      const orig = aliCdnVariants(it.u).orig;
      let ok = false;
      for (const u of [orig, it.u, uncropAliUrl(orig)]) {
        try { await downloadImage(u, dest); ok = true; break; } catch {}
      }
      results[i] = ok ? { saved: `${it.sub}/${path.basename(dest)}` } : { failed: it.u.slice(0, 120) };
    }
  }
  await Promise.all(Array.from({ length: conc }, lane));
  const saved = results.filter((r) => r && r.saved).map((r) => r.saved);
  const failed = results.filter((r) => r && r.failed).map((r) => r.failed);
  return { saved, failed, dirs: { main: (media.thumb || []).length, sku: (media.sku || []).length, detail: det.length } };
}

/**
 * 【程序化下载，绕开插件弹窗/风控】从当前淘宝/天猫商品页抓所有已渲染大图，用 page.fetch 直接落盘。
 * 2026-12-22 实测：ego-browser 默认禁止 CDP 访问扩展 target（Fiktu 弹窗点不到），但 page.fetch 可在页面
 *   上下文带 cookie/referer 下载 CDN 原图，主图/SKU 图（常 1920×1920）即使风控 abnormal=true 也能下；
 *   详情图仅在风控解除、详情区渲染后才能拿到。全程无需用户点击、无需改插件配置、无需重启浏览器。
 * 用法：打开商品页 → 滚动加载 → await H.downloadTaobaoImages(page, "<BASE>/product-images/P06/tb")
 * @returns {Promise<{saved:string[], failed:number, abnormal:boolean, dirs:{main:number,sku:number,detail:number}, groups:{main:string[],sku:string[],detail:string[]}}>}
 */
export async function downloadTaobaoImages(p, outDir, opts = {}) {
  const fs = await import("node:fs/promises");
  const path = await import("node:path");
  // 滚动触发懒加载
  const scrolls = opts.scrolls ?? 8;
  for (let i = 0; i < scrolls; i++) {
    const st = await p.evaluate(() => {
      window.scrollBy(0, 1400);
      const txt = document.body.innerText || "";
      const abn = txt.includes("访问异常提示") || txt.includes("系统检测到当前访问存在异常") || txt.includes("网络信号走丢啦") || txt.includes("哎呀，网络");
      return { abn, h: document.body.scrollHeight || 0 };
    });
    if (st.abn) break;
    await p.waitForTimeout(opts.scrollWaitMs ?? 350);
  }
  await p.evaluate(() => window.scrollTo(0, 0));
  await p.waitForTimeout(300);
  const payload = await p.evaluate(() => {
    const txt = document.body.innerText || "";
    const abnormal = txt.includes("访问异常提示") || txt.includes("系统检测到当前访问存在异常") || txt.includes("网络信号走丢啦") || txt.includes("哎呀，网络");
    const norm = (s) => { const u = String(s || ""); return u.startsWith("//") ? "https:" + u : u; };
    const uniq = (arr) => Array.from(new Set(arr.filter(Boolean)));
    const thumb = uniq([...document.querySelectorAll('img[class*="thumbnailPic"]')].map((i) => norm(i.currentSrc || i.src)));
    const sku = uniq([...document.querySelectorAll('img[class*="valueItemImg"]')].map((i) => norm(i.currentSrc || i.src)));
    const detEls = [...document.querySelectorAll("img.descV8-singleImage-image, img.richImg, #description img, [class*='descV8'] img")].filter((i) => !(i.src || "").includes("s.gif"));
    const det = uniq(detEls.map((i) => norm(i.currentSrc || i.src)));
    // 兜底：主图/SKU 为空时抓页面所有大图（naturalWidth>=500），按尺寸排序
    const allBig = uniq([...document.querySelectorAll("img")].filter((i) => i.naturalWidth >= 500).map((i) => norm(i.currentSrc || i.src)));
    return JSON.stringify({ title: document.title, abnormal, thumb, sku, det, allBig });
  });
  const data = JSON.parse(payload);
  for (const sub of ["main", "sku", "detail"]) {
    try { await fs.rm(path.join(outDir, sub), { recursive: true, force: true }); } catch {}
  }
  let main = data.thumb, sku = data.sku, det = filterDetailImages(data.det.map((u) => ({ url: u, w: 0, h: 0 }))).map((d) => d.url);
  if (!main.length && !sku.length) {
    // 风控或页面结构变化：把大图作为主图候选
    main = data.allBig.slice(0, 6);
  }
  const plan = [
    ...main.map((u, i) => ({ u, sub: "main", n: i + 1 })),
    ...sku.map((u, i) => ({ u, sub: "sku", n: i + 1 })),
    ...det.slice(0, opts.maxDetail ?? 18).map((u, i) => ({ u, sub: "detail", n: i + 1 })),
  ];
  const saved = [], groups = { main: [], sku: [], detail: [] };
  let failed = 0;
  for (const it of plan) {
    const sub = path.join(outDir, it.sub);
    await fs.mkdir(sub, { recursive: true });
    const dest = path.join(sub, `${it.sub}-${String(it.n).padStart(2, "0")}.jpg`);
    let ok = false;
    for (const u of [aliCdnVariants(it.u).orig, it.u]) {
      try { await p.fetch(u, { saveAs: dest }); ok = true; break; } catch {}
    }
    if (ok) {
      const rel = `${it.sub}/${path.basename(dest)}`;
      saved.push(rel); groups[it.sub].push(rel);
    } else failed++;
  }
  return { saved, failed, abnormal: data.abnormal, dirs: { main: main.length, sku: sku.length, detail: det.length }, groups };
}

/**
 * 【人类化浏览】小幅随机滚动 + 随机停顿，模拟真人浏览商品详情，降低淘宝风控概率。
 * 2026-12-22 用户要求：不要每 1400px 瞬间大跳 + 固定 250ms（典型机器人特征）。
 * @returns {Promise<{abnormal:boolean, scrolls:number, height:number}>}
 */
export async function humanScroll(p, opts = {}) {
  const minStep = opts.minStep ?? 280;
  const maxStep = opts.maxStep ?? 620;
  const minWait = opts.minWait ?? 550;
  const maxWait = opts.maxWait ?? 1400;
  const maxScrolls = opts.maxScrolls ?? 26;
  let abnormal = false, scrolls = 0, height = 0, lastH = 0, idle = 0;
  const rnd = (a, b) => a + Math.random() * (b - a);
  for (let i = 0; i < maxScrolls; i++) {
    const step = Math.round(rnd(minStep, maxStep));
    const st = await p.evaluate((dy) => {
      // 偶尔轻微回滚再前进，更像真人阅读
      window.scrollBy(0, dy);
      const txt = document.body.innerText || "";
      const abn = txt.includes("访问异常提示") || txt.includes("系统检测到当前访问存在异常") || txt.includes("网络信号走丢啦") || txt.includes("哎呀，网络");
      return { abn, h: document.body.scrollHeight || 0, y: window.scrollY || 0 };
    }, step);
    scrolls++;
    if (st.abn) { abnormal = true; break; }
    height = st.h;
    if (st.h === lastH) {
      idle++;
      // 到底了且无详情区：早退
      if (idle >= 3 && i >= 8) break;
    } else { idle = 0; lastH = st.h; }
    await p.waitForTimeout(Math.round(rnd(minWait, maxWait)));
  }
  return { abnormal, scrolls, height };
}

/**
 * 【人类化浏览并下载】用 humanScroll 慢速浏览商品页，再用 page.fetch 下载所有图到本地。
 * 风控时只拿到主图/SKU 也照常落盘，详情图=0 会标记 abnormal/noDetail，由上层决定是否冷却补采。
 */
export async function humanBrowseAndDownload(p, outDir, opts = {}) {
  const fs = await import("node:fs/promises");
  const path = await import("node:path");
  const brow = await humanScroll(p, opts);
  // 随机停顿后再回顶
  await p.waitForTimeout(400 + Math.floor(Math.random() * 600));
  await p.evaluate(() => window.scrollTo({ top: 0, behavior: "smooth" }));
  await p.waitForTimeout(500 + Math.floor(Math.random() * 500));
  const payload = await p.evaluate(() => {
    const txt = document.body.innerText || "";
    const abnormal = txt.includes("访问异常提示") || txt.includes("系统检测到当前访问存在异常") || txt.includes("网络信号走丢啦") || txt.includes("哎呀，网络");
    const norm = (s) => { const u = String(s || ""); return u.startsWith("//") ? "https:" + u : u; };
    const uniq = (arr) => Array.from(new Set(arr.filter(Boolean)));
    const thumb = uniq([...document.querySelectorAll('img[class*="thumbnailPic"]')].map((i) => norm(i.currentSrc || i.src)));
    const sku = uniq([...document.querySelectorAll('img[class*="valueItemImg"]')].map((i) => norm(i.currentSrc || i.src)));
    const detEls = [...document.querySelectorAll("img.descV8-singleImage-image, img.richImg, #description img, [class*='descV8'] img, .desc-root img")].filter((i) => !(i.src || "").includes("s.gif"));
    const det = uniq(detEls.map((i) => norm(i.currentSrc || i.src)));
    const allBig = uniq([...document.querySelectorAll("img")].filter((i) => i.naturalWidth >= 500).map((i) => norm(i.currentSrc || i.src)));
    return JSON.stringify({ title: document.title, abnormal, thumb, sku, det, allBig });
  });
  const data = JSON.parse(payload);
  for (const sub of ["main", "sku", "detail"]) {
    try { await fs.rm(path.join(outDir, sub), { recursive: true, force: true }); } catch {}
  }
  let main = data.thumb, sku = data.sku;
  let det = filterDetailImages(data.det.map((u) => ({ url: u, w: 0, h: 0 }))).map((d) => d.url);
  if (!main.length && !sku.length) main = data.allBig.slice(0, 6);
  const plan = [
    ...main.map((u, i) => ({ u, sub: "main", n: i + 1 })),
    ...sku.map((u, i) => ({ u, sub: "sku", n: i + 1 })),
    ...det.slice(0, opts.maxDetail ?? 18).map((u, i) => ({ u, sub: "detail", n: i + 1 })),
  ];
  const saved = [], groups = { main: [], sku: [], detail: [] };
  let failed = 0;
  // 串行下载（并发下载本身也是风控特征），每张间小停顿
  for (const it of plan) {
    const sub = path.join(outDir, it.sub);
    await fs.mkdir(sub, { recursive: true });
    const dest = path.join(sub, `${it.sub}-${String(it.n).padStart(2, "0")}.jpg`);
    let ok = false;
    for (const u of [aliCdnVariants(it.u).orig, it.u]) {
      try { await p.fetch(u, { saveAs: dest }); ok = true; break; } catch {}
    }
    if (ok) {
      const rel = `${it.sub}/${path.basename(dest)}`;
      saved.push(rel); groups[it.sub].push(rel);
    } else failed++;
    await new Promise((r) => setTimeout(r, 120 + Math.floor(Math.random() * 180)));
  }
  return { saved, failed, abnormal: data.abnormal || brow.abnormal, title: data.title, dirs: { main: main.length, sku: sku.length, detail: det.length }, groups };
}

// ============================================================================
// 列表页查询 / 回收站删除 / 规格读取（2026-12-20 优奇 19 款实战新增）
// ============================================================================

/** 商品列表 iframe 的 URL 片段 */
export const LIST_FRAME = "product/toQueryProductList";

/**
 * 按 SPU / 款号 / 商品名称 查询商品列表，返回 [{spu, text}]。
 * ⚠️ 核对只用 SPU（prodSpuIdSet）：款号会匹配到旧商品、检索不准；新建 SPU 有索引延迟，
 *    刚建查不到时用 productName 回退，再按 SPU 文本过滤。
 * @param {{spu?:string, osn?:string, name?:string, goto?:boolean, waitMs?:number}} q
 */
export async function queryListRows(p, q = {}) {
  const waitMs = q.waitMs ?? 3200;
  if (q.goto !== false) {
    await p.goto("https://store.vip.com/index#/pos-mp/product/toQueryProductList");
    await p.waitForTimeout(3600);
  }
  const ctx = await frameCtxId(p, LIST_FRAME);
  const id = q.spu !== undefined ? "prodSpuIdSet" : q.osn !== undefined ? "vendorOsnSet" : "productName";
  const val = q.spu !== undefined ? q.spu : q.osn !== undefined ? q.osn : (q.name || "");
  await ev(p, `(() => { for (const k of ['vendorOsnSet','prodSpuIdSet','productName','vendorBarcodeSet']) { const e=document.getElementById(k); if(e){ e.value=''; e.dispatchEvent(new Event('input',{bubbles:true})); } } const ta=document.getElementById(${JSON.stringify(id)}); ta.value=${JSON.stringify(val)}; ta.dispatchEvent(new Event('input',{bubbles:true})); const b=[...document.querySelectorAll('button, a')].find(x=>(x.innerText||'').trim()==='查询'); if(b) b.click(); return 1; })()`, ctx);
  await p.waitForTimeout(waitMs);
  const raw = await ev(p, `JSON.stringify([...document.querySelectorAll('table tbody tr')].filter(tr=>tr.querySelectorAll('td').length>4 && /SPU-/.test(tr.innerText)).map(tr=>tr.innerText.replace(/\\s+/g,' ')))`, ctx);
  const arr = typeof raw === "string" ? JSON.parse(raw) : raw;
  return arr.map((text) => ({ spu: (text.match(/SPU-[0-9A-F]+/) || [""])[0], text }));
}

/**
 * 把草稿 SPU 移入回收站（列表页「删除商品」→ JS confirm「确定将选中商品放入回收站吗？」）。
 * 只删「待提交 / 从未上架」的草稿（force:true 才放开）；删完需等几秒再刷新才查不到。
 * @returns {Promise<Array<{spu:string, ok:boolean, info:string}>>}
 */
export async function deleteProductsBySpu(p, spus, opts = {}) {
  const out = [];
  for (const spu of spus) {
    try {
      let rows = await queryListRows(p, { spu });
      if (!rows.some(r => r.text.includes(spu)) && opts.name) rows = await queryListRows(p, { name: opts.name, goto: false });
      const row = rows.find(r => r.text.includes(spu));
      if (!row) { out.push({ spu, ok: false, info: "not-found" }); continue; }
      if ((!/待提交/.test(row.text) || !/从未上架/.test(row.text)) && !opts.force) {
        out.push({ spu, ok: false, info: "skip-non-draft" }); continue;
      }
      const ctx = await frameCtxId(p, LIST_FRAME);
      const checked = await ev(p, `(() => { const tr=[...document.querySelectorAll('table tbody tr')].find(x=>x.innerText.includes(${JSON.stringify(spu)})); if(!tr) return 0; const cb=tr.querySelector('input[type=checkbox]')||tr.querySelector('.el-checkbox'); if(!cb) return 0; cb.click(); return 1; })()`, ctx);
      if (!checked) { out.push({ spu, ok: false, info: "no-checkbox" }); continue; }
      await p.waitForTimeout(700);
      let receipt;
      try { receipt = await p.click('loc=role:button[name="删除商品"]'); }
      catch (e) { out.push({ spu, ok: false, info: "click-fail: " + String(e).slice(0, 80) }); continue; }
      const dlg = receipt && receipt.dialog;
      if (dlg && /回收站/.test(dlg.message)) { await p.acceptDialog(); out.push({ spu, ok: true, info: dlg.message }); }
      else if (dlg) { await p.dismissDialog(); out.push({ spu, ok: false, info: "unexpected-dialog: " + dlg.message }); }
      else out.push({ spu, ok: false, info: "no-dialog" });
      await p.waitForTimeout(2500);
    } catch (e) { out.push({ spu, ok: false, info: "err: " + String(e).slice(0, 100) }); }
  }
  return out;
}

/**
 * 读商品表单的规格/SKU 结构（cid:sid 行 + sizes）。用于确认是否「均码 9246_0」等。
 * @returns {Promise<{title:string, osn:string, rows:string[], sizes:string[]}>}
 */
export async function getSkuSizes(p, ctxId) {
  return evj(p, `(() => JSON.stringify({
    title: document.querySelector('#title')?.value || '',
    osn: document.querySelector('#vendorOsn')?.value || '',
    rows: [...document.querySelectorAll('#color-size-tbody tr')].map(tr => (tr.querySelector('td[data-cid]')?.getAttribute('data-cid') || '') + ':' + (tr.querySelector('td[data-sid]')?.getAttribute('data-sid') || '')),
    sizes: [...document.querySelectorAll('#size-selected-wrap .size-item')].map(e => (e.getAttribute('data-sid') || '') + ':' + (e.querySelector('em')?.innerText || '').trim()),
  }))()`, ctxId);
}

// ============================================================================
// 防风控：真实鼠标轨迹 + 风控状态管理（2026-12-22 第10次优化）
// ============================================================================

/**
 * 像真人一样把鼠标从当前位置沿随机曲线移动到目标元素并点击。
 * CDP dispatchMouseEvent（带中间轨迹点 + 随机停顿）比 p.click 的瞬移更像真人，降低风控。
 * @param p page
 * @param selector loc=css:... 形式的定位器；先取元素中心坐标
 * @param opts {steps, jitter, pauseMs}
 */
export async function humanMouseClick(p, selector, opts = {}) {
  const css = String(selector).replace(/^loc=css:/, "");
  // 用 CDP 拿元素坐标（在 iframe 里也能拿到绝对坐标）
  const box = await p.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height };
  }, css).catch(() => null);
  if (!box) throw new Error("humanMouseClick: 找不到元素 " + css);
  const tx = Math.round(box.x), ty = Math.round(box.y);
  const steps = opts.steps ?? (8 + Math.floor(Math.random() * 8));
  const sx = 60 + Math.floor(Math.random() * 120), sy = 80 + Math.floor(Math.random() * 120); // 随机起点
  const jitter = opts.jitter ?? 6;
  const cdp = (type, x, y, buttons = 0) => p.cdp("Input.dispatchMouseEvent", {
    type, x: Math.round(x), y: Math.round(y), button: "left", buttons, clickCount: 1,
  });
  await cdp("mouseMoved", sx, sy);
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    // 贝塞尔式轻微弧度 + 抖动
    const arc = Math.sin(t * Math.PI) * (20 + Math.random() * 25);
    const x = sx + (tx - sx) * t + (Math.random() - 0.5) * jitter;
    const y = sy + (ty - sy) * t - arc + (Math.random() - 0.5) * jitter;
    await cdp("mouseMoved", x, y);
    await new Promise((r) => setTimeout(r, 25 + Math.floor(Math.random() * 55)));
  }
  await new Promise((r) => setTimeout(r, opts.pauseMs ?? (300 + Math.floor(Math.random() * 500))));
  await cdp("mousePressed", tx, ty, 1);
  await new Promise((r) => setTimeout(r, 80 + Math.floor(Math.random() * 90)));
  await cdp("mouseReleased", tx, ty, 0);
  return { x: tx, y: ty, steps };
}

/** 读风控状态文件（记录图搜次数/上次风控时间/退避级别） */
export async function readRiskState(statePath) {
  try { return JSON.parse(await (await import("node:fs/promises")).readFile(statePath, "utf8")); }
  catch { return { searchesToday: 0, date: "", lastRiskAt: 0, backoffLevel: 0, done: [] }; }
}
/** 写风控状态文件 */
export async function writeRiskState(statePath, state) {
  await (await import("node:fs/promises")).writeFile(statePath, JSON.stringify(state, null, 1), "utf8");
}
/** 风控冷却是否还没到（返回剩余毫秒，0=可以跑） */
export function cooldownRemaining(state, baseMin = 15) {
  if (!state.lastRiskAt) return 0;
  const waitMs = baseMin * 60 * 1000 * Math.pow(2, state.backoffLevel || 0);
  const left = state.lastRiskAt + waitMs - Date.now();
  return left > 0 ? left : 0;
}

// ============================================================================
// 1688 以图搜款（2026-12-22 新增；淘宝风控时的稳定替代，两平台交替混合降低频次）
// 1688 与淘宝同源（图片都在 alicdn），但风控更松；已登录账号可正常用。
// ============================================================================

/**
 * 1688 以图搜款：在首页点「以图搜款」→ 文件选择器上传本地图 → 点搜索 → 返回结果页标签。
 * 真人化：每步随机停顿。
 * @param p 1688首页 page
 * @param task task space
 * @param imagePath 本地表格图绝对路径
 * @returns {Promise<{ok, resultLabel, resultUrl, note}>}
 */
export async function imageSearch1688(p, task, imagePath, opts = {}) {
  const rnd = (a, b) => a + Math.round(Math.random() * (b - a));
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const before = (await task.tabs().catch(() => [])).map((t) => t.label);
  try {
    await p.goto("https://www.1688.com/");
    await wait(rnd(2500, 4500));
    const notLogin = await p.evaluate(() => (document.body.innerText || "").includes("亲，请登录"));
    if (notLogin) return { ok: false, note: "1688_NOT_LOGGED_IN" };
    // 点「以图搜款」→ 触发文件选择器 → 设图
    const cp = p.waitForFileChooser({ timeout: 10000 });
    await p.click("loc=css:.imageSearchBtn--rzEnsrPn");
    const chooser = await cp;
    await chooser.setFiles(imagePath);
    await wait(rnd(1200, 2500));
    // 等「已上传1张图」出现，再点搜索
    let ready = false;
    for (let i = 0; i < 12; i++) {
      const txt = await p.evaluate(() => (document.body.innerText || "")).catch(() => "");
      if (/已上传\s*\d+\s*张图/.test(txt)) { ready = true; break; }
      await wait(rnd(600, 1000));
    }
    if (!ready) return { ok: false, note: "1688 上传后未出现「已上传」提示" };
    await wait(rnd(800, 1600));
    // 2026-12-22 修复：必须点「以图搜款面板内」的搜索按钮，绝不点首页关键词搜索框的 .searchBtn--bnk9giWe
    // （点错会变成把图片识别成关键词的文字搜索，如"吸管塑料杯"，不是以图搜同款）
    const clicked = await p.evaluate(() => {
      // 面板容器 class 含 imageSearchWrap；在其中找文本为"搜索"的按钮/元素
      const wraps = [...document.querySelectorAll('[class*="imageSearchWrap"],[class*="imageSearchPanel"]')];
      for (const w of wraps) {
        const btns = [...w.querySelectorAll('button,[class*="action"],[class*="btn"],div,span')]
          .filter(e => (e.textContent || "").trim() === "搜索" && e.children.length === 0);
        if (btns.length) { btns[btns.length - 1].click(); return { ok: true, via: "panel-wrap" }; }
      }
      // 兜底：找 class 含 actionPrimary 且文本"搜索"的按钮（面板内搜索按钮特征）
      const ap = [...document.querySelectorAll('[class*="actionPrimary"]')].find(e => (e.textContent || "").trim() === "搜索");
      if (ap) { ap.click(); return { ok: true, via: "actionPrimary" }; }
      return { ok: false, note: "找不到面板内搜索按钮" };
    });
    if (!clicked.ok) return { ok: false, note: "1688 " + (clicked.note || "未找到以图搜款搜索按钮") };
    // 2026-12-22 实测修正：以图搜款结果是【同标签 p2 跳转】到 air.1688.com/kapp/1688-search/pc-image-search/?...&imageId=xxx
    // 不是新标签、不是 s.1688.com/selloffer（那是文字搜索）。等 p2 URL 出现 imageId 即成功。
    const t0 = Date.now();
    while (Date.now() - t0 < (opts.timeoutMs || 30000)) {
      // 先看当前页 p2（同标签跳转）
      const u0 = await p.evaluate(() => location.href).catch(() => "");
      if (/pc-image-search/.test(u0) && /imageId=/.test(u0)) {
        // 等商品卡片渲染出来
        await wait(rnd(1500, 2500));
        const cards = await p.evaluate(() => document.querySelectorAll('[class*="searchOfferWrapper"]').length).catch(() => 0);
        return { ok: true, resultLabel: null, resultUrl: u0, note: "", sameTab: true, cards };
      }
      // 兜底：也可能新标签
      const tabs = await task.tabs().catch(() => []);
      const nt = tabs.find((t) => !before.includes(t.label) && /pc-image-search/.test(t.url || "") && /imageId=/.test(t.url || ""));
      if (nt) return { ok: true, resultLabel: nt.label, resultUrl: nt.url || "", note: "", sameTab: false };
      // 若误走文字搜索（keywords= 无 imageId）→ 判失败
      if (/keywords=/.test(u0) && !/imageId=/.test(u0)) {
        return { ok: false, note: "1688 误走文字搜索（keywords无imageId），需重搜", resultUrl: u0, textSearch: true };
      }
      await wait(rnd(1500, 2500));
    }
    return { ok: false, note: "1688 未捕获以图搜款结果页（imageId）" };
  } catch (e) {
    return { ok: false, note: "1688图搜异常: " + String(e).slice(0, 160) };
  }
}

/**
 * 读 1688 结果页候选商品（过滤掉旺旺聊天链接，只留 offer 商品）
 * @returns {Promise<{count, candidates:[{url,title,img}]}>}
 */
export async function collect1688Candidates(p) {
  const json = await p.evaluate(() => {
    const seen = new Set(); const out = [];
    // 2026-12-22 实测：以图搜款结果卡片是 div.searchOfferWrapper--*，
    // offerId 在 data-renderkey 末尾（如 ..._1047253275697），不是 a[href]
    const cards = [...document.querySelectorAll('div')].filter(e => String(e.className).includes("searchOfferWrapper"));
    for (const c of cards) {
      const rk = c.getAttribute("data-renderkey") || "";
      const m = rk.match(/_(\d{10,})$/);
      if (!m || seen.has(m[1])) continue;
      seen.add(m[1]);
      const img = c.querySelector("img");
      const titleRow = [...c.querySelectorAll("div")].find(e => String(e.className).includes("offerTitleRow"));
      let title = (titleRow?.textContent || c.textContent || "").replace(/\s+/g, " ").trim();
      if (title.length < 5) continue;
      out.push({ url: "https://detail.1688.com/offer/" + m[1] + ".html", title: title.slice(0, 160), img: (img?.currentSrc || img?.src || "").slice(0, 300) });
      if (out.length >= 40) break;
    }
    return JSON.stringify({ count: out.length, candidates: out });
  });
  return JSON.parse(json);
}

/**
 * 1688 商品页：真人化慢速浏览 + 程序化下载图到本地（复用 humanScroll 的节奏）。
 * 1688 详情图多在 cbu01.alicdn.com；容器选择器与淘宝不同，用宽泛选择器 + 大图兜底。
 */
export async function humanBrowse1688(p, outDir, opts = {}) {
  const fs = await import("node:fs/promises");
  const path = await import("node:path");
  const brow = await humanScroll(p, opts);
  const maxDetail = opts.maxDetail ?? 18;
  await new Promise((r) => setTimeout(r, 400 + Math.floor(Math.random() * 700)));
  await p.evaluate(() => window.scrollTo({ top: 0, behavior: "smooth" }));
  await new Promise((r) => setTimeout(r, 500 + Math.floor(Math.random() * 600)));
  const payload = await p.evaluate((maxN) => {
    const txt = document.body.innerText || "";
    const abnormal = /访问异常|网络信号走丢|验证码|滑动验证/.test(txt);
    const norm = (s) => { const u = String(s || ""); return u.startsWith("//") ? "https:" + u : u; };
    const uniq = (arr) => Array.from(new Set(arr.filter(Boolean)));
    // 主图：左侧缩略图/主图区；详情图：宽泛抓所有 cbu01 大图
    const imgs = [...document.querySelectorAll("img")].map((i) => ({ u: norm(i.currentSrc || i.src), w: i.naturalWidth, h: i.naturalHeight }));
    const main = uniq(imgs.filter((i) => /cbu01\.alicdn|img\.alicdn/.test(i.u) && i.w >= 400).slice(0, 8).map((i) => i.u));
    const det = uniq(imgs.filter((i) => /cbu01\.alicdn|img\.alicdn/.test(i.u) && i.w >= 600).map((i) => i.u));
    const allBig = uniq(imgs.filter((i) => i.w >= 600).map((i) => i.u));
    let detail = det.length ? det : allBig;
    return JSON.stringify({ title: document.title, abnormal, main, detail: detail.slice(0, maxN) });
  }, maxDetail);
  const data = JSON.parse(payload);
  for (const sub of ["main", "sku", "detail"]) { try { await fs.rm(path.join(outDir, sub), { recursive: true, force: true }); } catch {} }
  const plan = [
    ...data.main.map((u, i) => ({ u, sub: "main", n: i + 1 })),
    ...data.detail.map((u, i) => ({ u, sub: "detail", n: i + 1 })),
  ];
  const saved = [], groups = { main: [], sku: [], detail: [] };
  let failed = 0;
  for (const it of plan) {
    const sub = path.join(outDir, it.sub);
    await fs.mkdir(sub, { recursive: true });
    const dest = path.join(sub, `${it.sub}-${String(it.n).padStart(2, "0")}.jpg`);
    let ok = false;
    for (const u of [aliCdnVariants(it.u).orig, it.u]) {
      try { await p.fetch(u, { saveAs: dest }); ok = true; break; } catch {}
    }
    if (ok) { const rel = `${it.sub}/${path.basename(dest)}`; saved.push(rel); groups[it.sub].push(rel); }
    else failed++;
    await new Promise((r) => setTimeout(r, 120 + Math.floor(Math.random() * 200)));
  }
  return { saved, failed, abnormal: data.abnormal || brow.abnormal, title: data.title, dirs: { main: data.main.length, sku: 0, detail: data.detail.length }, groups };
}

