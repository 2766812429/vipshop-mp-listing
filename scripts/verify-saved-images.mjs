import { compareImages } from './vip-image-compare.mjs';

export async function auditSavedImages(task, list, H, worker, spu, cacheDir) {
  const ctx = await H.frameCtxId(list, 'product/toQueryProductList');
  const previous = new Set((await task.tabs()).map(tab => tab.label));
  const clicked = await H.ev(list, `(() => {
    const spu=${JSON.stringify(spu)};
    const a=[...document.querySelectorAll('a[onclick]')].find(x=>{
      const on=x.getAttribute('onclick');
      return on.includes('/product/edit') && on.includes(spu) && x.closest('tr')?.innerText.includes(spu);
    });
    if (!a) return false;
    a.click();
    return true;
  })()`, ctx);
  if (!clicked) throw new Error('未找到该 SPU 的编辑入口');
  let page;
  try {
    for (let i = 0; i < 30 && !page; i++) {
      const tab = (await task.tabs()).find(t => !previous.has(t.label) &&
        /^https:\/\/pos-mp-admin\.vip\.com\/product\/edit(?:[/?#]|$)/.test(t.url));
      if (tab) page = task.page(tab.label);
      else await list.waitForTimeout(500);
    }
    if (!page) throw new Error('未打开商品编辑页');
    let edit, info;
    for (let i = 0; i < 30; i++) {
      try {
        edit = await H.frameCtxId(page, 'pos-mp-admin.vip.com/product');
        info = await H.ev(page, `({
          osn: document.getElementById('vendorOsn')?.value,
          title: document.getElementById('title')?.value,
          colors: [...document.querySelectorAll('#color-selected-wrap .color-item')]
            .map(e=>[e.dataset.cid,e.querySelector('input.input-alias')?.value?.trim()])
        })`, edit);
        if (info.title && info.osn && info.colors.length) break;
      } catch {}
      await page.waitForTimeout(500);
    }
    if (info?.osn !== worker.osn || info?.title !== worker.title) throw new Error('编辑页与预期商品不一致');
    const panels = [];
    for (const entry of worker.imagePlan) {
      const cid = entry.alias ? info.colors.find(([, alias]) => alias === entry.alias)?.[0] : null;
      if (entry.alias && !cid) throw new Error('找不到对应的花型：' + entry.alias);
      const id = 'panel-' + entry.kind + (cid ? '-' + cid : '');
      let images = await H.panelImages(page, edit, id);
      if (images.length !== entry.files.length || images.some(i => !i.width)) {
        await H.showImagePanel(page, entry.kind, cid);
        for (let i = 0; i < 8; i++) {
          images = await H.panelImages(page, edit, id);
          if (images.length === entry.files.length && images.every(image => image.width)) break;
          await page.waitForTimeout(500);
        }
      }
      panels.push({...entry, id, images});
    }
    const checked = compareImages(panels,false,cacheDir).map(({id, ok, issues}, index) =>
      ({id, alias: panels[index].alias, kind: panels[index].kind, ok, issues}));
    return {ok: checked.every(p => p.ok), panels: checked};
  } finally {
    if (page) await page.close();
  }
}
