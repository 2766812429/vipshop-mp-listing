// Reusable Jushuitan (scm121.com/channel/goodsDetailNew) batch extractor
// Usage:
//   ego-browser nodejs -e "await import('file:///.../fetch-jst-batch.mjs?in=' + encodeURIComponent('C:/path/urls.json') + '&out=' + encodeURIComponent('C:/path/work'))"
//
// urls.json format:
//   [{ "id": "P01", "row": 2, "vps": 35, "cost": 16.55, "url": "https://...scm121.com/..." }, ...]
import fs from "node:fs/promises";
import path from "node:path";

const selfUrl = new URL(import.meta.url);
const inPath = selfUrl.searchParams.get("in") ? decodeURIComponent(selfUrl.searchParams.get("in")) : "";
const outDir = selfUrl.searchParams.get("out") ? decodeURIComponent(selfUrl.searchParams.get("out")) : "";
const spaceName = selfUrl.searchParams.get("space") ? decodeURIComponent(selfUrl.searchParams.get("space")) : `jst-fetch-${Date.now()}`;

if (!inPath || !outDir) {
  console.log("Usage: ?in=<urls.json>&out=<outDir>[&space=<taskSpaceName>]");
  process.exit(1);
}

await fs.mkdir(outDir, { recursive: true });
const URLS = JSON.parse(await fs.readFile(inPath, "utf8"));

const task = await createTaskSpace(spaceName);
const page = await task.newPage();

const results = [];
const allSkus = {};

for (const item of URLS) {
  console.log(`[${item.id}] extracting ${item.url}`);
  await page.goto(item.url);
  await new Promise((r) => setTimeout(r, 3000));
  await page.evaluate(async () => {
    for (let y = 0; y <= document.body.scrollHeight; y += 800) {
      window.scrollTo(0, y);
      await new Promise((r) => setTimeout(r, 120));
    }
    window.scrollTo(0, 0);
  });
  await new Promise((r) => setTimeout(r, 1200));

  const data = await page.evaluate(() => {
    const cleanUrl = (u) => (u ? u.split("?")[0].replace(/^\/\//, "https://") : "");
    const text = document.body.innerText;

    // Extract SKUs from text block after 库存更新时间
    const skus = [];
    const start = text.indexOf("库存更新时间");
    if (start !== -1) {
      const block = text.slice(start + 6, start + 8000);
      const lines = block.split("\n").map((s) => s.trim()).filter(Boolean);
      let curColor = "";
      for (const line of lines) {
        if (line.includes("商品详情") || line.includes("图文详情") || line.includes("猜你喜欢")) break;
        const parts = line.split("\t").map((s) => s.trim()).filter(Boolean);
        if (parts.length >= 3 && (parts[2].startsWith("￥") || (parts[3] && parts[3].startsWith("￥")))) {
          if (parts[3] && parts[3].startsWith("￥")) {
            curColor = parts[0];
            skus.push({ color: curColor, size: parts[1], skuCode: parts[2], price: parts[3] });
          } else {
            skus.push({ color: curColor, size: parts[0], skuCode: parts[1], price: parts[2] });
          }
        }
      }
    }

    // Color swatches (raw; caller skips wrapper divs via colorImgs.slice(2))
    const colorImgs = [];
    const seenColor = new Set();
    for (const el of document.querySelectorAll("div, li")) {
      const txt = (el.innerText || "").trim();
      if (!txt.includes("预览") || txt.length > 60) continue;
      const img = el.querySelector("img");
      if (!img) continue;
      const name = txt.replace(/预览/g, "").replace(/\n/g, "").trim();
      const src = cleanUrl(img.currentSrc || img.src || "");
      if (name && src && src.includes("sursung.com") && !seenColor.has(name)) {
        seenColor.add(name);
        colorImgs.push({ name, img: src });
      }
    }

    // Main & detail images
    const mainImgs = [];
    const detailImgs = [];
    const seenMain = new Set();
    const seenDetail = new Set();
    for (const img of document.querySelectorAll("img")) {
      const src = cleanUrl(img.currentSrc || img.src || img.getAttribute("data-src") || "");
      if (!src || !src.includes("images.sursung.com/prod/")) continue;
      const cls = (img.className || "").toString();
      if (cls.includes("ant-image-img")) {
        if (!seenDetail.has(src)) {
          seenDetail.add(src);
          detailImgs.push(src);
        }
      } else {
        const w = img.naturalWidth || 0;
        const h = img.naturalHeight || 0;
        if (w >= 400 && h >= 400 && !seenMain.has(src)) {
          seenMain.add(src);
          mainImgs.push(src);
        }
      }
    }

    const codeMatch = text.match(/资料编码[：:\s]*([A-Za-z0-9_-]+)/);
    const osn = codeMatch ? codeMatch[1] : "";
    const titleLine = text.split("\n").map((s) => s.trim()).find((s) => s.includes("拖鞋") || s.includes("棉鞋")) || "";

    return { osn, title: titleLine, colorImgs: colorImgs.slice(2), mainImgs, detailImgs, skuCount: skus.length, skus };
  });

  allSkus[item.id] = data.skus;
  const { skus, ...rest } = data;
  results.push({ ...item, ...rest });
  console.log(`[${item.id}] osn=${data.osn} skus=${data.skuCount} colors=${data.colorImgs.length} main=${data.mainImgs.length} detail=${data.detailImgs.length}`);
}

await fs.writeFile(path.join(outDir, "jst.json"), JSON.stringify(results, null, 2), "utf8");
await fs.writeFile(path.join(outDir, "jst-skus.json"), JSON.stringify(allSkus, null, 2), "utf8");
console.log(`Saved jst.json & jst-skus.json to ${outDir}`);
await task.finish({ keep: [] });
