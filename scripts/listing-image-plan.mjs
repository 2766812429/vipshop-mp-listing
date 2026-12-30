import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const natSort = (a, b) => String(a).localeCompare(String(b), 'zh-CN', {numeric:true});
const absolute = (dir, name) => path.isAbsolute(name) ? name : path.join(dir,name);

export async function planImages(w, imgRoot, minMainPerColor = 1) {
  // 展示图计划与文件存在性预检（2026-12-28 修订：优先各色专属 mainDir 尽量取满 12 张，有多少传多少；
  // 张数不足 12 只提示不拦截，仅完全无图（<minMainPerColor，默认 1）才报错）
  const prepDir = path.join(imgRoot, w.name, 'prepared');
  let mainExtra = [];
  try {
    mainExtra = (await fs.readdir(path.join(prepDir, 'main'))).filter(f => /\.jpg$/i.test(f)).sort(natSort).map(f => 'main/' + f);
  } catch (e) {}
  const uniqArr = (arr) => [...new Set(arr)];
  const skuRel = w.colors.map(c => 'sku/' + c.skuFile);
  const cMainList = [];
  for (let ci = 0; ci < w.colors.length; ci++) {
    const c = w.colors[ci];
    const cleanAlias = String(c.alias).replace(/\s+/g, '');
    const relOrAbs = c.mainDir ? String(c.mainDir).replace(/\\/g, '/') : `main-by-color/${cleanAlias}`;
    const absDir = path.isAbsolute(relOrAbs) ? relOrAbs : path.join(prepDir, relOrAbs);
    let files = [];
    try { files = (await fs.readdir(absDir)).filter(f => /\.jpg$/i.test(f)).sort(natSort); } catch (e) {}
    if (!files.length && c.mainDir) throw new Error(`${w.name} 颜色 ${c.alias} 的 mainDir 不存在或没有 jpg: ${absDir}`);
    if (files.length) {
      const cleanRel = relOrAbs.replace(/\\/g, '/').replace(/\/+$/, '');
      cMainList.push(files.slice(0, 12).map(f => path.isAbsolute(cleanRel) ? `${cleanRel}/${f}` : `${cleanRel}/${f}`));
    } else {
      cMainList.push(uniqArr([skuRel[ci], ...mainExtra]).slice(0, 12));
    }
    const minN = (w.allowFewMain === true) ? 1 : (Number.isFinite(Number(w.minMainPerColor)) ? Math.max(1, Number(w.minMainPerColor)) : minMainPerColor);
    const gotN = cMainList[ci].length;
    if (gotN < minN) {
      throw new Error(`${w.name} 颜色「${c.alias}」商品展示图 ${gotN} 张，少于配置的最低下限 minMainPerColor=${minN}（请检查 skuFile / mainDir 配置）`);
    }
    if (gotN < 12) {
      console.log(`WARN-MAIN-COUNT ${w.name} 颜色「${c.alias}」商品展示图 ${gotN} 张（不足 12，按实际可用张数上传，不拦截）`);
    }
  }
  const spuMain = uniqArr([...(cMainList[0] || []), ...mainExtra]).slice(0, 12);
  const sharedDetailFiles = (await fs.readdir(path.join(prepDir, 'detail')).catch(error => { if (error.code === 'ENOENT' && w.colors.every(c => c.detailDir)) return []; throw error; })).filter(f => /\.jpg$/i.test(f)).sort().map(f => 'detail/' + f);
  const detailFilesByColor = [];
  for (const color of w.colors) {
    if (color.detailDir) {
      const relativeDir = color.detailDir.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
      const absoluteDir = path.isAbsolute(color.detailDir) ? color.detailDir : path.join(prepDir, relativeDir);
      const files = (await fs.readdir(absoluteDir)).filter(f => f.toLowerCase().endsWith('.jpg')).sort();
      if (!files.length) throw new Error('颜色详情图目录为空 ' + w.name + ' ' + color.alias + ' ' + relativeDir);
      detailFilesByColor.push(files.map(f => path.join(absoluteDir, f)));
    } else {
      detailFilesByColor.push(sharedDetailFiles);
    }
  }


  const slots = [null, ...w.colors.map(c => c.alias)].flatMap((alias,index) => {
    const i = Math.max(index-1,0);
    return [
      {kind:'main', files:index === 0 ? spuMain : cMainList[i]},
      {kind:'list', files:[skuRel[i]]},
      {kind:'detail', files:detailFilesByColor[i]},
    ].map(entry => ({alias, ...entry, files:entry.files.map(f => absolute(prepDir,f))}));
  });
  for (const entry of slots) {
    if (!entry.files.length) throw new Error(`${w.name} ${entry.alias || '款图'} ${entry.kind} 缺图`);
  }
  for (const file of new Set(slots.flatMap(slot => slot.files))) {
    const stat = await fs.stat(file).catch(() => null);
    if (!stat?.isFile() || stat.size > 3 * 1024 * 1024) throw new Error(`${w.name} 图片不存在或超过 3MB：${file}`);
  }
  const hashes = new Map();
  for (const slot of slots.filter(entry => entry.kind === 'detail')) {
    for (const file of slot.files) {
      if (!hashes.has(file)) hashes.set(file, createHash('sha256').update(await fs.readFile(file)).digest('hex'));
    }
    slot.contentKey = createHash('sha256').update(JSON.stringify(slot.files.map(file => hashes.get(file)))).digest('hex');
  }
  return {slots, mainCounts:cMainList.map(files => files.length)};
}
