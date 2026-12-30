// ============================================================================
// 一键上架单款 worker（2026-12-18 糖墩墩 8 款 20 SKU 实战验证；2026-12-20 优奇 19 款 37 SKU 再验证；
//   2026-12-21 优化：默认并发 3 / 保存结果落盘；透明底图必须完成后才允许保存
//   fill → upload(失败自动补传) → 透明底图(破图自动重试) → 校验 → save(补勾复选)
//   内置全部踩坑修复：别名色 / 均码 9246 / 自定义值真实输入 / 手表售后信息 / 控制权等待 / 遗留弹窗 dismiss。
//
// 【用法】
//   1) 复制本文件到工作目录（或直接用本文件），改下面「配置区」。
//   2) 准备 relist-cfg.json：{ "workers": [ {...}, ... ] }，字段见【worker 字段】。
//   3) 运行：ego-browser nodejs -e "await import('file:///.../worker-one-shot.mjs')"
//      - 默认读 relist-run.json 的 names（推荐；ego 的 -e 模式下 process.argv 里拿不到 `-- P1` 参数）
//      - 也支持 `-- P1` 形式：本脚本会从 argv 里过滤出非 '-' 开头的 name
//   4) 批量：默认并发 3（多款时自动开标签并行，最多 4；可在 BASE 下放 relist-pool.json：{ "concurrency": 3 } 覆盖，
//      或写 1 退回单标签串行）；并行时「保存」走串行锁，同一时刻只有一个标签在点保存，其余排队等（日志 SAVE-LOCK wait / start）。
//   5) 长任务（SKU 多时 10min+）会超时被切后台：先查列表页是否已保存成功（用 SPU 查），没成功再用 finish 流程续跑透明图/保存。
//   6) 结果落盘：work/one-shot-results.json（每款 ok/id/error），work/trans-<name>.json（透明底图每个面板结果，供备注回填）。
//
// 【worker 字段】（两种颜色模式二选一）
//   通用：name, cat:[一级,二级,三级], brand, title(≤30字,不含品牌/颜色), osn, sub(≤10字), area,
//         checks:[[attrId,optionId],...],
//         selectsNth:{"0":"标签",...}            // 按下拉 nth 选（不推荐，易错）
//         selectsClass:{"required-class-974":"皮",...}  // 按 select 的 required-class-N 选（推荐，类目唯一）
//         customs:{"singleAttr_980_11921":"儿童相机", "multiAttr_1480_53411":"电池供电"}
//                                               // 下拉/勾选「其他」的自定义值，key = 实际输入框 id（singleAttr_/multiAttr_）
//         afterSale:{days:"365", nature:"商家质保", cert:"发票、保修卡", maint:"…", contact:"…", tel:"020-xxxxxxxx"}
//                                               // 仅儿童手表类目必填（质保期限/质保性质/保修凭证/维修费承担说明/售后联系方式/售后电话）
//         texts:{placeholder:值}, displayFiles:["main/xx.jpg",...], detailFiles:["detail/xx.jpg",...]
//         size:"9246"                            // 可选；默认优先 9246 均码，找不到才取第一个非 -1 按钮（别取 S！）
//         detailOnColorPanels:false              // 可选；默认 true=色图面板也上整套详情图；false=详情图只上款图面板（少传 60%+ 图，详情选填）
//         useSpuImages:false                     // 可选；默认 true=先传款图整套→各色点「使用款图图片」→只改每色首图（详情图沿用，省 60%+ 上传）；失败自动 fallback 到每色批量上传
//         skipTrans:true                         // 已废弃：透明底图必须生成，配置此字段也不会跳过
//         transSpuAttempts:1 / transSkuAttempts:3 // 可选；透明底图重试轮数，失败会阻止保存；SKU 色默认 3
//         zoomShot:true                          // 可选；透明图候选放大截图（默认跳过，省时且避免截图超时）
//   别名色模式（重复色 / 只有「其他颜色」时用）：
//         skus:[{code:"商家编码", alias:"黑色凯蒂猫书包", vps:"119"}, ...]  // alias 建议「颜色+品类」
//         colors:[[alias, code], ...]            // ⚠️ 别名模式也必须给 colors（同序 alias→code），listingImagePanels 靠它定位 cid
//         colorBtn:"3119"                        // 可选，默认 3119（其他颜色）
//         市场价 mps 自动 = vps × 2；库存固定 100
//   标准色模式（有真实颜色 ID 的店）：
//         colors:[["1654","编码"],["45754","编码"],...], sku:{mps,vps,inv}
//         colorSkuFiles:["sku-01.jpg", ...]（顺序与 colors 一致；可省略，默认 sku-01..0N）
//
// 【路径说明】helper 两个副本内容相同：~/.workbuddy/skills 与 ~/.dsh/skills（另同步到 ~/.cc-switch/skills）。
//   脚本本体在哪个 skills 目录，就把 HELPER 指到那个目录的 vip-helpers.mjs。
// ============================================================================
const fs = await import("node:fs/promises");
const path = await import("node:path");

