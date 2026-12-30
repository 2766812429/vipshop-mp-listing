import { withStage } from './listing-stage-queue.mjs';
import { compareImages } from './vip-image-compare.mjs';
import { planImages } from './listing-image-plan.mjs';
import { timed, recordTiming } from './listing-timing.mjs';
// ============================================================================
// 多色多码 + 别名模式一键上架 worker（2026-12-24 家纺上架1 实战提炼：6色×8码=48 SKU、6/5 色 1 码共 4 款全部成功）
//
// 【适用场景】
//   - 一个颜色有多个尺码（如婴童床上用品 床单款/床笠款 共用床宽 0.9m：0.9m床 按钮重复添加两次，别名分别写【床单款】/【床笠款】）
//   - 颜色名长/特殊、需要原样展示链接颜色名（统一用「其他颜色 3119」+ input.input-alias，可重复添加不受标准色去重弹窗拦截）
//   - 平台属性面板按颜色生成面板（colors.length 个 cid），SKU 数为 colors.length × sizes.length（与 listingImagePanels 的「每色1SKU」限制不同）
//
// 【用法】
//   1) 准备配置文件 cfg.json（绝对路径），结构见下方【cfg 字段】。
//   2) 确保任务空间已存在且 space 下已有 page 标签（脚本默认 page='p2'）。
//   3) 运行（注意 ?cfg= 后做 URL 编码，避免反斜杠/特殊字符问题）：
//      ego-browser nodejs -e "await import('file:///<skill>/scripts/worker-multisize.mjs?cfg=' + encodeURIComponent('C:/.../multisize-cfg.json'))"
//      若不带 ?cfg=，默认读取 <process.cwd()>/multisize-cfg.json。
//
// 【cfg 字段】
//   {
//     "space": "vip-listing-1224", "page": "p2", "store": "优奇玩具专营店",
//     "imgRoot": "C:/.../product-images",           // 每个 worker 图片目录为 <imgRoot>/<w.name>/prepared/{sku,main,main-by-color,detail,detail-by-color}/（main 和 detail 目录须存在，即使使用 per-color 目录）
//     "workDir": "C:/.../work",                     // 输出 multisize-results.json、trans-<name>.json、失败截图
//     "names": ["P01","P02"],                        // 可选，默认 workers 顺序；串行执行
//     "skipTrans": false, "save": true, "stopOnError": true, // skipTrans 已废弃，透明底图始终必传
//     "forbidSizeWords": ["含标"],                   // 可选；尺码别名或商家编码含这些词直接拦截（防前端展示供货备注）
//     "minMainPerColor": 1,                         // 可选，默认 1：每色展示图尽量取满 12 张（不够就有多少传多少，仅 WARN 不拦截）；仅少于该下限才报错
//     "codeFallbackPrefix": "",                     // 可选，默认空：显式配置如 "玉元坊B" 时，仅当平台明确弹窗拒绝编码重复才在原表单就地换前缀重试一次
//     "precheckOnly": false,                        // 可选：true 时只跑本地预检（不连浏览器），打印 PRECHECK-ONLY-DONE 后退出
//     "workers": [{
//       "name": "P01", "cat": ["母婴用品","儿童居家出行","婴童床上用品"], "brand": "HELLO KITTY",
//       "title": "商品标题", "osn": "款号（支持用户指定的中文+横杠，建议带批次号便于 vendorOsnSet 核对）", "sub": "副标题≤10字", "area": "",
//       "colorBtn": "3119",                         // 可选，默认 3119
//       "stripColorSpace": true,                    // 可选，默认 true：自动去掉颜色别名内空格（平台弹窗校验「别名不可输入空格」）
//       "rows": [2,3,4,5,6,7,8,9,10,11,12,13],      // 可选，来源原表尺码行号（供 export-sku-cost.py 按 i%len(sizes) 精确取成本）
//       "colors": [{"alias":"颜色别名","skuFile":"sku-01.jpg","mainDir":"main-by-color/颜色别名（可选，默认自动探测此目录；每色专属展示图最多取前12张）","detailDir":"detail-by-color/颜色别名（可选）"}],
//       "sizes":  [{"btn":"11803","alias":"尺码别名"}],  // btn 为 #panel-body-size 按钮 id（如 11803=0.9m床，9246=均码F）；同 btn 可重复，按顺序生成 11803_0/11803_1
//       "skus":   [{"colorAlias":"颜色别名","sizeAlias":"尺码别名","code":"商家编码","vps":"189","mps":"378.0","inv":"100"}], // 顺序必须与 颜色外层 × 尺码内层 一致（或与页面行文本严格匹配）
//       "attr": {
//         "checks": [["73","454"]],
//         "selectsClass": {"required-class-153":"其他"},
//         "customs": {"singleAttr_153_11903":"牛奶绒"},
//         "texts": {"生产/经销/进口厂家":"xxx有限公司","厂家地址":"xxx","执行标准-旧":"GB/T..."}
//       }
//     }]
//   }
// ============================================================================
const fs = await import('node:fs/promises');
const path = await import('node:path');

