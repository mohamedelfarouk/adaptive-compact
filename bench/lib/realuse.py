"""What real use of the add-on looks like, in numbers only, from the records Claude Code keeps of a session.

Usage: python bench/lib/realuse.py [--until 2026-12-24T13:45:00Z] [--ceiling 967000] [--default-ceiling 367000]
                                   <session record .jsonl> [more records ...]

It reads, for each record, from the first call to the add-on's tool onwards: every request to the model on
the main thread (time and context size), every compaction (time, who started it, size before and after, how
long it took), every call to the add-on's tool (time, action, the LENGTHS of its texts, and the first words
of the tool's own answer), every end of a turn, and for each prompt only who sent it. It copies no text of
the conversation, and it prints totals and percentiles only: no time of day, no session id.

The report (JSON) is what docs/DEFAULTS.md and docs/EVIDENCE.md quote. The records themselves are private
and are not in this repository. A session record is the .jsonl file under ~/.claude/projects/<folder>/.
"""
import json
import re
import sys
from datetime import datetime

OWN = re.compile(r'selfcompact|adacompact')
WAKE = re.compile(r'\[(selfcompact|adacompact)\]')
IDLE = 600  # two requests more than ten minutes apart: the time between them is not counted as work


def epoch(stamp):
    try:
        return datetime.fromisoformat(stamp.replace('Z', '+00:00')).timestamp()
    except (AttributeError, ValueError):
        return None


def head_of(content, limit=300):
    if isinstance(content, str):
        return content[:limit]
    if isinstance(content, list):
        for part in content:
            if isinstance(part, dict) and part.get('type') == 'text':
                return (part.get('text') or '')[:limit]
    return ''


def result_text(part):
    inner = part.get('content')
    if isinstance(inner, str):
        return inner
    if isinstance(inner, list):
        return '\n'.join(x.get('text', '') for x in inner if isinstance(x, dict) and x.get('type') == 'text')
    return ''


def read(path, until):
    """The rows this needs from one record, as numbers and kinds."""
    out = {'requests': [], 'compactions': [], 'calls': [], 'turn_ends': [], 'prompts': [], 'models': []}
    seen, pending = set(), {}
    with open(path, 'rb') as handle:
        for raw in handle:
            if not (b'"type":"assistant"' in raw or b'"type":"user"' in raw or b'compact' in raw or b'turn_duration' in raw):
                continue
            try:
                row = json.loads(raw)
            except ValueError:
                continue
            if row.get('isSidechain'):
                continue
            at = epoch(row.get('timestamp'))
            if at is None or (until is not None and at > until):
                continue
            meta = row.get('compactMetadata') or row.get('compact_metadata')
            if meta:
                out['compactions'].append({'at': at, 'trigger': meta.get('trigger'), 'before': meta.get('preTokens', meta.get('pre_tokens')),
                                           'after': meta.get('postTokens', meta.get('post_tokens')), 'ms': meta.get('durationMs', meta.get('duration_ms'))})
                continue
            if row.get('type') == 'system' and row.get('subtype') == 'turn_duration':
                out['turn_ends'].append(at)
                continue
            message = row.get('message') if isinstance(row.get('message'), dict) else {}
            content = message.get('content')
            if row.get('type') == 'assistant':
                usage = message.get('usage') or {}
                size = (usage.get('input_tokens') or 0) + (usage.get('cache_read_input_tokens') or 0) + (usage.get('cache_creation_input_tokens') or 0)
                if size and message.get('id') not in seen:
                    seen.add(message.get('id'))
                    out['requests'].append((at, size))
                    out['models'].append((at, str(message.get('model') or 'not named')))
                for part in content if isinstance(content, list) else []:
                    if isinstance(part, dict) and part.get('type') == 'tool_use' and OWN.search(str(part.get('name'))):
                        given = part.get('input') or {}
                        call = {'at': at, 'action': given.get('action'), 'force': given.get('force') is True, 'size': size or None,
                                'keep': len(given.get('keep') or given.get('instructions') or ''), 'note': len(given.get('note') or given.get('resume') or '')}
                        pending[part.get('id')] = call
                        out['calls'].append(call)
            elif row.get('type') == 'user':
                if row.get('isCompactSummary'):
                    out['prompts'].append((at, 'summary', len(head_of(content, 10 ** 9))))
                    continue
                is_result = False
                for part in content if isinstance(content, list) else []:
                    if isinstance(part, dict) and part.get('type') == 'tool_result':
                        is_result = True
                        call = pending.pop(part.get('tool_use_id'), None)
                        if call is not None:
                            call['answer'] = result_text(part)[:160]
                            call['refused'] = part.get('is_error') is True
                if is_result or row.get('isMeta'):
                    continue
                head = head_of(content)
                if WAKE.search(head) or 'plugin sent a message' in head:
                    who = 'add-on'
                elif '<task-notification>' in head:
                    who = 'task'
                elif '<command-name>/compact</command-name>' in head:
                    who = 'typed-compact'
                elif head.startswith(('<local-command', '<command-name>', '<command-message>')) or not head.strip():
                    who = 'other'
                else:
                    who = 'person'
                out['prompts'].append((at, who, 0))
    return out


