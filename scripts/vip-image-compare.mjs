import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const uploadedMemo = new Map();
export function compareImages(panels, matrix = false, cacheDir, options = {}) {
  const memoKey = options.memo && panels.length === 1 && panels[0].images.every(i=>i.width && i.src?.startsWith('https://'))
    ? JSON.stringify([matrix,panels[0].kind,panels[0].files.map(file=>createHash('sha256').update(readFileSync(file)).digest('hex')),
        panels[0].images]) : null;
  if (memoKey && uploadedMemo.has(memoKey)) {
    return [{...uploadedMemo.get(memoKey),id:panels[0].id}];
  }
  const script = fileURLToPath(new URL('./compare-vip-images.py', import.meta.url));
  for (const [command, prefix] of [['py', ['-3']], ['python', []]]) {
    const r = spawnSync(command, [...prefix, '-X', 'utf8', script], {
      input: JSON.stringify({ panels, matrix, cacheDir }), encoding: 'utf8', timeout: 180000,
      maxBuffer: 16 * 1024 * 1024, windowsHide: true,
    });
    if (r.error?.code === 'ENOENT') continue;
    if (r.error || r.status !== 0) throw new Error('图片内容比对失败：' + (r.error || r.stderr));
    const result = JSON.parse(r.stdout);
    if (memoKey && result[0]?.ok) {
      if (uploadedMemo.size >= 256) uploadedMemo.delete(uploadedMemo.keys().next().value);
      uploadedMemo.set(memoKey,result[0]);
    }
    return result;
  }
  throw new Error('图片比对需要 Python 3 和 Pillow');
}

export function identifyUploaded(items) {
  const used = new Set();
  return items.map((item, position) => {
    if (item.broken) return -1;
    if (item.error) throw new Error(`第 ${position + 1} 张无法比对：${item.error}`);
    const ranks = item.distances.map((distance, index) => ({distance, index}))
      .sort((a, b) => a.distance - b.distance);
    const [best, second] = ranks;
    if (!best || best.distance > 12 || (second && second.distance - best.distance < 1)
        || used.has(best.index)) {
      throw new Error(`第 ${position + 1} 张身份不明确或重复，保留面板供检查`);
    }
    used.add(best.index);
    return best.index;
  });
}
