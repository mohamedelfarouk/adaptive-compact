"""What one real Claude Code session's own record says about each compaction the add-on was asked for.

Usage: python bench/lib/live.py [--since 2026-12-24T17:12:00Z] <session record .jsonl> [more records ...]

For each request to the adacompact tool it prints, as JSON: when it was asked, how long the two texts
were, the tool's answer, when the turn ended, the compaction (size before, how long it took), how long
the summary is, the size of the first request after the compaction, when the wake-up entered and its
first line, and the size of the first request after the wake-up.
It copies no text of the conversation: only times, sizes, and the tool's own fixed sentences.
With --since, only the requests asked at or after that moment are listed.
A session record is the .jsonl file Claude Code keeps under ~/.claude/projects/<folder>/.
"""
import json
import re
import sys
from datetime import datetime

# The add-on's two names: selfcompact (version 0.1.0) and adacompact (from 0.1.1).
OWN = re.compile(r'selfcompact|adacompact')
WAKE = re.compile(r'\[(selfcompact|adacompact)\]')


def when(stamp):
    return None if not stamp else datetime.fromisoformat(stamp.replace('Z', '+00:00'))


def text_of(message):
    content = message.get('content') if isinstance(message, dict) else None
    if isinstance(content, str):
        return content
    return '\n'.join(part.get('text', '') for part in content or [] if isinstance(part, dict) and part.get('type') == 'text')


def result_text(part):
    inner = part.get('content')
    return inner if isinstance(inner, str) else text_of({'content': inner})


def seconds(later, earlier):
    return None if later is None or earlier is None else round((later - earlier).total_seconds(), 2)


def request_tokens(row):
    usage = (row.get('message') or {}).get('usage') or {}
    return (usage.get('input_tokens') or 0) + (usage.get('cache_read_input_tokens') or 0) + (usage.get('cache_creation_input_tokens') or 0)


def runs_of(path):
    rows = []
    with open(path, 'r', encoding='utf-8') as handle:
        for line in handle:
            # Only the rows this needs are parsed: a record can hold copies of whole requests.
            if not any(mark in line for mark in ('adacompact', 'selfcompact', 'compact_boundary', 'isCompactSummary', 'turn_duration', '"type":"assistant"')):
                continue
            try:
                rows.append(json.loads(line))
            except json.JSONDecodeError:
                continue

    runs = []
    for index, row in enumerate(rows):
        message = row.get('message') or {}
        content = message.get('content') if isinstance(message, dict) else None
        if row.get('type') != 'assistant' or not isinstance(content, list):
            continue
        for part in content:
            if not (isinstance(part, dict) and part.get('type') == 'tool_use' and OWN.search(str(part.get('name')))):
                continue
            given = part.get('input') or {}
            if given.get('action') != 'request':
                continue
            run = {
                'askedAt': row.get('timestamp'),
                'tool': str(part.get('name')).split('__')[-1],
                'textChars': {name: len(value) for name, value in given.items() if isinstance(value, str) and name != 'action'},
                'force': given.get('force'),
            }
            asked = when(row.get('timestamp'))
            ended = compacted = woken = None
            for later in rows[index + 1:]:
                kind = later.get('type')
                inner = (later.get('message') or {}).get('content') if isinstance(later.get('message'), dict) else None
                if kind == 'assistant' and compacted is not None and 'firstRequestAfterCompactionTokens' not in run:
                    # The first request after the compaction, whoever started that turn: the wake-up, or a
                    # message the host had queued before it.
                    run['firstRequestAfterCompactionTokens'] = request_tokens(later)
                if kind == 'user' and isinstance(inner, list) and 'answer' not in run:
                    for block in inner:
                        if isinstance(block, dict) and block.get('type') == 'tool_result' and block.get('tool_use_id') == part.get('id'):
                            run['answer'] = result_text(block)[:240]
                            run['taken'] = block.get('is_error') is not True and 'noted' in run['answer']
                    if run.get('taken') is False:
                        # A refused request leads to no compaction: what follows belongs to a later request.
                        break
                elif kind == 'system' and later.get('subtype') == 'turn_duration' and ended is None:
                    ended = when(later.get('timestamp'))
                    run['turnEndedAt'] = later.get('timestamp')
                elif kind == 'system' and later.get('subtype') == 'compact_boundary' and compacted is None:
                    meta = later.get('compactMetadata') or later.get('compact_metadata') or {}
                    compacted = when(later.get('timestamp'))
                    run['compactedAt'] = later.get('timestamp')
                    run['compaction'] = {'trigger': meta.get('trigger'), 'tokensBefore': meta.get('preTokens', meta.get('pre_tokens')), 'ms': meta.get('durationMs', meta.get('duration_ms'))}
                elif later.get('isCompactSummary') and 'summaryChars' not in run:
                    run['summaryChars'] = len(text_of(later.get('message') or {}))
                elif kind == 'user' and compacted is not None and woken is None and WAKE.search(text_of(later.get('message') or {})[:120]):
                    woken = when(later.get('timestamp'))
                    run['wokenAt'] = later.get('timestamp')
                    run['wakeUpSentBy'] = later.get('origin')
                    words = text_of(later.get('message') or {})
                    run['wakeUpFirstLine'] = words[WAKE.search(words).start():].split('\n')[0][:240]
                elif kind == 'assistant' and woken is not None:
                    run['firstReplyAt'] = later.get('timestamp')
                    run['firstRequestTokens'] = request_tokens(later)
                    break
                elif kind == 'assistant' and isinstance(inner, list) and compacted is None and woken is None and ended is not None:
                    # A reply before any compaction: the request did not lead to one.
                    break
            if compacted is not None and run.get('compaction', {}).get('ms') is not None and ended is not None:
                started = compacted.timestamp() - run['compaction']['ms'] / 1000
                run['secondsFromTurnEndToCompactionStart'] = round(started - ended.timestamp(), 2)
            run['secondsFromRequestToWakeUp'] = seconds(woken, asked)
            run['secondsFromCompactionEndToWakeUp'] = seconds(woken, compacted)
            run['secondsFromWakeUpToFirstReply'] = seconds(when(run.get('firstReplyAt')), woken)
            runs.append(run)
    return runs


if __name__ == '__main__':
    paths = sys.argv[1:]
    since = None
    if '--since' in paths:
        at = paths.index('--since')
        since = when(paths[at + 1])
        del paths[at:at + 2]
    out = []
    for index, path in enumerate(paths):
        runs = [run for run in runs_of(path) if since is None or when(run['askedAt']) >= since]
        out.append({'record': index + 1, 'runs': runs})
    print(json.dumps(out, indent=1))
