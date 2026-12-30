import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export async function recordTiming(root, event) {
  if (!root) return;
  await fs.mkdir(root, {recursive:true});
  const name = path.join(root, randomUUID());
  await fs.writeFile(name+'.part', JSON.stringify(event));
  await fs.rename(name+'.part',name+'.json');
}

export async function timed(root, stage, item, action, classify = () => 'ok') {
  const startMs = Date.now();
  let status = 'failed';
  try {
    const result = await action();
    status = classify(result);
    return result;
  } finally {
    await recordTiming(root,{stage,item,startMs,endMs:Date.now(),status});
  }
}