const selfUrl = new URL(import.meta.url);
const cfgArg = selfUrl.searchParams.get('cfg');
const cfgPath = cfgArg ? decodeURIComponent(cfgArg) : path.join(process.cwd(), 'multisize-cfg.json');
const cfg = JSON.parse(await fs.readFile(cfgPath, 'utf8'));

const helperUrl = cfg.helperUrl || new URL('./vip-helpers.mjs', selfUrl).href;
const HLP = await import(helperUrl);

const SPACE = cfg.space || 'vip-listing';
const PAGE_LABEL = cfg.page || 'p2';
const STORE = cfg.store || '';
const IMG_ROOT = String(cfg.imgRoot || '').replace(/\\/g, '/');
const WORK_DIR = String(cfg.workDir || path.dirname(cfgPath)).replace(/\\/g, '/');
const TIMING_DIR = cfg.timingDir || path.join(WORK_DIR, "timing");
const DO_SAVE = cfg.save !== false;
const STOP_ON_ERROR = cfg.stopOnError !== false;
const FORBID_SIZE_WORDS = Array.isArray(cfg.forbidSizeWords) ? cfg.forbidSizeWords : ['含标'];
// 每色展示图下限：默认 1（只保证不空面板，不强制顶格 12 张；不足 12 张仅 WARN 不拦截）。
// 若某批商品想强制至少 N 张，可显式配 minMainPerColor: N；allowFewMain:true 亦视为放宽到 1。
const MIN_MAIN_PER_COLOR = cfg.allowFewMain === true ? 1 : (Number.isFinite(Number(cfg.minMainPerColor)) ? Math.max(1, Number(cfg.minMainPerColor)) : 1);

if (!IMG_ROOT) { console.log('缺少 imgRoot 配置'); process.exit(1); }
await fs.mkdir(WORK_DIR, { recursive: true });
const esc = (s) => s.replace(/[\[\]]/g, (m) => '\\' + m);

// 预计算每个 worker 的展示图清单：优先 colors[].mainDir（相对 prepared/ 或绝对路径），
// 其次自动探测 prepared/main-by-color/<去空格颜色别名>/，最后才退回旧逻辑（色图+通用 main）。
const mainPlanByWorker = new Map();

// ---------- 开跑前本地预检（不依赖浏览器） ----------
const workers = cfg.workers || [];
for (const w of workers) {
  // 兼容 table-to-config.py 平铺属性字段与嵌套 attr 字段
  if (!w.attr) w.attr = { checks: w.checks || [], selectsClass: w.selectsClass || {}, customs: w.customs || {}, texts: w.texts || {} };
  const wForbid = Array.isArray(w.forbidSizeWords) ? w.forbidSizeWords : FORBID_SIZE_WORDS;
  if (!w.colors?.length || !w.sizes?.length || !w.skus?.length) throw new Error(`${w.name} colors/sizes/skus 不能为空`);
  if (w.skus.length !== w.colors.length * w.sizes.length && !w.allowPartialSku) {
    throw new Error(`${w.name} skus 数量(${w.skus.length}) 应等于 颜色数×尺码数(${w.colors.length * w.sizes.length})`);
  }
  if ([...String(w.title || '')].length > 30) throw new Error(`${w.name} 标题超过30字`);
  const codes = w.skus.map(s => s.code);
  if (new Set(codes).size !== codes.length) throw new Error(`${w.name} 商家编码有重复`);
  for (const s of w.skus) {
    if (!s.code || /\s/.test(s.code)) throw new Error(`${w.name} 商家编码为空或含空格: ${s.code}`);
    for (const fw of wForbid) {
      if (String(s.sizeAlias).includes(fw) || String(s.code).includes(fw)) {
        throw new Error(`${w.name} 尺码或编码含禁用词「${fw}」（前端会展示尺码，请清理供货备注）: ${s.sizeAlias} / ${s.code}`);
      }
    }
  }
  // 校验 颜色外层×尺码内层 顺序
  if (!w.allowPartialSku) {
    let idx = 0;
    for (const c of w.colors) {
      for (const z of w.sizes) {
        const s = w.skus[idx++];
        if (s.colorAlias !== c.alias || s.sizeAlias !== z.alias) {
          throw new Error(`${w.name} skus[${idx - 1}] 顺序与 颜色×尺码 不一致: (${s.colorAlias}, ${s.sizeAlias}) != (${c.alias}, ${z.alias})`);
        }
      }
    }
  }
  const plan = await timed(TIMING_DIR, 'image-plan', w.name, () => planImages(w, IMG_ROOT, MIN_MAIN_PER_COLOR));
  mainPlanByWorker.set(w.name, plan.slots);
  await fs.writeFile(path.join(WORK_DIR, `image-plan-${w.name}.json`), JSON.stringify({
    name:w.name, source:w.source?.url || null, panels:plan.slots,
  }, null, 2));
  console.log('PRE-CHECK OK', w.name, `colors=${w.colors.length} sizes=${w.sizes.length} skus=${w.skus.length} mainPerColor=${plan.mainCounts.join('/')}`);

}
if (cfg.precheckOnly === true) {
  console.log('PRECHECK-ONLY-DONE');
  process.exit(0);
}

