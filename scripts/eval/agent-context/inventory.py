#!/usr/bin/env python3
import csv
import re
import subprocess
import sys


def inventory(snapshot):
    tree = subprocess.check_output(['git', 'ls-tree', '-rlz', snapshot]).decode()
    for row in tree.split('\0'):
        if not row:
            continue
        info, path = row.split('\t', 1)
        mode, _, _, size = info.split()
        name = path.rsplit('/', 1)[-1]
        if path.startswith('.agents/skills/'):
            if path.startswith('.agents/skills/impeccable/scripts/detector/') or path == '.agents/skills/impeccable/scripts/lib/impeccable-config.mjs':
                kind, action = 'executable', 'move active CI detector'
            elif path == '.agents/skills/impeccable/scripts/detect.mjs':
                kind, action = 'executable', 'delete forwarding wrapper; CI calls detector directly'
            elif re.search(r'(^|/)(?:LICENSE|NOTICE)(?:\.|$)', path, re.I):
                kind, action = 'legal', 'governed by third-party notices'
            elif name == 'SKILL.md':
                kind, action = 'skill', 'delete; bundle did not earn context'
            elif re.search(r'\.(?:md|mdx|mdc|rst|adoc|html|txt)$', path, re.I):
                kind, action = 'skill reference', 'delete with skill'
            else:
                kind, action = 'skill asset', 'delete unused fixtures and tools with skill'
        elif mode == '120000' and name == 'skills':
            kind, action = 'skill alias', 'delete'
        elif path == 'CLAUDE.md':
            kind, action = 'root alias', 'keep alias; no independent content'
        elif path == 'AGENTS.md':
            kind, action = 'root instructions', 'replace with minimal condition'
        elif path.startswith(('docs/agents/', 'docs/frontend-')):
            kind, action = 'agent/developer documentation', 'delete; see claim map'
        elif re.search(r'\.(?:md|mdx|mdc|rst|adoc)$', path, re.I) or name == '.cursorrules':
            if path.startswith(('LICENSES/', 'frontend/public/content/')) or name in ('LICENSE.md', 'THIRD_PARTY_NOTICES.md'):
                kind, action = 'public or legal', 'keep outside agent discovery'
            elif name == 'endpoint-readiness.md':
                kind, action = 'generated documentation', 'keep as generated release evidence'
            elif path.startswith('.github/'):
                kind, action = 'human contribution template', 'keep; not auto-loaded'
            else:
                kind, action = 'domain, design or operations', 'no root pointer; see claim map'
        else:
            continue
        yield path, size, kind, action


writer = csv.writer(sys.stdout, delimiter='\t', lineterminator='\n')
writer.writerow(['path', 'git_blob_bytes', 'surface', 'disposition'])
writer.writerows(inventory(sys.argv[1] if len(sys.argv) == 2 else 'fb8e649'))