def spread(values, points=(0, 10, 25, 50, 75, 90, 100), digits=0):
    values = sorted(v for v in values if v is not None)
    if not values:
        return None
    out = {'n': len(values)}
    for p in points:
        k = (len(values) - 1) * p / 100
        lo, hi = int(k), min(int(k) + 1, len(values) - 1)
        v = values[lo] + (values[hi] - values[lo]) * (k - lo)
        out['min' if p == 0 else 'max' if p == 100 else 'median' if p == 50 else f'p{p}'] = round(v, digits) if digits else round(v)
    return out


def reason(call):
    answer = (call.get('answer') or '').lower()
    if not call.get('refused'):
        return 'taken' if 'noted' in answer else 'other'
    for words, name in (('both needed', 'a text was missing (version 0.1 required both)'), ('compactions in a session', 'the old limit of 8 a session (version 0.1)'),
                        ('the last compaction was', 'the gap since the last compaction')):
        if words in answer:
            return name
    return 'refused, other'


def main():
    args = sys.argv[1:]
    options = {'--until': None, '--ceiling': '967000', '--default-ceiling': '367000'}
    paths = []
    while args:
        word = args.pop(0)
        if word in options:
            options[word] = args.pop(0)
        else:
            paths.append(word)
    until = epoch(options['--until']) if options['--until'] else None
    ceiling, default_ceiling = int(options['--ceiling']), int(options['--default-ceiling'])
    marks = {'40': round(default_ceiling * 0.4), '60': round(default_ceiling * 0.6), '90': round(default_ceiling * 0.9), '100': default_ceiling}

    pool = {name: [] for name in (
        'before', 'after', 'floor', 'seconds', 'keep', 'note', 'gap_any', 'gap_to_request', 'size_at_request', 'gain_at_request', 'step', 'rate', 'cycle_requests',
        'end_to_start', 'end_to_wake', 'wake_to_reply', 'request_to_wake', 'summary_chars', 'after_wake_requests', 'after_wake_minutes', 'person_away_minutes',
        'person_delay', 'task_delay', 'days')}
    climbs = {name: [] for name in marks}
    counts = {'sessions': len(paths), 'requests_asked': 0, 'requests_by_outcome': {}, 'forced': 0, 'usage_calls': 0, 'compactions_by_the_agent': 0,
              'compactions_typed': 0, 'compactions_by_the_host': 0, 'wake_ups': 0, 'wake_ups_followed_by_a_reply': 0, 'wake_ups_followed_by_10_requests': 0,
              'compactions_failed': 0, 'most_in_any_60_minutes': 0, 'kth_in_an_hour': {}, 'started_at_the_first_look': 0}
    sequences = []
    by_model = {}

    for path in paths:
        s = read(path, until)
        calls = s['calls']
        if not calls:
            continue
        first = min(c['at'] for c in calls)
        requests = s['requests']
        compactions = sorted((c for c in s['compactions'] if c['at'] >= first - 60), key=lambda c: c['at'])
        asks = [c for c in calls if c['action'] == 'request']
        counts['requests_asked'] += len(asks)
        counts['usage_calls'] += sum(1 for c in calls if c['action'] == 'usage')
        for at, model in s['models']:
            if at >= first:
                by_model[model] = by_model.get(model, 0) + 1
        counts['forced'] += sum(1 for c in asks if c['force'])
        for c in asks:
            name = reason(c)
            counts['requests_by_outcome'][name] = counts['requests_by_outcome'].get(name, 0) + 1
        taken = sorted(c['at'] for c in asks if reason(c) == 'taken')
        pool['days'].append((requests[-1][0] - first) / 86400)
        people = sorted(at for at, who, _ in s['prompts'] if who == 'person')
        wakes = sorted(at for at, who, _ in s['prompts'] if who == 'add-on' and at >= first)
        summaries = sorted((at, n) for at, who, n in s['prompts'] if who == 'summary')
        ends = sorted(s['turn_ends'])

        for c in compactions:
            before = [t for t in taken if 0 <= c['at'] - t <= 900]
            c['own'] = bool(before) and c['trigger'] == 'manual'
            c['asked'] = max(before) if before else None
            if c['own']:
                counts['compactions_by_the_agent'] += 1
            elif c['trigger'] == 'auto':
                counts['compactions_by_the_host'] += 1
            else:
                counts['compactions_typed'] += 1
        own = [c for c in compactions if c['own']]
        counts['compactions_failed'] += 0  # a taken request that began a compaction and did not finish: none can be told apart from "replaced"
        pool['before'] += [c['before'] for c in own if c['before']]
        pool['after'] += [c['after'] for c in compactions if c['after']]
        pool['seconds'] += [c['ms'] / 1000 for c in compactions if c['ms']]
        for c in asks:
            if reason(c) == 'taken':
                if c['keep']:
                    pool['keep'].append(c['keep'])
                if c['note']:
                    pool['note'].append(c['note'])
        times = [c['at'] for c in compactions]
        pool['gap_any'] += [(b - a) / 60 for a, b in zip(times, times[1:])]

        # the hour
        own_times = [c['at'] for c in own]
        for index, at in enumerate(own_times):
            k = sum(1 for other in own_times[:index + 1] if at - other < 3600)
            counts['kth_in_an_hour'][str(k)] = counts['kth_in_an_hour'].get(str(k), 0) + 1
            counts['most_in_any_60_minutes'] = max(counts['most_in_any_60_minutes'], k)
        sequences.append([(c['at'], c['own'], c['asked']) for c in compactions])

        for c in own:
            earlier = [t for t in times if t < c['at'] - 1]
            if earlier:
                pool['gap_to_request'].append((c['asked'] - max(earlier)) / 60)
            last_typed = [t for t in people if t < c['asked']]
            if last_typed:
                pool['person_away_minutes'].append((c['asked'] - last_typed[-1]) / 60)
            # the run of this compaction: turn end, start, wake-up, first reply
            end = next((t for t in ends if t >= c['asked']), None)
            if end is not None and c['ms']:
                started = c['at'] - c['ms'] / 1000
                pool['end_to_start'].append(started - end)
                if started - end < 2.5:
                    counts['started_at_the_first_look'] += 1
            woke = next((t for t in wakes if t >= c['at']), None)
            following = next((x['at'] for x in compactions if x['at'] > c['at']), None)
            if woke is not None and (following is None or woke < following):
                counts['wake_ups'] += 1
                pool['end_to_wake'].append(woke - c['at'])
                pool['request_to_wake'].append(woke - c['asked'])
                reply = next((at for at, _ in requests if at > woke), None)
                if reply is not None:
                    counts['wake_ups_followed_by_a_reply'] += 1
                    pool['wake_to_reply'].append(reply - woke)
                stop = min(t for t in (next((t for t in people if t > woke), None), following, requests[-1][0] + 1) if t is not None)
                inside = [at for at, _ in requests if woke < at < stop]
                pool['after_wake_requests'].append(len(inside))
                pool['after_wake_minutes'].append((inside[-1] - woke) / 60 if inside else 0)
                if len(inside) >= 10:
                    counts['wake_ups_followed_by_10_requests'] += 1
            chars = next((n for at, n in summaries if at >= c['at'] - 1), None)
            if chars:
                pool['summary_chars'].append(chars)
        for c in asks:
            if reason(c) != 'taken' or not c['size']:
                continue
            pool['size_at_request'].append(c['size'])

        # cycles: from one compaction to the next
        for c, following in zip(compactions, compactions[1:] + [None]):
            stop = following['at'] if following else requests[-1][0] + 1
            inside = [(at, size) for at, size in requests if c['at'] < at < stop]
            if len(inside) < 3:
                continue
            floor = inside[0][1]
            pool['floor'].append(floor)
            pool['cycle_requests'].append(len(inside))
            pool['step'] += [b[1] - a[1] for a, b in zip(inside, inside[1:]) if b[1] > a[1]]
            worked = sum(min(b[0] - a[0], IDLE) for a, b in zip(inside, inside[1:])) / 60
            grown = inside[-1][1] - floor
            if worked > 5 and grown > 20000:
                pool['rate'].append(grown / worked)
            for name, mark in marks.items():
                hit = next((row for row in inside if row[1] >= mark), None)
                if hit is not None and floor < mark:
                    climbs[name].append(sum(min(b[0] - a[0], IDLE) for a, b in zip(inside, inside[1:]) if b[0] <= hit[0]) / 60)
            ask = next((a for a in asks if reason(a) == 'taken' and a['size'] and c['at'] < a['at'] < stop), None)
            if ask is not None:
                pool['gain_at_request'].append(ask['size'] - floor)

        # after a turn's end: how soon the next prompt came, by who sent it
        prompts = sorted((at, who) for at, who, _ in s['prompts'])
        cursor = 0
        for index, end in enumerate(ends):
            while cursor < len(prompts) and prompts[cursor][0] <= end:
                cursor += 1
            if cursor == len(prompts):
                break
            at, who = prompts[cursor]
            if index + 1 < len(ends) and at > ends[index + 1]:
                continue
            if who == 'person':
                pool['person_delay'].append(at - end)
            elif who == 'task':
                pool['task_delay'].append(at - end)

    # the limits replayed over the real sequence
    total_own = sum(sum(1 for _, own, _ in seq if own) for seq in sequences)
    replay = {}
    for gap in (0, 5, 10, 15, 20, 25, 30):
        replay[f'gap {gap} min'] = {}
        for cap in (1, 2, 3, 4, 6):
            refused = 0
            for seq in sequences:
                kept, last = [], None
                for at, own, asked in seq:
                    if not own:
                        last = at
                    elif sum(1 for t in kept if asked - t < 3600) >= cap or (last is not None and asked - last < gap * 60):
                        refused += 1
                    else:
                        kept.append(at)
                        last = at
            replay[f'gap {gap} min'][f'{cap} an hour'] = refused

    share = [b * 100 / ceiling for b in pool['before']]
    step = pool['step']
    report = {
        'what': 'Real use of the add-on, numbers only. Made by bench/lib/realuse.py from session records that are not in this repository.',
        'until': options['--until'],
        'ceiling_in_force': ceiling,
        'counts': counts,
        'requests_to_the_model_by_model': dict(sorted(by_model.items(), key=lambda pair: -pair[1])),
        'days_from_the_first_call_to_the_last_request': spread(pool['days'], (0, 50, 100), 1),
        'size_before_a_compaction_the_agent_asked_for': spread(pool['before']),
        'the_same_as_percent_of_the_ceiling': spread(share, digits=1),
        'how_many_before_each_mark': {'at or under 40 percent': sum(1 for v in share if v <= 40), 'over 40 to 60': sum(1 for v in share if 40 < v <= 60),
                                      'over 60 to 90': sum(1 for v in share if 60 < v <= 90), 'over 90': sum(1 for v in share if v > 90)},
        'size_when_asked': spread(pool['size_at_request']),
        'gain_when_asked_over_the_first_request_after_the_last_compaction': spread(pool['gain_at_request']),
        'size_after_by_the_hosts_own_count': spread(pool['after'], (0, 50, 100)),
        'size_at_the_first_request_after_a_compaction': spread(pool['floor'], (0, 25, 50, 75, 100)),
        'seconds_a_compaction_took': spread(pool['seconds'], (0, 50, 90, 100)),
        'summary_characters': spread(pool['summary_chars'], (0, 50, 100)),
        'keep_text_characters': dict(spread(pool['keep']) or {}, over={str(cap): sum(1 for v in pool['keep'] if v > cap) for cap in (1500, 4000, 8000, 12000)}),
        'note_characters': dict(spread(pool['note']) or {}, over={str(cap): sum(1 for v in pool['note'] if v > cap) for cap in (1000, 2000, 5000)}),
        'minutes_between_two_compactions_of_any_kind': dict(spread(pool['gap_any'], (0, 5, 10, 25, 50), 1) or {}, under={str(m): sum(1 for v in pool['gap_any'] if v < m) for m in (10, 15, 20, 30)}),
        'minutes_from_the_last_compaction_to_a_request': dict(spread(pool['gap_to_request'], (0, 5, 10, 25, 50), 1) or {}, under={str(m): sum(1 for v in pool['gap_to_request'] if v < m) for m in (10, 15, 20, 30)}),
        'own_compactions_refused_if_the_limits_had_been': dict(replay, of=total_own),
        'requests_in_a_cycle': spread(pool['cycle_requests'], (0, 25, 50, 75, 100)),
        'tokens_added_a_working_minute': spread(pool['rate'], (0, 25, 50, 75, 90, 100)),
        'tokens_added_from_one_request_to_the_next': dict(spread(step, (50, 90, 99, 99.9, 100)) or {}, steps_larger_than_a_tenth_of_the_default_ceiling=sum(1 for v in step if v > default_ceiling / 10),
                                                          steps_larger_than_a_tenth_of_the_ceiling_in_force=sum(1 for v in step if v > ceiling / 10)),
        'at_the_default_ceiling': {
            'ceiling': default_ceiling,
            'working_minutes_from_a_compaction_to': {f'{name} percent ({mark} tokens)': dict(spread(climbs[name], (0, 5, 10, 25, 50), 1) or {}, under={str(m): sum(1 for v in climbs[name] if v < m) for m in (5, 10, 15, 20)})
                                                     for name, mark in marks.items()},
        },
        'seconds_from_the_turns_end_to_the_start_of_the_compaction': spread(pool['end_to_start'], (0, 50, 100), 2),
        'seconds_from_the_compactions_end_to_the_wake_up': dict(spread(pool['end_to_wake'], (0, 50, 90, 100), 2) or {}, later_than_30_seconds=sum(1 for v in pool['end_to_wake'] if v > 30),
                                                                the_late_ones=sorted(round(v) for v in pool['end_to_wake'] if v > 30)),
        'seconds_from_the_wake_up_to_the_first_reply': spread(pool['wake_to_reply'], (0, 50, 90, 100), 2),
        'seconds_from_the_request_to_the_wake_up': spread(pool['request_to_wake'], (0, 50, 90, 100)),
        'after_a_wake_up_until_a_person_typed_or_the_next_compaction': {'requests': spread(pool['after_wake_requests'], (0, 25, 50, 75, 100)), 'minutes': spread(pool['after_wake_minutes'], (0, 25, 50, 75, 100), 1)},
        'minutes_since_a_person_last_typed_when_the_agent_asked': dict(spread(pool['person_away_minutes'], (0, 25, 50, 75, 100), 1) or {}, over={str(m): sum(1 for v in pool['person_away_minutes'] if v > m) for m in (30, 120)}),
        'seconds_from_a_turns_end_to_the_next_message_typed_by_a_person': dict(spread(pool['person_delay'], (0, 1, 5, 50), 2) or {}, under={str(m): sum(1 for v in pool['person_delay'] if v < m) for m in (2, 5, 10)}),
        'seconds_from_a_turns_end_to_a_background_tasks_report': dict(spread(pool['task_delay'], (0, 25, 50), 2) or {}, under={str(m): sum(1 for v in pool['task_delay'] if v < m) for m in (0.1, 2, 5)}),
    }
    print(json.dumps(report, indent=1))


if __name__ == '__main__':
    main()