const resultsPath = path.join(WORK_DIR, 'multisize-results.json');
let results = {};
try { results = JSON.parse(await fs.readFile(resultsPath, 'utf8')); } catch (e) {}
async function saveResult(name, obj) {
  results[name] = { ...obj, at: new Date().toISOString() };
  await fs.writeFile(resultsPath, JSON.stringify(results, null, 1));
}

async function getTask() {
  const s = await listTaskSpaces();
  const e = s.find(x => x.name === SPACE);
  if (!e) throw new Error('找不到任务空间：' + SPACE);
  return e.ownership === 'user' ? await claimTaskSpace(SPACE)
    : e.ownership === 'agentDelegatedToUser' ? await takeOverTaskSpace(SPACE)
    : await useTaskSpace(SPACE);
}

async function ensureControl() {
  for (let i = 0; i < 40; i++) {
    const s = await listTaskSpaces();
    const e = s.find(x => x.name === SPACE);
    if (e && e.ownership === 'agent') return;
    await new Promise(r => setTimeout(r, 2000));
  }
  throw new Error('控制权不在 Agent 手里（可能被用户接管）');
}

async function ensureStore(p) {
  if (!STORE) return;
  const cur = await HLP.getStore(p).catch(() => '');
  if (cur === STORE) return;
  if (cfg.stageCoordDir) throw new Error('分片店铺未就绪，请先在批次主页面统一选店：'+STORE);
  const r = await HLP.switchStore(p, STORE);
  console.log('STORE switch', cur, '->', JSON.stringify(r).slice(0, 200));
  if (!r.ok) throw new Error('切换店铺失败: ' + JSON.stringify(r));
  await p.goto('https://store.vip.com/index#/pos-mp/product/toQueryProductList');
  await p.waitForTimeout(2500);
}

async function assertNoAlert(p, tag) {
  const ctx = await HLP.frameCtxId(p).catch(() => null);
  if (!ctx) return;
  const d = await HLP.visibleDialogs(p, ctx).catch(() => []);
  if (d && d.length) throw new Error(`[${tag}] 出现弹窗拦截: ` + JSON.stringify(d));
}

async function setChecks(p, ctx, checks) {
  for (const [a, v] of checks || []) {
    const r = await HLP.ev(p, `(() => {
      const el = document.querySelector('input[name="desc-checkbox-${a}"][value="${v}"]');
      if (!el) return 'no-el';
      if (!el.checked) el.click();
      return el.checked ? 'ok' : 'unchecked';
    })()`, ctx);
    if (r !== 'ok') console.log('CHECK-WARN', a, v, r);
    await p.waitForTimeout(60);
  }
}

async function setCustoms(p, w) {
  for (const [cid, val] of Object.entries(w.attr?.customs || {})) {
    try {
      await p.fill('loc=css:#' + cid, val);
      await p.press('loc=css:#' + cid, 'Tab');
      await p.waitForTimeout(150);
    } catch (e) {
      await HLP.ev(p, `(() => { const el = document.getElementById(${JSON.stringify(cid)}); if (!el) return 0; el.value = ${JSON.stringify(val)}; el.dispatchEvent(new Event('input',{bubbles:true})); el.dispatchEvent(new Event('change',{bubbles:true})); el.dispatchEvent(new Event('blur',{bubbles:true})); return 1; })()`, await HLP.frameCtxId(p));
    }
  }
}