// -------------------- 配置区（每次复用改这里） --------------------
const HELPER = "file:///C:/Users/27668/.gemini/config/skills/vipshop-mp-listing/scripts/vip-helpers.mjs";
const BASE = "<改成工作目录>";            // 含 relist-cfg.json / relist-run.json / product-images
const IMG = BASE + "/product-images";      // 图片根目录（下面按 w.name 子目录取）
const SPACE = "<任务空间名>";              // 如 vip-listing-1218-td
const PAGE_LABEL = "p2";                   // 添加页所在 tab 标签
const USE_PREP = true;                     // 图片是否在 prepared/ 下（预处理过）
// --------------------------------------------------------------------

const HLP = await import(HELPER);
const cfg = JSON.parse(await fs.readFile(BASE + "/relist-cfg.json", "utf8"));
const esc = (s) => s.replace(/[\[\]]/g, (m) => "\\" + m);

// ownership 三态：user→claim / agentDelegatedToUser→takeOver / 否则 use
async function getTask() {
  const s = await listTaskSpaces();
  const e = s.find(x => x.name === SPACE);
  if (!e) throw new Error("找不到任务空间：" + SPACE);
  return e.ownership === "user" ? await claimTaskSpace(SPACE)
    : e.ownership === "agentDelegatedToUser" ? await takeOverTaskSpace(SPACE)
    : await useTaskSpace(SPACE);
}
// 每次长操作前重新探测控制权（用户可能中途接管）
async function ensureControl() {
  for (let i = 0; i < 40; i++) {
    const s = await listTaskSpaces();
    const e = s.find(x => x.name === SPACE);
    if (e && e.ownership === "agent") return;
    await new Promise(r => setTimeout(r, 2000));
  }
  throw new Error("控制权在用户手里，请用户点「交还给我」后重跑（已完成款不会重复上传）");
}
// 图片相对路径：prepared/ 前缀由 listingImagePanels 自动加，这里返回 prepared 下的相对路径
function imgPath(w, file) { return USE_PREP ? file : file; }

