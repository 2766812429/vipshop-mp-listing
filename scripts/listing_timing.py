"""Record independent wall-clock segments for listing runs."""
import json
import time
import uuid
from contextlib import contextmanager
from pathlib import Path

def record(root, stage, start, end, status='ok', item=None):
    if not root:
        return
    root = Path(root)
    root.mkdir(parents=True, exist_ok=True)
    event = dict(stage=stage,startMs=start,endMs=end,status=status,item=item)
    name = uuid.uuid4().hex
    partial = root / (name + '.part')
    partial.write_text(json.dumps(event, ensure_ascii=False), encoding='utf8')
    partial.replace(root / (name + '.json'))

@contextmanager
def timed(root, stage, item=None):
    start = time.time_ns() // 1000000
    status = 'failed'
    try:
        yield
        status = 'ok'
    finally:
        record(root, stage, start, time.time_ns() // 1000000, status, item)

def union_ms(events):
    total, end = 0, None
    for left, right in sorted((e['startMs'],e['endMs']) for e in events):
        total += max(0, right - (left if end is None else max(left,end)))
        end = right if end is None else max(end,right)
    return total

def summary(events):
    stages = sorted({e['stage'] for e in events})
    return {'wallMs':max(e['endMs'] for e in events)-min(e['startMs'] for e in events) if events else 0,
            'activeMs':union_ms(events),'stages':{
                stage:{'wallMs':union_ms([e for e in events if e['stage']==stage]),
                       'count':sum(e['stage']==stage for e in events),
                       'failed':sum(e['stage']==stage and e['status']!='ok' for e in events)}
                for stage in stages},'events':events}