async function doFill(w, p) {
  const colorBtn = String(w.colorBtn || '3119');
  const stripSpace = w.stripColorSpace !== false;
  const colors = w.colors.map(c => ({ ...c, alias: stripSpace ? String(c.alias).replace(/\s+/g, '') : c.alias }));
  for (const s of w.skus) {
    if (stripSpace) s.colorAlias = String(s.colorAlias).replace(/\s+/g, '');
  }

  await p.dismissDialog().catch(() => {});
  let ctx = await HLP.openAddPage(p);
  ctx = await HLP.pickCategory(p, w.cat[0], w.cat[1], w.cat[2]);
  await p.waitForTimeout(2000);
  ctx = await HLP.frameCtxId(p);

  try {
    await p.selectOption('loc=css:select[name="brandId"]', { label: w.brand });
  } catch (e) {
    throw new Error('品牌选择失败: ' + String(e).slice(0, 120));
  }
  await p.waitForTimeout(300);
  await p.fill('loc=css:input#title', w.title);
  await p.fill('loc=css:input#vendorOsn', w.osn);
  if (w.sub !== undefined) await p.fill('loc=css:input#subTitle', w.sub || '');
  if (w.area !== undefined) await p.fill('loc=css:input#areaOutput', w.area || '');

  for (const [cls, label] of Object.entries(w.attr?.selectsClass || {})) {
    await p.selectOption(`loc=css:select[name="desc-select"].${cls}`, { label });
    await p.waitForTimeout(250);
  }
  await p.waitForTimeout(1000);
  await setChecks(p, ctx, w.attr?.checks);
  await setCustoms(p, w);
  for (const [ph, val] of Object.entries(w.attr?.texts || {})) {
    await p.fill(`loc=css:input[placeholder="${ph}"]`, val);
    await p.press(`loc=css:input[placeholder="${ph}"]`, 'Tab');
    await p.waitForTimeout(100);
  }

  // 颜色（默认 3119 其他颜色 + 别名；每加一个→填别名+Tab→校验无弹窗）
  for (let idx = 0; idx < colors.length; idx++) {
    const c = colors[idx];
    await p.click('loc=css:input#input_color');
    await p.waitForTimeout(350);
    await p.click(`loc=css:#panel-body-color button[id="${colorBtn}"]`);
    await p.waitForTimeout(450);
    let n = +(await HLP.ev(p, `document.querySelectorAll('.color-item').length`, ctx));
    if (n !== idx + 1) {
      await HLP.ev(p, `(() => { const b=document.querySelector('#panel-body-color button[id="${colorBtn}"]'); if(b) b.click(); })()`, ctx);
      await p.waitForTimeout(600);
      n = +(await HLP.ev(p, `document.querySelectorAll('.color-item').length`, ctx));
    }
    if (n !== idx + 1) throw new Error(`颜色添加失败 期望${idx + 1} 实际${n}`);
    const loc = `loc=css:.color-item input.input-alias >> nth=${idx}`;
    await p.fill(loc, c.alias);
    await p.press(loc, 'Tab');
    await p.waitForTimeout(280);
    await assertNoAlert(p, w.name + '-color-' + idx);
  }

  // 尺码（支持同一按钮重复添加生成 sid_0 / sid_1）
  await p.click('loc=css:input#title');
  await p.waitForTimeout(350);
  for (let idx = 0; idx < w.sizes.length; idx++) {
    const sz = w.sizes[idx];
    await p.click('loc=css:input#input_size');
    await p.waitForTimeout(350);
    await HLP.ev(p, `(() => { const b=document.querySelector('#panel-body-size button[id="${sz.btn}"]'); if(b) b.scrollIntoView({block:'center'}); })()`, ctx);
    await p.waitForTimeout(150);
    try {
      await p.click(`loc=css:#panel-body-size button[id="${sz.btn}"]`);
    } catch (e) {
      await HLP.ev(p, `(() => { const b=document.querySelector('#panel-body-size button[id="${sz.btn}"]'); if(b) b.click(); })()`, ctx);
    }
    await p.waitForTimeout(450);
    let n = +(await HLP.ev(p, `document.querySelectorAll('.size-item').length`, ctx));
    if (n !== idx + 1) {
      await HLP.ev(p, `(() => { const b=document.querySelector('#panel-body-size button[id="${sz.btn}"]'); if(b) b.click(); })()`, ctx);
      await p.waitForTimeout(600);
      n = +(await HLP.ev(p, `document.querySelectorAll('.size-item').length`, ctx));
    }
    if (n !== idx + 1) throw new Error(`尺码添加失败 期望${idx + 1} 实际${n}`);
    const loc = `loc=css:.size-item input.input-alias >> nth=${idx}`;
    await p.fill(loc, sz.alias);
    await p.press(loc, 'Tab');
    await p.waitForTimeout(280);
    await assertNoAlert(p, w.name + '-size-' + idx);
  }
  await p.click('loc=css:input#title');
  await p.waitForTimeout(800);

  // 等 SKU 表行数达标
  ctx = await HLP.frameCtxId(p);
  for (let i = 0; i < 20; i++) {
    const rc = +(await HLP.ev(p, `document.querySelectorAll('#color-size-tbody tr').length`, ctx));
    if (rc === w.skus.length) break;
    await p.waitForTimeout(500);
  }
  const rawRows = await HLP.evj(p, `JSON.stringify([...document.querySelectorAll('#color-size-tbody tr')].map(tr => {
    const bc = tr.querySelector('input[id^="bc-"]');
    if (!bc) return null;
    const colTd = tr.querySelector('td[data-cid]');
    const szTd = tr.querySelector('td[data-sid]');
    return { id: bc.id, colText: colTd ? colTd.textContent.trim() : '', szText: szTd ? szTd.textContent.trim() : '', text: tr.innerText.replace(/\\s+/g,' ') };
  }).filter(Boolean))`, ctx);
  const rows = typeof rawRows === 'string' ? JSON.parse(rawRows) : rawRows;
  if (rows.length !== w.skus.length) throw new Error(`SKU行数不符 ${rows.length} != ${w.skus.length}`);

  // 用合并单元格继承的颜色文本 + 尺码文本逐行核对，防颜色/尺码错位
  let lastColText = '';
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].colText) lastColText = rows[i].colText;
    const exp = w.skus[i];
    if (!lastColText.includes(exp.colorAlias)) {
      throw new Error(`第${i}行颜色错位: 页面"${lastColText}" 期望别名"${exp.colorAlias}"`);
    }
    const szSource = rows[i].szText || rows[i].text;
    if (!szSource.includes(exp.sizeAlias)) {
      throw new Error(`第${i}行尺码错位: 页面"${szSource}" 期望别名"${exp.sizeAlias}"`);
    }
  }

  // 填写并回读严格比对
  for (let i = 0; i < rows.length; i++) {
    const m = rows[i].id.match(/^bc-(\[.+\])$/);
    if (!m) throw new Error('异常 bc id: ' + rows[i].id);
    const k = m[1];
    const s = w.skus[i];
    await p.fill('loc=css:input#' + esc('bc-' + k), s.code);
    await p.fill('loc=css:input#' + esc('mps-' + k), s.mps || (Math.round(parseFloat(s.vps) * 2 * 100) / 100).toFixed(1));
    await p.fill('loc=css:input#' + esc('vps-' + k), String(s.vps));
    await p.fill('loc=css:input#' + esc('inv-' + k), String(s.inv || '100'));
    await p.waitForTimeout(30);
  }

  ctx = await HLP.frameCtxId(p);
  const readBack = await HLP.evj(p, `(() => {
    const out = [];
    for (const tr of document.querySelectorAll('#color-size-tbody tr')) {
      const bc = tr.querySelector('input[id^="bc-"]'); if (!bc) continue;
      const k = bc.id.slice(3); // 去掉 'bc-' 三个字符（slice(2) 会残留 '-' 变成 bc--[...]！）
      const g = id => document.getElementById(id)?.value || '';
      out.push({ code: g('bc-'+k), mps: g('mps-'+k), vps: g('vps-'+k), inv: g('inv-'+k) });
    }
    return JSON.stringify(out);
  })()`, ctx);
  const rb = typeof readBack === 'string' ? JSON.parse(readBack) : readBack;
  for (let i = 0; i < rb.length; i++) {
    const e = w.skus[i], r = rb[i];
    if (r.code !== e.code || parseFloat(r.vps) !== parseFloat(e.vps) || parseFloat(r.inv) !== parseFloat(String(e.inv || '100'))) {
      throw new Error(`SKU回读不一致 idx=${i}: got ${JSON.stringify(r)} exp ${JSON.stringify(e)}`);
    }
  }
  const attrCheck = await HLP.evj(p, `(() => {
    const t = {};
    for (const i of document.querySelectorAll('input[name="desc-text"]')) t[i.placeholder] = i.value;
    const c = {};
    for (const id of ${JSON.stringify(Object.keys(w.attr?.customs || {}))}) c[id] = document.getElementById(id)?.value || '';
    return JSON.stringify({ texts: t, customs: c });
  })()`, ctx);
  const ac = typeof attrCheck === 'string' ? JSON.parse(attrCheck) : attrCheck;
  for (const [ph, val] of Object.entries(w.attr?.texts || {})) {
    if (ac.texts[ph] !== val) throw new Error(`文本属性未填上 ${ph}="${ac.texts[ph]}" 期望"${val}"`);
  }
  for (const [id, val] of Object.entries(w.attr?.customs || {})) {
    if (ac.customs[id] !== val) throw new Error(`自定义属性未填上 ${id}="${ac.customs[id]}" 期望"${val}"`);
  }
  console.log(w.name, 'FILL-OK rows=' + rb.length);
}