// -------------------- fill --------------------
async function doFill(w, p) {
  let ctx = await HLP.openAddPage(p);
  // 等类目树出现目标一级类目（有时 iframe 先出骨架 ul 再加载类目）
  let ready = false;
  for (let i = 0; i < 20; i++) {
    try {
      const has = await HLP.ev(p, `document.body.innerText.includes(${JSON.stringify(w.cat[0])})`, ctx);
      if (has) { ready = true; break; }
    } catch (e) {}
    await p.waitForTimeout(800);
  }
  if (!ready) {
    await p.goto("https://store.vip.com/index#/pos-mp/product/add");
    await p.waitForTimeout(3500);
    ctx = await HLP.frameCtxId(p, "pos-mp-admin.vip.com/product/add");
  }
  ctx = await HLP.pickCategory(p, w.cat[0], w.cat[1], w.cat[2]);
  await p.selectOption('loc=css:select[name="brandId"]', { label: w.brand }); await p.waitForTimeout(250);
  await p.fill('loc=css:input#title', w.title);
  await p.fill('loc=css:input#vendorOsn', w.osn);
  await p.fill('loc=css:input#subTitle', w.sub);
  await p.fill('loc=css:input#areaOutput', w.area);
  // 复选属性（属性区加载慢会漏勾，逐个点 + 间隔）
  for (const [a, v] of w.checks) {
    await p.click(`loc=css:input[name="desc-checkbox-${a}"][value="${v}"]`).catch(() => {});
    await p.waitForTimeout(100);
  }
  // 下拉属性
  for (const [nth, label] of Object.entries(w.selectsNth || {})) {
    await p.selectOption(`loc=css:select[name="desc-select"] >> nth=${nth}`, { label }).catch(() => {});
  }
  if (w.selectsClass) for (const [cls, label] of Object.entries(w.selectsClass)) {
    await p.selectOption(`loc=css:select[name="desc-select"].${cls}`, { label }).catch(() => {});
  }
  // 下拉选「其他」时的自定义值（如干发帽材质=其他→珊瑚绒）；不填保存会报「其他必须填写自定义值」
  if (w.selectsCustom) for (const [nth, val] of Object.entries(w.selectsCustom)) {
    await HLP.ev(p, `(() => {
      const sel=[...document.querySelectorAll('select[name=desc-select]')][${nth}];
      if(!sel) return 0; let box=sel.closest('.form-group')||sel.parentElement.parentElement;
      let inp=box.querySelector('input[placeholder*=自定义]');
      if(!inp){let n=sel;for(let i=0;i<5&&!inp;i++){n=n.parentElement;if(n)inp=n.querySelector('input[placeholder*=自定义]');}}
      if(inp){inp.value=${JSON.stringify(val)};inp.dispatchEvent(new Event('input',{bubbles:true}));
        inp.dispatchEvent(new Event('change',{bubbles:true}));inp.dispatchEvent(new Event('blur',{bubbles:true}));return 1;} return 0;
    })()`, ctx);
  }
  // 自定义值（按输入框 id 直接填：singleAttr_<attrId>_<optionId>，下拉选「其他」时必须填）
  if (w.customs) for (const [cid, val] of Object.entries(w.customs)) {
    const rr = await HLP.ev(p, `(() => { const el=document.getElementById(${JSON.stringify(cid)}); if(!el) return 0; el.value=${JSON.stringify(val)}; el.dispatchEvent(new Event('input',{bubbles:true})); el.dispatchEvent(new Event('change',{bubbles:true})); el.dispatchEvent(new Event('blur',{bubbles:true})); return 1; })()`, ctx);
    console.log(w.name, 'CUSTOM', cid, rr);
  }
  // 对可见的自定义值输入框用真实键盘输入（JS 赋值部分框架不认）
  if (w.customs) for (const [cid, val] of Object.entries(w.customs)) {
    try {
      const vis = await HLP.ev(p, `(() => { const e=document.getElementById(${JSON.stringify(cid)}); return e && e.offsetParent!==null ? 1 : 0; })()`, ctx);
      if (vis) { await p.fill("loc=css:#" + cid, val); await p.press("loc=css:#" + cid, "Tab"); await p.waitForTimeout(150); }
    } catch (e) {}
  }
  // 手表类目售后维修信息（必填）—— 2026-12-21 起：优先选「手表」模板（templateId=13277）自动填充
  // 用户明确要求：以后上架手表直接选模板，不再逐字段手填。模板填充失败才回退手写 a.* 字段。
  if (w.afterSale) {
    const a = w.afterSale;
    let tmplOk = false;
    try {
      const tmplId = w.afterSaleTmplId || "13277"; // 「手表」模板 id（vendorId 1100012837 下）
      const r = await HLP.ev(p, `(() => {
        const sel=document.getElementById('afterSaleSelectTmpl');
        if(!sel) return 'no-sel';
        const opt=[...sel.options].find(o=>o.text.trim()==='手表' || o.value===${JSON.stringify(tmplId)});
        if(!opt) return 'no-option';
        sel.value=opt.value;
        sel.dispatchEvent(new Event('change',{bubbles:true}));
        // 同步 bootstrap-select UI
        const ft=document.querySelector('button[data-id="afterSaleSelectTmpl"] .filter-option');
        if(ft) ft.innerText='手表';
        return 'ok:'+opt.value;
      })()`, ctx);
      await p.waitForTimeout(2000);
      const tel = await HLP.ev(p, `document.getElementById('afterSaleTelephone')?.value || ''`, ctx);
      tmplOk = String(r).startsWith('ok:') && !!tel;
      console.log(w.name, "AFTERSALE-TMPL", r, "tel=" + tel, tmplOk ? "OK" : "FAIL");
    } catch (e) { console.log(w.name, "AFTERSALE-TMPL-ERR", String(e).slice(0, 120)); }
    if (!tmplOk) {
      // 回退：逐字段手填（老逻辑）
      try {
        await p.fill("loc=css:#qualityAssuranceDay", a.days);
        await p.selectOption("loc=css:#qualityAssuranceNature", { label: a.nature });
        await p.fill("loc=css:#warrantyCertificate", a.cert);
        await p.fill("loc=css:#maintenanceInfo", a.maint);
        await p.fill("loc=css:#contactInfo", a.contact);
        await p.fill("loc=css:#afterSaleTelephone", a.tel);
        await p.press("loc=css:#afterSaleTelephone", "Tab");
        console.log(w.name, "AFTERSALE-FALLBACK-OK");
      } catch (e) { console.log(w.name, "AFTERSALE-ERR", String(e).slice(0, 120)); }
    }
  }
  // 文本属性
  for (const [ph, val] of Object.entries(w.texts || {})) {
    if (val) await p.fill(`loc=css:input[placeholder="${ph}"]`, val).catch(() => {});
  }

  const aliasMode = Array.isArray(w.skus);
  // 颜色：别名模式必须「每加一个→立即改别名+Tab blur→才能加下一个」，否则第 3 个加不上
  if (aliasMode) {
    for (let idx = 0; idx < w.skus.length; idx++) {
      const sku = w.skus[idx];
      const cbtn = w.colorBtn || '3119';
      await p.click('loc=css:input#input_color'); await p.waitForTimeout(450);
      await p.click(`loc=css:#panel-body-color button[id="${cbtn}"]`); await p.waitForTimeout(550);
      let n = +(await HLP.ev(p, `document.querySelectorAll('.color-item').length`, ctx));
      if (n !== idx + 1) {
        // 2026-12-22 实战：偶发 p.click 点完颜色没加进去（无异常）→ JS 直接补点一次兜底
        console.log(w.name, 'COLOR retry-JS idx=' + idx, 'n=' + n);
        await HLP.ev(p, `(() => { const b=document.querySelector('#panel-body-color button[id="${cbtn}"]'); if(b){ b.click(); return 1; } return 0; })()`, ctx);
        await p.waitForTimeout(900);
        n = +(await HLP.ev(p, `document.querySelectorAll('.color-item').length`, ctx));
      }
      if (n !== idx + 1) throw new Error(`颜色添加失败 期望${idx + 1} 实际${n}`);
      const aliasLoc = `loc=css:.color-item input.input-alias >> nth=${idx}`;
      await p.fill(aliasLoc, sku.alias); await p.press(aliasLoc, 'Tab'); await p.waitForTimeout(300);
    }
  } else {
    for (const c of w.colors) {
      await p.click('loc=css:input#input_color'); await p.waitForTimeout(500);
      await p.click(`loc=css:#panel-body-color button[id="${c[0]}"]`); await p.waitForTimeout(500);
    }
  }

  // 收起颜色面板：真实点击标题输入框（毛巾类标准色面板会遮挡规格输入；不要点 input_color toggle）
  await p.click('loc=css:input#title'); await p.waitForTimeout(350);
  // 规格：w.size 优先；否则优先 9246 均码（书包类目第一个按钮是 S 3957，不能取第一个），没有再取第一个非 -1 按钮
  await p.click('loc=css:input#input_size'); await p.waitForTimeout(550);
  const sizeId = w.size || await HLP.ev(p, `(() => { const bs=[...document.querySelectorAll('#panel-body-size button')]; const m=bs.find(x=>x.id==='9246'); if(m) return '9246'; const b=bs.find(x=>x.id&&x.id!=='-1'); return b?b.id:''; })()`, ctx);
  if (!sizeId) throw new Error("找不到规格按钮");
  await p.click(`loc=css:#panel-body-size button[id="${sizeId}"]`); await p.waitForTimeout(650);
  // 规格别名（若有 input-alias）
  await HLP.ev(p, `(() => { const ins=[...document.querySelectorAll('.size-item input.input-alias')]; ins.forEach(i=>{i.value=i.value||'均码';i.dispatchEvent(new Event('input',{bubbles:true}));i.dispatchEvent(new Event('change',{bubbles:true}));}); return ins.length; })()`, ctx);
  await p.waitForTimeout(250);
  ctx = await HLP.frameCtxId(p);
  const rows = JSON.parse(await HLP.ev(p, `JSON.stringify([...document.querySelectorAll('#color-size-tbody tr')].map(tr=>({cid:tr.querySelector('td[data-cid]')?.getAttribute('data-cid')||'',sid:tr.querySelector('td[data-sid]')?.getAttribute('data-sid')||''})).filter(r=>r.cid&&r.sid))`, ctx));
  if (rows.length !== (aliasMode ? w.skus.length : w.colors.length)) {
    throw new Error(`SKU行数不符 ${rows.length} != ${aliasMode ? w.skus.length : w.colors.length}`);
  }
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i], k = `[${r.cid}]-[${r.sid}]`;
    let code, vps, mps, inv;
    if (aliasMode) {
      const sku = w.skus[i];
      code = sku.code; vps = sku.vps;
      mps = (Math.round(parseFloat(sku.vps) * 2 * 100) / 100).toFixed(1);
      inv = sku.inv || "100";
    } else {
      const colorId = r.cid.split("_")[0];
      const found = w.colors.find(c => c[0] === colorId);
      code = found ? found[1] : "";
      vps = w.sku.vps;
      mps = w.sku.mps || (Math.round(parseFloat(vps) * 2 * 100) / 100).toFixed(1);   // 缺省按 唯品价×2
      inv = w.sku.inv || "100";
    }
    await p.fill('loc=css:input#' + esc("bc-" + k), code);
    await p.fill('loc=css:input#' + esc("mps-" + k), mps);
    await p.fill('loc=css:input#' + esc("vps-" + k), vps);
    await p.fill('loc=css:input#' + esc("inv-" + k), inv);
    await p.waitForTimeout(90);
  }
  console.log(w.name, "FILL-OK rows=" + rows.length);
}

