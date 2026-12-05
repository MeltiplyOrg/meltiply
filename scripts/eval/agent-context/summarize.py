#!/usr/bin/env python3
import hashlib
import json
import re
import statistics
import sys
from collections import Counter, defaultdict
from pathlib import Path


root = Path(sys.argv[1])
key = json.loads((root / 'key.json').read_bytes())
paths_by_arm = {arm: set(json.loads((root / f'{arm}-present.json').read_bytes())) for arm in 'ABC'}
scoped = paths_by_arm['A']
known_lines = defaultdict(set)
for path in scoped - {'AGENTS.md', 'CLAUDE.md'}:
    file = root / 'base-A' / path
    for line in file.read_text(errors='replace').splitlines():
        line = line.strip()
        if len(line) >= 45 and re.search(r'[A-Za-z]', line):
            known_lines[line].add(path)

results = []
for trial, arm in key.items():
    directory = root / trial
    trace = (directory / 'trace.jsonl').read_bytes()
    frames = [json.loads(line) for line in trace.splitlines()]
    initial_messages = [f['message'] for f in frames if f['type'] == 'message_start']
    system = next(m['sections'] for m in initial_messages if m['role'] == 'system')
    first_user = next(m['timestamp'] for m in initial_messages if m['role'] == 'user')
    messages = [f['message'] for f in frames if f['type'] == 'message_end']
    times = [m['timestamp'] for m in messages if m['role'] == 'assistant']
    first_usage = next(m['usage'] for m in messages if m['role'] == 'assistant')
    starts = {f['toolCallId']: f for f in frames if f['type'] == 'tool_execution_start'}
    ends = {m['toolCallId']: m for m in messages if m['role'] == 'toolResult'}
    bulk_until = next(
        (ends[ident]['timestamp'] for ident, f in starts.items()
         if 'git status' in f['args'].get('command', '') and ident in ends), first_user
    )
    opens = [json.loads(line) for line in (directory / 'opens.jsonl').read_bytes().splitlines()]
    opened = {path for timestamp, path, _ in opens if path and timestamp * 1000 > bulk_until}
    startup = {path for timestamp, path, _ in opens if path and timestamp * 1000 < first_user}
    surfaced = set()
    for result in ends.values():
        for part in result['content']:
            for line in part.get('text', '').splitlines():
                normalized = re.sub(r'^(?:(?:[^:\s]+:)?\d+[:|\-]\s*)', '', line).strip()
                matches = known_lines.get(normalized, ())
                if len(matches) == 1:
                    surfaced.update(matches)
        call = starts.get(result['toolCallId'])
        if call and call['toolName'] == 'read' and not result.get('isError'):
            path = call['args'].get('path', '').removeprefix('/workspace/').removeprefix('./')
            if path in scoped:
                surfaced.add(path)
    opened.update(surfaced)
    available = paths_by_arm[arm]
    disallowed = (opened | surfaced) - available
    pointers = re.findall(r'<location>/workspace/(.*?)</location>', system.get('skills', ''))
    assert set(pointers) <= available and not disallowed, (trial, disallowed)
    artifact = json.loads((directory / 'artifact.json').read_bytes())
    judgment = json.loads((directory / 'judge.json').read_bytes().strip().removeprefix(b'```json').removesuffix(b'```'))
    judge_points = [judgment[k] for k in ('owner', 'tests', 'implementation')]
    assert all(point in (0, 1) for point in judge_points)
    results.append({
        'trial': trial, 'condition': arm, 'first_request_input_tokens_including_cached': first_usage['input'] + first_usage['cacheRead'],
        'project_context_bytes': len(system['project_context'].encode()),
        'skill_pointer_bytes': len(system.get('skills', '').encode()),
        'harness_system_sha256': hashlib.sha256(json.dumps({k: v for k, v in system.items() if k not in ('skills', 'project_context')}, sort_keys=True).encode()).hexdigest(),
        'skill_pointers': pointers,
        'startup_opens': len(startup), 'opened_after_startup_excluding_initial_git_refresh_or_surfaced': sorted(opened),
        'content_surfaced_in_tool_results': sorted(surfaced), 'tool_calls': len(starts), 'seconds': round((max(times) - first_user) / 1000, 1),
        'scope_leaks_found': sorted(disallowed),
        'objective': artifact['objective'], 'objective_checks': artifact['checks'],
        'rendered_dom': [json.loads(line) for line in artifact['observed']], 'judge': judgment,
        'score': artifact['objective'] + sum(judge_points),
        'trace_sha256': hashlib.sha256(trace).hexdigest(),
        'blinded_diff_sha256': hashlib.sha256((directory / 'blind-diff').read_bytes()).hexdigest(),
    })

full = [r for r in results if r['condition'] == 'A']
opened = set().union(*(r['opened_after_startup_excluding_initial_git_refresh_or_surfaced'] for r in full))
surfaced = set().union(*(r['content_surfaced_in_tool_results'] for r in full))
sections = {}
for arm in 'ABC':
    group = [r for r in results if r['condition'] == arm]
    assert len(group) == 3, Counter(r['condition'] for r in results)
    sections[arm] = {metric: statistics.median(r[metric] for r in group) for metric in ('score', 'first_request_input_tokens_including_cached', 'tool_calls', 'seconds')}
winner = 'C'
for arm in 'BA':
    if sections[arm]['score'] >= sections[winner]['score'] + 2:
        winner = arm
print(json.dumps({
    'judge_model': 'codex-json/gpt-6.1',
    'excluded_timeout': '139a4424ad',
    'medians': sections, 'winner': winner,
    'full_condition_no_content_open_after_initial_git_refresh': sorted(scoped - opened - {'CLAUDE.md'}),
    'full_condition_never_surfaced_in_tool_results': sorted(scoped - surfaced - {'AGENTS.md', 'CLAUDE.md'}),
    'trials': sorted(results, key=lambda r: (r['condition'], r['trial'])),
}, indent=2))
