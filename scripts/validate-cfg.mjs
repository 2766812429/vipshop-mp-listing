#!/usr/bin/env node
// ============================================================================
// relist 配置预检（上架前跑一遍，30 秒内把配置错误挡在开始前）
//   用法：node validate-cfg.mjs "<工作目录>"     （目录下有 relist-cfg.json / product-images/）
//   退出码：0 = 通过（可有警告）；1 = 有错误，别开跑
//   检查：字段完整性 / 别名 vs 标准色模式 / 价格=唯品价×2 / 库存 /
//         图片清单文件是否存在与上限(展示≤12/详情≤50) / 手表售后必填 / 电话格式 / 自定义值 id 形态 /
//         透明图与详情面板开关 / relist-run.json 的 names 是否都在配置里 / 并行度 /
//         任何字段值含 TODO（table-to-config 生成的未填项）一律 ERR
// ============================================================================
import fs from "node:fs";
import path from "node:path";

const base = process.argv[2] || process.cwd();
const errs = [], warns = [], oks = [];
const E = (m) => errs.push(m), W = (m) => warns.push(m);
const cfgPath = path.join(base, "relist-cfg.json");
if (!fs.existsSync(cfgPath)) { console.error("找不到 " + cfgPath); process.exit(1); }
let cfg;
try { cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8")); } catch (e) { console.error("relist-cfg.json 不是合法 JSON: " + e.message); process.exit(1); }
const workers = cfg.workers || [];
const names = new Set();
const BRAND_WORDS = ["HELLO KITTY", "HELLOKITTY", "迪士尼", "DISNEY", "凯蒂猫"];
const COLOR_WORDS = ["红色", "粉色", "蓝色", "黑色", "白色", "紫色", "绿色", "黄色", "橙色", "花色"];
const TEL_OK = /^0\d{2}-\d{8}$/;

for (const w of workers) {
  const tag = w.name || "(无名)";
  if (!w.name) E(tag + ": 缺 name");
  else if (names.has(w.name)) E(tag + ": name 重复"); else names.add(w.name);
  // table-to-config 生成骨架里的 TODO 必须补完才能开跑（任何字段值含 TODO 都报错）
  {
    const todoPaths = [];
    (function walk(v, p) {
      if (typeof v === "string") { if (/\bTODO\b/.test(v)) todoPaths.push(p); }
      else if (Array.isArray(v)) v.forEach((x, i) => walk(x, p + "[" + i + "]"));
      else if (v && typeof v === "object") for (const k of Object.keys(v)) { if (k.startsWith("_")) continue; walk(v[k], p ? p + "." + k : k); }
    })(w, "");
    for (const t of todoPaths) E(tag + ": 未填 TODO → " + t);
  }
  if (!Array.isArray(w.cat) || w.cat.length !== 3 || w.cat.some((x) => !x)) E(tag + ": cat 必须是 [一级,二级,三级]");
  if (!w.brand) E(tag + ": 缺 brand");
  if (!w.title) E(tag + ": 缺 title");
  else {
    if ([...w.title].length > 30) E(tag + ": title 超过 30 字（" + [...w.title].length + "）");
    for (const bw of BRAND_WORDS) if (w.title.toUpperCase().includes(bw.toUpperCase())) W(tag + ": title 含品牌词「" + bw + "」，后台会自动拼品牌，建议去掉");
    for (const cw of COLOR_WORDS) if (w.title.includes(cw)) W(tag + ": title 含颜色词「" + cw + "」，按规范标题不写颜色");
  }
  if (!w.osn) E(tag + ": 缺 osn(款号)");
  if (w.sub && [...w.sub].length > 10) E(tag + ": sub 副标题超过 10 字（" + [...w.sub].length + "）");
  if (!w.area) W(tag + ": 缺 area（默认建议 中国大陆）");
  if (w.checks !== undefined && (!Array.isArray(w.checks) || w.checks.some((p) => !Array.isArray(p) || p.length !== 2))) E(tag + ": checks 应为 [[attrId,optionId],...]");
  if (w.customs) for (const k of Object.keys(w.customs)) if (!/^(singleAttr|multiAttr)_\d+_\d+$/.test(k)) E(tag + ": customs 的 key 应为 singleAttr_<attrId>_<optionId> 或 multiAttr_<attrId>_<optionId>，实际：" + k);

  // ---- SKU 模式 ----
  const aliasMode = Array.isArray(w.skus);
  let colors = Array.isArray(w.colors) ? w.colors : [];
  if (aliasMode) {
    if (!w.skus.length) E(tag + ": skus 为空");
    const aliases = new Set();
    for (const [i, s] of w.skus.entries()) {
      if (!s.code) E(tag + ": skus[" + i + "] 缺 code");
      else if ([...String(s.code)].length > 40) W(tag + ": skus[" + i + "].code 超过 40 字符（" + [...String(s.code)].length + "），部分下游 ERP/打单系统可能无法识别：" + s.code);
      if (!s.alias) E(tag + ": skus[" + i + "] 缺 alias");
      else if (aliases.has(s.alias)) E(tag + ": skus alias 重复：" + s.alias); else aliases.add(s.alias);
      if (!s.vps || isNaN(Number(s.vps))) E(tag + ": skus[" + i + "] vps 不是数字：" + s.vps);
    }
    if (!colors.length) W(tag + ": 别名模式没给 colors（新 helper 会自动从 skus 派生 [alias,code]；旧 helper 会报错）");
    else if (colors.length !== w.skus.length) E(tag + ": colors 长度(" + colors.length + ") 与 skus(" + w.skus.length + ") 不一致");
    if (w.colorSkuFiles && w.colorSkuFiles.length !== w.skus.length) E(tag + ": colorSkuFiles 数量应与 skus 一致");
  } else {
    if (!colors.length) E(tag + ": 缺 colors（或 skus）");
    for (const [i, c] of colors.entries()) {
      const code = Array.isArray(c) ? c[1] : null;
      if (code && [...String(code)].length > 40) W(tag + ": colors[" + i + "] 商家编码超过 40 字符（" + [...String(code)].length + "），部分下游 ERP/打单系统可能无法识别：" + code);
    }
    if (w.colorSkuFiles && w.colorSkuFiles.length !== colors.length) E(tag + ": colorSkuFiles(" + w.colorSkuFiles.length + ") 与 colors(" + colors.length + ") 数量不一致");
    if (colors.length && (!w.colorSkuFiles || !w.colorSkuFiles.length)) W(tag + ": 未写 colorSkuFiles，新 helper 默认用 sku-01..0N");
    const s = w.sku || {};
    if (!s.vps || isNaN(Number(s.vps))) E(tag + ": sku.vps 缺失或非数字");
    else {
      if (s.mps !== undefined && Math.abs(Number(s.mps) - Number(s.vps) * 2) > 0.011 * Math.max(1, Number(s.vps))) W(tag + ": sku.mps=" + s.mps + " 与 唯品价×2=" + (Number(s.vps) * 2).toFixed(1) + " 不一致");
      if (s.mps === undefined) W(tag + ": 未写 sku.mps，one-shot 会按 vps×2 回退");
    }
    if (s.inv !== undefined && (!Number.isFinite(Number(s.inv)) || Number(s.inv) < 0)) E(tag + ": sku.inv 无效：" + s.inv);
  }

  // ---- 图片清单 ----
  const dir = path.join(base, "product-images", tag, "prepared");
  const hasLists = w.displayFiles !== undefined || w.detailFiles !== undefined;
  if (!hasLists) { W(tag + ": 未写 displayFiles/detailFiles（走旧 mainDir/details 模式）"); }
  else {
    if (!Array.isArray(w.displayFiles) || !Array.isArray(w.detailFiles)) E(tag + ": displayFiles 与 detailFiles 必须同时给出数组");
    else {
      const MAX_IMG = 3 * 1024 * 1024; // 3MB = 3145728 字节（与平台 3M 上限精确对齐，2026-12-24 校准）
      for (const f of w.displayFiles) {
        const fp = path.join(dir, f);
        if (!fs.existsSync(fp)) E(tag + ": 展示图文件不存在 prepared/" + f);
        else if (fs.statSync(fp).size > MAX_IMG) E(tag + ": 展示图超过 3MB → prepared/" + f + " (" + Math.round(fs.statSync(fp).size / 1024) + "KB)");
      }
      for (const f of w.detailFiles) {
        const fp = path.join(dir, f);
        if (!fs.existsSync(fp)) E(tag + ": 详情图文件不存在 prepared/" + f);
        else if (fs.statSync(fp).size > MAX_IMG) E(tag + ": 详情图超过 3MB → prepared/" + f + " (" + Math.round(fs.statSync(fp).size / 1024) + "KB)");
      }
      const skuCount = aliasMode ? w.skus.length : colors.length;
      const skuFiles = w.colorSkuFiles && w.colorSkuFiles.length ? w.colorSkuFiles : colors.map((_, i) => "sku-" + String(i + 1).padStart(2, "0") + ".jpg");
      for (const f of skuFiles) {
        const fp = path.join(dir, "sku", f);
        if (!fs.existsSync(fp)) E(tag + ": SKU 图文件不存在 prepared/sku/" + f);
        else if (fs.statSync(fp).size > MAX_IMG) E(tag + ": SKU 图超过 3MB → prepared/sku/" + f + " (" + Math.round(fs.statSync(fp).size / 1024) + "KB)");
      }
      const uniq = (a) => [...new Set(a.map((x) => x.toLowerCase()))];
      const mainsMax = uniq([skuFiles[0], ...w.displayFiles]).length;
      if (mainsMax > 12) E(tag + ": 展示图（SKU首图+displayFiles 去重）=" + mainsMax + " 超过 12 张上限");
      if (w.detailFiles.length > 50) E(tag + ": 详情图 " + w.detailFiles.length + " 张超过 50 张上限");
      if (w.detailFiles.length > 0 && w.detailOnColorPanels === false) W(tag + ": detailOnColorPanels=false → 色图面板不传详情；实测休闲玩具别名色款保存会报「色图【…】：商品详情图不能为空!」→ 遇到就去掉该开关重跑（2026-12-20 实测）");
      if (w.detailFiles.length === 0) W(tag + ": 无详情图（选填；只上展示图）");
      if (skuFiles.length && w.colorSkuFiles === undefined) W(tag + ": 未写 colorSkuFiles，按默认 sku-01.. 检查");
    }
  }

  // ---- 类目特有 ----
  const catStr = (w.cat || []).join("/");
  if (catStr.includes("儿童手表")) {
    const a = w.afterSale;
    if (!a) E(tag + ": 儿童手表类目必须配置 afterSale（售后维修信息：days/nature/cert/maint/contact/tel）");
    else {
      // 2026-12-21：手表售后改为选手表模板（useTmpl:true）自动填充，模板自带手机号售后电话
      // 18132629856，不走手填格式校验；仅回退手填（useTmpl 未开）时才要求 0xx-xxxxxxxx 固话格式
      if (!a.useTmpl) {
        for (const k of ["days", "nature", "cert", "maint", "contact", "tel"]) if (!a[k]) E(tag + ": afterSale 缺 " + k);
        if (a.days && !/^[1-9]\d*$/.test(String(a.days))) E(tag + ": afterSale.days 必须正整数");
        if (a.tel && !TEL_OK.test(String(a.tel))) E(tag + ": afterSale.tel「" + a.tel + "」可能被后台判格式错误（后台只认 0xx-xxxxxxxx 形式，如 020-31700846）");
      }
    }
    if (!w.texts || !w.texts["执行标准"]) W(tag + ": 儿童手表别漏 执行标准（通用 GB/T 6044-2016）");
    if (!w.texts || w.texts["进网许可证号"] === undefined) W(tag + ": 儿童手表别漏 进网许可证号（通用填 无）");
  }
  if (catStr.includes("手办")) { if (!w.texts || !w.texts["执行标准"]) W(tag + ": 手办/模型 别漏 执行标准（通用 GB 6675.1-2014）"); }
  if (w.size && String(w.size) !== "9246" && !/毛巾|面巾/.test(catStr)) W(tag + ": size=" + w.size + " 不是 9246 均码，确认是否故意");
  if (!w.size && !/毛巾|面巾/.test(catStr)) oks.push(tag + ": size 未写（默认优先后台 9246 均码）");
}

// ---- run / pool ----
try {
  const run = JSON.parse(fs.readFileSync(path.join(base, "relist-run.json"), "utf8"));
  const miss = (run.names || []).filter((n) => !names.has(n));
  if (miss.length) E("relist-run.json 的 names 在 cfg 里找不到：" + miss.join(","));
  else oks.push("relist-run.json names 全部命中 cfg（" + (run.names || []).length + " 个）");
} catch (e) { W("没有 relist-run.json 或不是合法 JSON（跑之前要准备 names）"); }
try {
  const pool = JSON.parse(fs.readFileSync(path.join(base, "relist-pool.json"), "utf8"));
  if (pool.concurrency && (pool.concurrency < 1 || pool.concurrency > 4)) W("relist-pool.json concurrency=" + pool.concurrency + "，建议 2~3（最大 4）");
} catch (e) {}

// ---- 输出 ----
console.log("== validate-cfg: " + workers.length + " workers @ " + base);
for (const m of oks) console.log("  ok  " + m);
for (const m of warns) console.log("  WARN " + m);
for (const m of errs) console.log("  ERR  " + m);
console.log("== " + (errs.length ? "FAIL" : "PASS") + "：errors=" + errs.length + " warnings=" + warns.length);
process.exit(errs.length ? 1 : 0);