// -------------------- upload（批量上传 + 使用款图图片 + 失败自动补传） --------------------
// 2026-12-21 用户指点：展示图/详情图批量上传；先传款图整套 → 各色点「使用款图图片」→ 只改该色首图。
// w.useSpuImages:false 可退回「每色独立批量上传」；任何一键套用失败会自动 fallback，最后统一 verifyPanels 兜底。
async function doUpload(w, p) {
  let ctx = await HLP.frameCtxId(p);
  const { sku } = await HLP.getFormState(p, ctx);
  const panels = await HLP.listingImagePanels(w, sku);
  const dir = IMG + "/" + w.name;
  const expected = Object.fromEntries(panels.map(x => [x.id, x.files.length]));

  async function uploadPanels(list, tag) {
    for (const en of list) {
      ctx = await HLP.frameCtxId(p);
      await HLP.removeAllImages(p, ctx, en.id);
      await HLP.showImagePanel(p, en.kind, en.cid);
      const abs = en.files.map(f => path.join(dir, f));
      const r = await HLP.uploadPanelImages(p, ctx, en.kind, en.cid, abs, { batch: en.kind !== "list" });
      console.log(w.name, tag, en.id, r.ok ? "OK" : "FAIL", `n=${r.n}/${r.expected}${r.batch ? " batch" : ""}`);
    }
  }

  const spuPanels = panels.filter(x => !x.cid);
  const colorPanels = panels.filter(x => x.cid);
  const useSpu = w.useSpuImages !== false && colorPanels.length > 0;
  if (useSpu) {
    await uploadPanels(spuPanels, "SPU");
    const spuDetailN = (spuPanels.find(x => x.kind === "detail")?.files || []).length;
    for (const cid of [...new Set(colorPanels.map(x => x.cid))]) {
      ctx = await HLP.frameCtxId(p);
      const r = await HLP.useSpuImages(p, ctx, cid, { expectDetail: spuDetailN > 0 });
      if (r.ok) {
        console.log(w.name, "USE-SPU-IMAGES", cid, "OK", `main=${r.mainN} detail=${r.detailN}`);
        // 首图必须换成该色表格 SKU 图；列表图同步为该色首图；详情图沿用款图套用结果
        const main = colorPanels.find(x => x.cid === cid && x.kind === "main");
        const list = colorPanels.find(x => x.cid === cid && x.kind === "list");
        await uploadPanels([main, list].filter(Boolean), "COLOR-FIRST");
      } else {
        console.log(w.name, "USE-SPU-IMAGES", cid, "FAIL", r.error, "→ fallback");
        await uploadPanels(colorPanels.filter(x => x.cid === cid), "COLOR-FALLBACK");
      }
    }
  } else {
    await uploadPanels(panels, "ALL");
  }

  for (let round = 0; round < 3; round++) {
    ctx = await HLP.frameCtxId(p);
    const v = await HLP.verifyPanels(p, ctx, panels.map(x => x.id), expected);
    const missing = panels.filter(en => {
      const st = v.panels[en.id];
      return !(st.n === en.files.length && st.broken.length === 0);
    });
    if (!missing.length) { console.log(w.name, "UPLOAD-ALL-OK round=" + round + (useSpu ? " useSpuImages" : "")); return; }
    for (const en of missing) {
      ctx = await HLP.frameCtxId(p);
      await HLP.showImagePanel(p, en.kind, en.cid);
      const abs = en.files.map(f => path.join(dir, f));
      const r = await HLP.uploadPanelImages(p, ctx, en.kind, en.cid, abs, { batch: en.kind !== "list", fillExisting: true });
      console.log(w.name, en.id, r.ok ? "OK" : "FAIL", "n=" + r.n + "/" + r.expected);
    }
  }
  ctx = await HLP.frameCtxId(p);
  const v2 = await HLP.verifyPanels(p, ctx, panels.map(x => x.id), expected);
  if (!v2.allOk) throw new Error("图片面板校验失败:" + JSON.stringify(v2.panels).slice(0, 300));
  console.log(w.name, "UPLOAD-ALL-OK (after retry)");
}

