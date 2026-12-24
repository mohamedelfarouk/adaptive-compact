"""What the agents asked of the add-on's tool in the kept test results, in numbers.

Usage: python bench/lib/asked.py [folder of results, default bench/results-2026-12-24]

It reads every kept event file (.jsonl and .jsonl.gz) and prints, as JSON: how many requests were made,
how the tool answered them, and how long the two optional texts were, with those a cap refused.
docs/DEFAULTS.md quotes it.
"""
import gzip
import json
import os
import re
import sys

root = sys.argv[1] if len(sys.argv) > 1 else os.path.join('bench', 'results-2026-12-24')
ANSWERS = (('noted', 'taken'), ('over the cap', 'refused: a text over its cap'), ('between two', 'refused: too soon after a compaction'),
           ('worth it', 'refused: not worth it yet'), ('in the last hour', 'refused: the hour is full'))


def spread(values):
    values = sorted(values)
    if not values:
        return None
    return {'n': len(values), 'min': values[0], 'median': values[len(values) // 2], 'p90': values[int(len(values) * 0.9)], 'max': values[-1]}


sent = {'keep': [], 'note': []}
over = {'keep': [], 'note': []}
answers = {}
requests = 0
files = 0
for folder, _, names in os.walk(root):
    for name in sorted(names):
        if not name.endswith(('.jsonl', '.jsonl.gz')):
            continue
        files += 1
        with open(os.path.join(folder, name), 'rb') as handle:
            raw = handle.read()
        text = (gzip.decompress(raw) if name.endswith('.gz') else raw).decode('utf-8', 'replace')
        for line in text.split('\n'):
            if 'adacompact' not in line:
                continue
            try:
                event = json.loads(line)
            except ValueError:
                continue
            message = event.get('message') if isinstance(event, dict) else None
            content = message.get('content') if isinstance(message, dict) else None
            for part in content if isinstance(content, list) else []:
                if not isinstance(part, dict):
                    continue
                given = part.get('input') or {}
                if part.get('type') == 'tool_use' and 'adacompact' in str(part.get('name')) and given.get('action') == 'request':
                    requests += 1
                    for field in sent:
                        if isinstance(given.get(field), str):
                            sent[field].append(len(given[field]))
                if part.get('type') == 'tool_result':
                    inner = part.get('content')
                    said = inner if isinstance(inner, str) else ' '.join(x.get('text', '') for x in inner or [] if isinstance(x, dict))
                    if not said.startswith('adacompact:') or 'context:' in said[:40]:
                        continue
                    kind = next((label for words, label in ANSWERS if words in said), None)
                    if kind is None:
                        continue
                    answers[kind] = answers.get(kind, 0) + 1
                    cap = re.search(r'"(keep|note)" is ([\d,]+) characters', said)
                    if cap:
                        over[cap.group(1)].append(int(cap.group(2).replace(',', '')))

print(json.dumps({
    'what': 'Requests to the add-on in the kept test results. Made by bench/lib/asked.py.',
    'event_files': files,
    'requests': requests,
    'answers': dict(sorted(answers.items())),
    'keep_text_characters': dict(spread(sent['keep']) or {}, refused_by_the_cap=len(over['keep']), longest_refused=max(over['keep'], default=None)),
    'note_characters': dict(spread(sent['note']) or {}, refused_by_the_cap=len(over['note']), longest_refused=max(over['note'], default=None)),
}, indent=1))
