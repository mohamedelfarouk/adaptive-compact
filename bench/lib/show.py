"""Print the order of one headless session's events with their times: python bench/lib/show.py <file.jsonl> [first index]"""
import io
import json
import sys

rows = [json.loads(line) for line in io.open(sys.argv[1], encoding='utf-8') if line.strip()]
first = int(sys.argv[2]) if len(sys.argv) > 2 else 0
t0 = None
for i, e in enumerate(rows):
    t = e.get('type')
    st = e.get('subtype', '')
    at = e.get('at') if isinstance(e.get('at'), (int, float)) else None
    if t0 is None and at:
        t0 = at
    if i < first:
        continue
    rel = f"{(at - t0) / 1000:7.1f}s" if at else "        "
    extra = ''
    if t == 'assistant':
        parts = []
        for b in e['message'].get('content', []):
            if b['type'] == 'text':
                parts.append('TEXT:' + b['text'][:90].replace('\n', ' '))
            elif b['type'] == 'tool_use':
                parts.append('CALL:' + b['name'] + json.dumps(b['input'])[:90])
            else:
                parts.append(b['type'])
        extra = ' | '.join(parts)
    elif t == 'user':
        extra = json.dumps(e['message'].get('content'))[:230]
    elif t == 'result':
        extra = f"stop={e.get('stop_reason')} turns={e.get('num_turns')} result={str(e.get('result'))[:90]!r}"
    elif t == 'system' and st == 'init':
        extra = ''
    elif t == 'bench':
        extra = json.dumps({k: v for k, v in e.items() if k != 'args'})[:300]
    else:
        extra = json.dumps({k: v for k, v in e.items() if k not in ('type', 'subtype', 'at', 'session_id', 'uuid')})[:230]
    print(i, rel, t, st, extra)