// -------------------- 透明底图（破图自动重试其他候选；全部面板必传） --------------------
// 透明底图是必传项，失败结果会落盘并在调用方阻止保存，避免生成缺图草稿。
// 失败结果写进 work/trans-<name>.json（含 label/status），回填脚本会把它写进上架表备注。
async function doTrans(w, p) {
  const SHOT = BASE + "/work/trans"; await fs.mkdir(SHOT, { recursive: true });
  let pick = {}; try { pick = JSON.parse(await fs.readFile(BASE + "/work/trans-pick.json", "utf8")); } catch (e) {}
  let ctx = await HLP.frameCtxId(p);
  const { sku } = await HLP.getFormState(p, ctx);
  const cids = Object.keys(sku).map(k => k.match(/^\[([^\]]+)\]/)?.[1]).filter((v, i, a) => v && a.indexOf(v) === i);
  const aliasMode = Array.isArray(w.skus);
  const labelOf = (i) => (aliasMode && w.skus[i] && w.skus[i].alias) ? w.skus[i].alias : `颜色${i + 1}`;
  const entries = [{ key: "spu", cid: null, label: "款图" }, ...cids.map((c, i) => ({ key: "sku" + i, cid: c, label: labelOf(i) }))];
  const results = [];
  for (const en of entries) {
    const pid = "panel-bottom" + (en.cid ? "-" + en.cid : "");
    const maxAttempts = en.cid ? Math.max(1, Number(w.transSkuAttempts ?? 3)) : Math.max(1, Number(w.transSpuAttempts ?? 1));
    let ok = false, tried = [];
    for (let round = 0; round < maxAttempts && !ok; round++) {
      ctx = await HLP.frameCtxId(p);
      const pre = await HLP.panelImageState(p, ctx, pid);
      if (pre.n >= 1 && !pre.broken.length) { ok = true; break; }   // 已有正常图，跳过
      if (pre.n > 0) { await HLP.showImagePanel(p, "bottom", en.cid); await HLP.removeAllImages(p, ctx, pid); }
      const g = await HLP.startTransparentGen(p, await HLP.frameCtxId(p), en.cid);
      if (!g.ok) { tried.push("genfail:" + g.error); continue; }
      const wt = await HLP.waitTransparentResult(p, await HLP.frameCtxId(p), 180000);
      if (!wt.ok) { tried.push("waitfail:" + (wt.text || wt.timeout)); continue; }
      if (w.zoomShot === true) { try { await HLP.zoomCandidateShot(p, await HLP.frameCtxId(p), `${SHOT}/${w.name}-${en.key}-r${round}.png`); } catch (e) { console.log(w.name, "zoom-shot-skip", String(e).slice(0, 60)); } }
      // 默认选最后一个候选（产品图，避开中间空白）；可用 trans-pick.json 覆盖
      let idx = pick[w.name + "-" + en.key] !== undefined ? pick[w.name + "-" + en.key] : wt.useBtns - 1;
      if (idx >= wt.useBtns) idx = 0;
      for (let a = 0; a < wt.useBtns; a++) {
        const ci = (idx - a + wt.useBtns * 2) % wt.useBtns;
        const r3 = await HLP.useTransparentCandidate(p, await HLP.frameCtxId(p), ci, en.cid);
        const st = await HLP.panelImageState(p, await HLP.frameCtxId(p), pid);
        tried.push(ci + ":" + st.n + "/" + st.broken.length);
        if (st.n >= 1 && !st.broken.length) { ok = true; break; }
        // 破图：删掉→重新生成再试下一个候选
        await HLP.removeAllImages(p, await HLP.frameCtxId(p), pid);
        await HLP.showImagePanel(p, "bottom", en.cid);
        const g2 = await HLP.startTransparentGen(p, await HLP.frameCtxId(p), en.cid);
        if (!g2.ok) break;
        const w2 = await HLP.waitTransparentResult(p, await HLP.frameCtxId(p), 180000);
        if (!w2.ok) break;
      }
    }
    results.push({ key: en.key, cid: en.cid, label: en.label, status: ok ? "done" : "skip", attempts: maxAttempts, tried });
    console.log(w.name, "TRANS", en.key, en.label, ok ? "DONE" : "SKIP", tried.join(","));
  }
  await fs.writeFile(BASE + "/work/trans-" + w.name + ".json", JSON.stringify(results, null, 1));
  const failed = results.filter((r) => r.status !== "done");
  if (failed.length) {
    const note = "透明底图：" + failed.map((r) => `${r.label}生成失败`).join("；") + (failed.length < results.length ? "；其余已生成" : "");
    console.log(w.name, "TRANS-NOTE", note);
  } else {
    console.log(w.name, "TRANS-NOTE", "透明底图已全部生成");
  }
  return results;
}

