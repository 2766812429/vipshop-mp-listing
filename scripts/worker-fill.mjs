// ⚠️ 已不推荐（2026-12-20）：并行上架请用 worker-one-shot.mjs + relist-pool.json（内含全部修复与开关）；本模板仅保留备查。
// ============================================================================
// 多标签并行上架 worker 模板（2026-12-17 实战验证：2 tab 并行跑 3 个商品）
//  配套文件（放在你的工作目录，如 H:/xxx/work/vip/）：
//    relist-cfg.json   商品配置数组 workers[]，字段见下
//    relist-run.json   {"names":["P1","P2"]}   本次要跑的 worker（按名）
//    relist-tabs.json  {"P1":"p23","P2":"p24"}  自动记录/维护 tab 标签；复用已保存 tab 做下一单时手动写（如 "P3":"p24"）
//  使用顺序：worker-fill.mjs → worker-upload.mjs → 透明底图（H.startTransparentGen/...）→ worker-save.mjs
//  worker 字段：name, dir(图片目录名，product-images 下), cat:[一级,二级,三级], brand(下拉文本), title, osn, sub, area,
//    checks:[[attrId,optionId],...], texts:{placeholder:值}, selectsNth:{"0":"国产","1":"卡通"} 或 selectsClass:{"required-class-3218":"有",...},
//    selectsCustom:{"1":"珊瑚绒"}（下拉选「其他」时的自定义值，不填会报「其他必须填写自定义值」）
//    颜色二选一：
//      标准色模式 colors:[[colorId,商家编码],...] + size:"9246" + sku:{mps,vps,inv}
//      别名色模式 skus:[{code,alias,vps},...]（本店只有「其他颜色」3119 时用；逐 SKU 价格，市场价自动=vps×2）；
//        alias 建议「颜色+品类」如"紫色毛巾"；每加一个颜色会先改别名再Tab，size 可省略自动读第一个按钮
//    图片文件清单见 worker-upload.mjs
//  【注意】更推荐直接用 worker-one-shot.mjs（含上传自动补传/透明图破图重试/保存前补勾属性等全部修复）
//  跑法：ego-browser nodejs -e "await import('file:///.../scripts/worker-fill.mjs')"（先改下面 base/SPACE）
// ============================================================================
const H = await import("file:///C:/Users/27668/.gemini/config/skills/vipshop-mp-listing/scripts/vip-helpers.mjs");
const fs = await import("node:fs/promises");
const base = "<改成你的工作目录>"; // 放 relist-cfg.json / relist-run.json / relist-tabs.json 的目录
const cfg = JSON.parse(await fs.readFile(base + "/relist-cfg.json", "utf8"));
const run = JSON.parse(await fs.readFile(base + "/relist-run.json", "utf8"));
let tabsMap = {};
try { tabsMap = JSON.parse(await fs.readFile(base + "/relist-tabs.json", "utf8")); } catch (e) {}
const s = await listTaskSpaces();
const SPACE = "<任务空间名>"; // 如 vip-listing-1217
const entry = s.find(x => x.name === SPACE);
if (!entry) throw new Error("找不到任务空间：" + SPACE);
const task = entry.ownership === "user" ? await claimTaskSpace(SPACE)
  : entry.ownership === "agentDelegatedToUser" ? await takeOverTaskSpace(SPACE)
  : await useTaskSpace(SPACE);

const esc = (s) => s.replace(/[\[\]]/g, (m) => "\\" + m);

