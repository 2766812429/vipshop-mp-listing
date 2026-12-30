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
//    colors:[[colorId,商家编码],...], colorSkuFiles:["sku-01.jpg",...]（与 colors 同序，文件在 prepared/sku/）
//    displayFiles:["main/main-01.jpg",...], detailFiles:["detail/detail-01.jpg",...]（相对 prepared/，按审核后顺序）
//    size:"9246", sku:{mps,vps,inv}；旧配置 mainDir:"main"|"square", details:24 仍可读取
//  跑法：ego-browser nodejs -e "await import('file:///.../scripts/worker-upload.mjs')"（先改下面 base/IMG/SPACE）
//  【注意】上传偶发失败需「清空面板重传」时，用 worker-one-shot.mjs 的 doUpload（自带最多3轮补传）更稳。
// ============================================================================
const H = await import("file:///C:/Users/27668/.gemini/config/skills/vipshop-mp-listing/scripts/vip-helpers.mjs");
const fs = await import("node:fs/promises");
const path = await import("node:path");
const base = "<改成你的工作目录>"; // 放 relist-cfg.json / relist-run.json / relist-tabs.json 的目录
const cfg = JSON.parse(await fs.readFile(base + "/relist-cfg.json", "utf8"));
const run = JSON.parse(await fs.readFile(base + "/relist-run.json", "utf8"));
const tabsMap = JSON.parse(await fs.readFile(base + "/relist-tabs.json", "utf8"));
const SPACE = "<任务空间名>"; // 如 vip-listing-1217
const task = await useTaskSpace(SPACE);
const IMG = "<改成 product-images 目录>"; // 如 H:/xxx/work/product-images

async function uploadOne(w) {
  const pg = task.page(tabsMap[w.name]);
  const ctx = await H.frameCtxId(pg);
  const { sku } = await H.getFormState(pg, ctx);
  const panels = await H.listingImagePanels(w, sku);
  const dir = path.resolve(IMG, w.dir);
  for (const file of new Set(panels.flatMap(panel => panel.files))) {
    const absolute = path.join(dir, file);
    const stat = await fs.stat(absolute).catch(error => {
      if (error.code === "ENOENT") throw new Error("缺少图片：" + absolute);
      throw error;
    });
    if (!stat.isFile() || stat.size === 0) throw new Error("图片文件无效：" + absolute);
  }
  const panelIds = panels.map(panel => panel.id);
  const empty = await H.verifyPanels(pg, ctx, panelIds, Object.fromEntries(panelIds.map(id => [id, 0])));
  if (!empty.allOk) throw new Error("图片面板已有图片或未找到，先核对面板：" + JSON.stringify(empty.panels));

  let retries = 0;
  for (const { id, kind, cid, files } of panels) {
    if (!files.length) continue;
    await H.showImagePanel(pg, kind, cid);
    const result = await H.uploadPanelImages(pg, ctx, kind, cid, files.map(file => path.join(dir, file)));
    console.log(w.name, id, JSON.stringify(result));
    if (!result.ok) throw new Error("上传未完成，请核对图片面板：" + id);
    retries += result.retries;
  }
  console.log(w.name, "UPLOAD-DONE", "panels=" + panels.length, "retries=" + retries);
  return true;
}

const res = await Promise.all(run.names.map(async (nm) => {
  try { const ok = await uploadOne(cfg.workers.find(x => x.name === nm)); return nm + ":" + ok; }
  catch (e) { console.log("FAIL", nm, String(e).slice(0, 400)); return nm + ":ERR"; }
}));
console.log("RESULT:", JSON.stringify(res));