// -------------------- 保存串行锁（多标签并行时同一时刻只允许一个标签点保存） --------------------
// 目的：避免两个标签同时提交保存导致后台偶发排队/超时/报错；不同标签的保存自动排成队列。
// 队列中会打印 SAVE-LOCK wait / start +Nms，便于观察排队时长；某款保存失败不影响后续排队。
let __saveChain = Promise.resolve();
let __savePending = 0;
function withSaveLock(name, fn) {
  const tEnq = Date.now();
  const queued = __savePending > 0;
  __savePending++;
  if (queued) console.log(name, "SAVE-LOCK wait (另一标签正在保存)");
  const run = __saveChain.then(async () => {
    if (queued) console.log(name, "SAVE-LOCK start +" + (Date.now() - tEnq) + "ms");
    return fn();
  });
  __saveChain = run.then(() => {}, () => {}).then(() => { __savePending--; });
  return run;
}

// -------------------- save（保存前补勾复选 + 补别名；走保存串行锁） --------------------
async function doSave(w, p) {
  return withSaveLock(w.name, async () => {
    let ctx = await HLP.frameCtxId(p);
  // 复选属性在属性区加载慢时会漏勾 → 保存前再勾一遍，否则报「商品属性必填缺失」
  for (const [a, v] of w.checks) {
    await HLP.ev(p, `(() => { const el=document.querySelector('input[name="desc-checkbox-${a}"][value="${v}"]'); if(el&&!el.checked)el.click(); return 1; })()`, ctx);
    await p.waitForTimeout(60);
  }
  if (Array.isArray(w.skus)) {
    await HLP.ev(p, `(() => { const ins=[...document.querySelectorAll('.color-item input.input-alias')]; ins.forEach((i,idx)=>{ i.value=${JSON.stringify(w.skus.map(s=>s.alias))}[idx] || i.value; i.dispatchEvent(new Event('input',{bubbles:true})); i.dispatchEvent(new Event('change',{bubbles:true})); }); return ins.length; })()`, ctx);
  }
  ctx = await HLP.frameCtxId(p);
    const r = await HLP.saveProduct(p, ctx);
    console.log(w.name, "SAVE", r.ok ? "OK id=" + r.id : "ERR " + r.error);
    return r;
  });
}