async function uploadPanelsList(w, p, panels, tag, clearFirst = true) {
  const dir = path.join(IMG_ROOT, w.name, 'prepared');
  for (const en of panels) {
    let ctx = await HLP.frameCtxId(p);
    await HLP.showImagePanel(p, en.kind, en.cid);
    if (clearFirst) await HLP.removeAllImages(p, ctx, en.id);
    const abs = en.files.map(f => path.isAbsolute(f) ? f : path.join(dir, f));
    const r = await HLP.uploadPanelImages(p, ctx, en.kind, en.cid, abs, { batch: cfg.batchImages !== false, cacheDir:cfg.cacheDir });
    if (!r.ok && en.kind !== "list") throw new Error(en.id + " 上传未完成");
    console.log(w.name, tag, en.id, r.ok ? 'OK' : 'PARTIAL', `n=${r.n}/${r.expected}`);
  }
}

async function doUpload(w, p) {
  let ctx = await HLP.frameCtxId(p);
  const rawCids = await HLP.ev(p, `JSON.stringify([...document.querySelectorAll('#color-selected-wrap .color-item')].map(e => e.getAttribute('data-cid')))`, ctx);
  const cidsArr = typeof rawCids === 'string' ? JSON.parse(rawCids) : rawCids;
  if (cidsArr.length !== w.colors.length) throw new Error('色图 cid 数与颜色数不符 ' + cidsArr.length + ' vs ' + w.colors.length);

  const panels = mainPlanByWorker.get(w.name).map((entry,index) => {
    const cid = index < 3 ? null : cidsArr[Math.floor((index-3)/3)];
    return {...entry,cid,id:`panel-${entry.kind}${cid ? '-'+cid : ''}`};
  });
  w.imagePlan = panels;
  const common = panels.slice(0,3);
  await uploadPanelsList(w, p, common, 'SPU');
  const sourceDetails = await HLP.panelImages(p, await HLP.frameCtxId(p), common[2].id);
  let reusedDetails = 0;
  for (const cid of cidsArr) {
    const color = panels.filter(entry => entry.cid === cid);
    const shared = !!color[2].contentKey && color[2].contentKey === common[2].contentKey;
    ctx = await HLP.frameCtxId(p);
    let copied = false;
    if (shared) {
      const copy = await HLP.useSpuImages(p, ctx, cid, {expectedDetail:color[2].files.length});
      if (copy.ok) {
        const actual = await HLP.panelImages(p, ctx, color[2].id);
        copied = actual.length === sourceDetails.length && actual.every((image,i)=>
          image.width && image.src && image.src === sourceDetails[i].src);
        if (!copied) {
          copied = compareImages([{...color[2],images:actual}],false,cfg.cacheDir,{memo:true})[0].ok;
        }
      } else if (copy.error !== 'no-btn') {
        throw new Error(color[2].id + ' 款图复用结果未稳定，保留面板待复查');
      }
      if (copied) reusedDetails += color[2].files.length;
    }
    await uploadPanelsList(w, p, copied ? color.slice(0,2) : color, copied ? 'COLOR-FIRST' : 'COLOR-FULL');
  }
  console.log(w.name, 'DETAIL-REUSED', reusedDetails);
  const allIds = panels.map(entry => entry.id);
  const expected = Object.fromEntries(panels.map(entry => [entry.id,entry.files.length]));
  for (let round = 0; round < 3; round++) {
    ctx = await HLP.frameCtxId(p);
    const v = await HLP.verifyPanels(p, ctx, allIds, expected);
    if (v.allOk) { console.log(w.name, 'UPLOAD-ALL-OK round=' + round); return; }
    for (const id of allIds) {
      const st = v.panels[id];
      if (st.n === expected[id] && st.broken.length === 0) continue;
      const m = id.match(/^panel-(main|list|detail)(?:-(.+))?$/);
      const kind = m[1], cid = m[2] || null;
      ctx = await HLP.frameCtxId(p);
      await HLP.showImagePanel(p, kind, cid);
      const abs = panels.find(entry => entry.id === id).files;
      if (kind === 'list' && st.n !== 1) {
        await HLP.removeAllImages(p, ctx, id);
        await HLP.uploadPanelImages(p, ctx, kind, cid, abs, { batch: false });
      } else {
        await timed(TIMING_DIR, 'image-repair', w.name, () => HLP.uploadPanelImages(p, ctx, kind, cid, abs, { batch: false, fillExisting: true, cacheDir:cfg.cacheDir }), result => result.ok ? 'ok' : 'failed');
      }
    }
  }
  ctx = await HLP.frameCtxId(p);
  const v2 = await HLP.verifyPanels(p, ctx, allIds, expected);
  if (!v2.allOk) throw new Error('图片面板最终校验未通过: ' + JSON.stringify(v2.panels).slice(0, 400));
  console.log(w.name, 'UPLOAD-ALL-OK final');
}

