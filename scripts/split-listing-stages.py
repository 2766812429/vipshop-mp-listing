"""Prepare two or three independent browser workers with a shared stage queue."""
import argparse
import json
from pathlib import Path
import re

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('cfg',type=Path)
    parser.add_argument('--out',type=Path,required=True)
    parser.add_argument('--split',type=int,choices=(2,3),default=2)
    args=parser.parse_args()
    data=json.loads(args.cfg.read_text(encoding='utf-8-sig'))
    store=data.get('store')
    workers=data.get('workers',[])
    names=data.get('names')
    selected=[w for w in workers if not names or w['name'] in names]
    if not isinstance(store,str) or not store.strip():
        parser.error('请先指定统一的 store')
    if len(selected)<2 or len({w['name'] for w in selected})!=len(selected):
        parser.error('需要至少两个不重复的商品')
    if any(w.get('store') and w['store']!=store for w in selected):
        parser.error('分片包含不同店铺')
    if not data.get('imgRoot'):
        parser.error('缺少 imgRoot')
    out=args.out.resolve()
    out.mkdir(parents=True,exist_ok=False)
    count=min(len(selected),args.split)
    shards=[[] for _ in range(count)]
    loads=[0]*count
    # In plan order, give the next item to the lane with least planned SKU work.
    for item in selected:
        lane=min(range(count),key=loads.__getitem__)
        shards[lane].append(item)
        loads[lane]+=max(1,len(item.get('skus') or []))
    name=re.sub(r'[^a-zA-Z0-9_-]+','-',str(data.get('space') or out.name)).strip('-') or 'vip-batch'
    paths=[]
    results=[]
    for i, shard in enumerate(shards,1):
        dest=out/f'worker-{i}'
        dest.mkdir()
        config={**data,'workers':shard,'names':[w['name'] for w in shard],
                'imgRoot':str((args.cfg.resolve().parent/data['imgRoot']).resolve()),
                'workDir':str(dest),'timingDir':str(out/'timing'),'stageCoordDir':str(out/'stages'),
                'space':f'{name}-{i}'}
        if data.get('cacheDir'):
            config['cacheDir']=str((args.cfg.resolve().parent/data['cacheDir']).resolve())
        path=dest/'cfg.json'
        path.write_text(json.dumps(config,ensure_ascii=False,indent=2),encoding='utf8')
        paths.append(str(path))
        results.append(str(dest))
    (out/'shards.json').write_text(json.dumps({'store':store,'configs':paths,'resultDirs':results,
        'timingDir':str(out/'timing'),'stageCoordDir':str(out/'stages')},ensure_ascii=False,indent=2),encoding='utf8')
    print(out/'shards.json')

if __name__=='__main__':
    main()