// -------------------- 主流程（默认并发 3，支持多标签并行） --------------------
// 可选：BASE/relist-pool.json → { "concurrency": 3 }
//   - 默认并发 = min(3, 款数)：多款自动开 N-1 个新标签（连 PAGE_LABEL 共 N 个），按 names 共享队列并行；
//     单款仍 1 个标签；想串行写 concurrency:1；上限 4（页面总数别超 5~6 个，含列表页）
//   - 并行时「保存」走 withSaveLock 串行锁：同一时刻只有一个标签在点保存，其余排队等（日志 SAVE-LOCK wait / start）
//   - 结果写 work/one-shot-results.json：{ name: { ok, id, error } }
const argName = process.argv.slice(1).find((x) => !x.startsWith("-") && !x.includes("file:") && !x.includes("import(") && !/\.mjs$/i.test(x));
let names = argName ? [argName] : [];
if (!names.length) {
  try { names = JSON.parse(await fs.readFile(BASE + "/relist-run.json", "utf8")).names; } catch (e) {}
}
if (!names.length) { console.log("需传商品名参数，如 ... -- P1，或准备 relist-run.json"); process.exit(1); }

let pool = {};
try { pool = JSON.parse(await fs.readFile(BASE + "/relist-pool.json", "utf8")); } catch (e) {}
const defaultConc = Math.min(3, names.length);
const conc = Math.max(1, Math.min(5, Number(pool.concurrency || defaultConc) | 0));
const task = await getTask();
const pages = [task.page(PAGE_LABEL)];
for (let k = 1; k < conc; k++) { try { pages.push(await task.newPage()); } catch (e) { console.log("POOL newPage fail", String(e).slice(0, 80)); } }
console.log("POOL pages=" + pages.map((x) => x.label).join(","), "names=" + names.join(","), "concurrency=" + conc);