async function doTrans(w, p, cids) {
  const entries = [{ key: 'spu', cid: null, label: '款图' }, ...cids.map((c, i) => ({ key: 'sku' + i, cid: c, label: w.colors[i].alias }))];
  const out = [];
  for (const en of entries) {
    const pid = 'panel-bottom' + (en.cid ? '-' + en.cid : '');
    const maxAttempts = en.cid ? 2 : 1;
    let ok = false, tried = [];
    for (let round = 0; round < maxAttempts && !ok; round++) {
      try {
        let ctx = await HLP.frameCtxId(p);
        const pre = await HLP.panelImageState(p, ctx, pid);
        if (pre.n >= 1 && !pre.broken.length) { ok = true; break; }
        if (pre.n > 0 && pre.broken.length) {
          await HLP.showImagePanel(p, 'bottom', en.cid);
          await HLP.removeAllImages(p, ctx, pid);
        }
        const g = await HLP.startTransparentGen(p, ctx, en.cid);
        if (!g.ok) { tried.push('genfail:' + g.error); continue; }
        const wt = await HLP.waitTransparentResult(p, await HLP.frameCtxId(p), 150000);
        if (!wt.ok) { tried.push('waitfail:' + (wt.text || 'timeout')); continue; }
        for (let a = 0; a < Math.min(wt.useBtns, 3); a++) {
          const ci = (wt.useBtns - 1 - a + wt.useBtns * 2) % wt.useBtns;
          await HLP.useTransparentCandidate(p, await HLP.frameCtxId(p), ci, en.cid);
          const st = await HLP.panelImageState(p, await HLP.frameCtxId(p), pid);
          tried.push(`${ci}:${st.n}/${st.broken.length}`);
          if (st.n >= 1 && st.broken.length === 0) { ok = true; break; }
        }
      } catch (e) {
        tried.push('err:' + String(e).slice(0, 80));
      }
    }
    out.push({ key: en.key, cid: en.cid, label: en.label, status: ok ? 'done' : 'skip', tried });
    console.log(w.name, 'TRANS', en.key, en.label, ok ? 'DONE' : 'SKIP', tried.join(','));
  }
  await fs.writeFile(path.join(WORK_DIR, `trans-${w.name}.json`), JSON.stringify(out, null, 1));
  return out;
}

