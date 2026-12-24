"""What adacompact did in one Codex session, read from that session's own record.

Usage: python bench/lib/codex_live.py <rollout .jsonl of the session> [--since 2026-12-24T20:00:00Z]

Prints one JSON object: for every request of the agent that a compaction followed, the times of the turn's end,
of the compaction and of the wake-up, and the sizes Codex wrote down. Only times, sizes and the tool's own answer
are read. No text of the conversation is printed or kept, and no id.

A request is found by the tool's answer ("adacompact: noted ..."). An agent that prints a file holding that
sentence shows it too, so a sentence that no compaction followed is not listed.
"""
import json
import re
import sys
from datetime import datetime


def stamp(text):
    return datetime.fromisoformat(text.replace('Z', '+00:00'))


def seconds(later, earlier):
    return None if later is None or earlier is None else round((stamp(later) - stamp(earlier)).total_seconds(), 2)


def rows_of(path, since):
    with open(path, 'rb') as handle:
        for raw in handle:
            try:
                row = json.loads(raw)
            except ValueError:
                continue
            at = row.get('timestamp')
            if isinstance(at, str) and at >= since:
                yield at, row


def main():
    args = sys.argv[1:]
    since = args[args.index('--since') + 1] if '--since' in args else ''
    path = [a for a in args if not a.startswith('--') and a != since][0]

    runs = []
    run = None
    size = None
    window = None
    for at, row in rows_of(path, since):
        payload = row.get('payload') if isinstance(row.get('payload'), dict) else {}
        kind = payload.get('type')
        if kind == 'token_count':
            info = payload.get('info') or {}
            last = (info.get('last_token_usage') or {}).get('total_tokens')
            if isinstance(last, (int, float)):
                size = int(last)
                window = info.get('model_context_window', window)
                if run is not None and run.get('compactedAt') is None:
                    run['tokensBefore'] = size
                elif run is not None and run.get('wokenAt') is not None and 'firstRequestAfterCompactionTokens' not in run:
                    run['firstRequestAfterCompactionTokens'] = size
                elif run is not None and run.get('compactedAt') is not None and 'tokensAfterByHost' not in run:
                    run['tokensAfterByHost'] = size
        elif kind in ('function_call_output', 'custom_tool_call_output', 'mcp_tool_call_output'):
            out = payload.get('output')
            text = out if isinstance(out, str) else json.dumps(out)
            found = re.search(r'adacompact: noted[^"\\]*', text or '')
            if found:
                run = {'askedAt': at, 'answer': found.group(0).strip(), 'window': window}
                runs.append(run)
        elif kind == 'task_complete' and run is not None:
            if run.get('turnEndedAt') is None:
                run['turnEndedAt'] = at
            elif run.get('wokenAt') is not None and run.get('turnAfterWakeUpEndedAt') is None:
                run['turnAfterWakeUpEndedAt'] = at
        elif kind == 'task_started' and run is not None and run.get('turnEndedAt') is not None:
            if run.get('compactionStartedAt') is None:
                run['compactionStartedAt'] = at
            elif run.get('compactedAt') is not None and run.get('wokenAt') is None:
                run['wokenAt'] = at
        elif row.get('type') == 'compacted' and run is not None and run.get('compactedAt') is None:
            run['compactedAt'] = at
            if isinstance(payload.get('window_number'), int):
                run['contextWindowNumber'] = payload['window_number']

    for item in runs:
        item['secondsFromTurnEndToCompactionStart'] = seconds(item.get('compactionStartedAt'), item.get('turnEndedAt'))
        item['compactionSeconds'] = seconds(item.get('compactedAt'), item.get('compactionStartedAt'))
        item['secondsFromCompactionEndToWakeUp'] = seconds(item.get('wokenAt'), item.get('compactedAt'))
        item['secondsOfWorkInTheTurnAfterTheWakeUp'] = seconds(item.get('turnAfterWakeUpEndedAt'), item.get('wokenAt'))
    ran = [item for item in runs if item.get('compactedAt') is not None]
    print(json.dumps({'host': 'codex', 'compactionsAfterARequest': len(ran), 'runs': ran}, indent=1))


main()
