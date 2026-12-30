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
//    colors:[[colorId,商家编码],...], colorSkuFiles:["sku-01.jpg",...]（与 colors 同序）
//    displayFiles 与 detailFiles 见 worker-upload.mjs；保存前核对每个面板的张数
//  跑法：ego-browser nodejs -e "await import('file:///.../scripts/worker-save.mjs')"（先改下面 base/SPACE）
// ============================================================================
const H = await import("file:///C:/Users/27668/.gemini/config/skills/vipshop-mp-listing/scripts/vip-helpers.mjs");
const fs = await import("node:fs/promises");
const base = "<改成你的工作目录>"; // 放 relist-cfg.json / relist-run.json / relist-tabs.json 的目录
const cfg = JSON.parse(await fs.readFile(base + "/relist-cfg.json", "utf8"));
const run = JSON.parse(await fs.readFile(base + "/relist-run.json", "utf8"));
const tabsMap = JSON.parse(await fs.readFile(base + "/relist-tabs.json", "utf8"));
const SPACE = "<任务空间名>"; // 如 vip-listing-1217
const task = await useTaskSpace(SPACE);

async function saveOne(w) {
  const pg = task.page(tabsMap[w.name]);
  let ctx = await H.frameCtxId(pg);
  const { sku } = await H.getFormState(pg, ctx);
  const imagePanels = await H.listingImagePanels(w, sku);
  const transparent = imagePanels.filter(panel => panel.kind === "main")
    .map(panel => `panel-bottom${panel.cid ? "-" + panel.cid : ""}`);
  const panels = [...imagePanels.map(panel => panel.id), ...transparent];
  const expected = Object.fromEntries(imagePanels.map(panel => [panel.id, panel.files.length]));
  const v = await H.verifyPanels(pg, ctx, panels, expected);
  console.log(w.name, "verify:", v.allOk ? "ALL-OK" : "VERIFY-FAILED", JSON.stringify(v.panels));
  if (!v.allOk) return w.name + ": verify failed";
  // 关键：复选属性在属性区加载慢时会漏勾（尤其「功能」），保存前再勾一遍，否则报「商品属性必填缺失」
  for (const [a, val] of w.checks) {
    await H.ev(pg, `(() => { const el=document.querySelector('input[name="desc-checkbox-${a}"][value="${val}"]'); if(el&&!el.checked)el.click(); return 1; })()`, ctx);
    await pg.waitForTimeout(60);
  }
  // 别名色模式：保存前重写别名，确保 SKU 表的 color-item 别名生效
  if (Array.isArray(w.skus)) {
    await H.ev(pg, `(() => { const ins=[...document.querySelectorAll('.color-item input.input-alias')]; ins.forEach((i,idx)=>{ i.value=${JSON.stringify(w.skus.map(s=>s.alias))}[idx] || i.value; i.dispatchEvent(new Event('input',{bubbles:true})); i.dispatchEvent(new Event('change',{bubbles:true})); }); return ins.length; })()`, ctx);
  }
  const r = await H.saveProduct(pg, ctx);
  console.log(w.name, "save:", JSON.stringify(r));
  try { ctx = await H.frameCtxId(pg); console.log(w.name, "url:", await H.ev(pg, "location.href", ctx)); } catch (e) {}
  return w.name + ":" + (r.ok ? "OK id=" + r.id : "ERR " + r.error);
}
const res = await Promise.all(run.names.map(async (nm) => { try { return await saveOne(cfg.workers.find(x => x.name === nm)); } catch (e) { return nm + ":ERR " + String(e).slice(0, 200); } }));
console.log("SAVE-RESULT:", JSON.stringify(res));