async function doSave(w, p) {
  let ctx = await HLP.frameCtxId(p);
  await setChecks(p, ctx, w.attr?.checks);
  await setCustoms(p, w);
  await HLP.ev(p, `(() => {
    const cs = ${JSON.stringify(w.colors.map(c => (w.stripColorSpace !== false ? String(c.alias).replace(/\s+/g, '') : c.alias)))};
    const ss = ${JSON.stringify(w.sizes.map(s => s.alias))};
    const ci = [...document.querySelectorAll('.color-item input.input-alias')];
    ci.forEach((el, i) => { if (cs[i] && el.value !== cs[i]) { el.value = cs[i]; el.dispatchEvent(new Event('input',{bubbles:true})); el.dispatchEvent(new Event('change',{bubbles:true})); } });
    const si = [...document.querySelectorAll('.size-item input.input-alias')];
    si.forEach((el, i) => { if (ss[i] && el.value !== ss[i]) { el.value = ss[i]; el.dispatchEvent(new Event('input',{bubbles:true})); el.dispatchEvent(new Event('change',{bubbles:true})); } });
    return [ci.length, si.length];
  })()`, ctx);
  await p.waitForTimeout(400);
  let r = await HLP.saveProduct(p, ctx, 60000);
  // 2026-12-24 实战：「处理失败,原因是商品资料不全,vSkuId=...」多为后台图片/资料异步同步未完成，保留原页稍后重试即成功，切勿重开添加页造成重复草稿
  if (!r.ok && /商品资料不全|处理失败/.test(String(r.error || ''))) {
    console.log(w.name, 'SAVE transient fail, dismiss and retry after 20s:', r.error);
    await HLP.dismissDialogs(p, await HLP.frameCtxId(p).catch(() => ctx), 3).catch(() => {});
    await p.waitForTimeout(20000);
    r = await HLP.saveProduct(p, await HLP.frameCtxId(p), 60000);
  }
  // 2026-12-28：可选 codeFallbackPrefix —— 仅在平台明确拒绝编码重复（非模糊 timeout）时，在原表单就地换码重试一次（不重开页、不重传图）
  const fbPrefix = String(w.codeFallbackPrefix || cfg.codeFallbackPrefix || '').trim();
  if (!r.ok && fbPrefix) {
    const c2 = await HLP.frameCtxId(p).catch(() => null);
    const dlgs = c2 ? await HLP.visibleDialogs(p, c2).catch(() => []) : [];
    const dupTxt = [r.error || '', ...dlgs].join(' ');
    const isDup = r.code === 'BARCODE_DUP' || (/(编码|barcode|条码)/i.test(dupTxt) && /(重复|已存在|已被使用|已被占用)/i.test(dupTxt));
    if (isDup) {
      const prefixClean = fbPrefix.replace(/-+$/, '');
      const newCodes = w.skus.map(s => `${prefixClean}-${String(s.code).split('-').slice(1).join('-') || s.code}`);
      console.log(w.name, 'BARCODE_DUP 明确拦截，就地换前缀重试一次 ->', prefixClean);
      await HLP.dismissDialogs(p, c2, 3).catch(() => {});
      ctx = await HLP.frameCtxId(p);
      await HLP.ev(p, `(() => {
        const codes = ${JSON.stringify(newCodes)};
        const bcs = [...document.querySelectorAll('#color-size-tbody tr input[id^="bc-"]')];
        bcs.forEach((bc, i) => {
          if (i >= codes.length) return;
          bc.value = codes[i];
          bc.dispatchEvent(new Event('input', {bubbles:true}));
          bc.dispatchEvent(new Event('change', {bubbles:true}));
        });
        return bcs.length;
      })()`, ctx);
      await p.waitForTimeout(400);
      w.skus.forEach((s, i) => { s.code = newCodes[i]; });
      r = await HLP.saveProduct(p, ctx, 60000);
    }
  }
  if (!r.ok) {
    const c2 = await HLP.frameCtxId(p).catch(() => null);
    const dlgs = c2 ? await HLP.visibleDialogs(p, c2).catch(() => []) : [];
    await p.screenshot({ path: path.join(WORK_DIR, `fail-${w.name}.png`) }).catch(() => {});
    return { ok: false, code: r.code || '', error: r.error || 'unknown', dialogs: dlgs, finalCodes: w.skus.map(s => s.code) };
  }
  return { ...r, finalCodes: w.skus.map(s => s.code), codePrefixUsed: `${String(w.skus[0]?.code || '').split('-')[0]}-` };
}

