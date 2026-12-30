import fs from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {recordTiming} from './listing-timing.mjs';

/** One worker per stage, with independent upload and transparent generation slots. */
export async function withStage(dir, timingDir, stage, item, action, timeoutMs = 900000) {
  if (!dir) return action();
  if (!['upload','transparent'].includes(stage)) throw new Error('未知浏览器阶段：'+stage);
  await fs.mkdir(dir,{recursive:true});
  const lock = path.join(dir, stage+'.lock');
  const startMs = Date.now();
  while (true) {
    try {
      await fs.mkdir(lock);
      break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (Date.now()-startMs >= timeoutMs) throw new Error('等待阶段超时：'+lock);
      await delay(250);
    }
  }
  try {
    await recordTiming(timingDir,{stage:stage+'-queue',item,startMs,endMs:Date.now(),status:'ok'});
    return await action();
  } finally {
    await fs.rmdir(lock);
  }
}