const resultsPath = BASE + "/work/one-shot-results.json";
const oneShotResults = {};
try { Object.assign(oneShotResults, JSON.parse(await fs.readFile(resultsPath, "utf8"))); } catch (e) {}
async function saveOneShotResult(name, obj) {
  oneShotResults[name] = obj;
  try { await fs.mkdir(BASE + "/work", { recursive: true }); await fs.writeFile(resultsPath, JSON.stringify(oneShotResults, null, 1)); } catch (e) {}
}

// 店铺守卫（2026-12-20 实测）：新标签/切店后默认店铺可能不是目标店（类目树完全不同：优奇有母婴用品，艾莱佳只有日用家居）。
// targetStore 来自 relist-store.json {"store":"优奇玩具专营店"} 或 relist-pool.json 的 store 字段；
// 没有配置就跳过（旧行为，自己确保店铺对）。切店是账号会话级、所有标签共享，所以用串行链避免多标签同时切。
let targetStore = String(pool.store || "").trim();
if (!targetStore) {
  try { targetStore = String((JSON.parse(await fs.readFile(BASE + "/relist-store.json", "utf8")) || {}).store || "").trim(); } catch (e) {}
}
let __storeChain = Promise.resolve();
async function ensureStore(p, tag) {
  if (!targetStore) return;
  const job = async () => {
    let cur = "";
    try { cur = await HLP.getStore(p); } catch (e) {}
    if (!cur) {
      // 新标签停在 about:blank / 新标签页 → 先到商家后台列表页再读店铺
      try {
        await p.goto("https://store.vip.com/index#/pos-mp/product/toQueryProductList");
        await p.waitForTimeout(2500);
        cur = await HLP.getStore(p);
      } catch (e) {}
    }
    if (cur === targetStore) return;
    for (let i = 0; i < 3; i++) {
      try {
        const r = await HLP.switchStore(p, targetStore);
        console.log(tag, "STORE-SWITCH", cur || "?", "->", r.ok ? r.after : ("FAIL(" + cur + ")"));
        if (r.ok) { await p.goto("https://store.vip.com/index#/pos-mp/product/toQueryProductList"); await p.waitForTimeout(2000); return; }
      } catch (e) { console.log(tag, "STORE-SWITCH-ERR", String(e).slice(0, 120)); }
      await p.waitForTimeout(1500);
      try { cur = await HLP.getStore(p); } catch (e) {}
      if (cur === targetStore) return;
    }
    console.log(tag, "STORE-STILL-WRONG", cur || "?", "want", targetStore);
  };
  const run = __storeChain.then(job, job);
  __storeChain = run.then(() => {}, () => {});
  return run;
}
if (targetStore) { console.log("STORE target=" + targetStore); await ensureStore(pages[0], "INIT"); }

let qi = 0;
const nextName = () => names[qi++];
async function runOne(p, nm) {
  const w = cfg.workers.find((x) => x.name === nm);
  if (!w) { console.log("SKIP 找不到配置", nm); return; }
  try {
    await ensureControl();
    await ensureStore(p, nm);
    try { await p.dismissDialog(); } catch (e) {}
    await doFill(w, p);
    await ensureControl();
    await doUpload(w, p);
    await ensureControl();
    const trans = await doTrans(w, p);
    const transFailed = trans.filter(x => x.status !== "done");
    if (transFailed.length) throw new Error("透明底图未全部成功，停止保存: " + transFailed.map(x => x.label).join("、"));
    await ensureControl();
    const r = await doSave(w, p);
    await saveOneShotResult(nm, { ok: !!r.ok, id: r.id || "", error: r.error || "", at: new Date().toISOString() });
    console.log("ONE-SHOT-DONE", nm, r.ok ? "OK" : "FAIL", r.id || "");
    return;
  } catch (e) {
    await saveOneShotResult(nm, { ok: false, id: "", error: String(e).slice(0, 300), at: new Date().toISOString() });
    console.log("ONE-SHOT-FAIL", nm, String(e).slice(0, 400));
  }
  // 失败后把该标签带回列表页（清掉脏表单/弹窗），免得影响下一款
  try { await p.dismissDialog(); } catch (e) {}
  try { await p.goto("https://store.vip.com/index#/pos-mp/product/toQueryProductList"); await p.waitForTimeout(2500); } catch (e) {}
}
async function lane(p) {
  while (qi < names.length) { const nm = nextName(); if (nm === undefined) break; await runOne(p, nm); }
}
await Promise.all(pages.map(lane));
for (let k = 1; k < pages.length; k++) { try { await pages[k].close(); } catch (e) {} }   // 关闭并行新增的临时标签，保留 PAGE_LABEL
console.log("ONE-SHOT-POOL-DONE");