const task = await getTask();
const p = task.page(PAGE_LABEL);
const names = Array.isArray(cfg.names) && cfg.names.length ? cfg.names : workers.map(w => w.name);

for (const name of names) {
  const w = workers.find(x => x.name === name);
  if (!w) { console.log('NOT FOUND IN WORKERS', name); continue; }
  console.log('======== START', name, '========');
  const retryStart = results[name]?.ok === false ? Date.now() : null;
  try {
    await ensureControl();
    await ensureStore(p);
    await timed(TIMING_DIR, 'fill', w.name, () => doFill(w,p));
    const stage = async (label, action, classify) => withStage(cfg.stageCoordDir,TIMING_DIR,label,w.name,async () => {
      await ensureControl();
      if (STORE && await HLP.getStore(p) !== STORE) throw new Error('店铺变化，暂停商品 '+w.name);
      return timed(TIMING_DIR,label,w.name,action,classify);
    });
    await stage('upload', () => doUpload(w,p));
    const ctx = await HLP.frameCtxId(p);
    const raw = await HLP.ev(p, `JSON.stringify([...document.querySelectorAll('#color-selected-wrap .color-item')].map(e => e.getAttribute('data-cid')))`, ctx);
    const cids = typeof raw === 'string' ? JSON.parse(raw) : raw;
    const trans = await stage('transparent', () => doTrans(w,p,cids), result => result.every(t => t.status === 'done') ? 'ok' : 'failed');
    const transFailed = trans.filter(x => x.status !== 'done');
    if (transFailed.length) throw new Error('透明底图未全部成功，停止保存: ' + transFailed.map(x => x.label).join('、'));
    await ensureControl();
    if (DO_SAVE) {
      if (STORE && await HLP.getStore(p) !== STORE) throw new Error('保存前店铺变化：'+w.name);
      const sr = await timed(TIMING_DIR, 'save', w.name, () => doSave(w,p), result => result.ok ? 'ok' : 'failed');
      await saveResult(w.name, sr.ok ? { ok: true, id: sr.id, text: sr.text, osn: w.osn, title: w.title, finalCodes: sr.finalCodes || w.skus.map(s => s.code), imagePlan: w.imagePlan, codePrefixUsed: sr.codePrefixUsed || `${String(w.skus[0]?.code || '').split('-')[0]}-`, trans } : { ...sr, osn: w.osn, title: w.title });
      console.log('MULTISIZE-DONE', w.name, sr.ok ? 'OK id=' + sr.id : 'FAIL ' + JSON.stringify(sr));
    } else {
      await saveResult(w.name, { ok: true, stagedOnly: true, id: '' });
    }
  } catch (e) {
    const msg = String(e && e.stack || e).slice(0, 900);
    await saveResult(w.name, { ok: false, error: msg });
    console.log('MULTISIZE-ERROR', w.name, msg);
    await p.screenshot({ path: path.join(WORK_DIR, `err-${w.name}.png`) }).catch(() => {});
    if (STOP_ON_ERROR) break;
  } finally {
    if (retryStart) await recordTiming(TIMING_DIR, {stage:'rework',item:name,startMs:retryStart,endMs:Date.now(),
      status:results[name]?.ok ? 'ok' : 'failed'});
  }
}
console.log('MULTISIZE-RUN-FINISHED');


