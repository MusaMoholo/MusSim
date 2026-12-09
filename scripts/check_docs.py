#!/usr/bin/env python3
"""Check the lean live docs: inventory, word budgets, links/anchors, fences, PWA-first wording and
the checksummed archive of superseded originals (stdlib only; mirrors the MusNBA checker).

Only README.md is tracked; the other documents are local to the owner's checkout (see .gitignore), so
this check is meant to run there."""

from __future__ import annotations

import hashlib
import os
from pathlib import Path
import re
import sys
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parents[1]
# Review gates, not targets to fill. Record a reason beside any change.
LIVE_BUDGETS = {
    'AGENTS.md': 1100,
    'HANDOFF_NEXT.md': 1300,   # sole charter and status; the final report moves into it
    'PLAN.md': 2400,           # shipped behaviour (was 5,700 words across two files)
    'README.md': 900,
}
REFERENCE_BUDGETS = {
    'FINDINGS.md': 16000,            # measured facts and negative results; not live status
    'analysis/README.md': 5800,      # audit/script index
    'scripts/schedule/README.md': 1700,  # nightly operations
}
TOTAL_WORD_BUDGET = 29500
FILE_BUDGET = len(LIVE_BUDGETS) + len(REFERENCE_BUDGETS)
RETIRED = ('DASHBOARD_PLAN', 'DASHBOARD_ROADMAP')  # merged into PLAN.md and HANDOFF_NEXT.md
SKIP_DIRS = {'data', 'exports', 'node_modules', 'sites', '__pycache__', '_site', 'tmp'}
ARCHIVES = Path.home() / 'Football_archive_docs'
ARCHIVE_SUMS = ('2026-12-09-before-pwa-first', '2026-12-09-pwa-first-superseded')
LINK = re.compile(r'!?\[[^\]\n]*\]\((<[^>]+>|[^\s)]+)(?:\s+"[^"]*")?\)')


def prose_and_anchors(source):
    """Ignore fenced examples when finding links/headings; follow GitHub heading slugs."""
    prose, anchors, seen, fence = [], set(), {}, ''
    for line in source.splitlines():
        marker = re.match(r'^\s{0,3}(`{3,}|~{3,})', line)
        if marker:
            current = marker[1]
            if not fence:
                fence = current
            elif current[0] == fence[0] and len(current) >= len(fence):
                fence = ''
            continue
        if fence:
            continue
        prose.append(line)
        heading = re.match(r'^#{1,6}\s+(.+?)\s*#*$', line)
        if heading:
            slug = re.sub(r'[^\w\- ]', '', heading[1].lower()).replace(' ', '-')
            number = seen.get(slug, 0)
            seen[slug] = number + 1
            anchors.add(f'{slug}-{number}' if number else slug)
    return '\n'.join(prose), anchors, bool(fence)


def markdown_files(root):
    found = []
    for directory, folders, names in os.walk(root):
        folders[:] = [n for n in folders if not n.startswith('.') and n not in SKIP_DIRS]
        found.extend(Path(directory) / n for n in names if n.endswith('.md'))
    return sorted(found)


def check_archive(errors, notes):
    for name in ARCHIVE_SUMS:
        folder = ARCHIVES / name
        sums = folder / 'SHA256SUMS'
        if not sums.is_file():
            notes.append(f'archive {name} not on this machine; checksums not verified')
            continue
        for line in sums.read_text().splitlines():
            digest, _, rel = line.partition('  ')
            target = folder / rel
            if not target.is_file():
                errors.append(f'archive {name}: missing {rel}')
            elif hashlib.sha256(target.read_bytes()).hexdigest() != digest:
                errors.append(f'archive {name}: {rel} changed')


def run(root=ROOT, live=None, reference=None, total_budget=None):
    live = LIVE_BUDGETS if live is None else live
    reference = REFERENCE_BUDGETS if reference is None else reference
    total_budget = TOTAL_WORD_BUDGET if total_budget is None else total_budget
    errors, notes, total, links = [], [], 0, 0
    files = markdown_files(root)
    names = {str(p.relative_to(root)) for p in files}
    expected = set(live) | set(reference)
    if names != expected:
        errors.append(f'document inventory: missing={sorted(expected - names)}, '
                      f'unplanned={sorted(names - expected)}; consolidate before adding a file')
    if len(files) > len(expected):
        errors.append(f'{len(files)} documents exceed the file budget {len(expected)}')
    parsed, sources = {}, {}
    for path in files:
        rel = str(path.relative_to(root))
        source = path.read_text()
        sources[rel] = source
        parsed[path] = prose_and_anchors(source)
        if parsed[path][2]:
            errors.append(f'{rel}: unclosed code fence')
        words = len(source.split())
        total += words
        budget = live.get(rel, reference.get(rel))
        if budget is not None:
            print(f'{rel:28} {words:6,} / {budget:,} words')
            if words > budget:
                errors.append(f'{rel}: {words} words exceed budget {budget}')
        for old in RETIRED:
            if old in source:
                errors.append(f'{rel}: refers to retired {old}')
        if re.search(r'/private/tmp/Football_archive', source):
            errors.append(f'{rel}: names a temporary archive path; archive under ~/Football_archive_docs')
    if total > total_budget:
        errors.append(f'live docs: {total} words exceed total budget {total_budget}')

    for path, (prose, _, _) in list(parsed.items()):
        for match in LINK.finditer(prose):
            target = urlsplit(match[1].strip('<>'))
            if target.scheme or target.netloc:
                continue
            linked = (path.parent / unquote(target.path)).resolve() if target.path else path
            links += 1
            if not linked.exists():
                errors.append(f'{path.relative_to(root)}: missing link {match[1]}')
                continue
            if target.fragment and linked.suffix == '.md':
                if linked not in parsed:
                    parsed[linked] = prose_and_anchors(linked.read_text())
                if unquote(target.fragment) not in parsed[linked][1]:
                    errors.append(f'{path.relative_to(root)}: missing heading {match[1]}')

    # The owner uses the PWA only: it leads the docs and the laptop server never comes first.
    readme = sources.get('README.md', '')
    if readme:
        first_server = readme.find('serve.py')
        if first_server != -1 and not (0 <= readme.find('Install and use the app') < first_server):
            errors.append('README.md: the app install section must come before any serve.py instruction')
        if 'nightly_mussim.py' not in readme or 'Import data' not in readme:
            errors.append('README.md: must describe nightly_mussim.py and Import data')
    for rel in ('AGENTS.md', 'HANDOFF_NEXT.md', 'PLAN.md'):
        if rel in sources and 'PWA' not in sources[rel]:
            errors.append(f'{rel}: must be written for the PWA')

    if root == ROOT:
        check_archive(errors, notes)
    print(f'Live total: {len(files)}/{len(expected)} files; {total:,}/{total_budget:,} words; '
          f'{links} local links; {len(errors)} errors')
    for note in notes:
        print(f'note: {note}')
    for error in errors:
        print(f'FAIL {error}')
    return errors


if __name__ == '__main__':
    sys.exit(int(bool(run())))
