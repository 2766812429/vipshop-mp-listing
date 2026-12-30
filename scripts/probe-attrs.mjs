// ============================================================================
// 新类目属性探测（vipshop-mp-listing 技能配套）
//   用途：遇到 references/category-templates/ 里还没有的三级类目时，先用它把
//   该类目的属性（复选/下拉/文本框 + 选项 ID）扒下来，再沉淀成新模板。
//
// 【用法】在工作目录下准备 work/probe-cats.json（没有就读不到）：
//   {
//     "space": "vip-listing-1220",          // ego 任务空间名（要已登录唯品会商家后台）
//     "page": "p2",                          // 用哪个标签做探测（会在这标签里反复进添加页选类目）
//     "out": "work",                         // 探测结果写到 <工作目录>/work/attr-probe-<key>.json + 截图 attr-<key>.png
//     "cats": [
//       ["母婴用品", "玩具", "休闲玩具", "toys"],
//       ["母婴用品", "玩具", "儿童手表", "watch"]
//     ]                                       // [一级, 二级, 三级, 文件名key]
//   }
//   然后：ego-browser nodejs -e "await import('file:///C:/Users/27668/.gemini/config/skills/vipshop-mp-listing/scripts/probe-attrs.mjs')"
//   （ego 不认 -- 参数/环境变量时把下面 BASE/PROBE_JSON 直接改成绝对路径）
//
// 【结果怎么看】attr-probe-<key>.json：
//   chk: [{attrId, options(JSON字符串：name+optionId)}]  → 复选属性
//   sels: [{cls: "form-control required-class-974 ...", opts: ["optionId:文本", ...]}] → 下拉属性
//   texts: ["生产/经销/进口厂家", ...] → 文本框（placeholder）
//   attrText: 属性区纯文本（看必填星号/其他约束）
// 【⚠️ 会变动的】「其他」选项需要填自定义值（singleAttr_<attrId>_<optionId> / multiAttr_...），
//   售后维修信息（手表）这类独立区块不在属性区里，探测完要再进添加页滚到底看。
// ============================================================================
const fs = await import("node:fs/promises");
const path = await import("node:path");

const SKILL = "C:/Users/27668/.gemini/config/skills/vipshop-mp-listing";
const H = await import("file:///" + SKILL + "/scripts/vip-helpers.mjs");
const BASE = (process.env.PROBE_BASE || process.cwd()).replace(/\\/g, "/");
const CFG_PATH = process.env.PROBE_JSON || (BASE + "/work/probe-cats.json");

let cfg;
try {
  cfg = JSON.parse(await fs.readFile(CFG_PATH, "utf8"));
} catch (e) {
  console.log("找不到或无法解析 " + CFG_PATH + "（需要 {space,page,cats:[[一级,二级,三级,key],...]}）");
  process.exit(1);
}
const SPACE = cfg.space || "vip-listing";
const PAGE = cfg.page || "p2";
const OUT = path.join(BASE, cfg.out || "work");
await fs.mkdir(OUT, { recursive: true });

const task = await useTaskSpace(SPACE);
const p = task.page(PAGE);
console.log("store=", await H.getStore(p));

for (const [l1, l2, l3, key] of cfg.cats || []) {
  try {
    await p.dismissDialog().catch(() => {});
    await H.openAddPage(p);
    const ctx = await H.pickCategory(p, l1, l2, l3);
    await p.waitForTimeout(1500);
    const data = await H.evj(p, `(() => {
      const chk = [...document.querySelectorAll('input[name="checkBoxAttributeId"]')].map(h => ({ attrId: h.value, options: h.getAttribute('options') }));
      const sels = [...document.querySelectorAll('select[name="desc-select"]')].map(s => ({ cls: s.className, opts: [...s.options].map(o => o.value + ':' + o.textContent.trim()) }));
      const texts = [...document.querySelectorAll('input[name="desc-text"]')].map(i => i.placeholder);
      const t = document.body.innerText; const a = t.indexOf('商品属性'); const b = t.indexOf('颜色（主属性）');
      return JSON.stringify({ chk, sels, texts, attrText: t.slice(a, b > a ? b : a + 3000).replace(/\\n+/g, ' | ').slice(0, 3000) });
    })()`, ctx);
    await fs.writeFile(path.join(OUT, "attr-probe-" + key + ".json"), JSON.stringify(data, null, 1), "utf8");
    console.log("=== " + key, l1, l2, l3, "chk", data.chk.length, "sels", data.sels.length, "texts", data.texts.length);
    for (const c of data.chk) console.log("  CHK", c.attrId, c.options.slice(0, 400));
    for (const s of data.sels) console.log("  SEL", s.cls, "=>", s.opts.join(",").slice(0, 500));
    console.log("  TXT", data.texts.join(" / "));
    await p.screenshot({ path: path.join(OUT, "attr-" + key + ".png") });
  } catch (e) {
    console.log("ERR", key, String(e).slice(0, 300));
  }
}