async function fillOne(w) {
  let pg = w.tab ? task.page(w.tab) : (tabsMap[w.name] ? task.page(tabsMap[w.name]) : null);
  if (!pg) { pg = await task.newPage(); tabsMap[w.name] = pg.label; }
  await fs.writeFile(base + "/relist-tabs.json", JSON.stringify(tabsMap));
  let ctx = await H.openAddPage(pg);
  ctx = await H.pickCategory(pg, w.cat[0], w.cat[1], w.cat[2]);
  console.log(w.name, "category ok:", await H.ev(pg, `(document.querySelector('#categoryName')?.innerText||'').trim()`, ctx));
  // basic
  await H.ev(pg, `(() => { const sel = document.querySelector('select[name="brandId"]'); sel.value = ${JSON.stringify(w.brandId || "")}; return 1; })()`, ctx).catch(() => {});
  await pg.selectOption('loc=css:select[name="brandId"]', { label: w.brand });
  await pg.waitForTimeout(400);
  await pg.fill('loc=css:input#title', w.title);
  await pg.fill('loc=css:input#vendorOsn', w.osn);
  await pg.fill('loc=css:input#subTitle', w.sub);
  await pg.fill('loc=css:input#areaOutput', w.area);
  // checkboxes
  for (const [a, v] of w.checks) {
    await pg.click(`loc=css:input[name="desc-checkbox-${a}"][value="${v}"]`);
    await pg.waitForTimeout(180);
  }
  // desc texts
  for (const [ph, val] of Object.entries(w.texts)) await pg.fill(`loc=css:input[placeholder="${ph}"]`, val);
  // selects
  if (w.selectsNth) for (const [nth, label] of Object.entries(w.selectsNth)) await pg.selectOption(`loc=css:select[name="desc-select"] >> nth=${nth}`, { label }).catch(() => {});
  if (w.selectsClass) for (const [cls, label] of Object.entries(w.selectsClass)) await pg.selectOption(`loc=css:select[name="desc-select"].${cls}`, { label }).catch(() => {});
  // 下拉选「其他」时的自定义值（如干发帽材质=其他→珊瑚绒），不填保存会报「其他必须填写自定义值」
  if (w.selectsCustom) for (const [nth, val] of Object.entries(w.selectsCustom)) {
    await H.ev(pg, `(() => {
      const sel=[...document.querySelectorAll('select[name=desc-select]')][${nth}]; if(!sel) return 0;
      let box=sel.closest('.form-group')||sel.parentElement.parentElement;
      let inp=box.querySelector('input[placeholder*=自定义]');
      if(!inp){let n=sel;for(let i=0;i<5&&!inp;i++){n=n.parentElement;if(n)inp=n.querySelector('input[placeholder*=自定义]');}}
      if(inp){inp.value=${JSON.stringify(val)};inp.dispatchEvent(new Event('input',{bubbles:true}));
        inp.dispatchEvent(new Event('change',{bubbles:true}));inp.dispatchEvent(new Event('blur',{bubbles:true}));return 1;} return 0;
    })()`, ctx);
  }
  // colors：别名模式(skus)与标准色模式(colors)二选一
  const aliasMode = Array.isArray(w.skus);
  if (aliasMode) {
    // 关键：每加一个「其他颜色」必须先改好别名并 Tab blur，才能加下一个（否则第3个加不上）
    for (let idx = 0; idx < w.skus.length; idx++) {
      await pg.click('loc=css:input#input_color'); await pg.waitForTimeout(500);
      await pg.click(`loc=css:#panel-body-color button[id="${w.colorBtn || '3119'}"]`); await pg.waitForTimeout(600);
      const n = +(await H.ev(pg, `document.querySelectorAll('.color-item').length`, ctx));
      if (n !== idx + 1) throw new Error("颜色添加失败 期望" + (idx+1) + " 实际" + n);
      const loc = `loc=css:.color-item input.input-alias >> nth=${idx}`;
      await pg.fill(loc, w.skus[idx].alias); await pg.press(loc, 'Tab'); await pg.waitForTimeout(300);
    }
  } else {
    for (const c of w.colors) {
      await pg.click('loc=css:input#input_color'); await pg.waitForTimeout(600);
      await pg.click(`loc=css:#panel-body-color button[id="${c[0]}"]`); await pg.waitForTimeout(500);
    }
  }
  // 收起颜色面板：真实点击标题框（毛巾类标准色面板会遮挡规格输入，勿用 input_color toggle）
  await pg.click('loc=css:input#title'); await pg.waitForTimeout(350);
  // size：优先 w.size，否则动态读第一个非 -1 按钮（毛巾=11813 / 干发帽=9246 / 书包有 S/M/L）
  await pg.click('loc=css:input#input_size'); await pg.waitForTimeout(600);
  const sizeId = w.size || await H.ev(pg, `(() => { const bs=[...document.querySelectorAll('#panel-body-size button')]; const b=bs.find(x=>x.id&&x.id!=='-1'); return b?b.id:''; })()`, ctx);
  if (!sizeId) throw new Error("找不到规格按钮");
  await pg.click(`loc=css:#panel-body-size button[id="${sizeId}"]`); await pg.waitForTimeout(700);
  ctx = await H.frameCtxId(pg);
  // SKU rows
  const rows = JSON.parse(await H.ev(pg, `JSON.stringify([...document.querySelectorAll('#color-size-tbody tr')].map(tr => ({ cid: tr.querySelector('td[data-cid]')?.getAttribute('data-cid')||'', sid: tr.querySelector('td[data-sid]')?.getAttribute('data-sid')||'' })).filter(r => r.cid && r.sid))`, ctx));
  if (rows.length !== (aliasMode ? w.skus.length : w.colors.length)) throw new Error("SKU行数不符 " + rows.length);
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    let code, mps, vps, inv;
    if (aliasMode) {
      const s = w.skus[i];
      code = s.code; vps = s.vps;
      mps = (Math.round(parseFloat(s.vps) * 2 * 100) / 100).toFixed(1);
      inv = s.inv || "100";
    } else {
      const colorId = r.cid.split("_")[0];
      const found = w.colors.find(c => c[0] === colorId);
      code = found ? found[1] : "";
      mps = w.sku.mps; vps = w.sku.vps; inv = w.sku.inv;
    }
    const k = `[${r.cid}]-[${r.sid}]`;
    await pg.fill('loc=css:input#' + esc("bc-" + k), code);
    await pg.fill('loc=css:input#' + esc("mps-" + k), mps);
    await pg.fill('loc=css:input#' + esc("vps-" + k), vps);
    await pg.fill('loc=css:input#' + esc("inv-" + k), inv);
    await pg.waitForTimeout(120);
  }
  // verify summary
  const sum = JSON.parse(await H.ev(pg, `(() => {
    const g = id => document.getElementById(id)?.value ?? null;
    const out = { brand: document.querySelector('select[name=brandId]').options[document.querySelector('select[name=brandId]').selectedIndex].text, title: g('title'), osn: g('vendorOsn'), sub: g('subTitle'), area: g('areaOutput') };
    out.checked = [...document.querySelectorAll('input[type=checkbox]:checked')].map(c => c.name + '=' + c.value).filter(n => n.includes('desc-checkbox'));
    out.selects = [...document.querySelectorAll('select[name="desc-select"]')].map(s => s.options[s.selectedIndex].textContent.trim()).join(',');
    out.descTexts = [...document.querySelectorAll('input[name="desc-text"]')].filter(i => i.offsetParent !== null).map(i => (i.placeholder || '') + '=' + i.value).filter(t => !t.endsWith('='));
    out.sku = {};
    for (const tr of document.querySelectorAll('#color-size-tbody tr')) { const cid = tr.querySelector('td[data-cid]')?.getAttribute('data-cid'), sid = tr.querySelector('td[data-sid]')?.getAttribute('data-sid'); if (!cid || !sid) continue; const k = '[' + cid + ']-[' + sid + ']'; out.sku[k] = [g('bc-' + k), g('mps-' + k), g('vps-' + k), g('inv-' + k)].join(' / '); }
    return JSON.stringify(out);
  })()`, ctx));
  console.log(w.name, "FILLED", JSON.stringify(sum));
  return sum;
}

const names = run.names;
const res = await Promise.all(names.map(async (nm) => {
  const w = cfg.workers.find(x => x.name === nm);
  try { await fillOne(w); return "OK " + nm; } catch (e) { console.log("FAIL", nm, String(e).slice(0, 400)); return "FAIL " + nm; }
}));
console.log("RESULT:", JSON.stringify(res), "tabs:", JSON.stringify(tabsMap));
