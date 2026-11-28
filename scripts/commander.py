#!/usr/bin/env python3
"""COMMANDER governance helper (standard library only).

Why this exists: COMMANDER's hand-written paperwork repeatedly produced the same
classes of error (see CORRECTION in specs/comms for the evidence): invented
`created_at` values, message file created before its ledger row, damaged ledger
rows, SCOPE_RULINGs whose "required work" needs files their own scope forbids,
and delivery claims made before the repository state was checked.  Each
subcommand turns one of those into a mechanical step.

This tool adds NO protocol rule.  It operationalises specs/protocol/COMMS-PROTOCOL-V1.md.

Subcommands
  msg              allocate the next id, append the ledger row FIRST, then write the
                   message file with `created_at` read from the real system clock
                   (there is deliberately no flag to supply a time)
  preflight        cross-check a SCOPE_RULING: every path it mentions must be
                   classified by its own Writable / Read-only / Forbidden lists
  verify-delivery  check a Worker (or legacy OPENCODE) protocol-exit commit from real repository state
  lint             check ledger/message consistency, created_at monotonic and not later than its commit,
                   DONE rulings backed by a PASS verdict, never-stage paths.  Archival exception (CHANGE_REQUEST
                   2376 s5): a row with no canonical message file is accepted only when a LATER CORRECTION pins a
                   preserved file in its frontmatter, `archived: <row id>=<repo-relative path>@<sha256>[, ...]`;
                   the file must exist, match the sha256, carry msg_id/seq equal to the row id, and agree with the
                   row on type/from/to/node.  Each accepted exception prints a WARN line; nothing is renamed or edited.
  state            read-only reduction of the ledger and message frontmatter for one node: effective ruling, the
                   dispatch packages still valid, declared correction effects, what is recorded as not approved,
                   blockers, allowed actions, and the message ids relied on.  `--as-of ID` replays up to an id (an
                   effect belongs to its SOURCE, so a later backfill still applies); `--json` for machines.  It
                   derives nothing the records do not state; exit 2 on a conflict (node INDEX.md vs the ledger,
                   current state only) or a malformed effect.  Effects are declared by a CORRECTION's frontmatter
                   `effects: <source>><kind>><target>[, ...]`, see the comment above `compute_state`.
  attempt          S3: one JSON record per execution attempt at specs/dev/<NODE>/attempts/<item>-<n>.json, written
                   only by COMMANDER through `attempt start|end|reconcile|status`.  An execution-blocked outcome is
                   not a product failure and retries after a growing delay (at most twice); three product failures,
                   or three blocked attempts, in a row go to USER; an UNKNOWN end blocks every new attempt until it is
                   reconciled; a delivered item is finished.  `status` is read-only (exit 0 when a start or retry is
                   allowed, 2 otherwise).  See the comment above ATTEMPT_OUTCOMES.
  check-plan       S2: read-only validator for a Planner work-item proposal JSON (4 required inputs, 5 required fields
                   per work item, and numeric thresholds with digits + unit checked against approved requirement records
                   unless marked PENDING_USER; exit 0 valid, 2 invalid proposal, 1 unreadable/malformed JSON)
  affected         advisory dependency & workspace test selector over `git diff --name-status -M` +
                   `@motion/*` pnpm workspace package manifests (or Cargo metadata if `Cargo.toml` is present;
                   distinguishes DIRECT inner-loop packages from TRANSITIVE consumers + boundary/e2e checks;
                   advisory only, never overrides package)
  watch            mechanical recorder: one JSON line per tick into .git/svgvideo-workflow/watch.jsonl; returns when a
                   NODE_REPORT appears (0), the executor is gone (1) or nothing changed for N minutes (2)
  pi-alive         list live Pi executor processes (a 0-byte log does not mean idle)
"""
import argparse
import datetime
import fnmatch
import hashlib
import json
import os
import re
import subprocess
import sys
import time
import unicodedata

LEDGER = 'specs/comms/LEDGER.md'
INDEX = 'specs/PROJECT_INDEX.md'
TYPES = ('TASK_PACKAGE', 'FIX_PACKAGE', 'ACCEPTANCE_AMENDMENT', 'EXECUTOR_QUERY', 'SCOPE_RULING',
         'NODE_REPORT', 'AUDIT_QUERY', 'EVIDENCE_RESPONSE', 'AUDIT_VERDICT', 'INTEGRITY_ALERT',
         'NODE_RULING', 'CHANGE_REQUEST', 'CORRECTION')
ROLES = ('USER', 'COMMANDER', 'NodeActor', 'Worker', 'AUDITOR', 'ALL')
LEGACY_ROLES = ('OPENCODE',)
READ_ROLES = ROLES + LEGACY_ROLES
EXECUTOR_ROLES = ('Worker', 'OPENCODE')
STATUSES = ('OPEN', 'CLOSED', 'SUPERSEDED', '-')
_ROLE_ALT = '|'.join(re.escape(r) for r in READ_ROLES)
ROW_RE = re.compile(r'^\| (\d{4}) \| ([A-Z_]+) \| (' + _ROLE_ALT + r') \| (' + _ROLE_ALT + r') \| (\S+) \| (\S+) \| (\S+) \| (.+) \|$')


class Fail(Exception):
    pass


def real_now():
    """The ONLY time source: the real system clock, local zone, whole seconds."""
    return datetime.datetime.now().astimezone().replace(microsecond=0)


def read_text(path):
    with open(path, 'rb') as fh:
        return fh.read().decode('utf-8')


def ledger_tail(root):
    text = read_text(os.path.join(root, LEDGER))
    lines = [ln for ln in text.splitlines() if ln.strip()]
    if not lines:
        raise Fail('ledger is empty')
    m = re.match(r'^\| (\d{4}) \|', lines[-1])
    if not m:
        raise Fail('the ledger tail is not a well-formed row: %r' % lines[-1][:80])
    return int(m.group(1)), text


def validate_summary(summary):
    if not summary.strip():
        raise Fail('the ledger summary is empty')
    for bad in ('\n', '\r', '\t', '|'):
        if bad in summary:
            raise Fail('the ledger summary must be one physical line without %r' % bad)


def make_message_name(mid, frm, to, typ, node):
    return '%04d-%s-to-%s-%s-%s.md' % (mid, frm, to, typ, node)


def cmd_msg(root, a, now=None):
    if a.type not in TYPES:
        raise Fail('unknown message type %r' % a.type)
    for r in (a.frm, a.to):
        if r not in ROLES:
            raise Fail('unknown role %r' % r)
    if a.status not in STATUSES:
        raise Fail('unknown status %r' % a.status)
    if not re.fullmatch(r'[A-Za-z0-9._-]+', a.node):
        raise Fail('node must match [A-Za-z0-9._-]+')
    validate_summary(a.summary)
    tail, text = ledger_tail(root)
    mid = tail + 1
    if a.expect_id is not None and a.expect_id != mid:
        raise Fail('expected id %d but the real next id is %d' % (a.expect_id, mid))
    if a.in_reply_to != '-' and not re.fullmatch(r'\d{4}', a.in_reply_to):
        raise Fail('in_reply_to must be a 4-digit id or "-"')
    body = read_text(a.body) if a.body else ''
    if body.lstrip().startswith('---'):
        raise Fail('the body must not carry its own frontmatter; this tool writes it')
    if a.type == 'TASK_PACKAGE':   # protocol: TASK_PACKAGE file location (CHANGE_REQUEST 1935)
        rel = os.path.join('specs', 'tasks', 'TASK-PACKAGE-%s.md' % a.node)
    else:
        rel = os.path.join('specs', 'comms', make_message_name(mid, a.frm, a.to, a.type, a.node))
    path = os.path.join(root, rel)
    if os.path.exists(path):
        raise Fail('message file already exists: ' + rel)
    created_at = (now or real_now()).isoformat()
    front = ['---', 'msg_id: "%04d"' % mid, 'type: %s' % a.type, 'from: %s' % a.frm, 'to: %s' % a.to,
             'node: %s' % a.node, 'in_reply_to: "%s"' % a.in_reply_to, 'created_at: "%s"' % created_at,
             'requires_response: %s' % ('true' if a.requires_response else 'false')]
    for kv in a.extra or []:
        k, _, v = kv.partition('=')
        if not re.fullmatch(r'[a-z_]+', k) or not v:
            raise Fail('--extra must look like key=value with a lower_snake key')
        front.append('%s: %s' % (k, v))
    front.append('---')
    content = '\n'.join(front) + '\n\n' + body.lstrip('\n')
    if not content.endswith('\n'):
        content += '\n'
    row = '| %04d | %s | %s | %s | %s | %s | %s | %s |' % (
        mid, a.type, a.frm, a.to, a.node, a.in_reply_to, a.status, a.summary)
    if not ROW_RE.match(row):
        raise Fail('the generated ledger row does not match the ledger row grammar')
    nl = '\r\n' if '\r\n' in text else '\n'
    if a.dry_run:
        print('DRY-RUN id=%04d file=%s created_at=%s' % (mid, rel, created_at))
        return mid, rel
    # everything that can fail for a reason other than the row itself is done BEFORE the ledger row exists
    os.makedirs(os.path.dirname(path), exist_ok=True)
    # 1) ledger row FIRST (protocol order), 2) then the message file
    with open(os.path.join(root, LEDGER), 'ab') as fh:
        prefix = b'' if text.endswith('\n') else nl.encode()
        fh.write(prefix + (row + nl).encode('utf-8'))
    try:
        with open(path, 'xb') as fh:
            fh.write(content.replace('\n', nl).encode('utf-8') if nl != '\n' else content.encode('utf-8'))
    except Exception as exc:  # the ledger row already exists: say so loudly
        raise Fail('LEDGER ROW %04d WAS APPENDED but the message file failed (%s): write %s by hand' % (mid, exc, rel))
    idx = os.path.join(root, INDEX)
    # PROJECT_INDEX is COMMANDER's file and Forbidden to the executor: a Worker/OPENCODE
    # message leaves it untouched; COMMANDER's or NodeActor's next message advances the range.
    if a.frm in EXECUTOR_ROLES:
        print('NOTE: PROJECT_INDEX left unchanged for a %s message' % a.frm, file=sys.stderr)
    elif os.path.exists(idx):
        itext = read_text(idx)
        new = re.sub(r'(> \d{4}-)(\d{4})( \(rows )', lambda m: m.group(1) + '%04d' % mid + m.group(3), itext, count=1)
        if new != itext:
            with open(idx, 'wb') as fh:
                fh.write(new.encode('utf-8'))
        else:
            print('NOTE: PROJECT_INDEX id-range line not found or unchanged; update it by hand', file=sys.stderr)
    print('OK id=%04d file=%s created_at=%s' % (mid, rel, created_at))
    return mid, rel


# ----------------------------- preflight ---------------------------------
SCOPE_RE = re.compile(r'\*\*(Writable|Read-only|Forbidden)\*\*[:：]?\s*(.*?)(?=\n\s*\n|\n\*\*(?:Writable|Read-only|Forbidden)\*\*|\Z)',
                      re.S)
TICK_RE = re.compile(r'`([^`\n]+)`')
EXT_RE = re.compile(r'\.(rs|ts|tsx|md|toml|lock|json|mjs|cjs|js|yml|yaml|sh|py)$')
CODE_ROOTS = ('crates/', 'apps/', 'packages/', 'e2e/', 'tests/', 'scripts/')
BOILERPLATE = ('specs/dev/', 'specs/comms/', 'specs/tasks/', 'LEDGER.md', 'NODE_REPORT')
TEST_FILE_RE = re.compile(r'(/tests/|/e2e/|\.test\.|\.spec\.|_test\.rs$|/test_[^/]*$)')
NEGATION_RE = re.compile(r'\*{0,2}not\*{0,2}\s+(?:be\s+)?(?:edited|touched|changed|modified|written)|untouched|must\s+not\s+(?:edit|touch|change|modify)|不(?:改|编辑|修改)|不得(?:修改|编辑)', re.I)
REF_RE = re.compile(r'\b(SCOPE_RULING|TASK_PACKAGE|CHANGE_REQUEST|NODE_RULING|EXECUTOR_QUERY|AUDIT_VERDICT|CORRECTION|'
                    r'FIX_PACKAGE|NODE_REPORT|EVIDENCE_RESPONSE|AUDIT_QUERY)\s+`?(\d{4})`?')


def path_tokens(fragment):
    out = []
    for tok in TICK_RE.findall(fragment):
        t = tok.strip().strip('"\'')
        if not t or ' ' in t or '::' in t or '(' in t or t.startswith('-'):
            continue
        if not re.fullmatch(r'[\w./*{},\-]+', t):
            continue
        if '/' in t or EXT_RE.search(t):
            out.append(t)
    return out


def expand_braces(t):
    m = re.search(r'\{([^{}]+)\}', t)
    if not m:
        return [t]
    outs = []
    for alt in m.group(1).split(','):
        outs.extend(expand_braces(t[:m.start()] + alt + t[m.end():]))
    return outs


def norm(t):
    t = t.replace('\\', '/').strip()
    while t.endswith('/**') or t.endswith('/*'):
        t = t[:t.rfind('/')]
    return t.rstrip('/')


def covered(token, entries):
    tok = norm(token)
    for e in entries:
        en = norm(e)
        if not en:
            continue
        if tok == en or tok.startswith(en + '/'):
            return True
        if '*' in en and fnmatch.fnmatch(tok, en):
            return True
        if en.startswith(tok + '/'):
            return True
    return False


def parse_scope(text):
    lists = {'Writable': [], 'Read-only': [], 'Forbidden': []}
    spans = []
    for m in SCOPE_RE.finditer(text):
        for tok in path_tokens(m.group(2)):
            lists[m.group(1)].extend(norm(x) for x in expand_braces(tok))
        spans.append((m.start(), m.end()))
    return lists, spans


def tracked_files(root, rev=None):
    args = ['git', 'ls-tree', '-r', '--name-only', rev] if rev else ['git', 'ls-files']
    r = subprocess.run(args, cwd=root, capture_output=True, text=True, encoding='utf-8')
    return set(r.stdout.split('\n')) - {''} if r.returncode == 0 else set()


def read_at(root, rel, rev=None):
    if rev:
        r = subprocess.run(['git', 'show', '%s:%s' % (rev, rel)], cwd=root, capture_output=True)
        return r.stdout.decode('utf-8', 'replace') if r.returncode == 0 else ''
    p = os.path.join(root, rel)
    return read_text(p) if os.path.exists(p) else ''


def resolve(token, files):
    """A bare file name or a partial path is resolved to its full tracked path only when that is unambiguous."""
    t = norm(token)
    if not files or t in files or any(f.startswith(t + '/') for f in files):
        return t
    hits = [f for f in files if f == t or f.endswith('/' + t)]
    return hits[0] if len(hits) == 1 else t


def grep_files(root, pat, rev=None):
    candidates = ('crates', 'tests', 'e2e', 'apps', 'packages', 'scripts')
    search_dirs = list(candidates) if rev else [d for d in candidates if os.path.exists(os.path.join(root, d))]
    if not search_dirs:
        return []
    args = ['git', 'grep', '-l', '-E', pat] + ([rev] if rev else []) + ['--'] + search_dirs
    r = subprocess.run(args, cwd=root, capture_output=True, text=True, encoding='utf-8')
    out = []
    for ln in r.stdout.split('\n'):
        ln = ln.strip()
        if ln:
            out.append(ln[len(rev) + 1:] if rev and ln.startswith(rev + ':') else ln)
    return out


def prose_forbids(fragment, raw, resolved):
    """True when every line that backtick-names this path also says it is not edited / untouched."""
    lines = [ln for ln in fragment.splitlines() if ('`%s`' % raw) in ln or ('`%s`' % resolved) in ln]
    return bool(lines) and all(NEGATION_RE.search(ln) for ln in lines)


def cmd_preflight(root, ruling, rev=None):
    text = read_at(root, ruling, rev) if rev else read_text(ruling)
    if not text:
        raise Fail('cannot read the ruling %s' % ruling)
    files = tracked_files(root, rev)
    lists, spans = parse_scope(text)
    problems, warns = [], []
    if not lists['Writable']:
        problems.append('no Writable paths could be parsed (is the **Writable** line present?)')
    rest = text
    for s, e in sorted(spans, reverse=True):
        rest = rest[:s] + rest[e:]
    mentioned_all = set()
    for tok in path_tokens(text):
        for x in expand_braces(tok):
            mentioned_all.add(resolve(x, files))
    grounding = ''.join(m.group(0) for m in re.finditer(r'(?ms)^## Grounding.*?(?=^## |\Z)', rest))
    action = rest.replace(grounding, '') if grounding else rest
    for k in lists:
        lists[k] = [resolve(x, files) for x in lists[k]]
    seen = set()
    for label, frag in (('action', action), ('grounding', grounding)):
        for tok in path_tokens(frag):
            for x in expand_braces(tok):
                t = resolve(x, files)
                if t in seen or any(t.startswith(b) or b in t for b in BOILERPLATE) or not t.startswith(CODE_ROOTS):
                    continue
                seen.add(t)
                cls = [k for k in ('Writable', 'Read-only', 'Forbidden') if covered(t, lists[k])]
                if not cls and label == 'action' and prose_forbids(frag, x, t):
                    warns.append('PROSE-FORBIDDEN: %s is declared not-edited in prose but is not in the Forbidden list; '
                                 'list it under Forbidden so the executor sees one scope' % t)
                elif not cls:
                    msg = ('%s is named in the ruling but is in none of Writable / Read-only / Forbidden '
                           '(an implicit "everything else is Forbidden" hides a needed read or write)' % t)
                    if label == 'grounding' and TEST_FILE_RE.search(t):
                        warns.append('UNCLASSIFIED (test file named only in Grounding): ' + msg)
                    else:
                        problems.append('UNCLASSIFIED: ' + msg)
                elif 'Writable' in cls and 'Forbidden' in cls:
                    warns.append('BOTH Writable and Forbidden: %s' % t)
    ledger = read_at(root, LEDGER, rev)
    for typ, mid in REF_RE.findall(text):
        if not re.search(r'^\| %s \| %s \|' % (mid, typ), ledger, re.M):
            warns.append('referenced %s %s has no such ledger row (wrong id or type?)' % (typ, mid))
    # pin tests that a workspace / router change silently turns red (only test files the ruling never names)
    lower = text.lower()
    pins = []
    if covered('Cargo.toml', lists['Writable']) and ('members' in lower or 'workspace member' in lower):
        pins.append(('workspace-member count pin', r'members\.matches\('))
    if covered('crates/yu-protocol/src/router.rs', lists['Writable']):
        pins.append(('router table pin', r'ROUTER_COMMANDS|starts_worker'))
    for label, pat in pins:
        for f in grep_files(root, pat, rev):
            if TEST_FILE_RE.search(f) and f not in mentioned_all and not covered(f, lists['Writable']) \
                    and not covered(f, lists['Read-only']):
                problems.append('PIN-RISK (%s): %s matches the pattern, is not named anywhere in the ruling and is '
                                'not in Writable/Read-only; if this ruling changes that count the test turns red '
                                'outside scope' % (label, f))
    # a workspace package (@motion/*) or crate the ruling uses that is not declared by the package/crate under edit
    edit_pkgs = sorted(set(
        '%s/%s' % (m.group(1), m.group(2))
        for w in lists['Writable']
        for m in [re.match(r'(packages|apps)/([^/]+)/', w)]
        if m
    ))
    if len(edit_pkgs) == 1:
        ep = edit_pkgs[0]
        pj_rel = '%s/package.json' % ep
        if not covered(pj_rel, lists['Writable']) and pj_rel in files:
            try:
                pj_data = json.loads(read_at(root, pj_rel, rev) or '{}')
            except ValueError:
                pj_data = {}
            self_name = pj_data.get('name') or ''
            declared = set((pj_data.get('dependencies') or {}).keys()) | \
                set((pj_data.get('devDependencies') or {}).keys()) | \
                set((pj_data.get('peerDependencies') or {}).keys())
            used_motion = set(re.findall(r'@motion/[a-z0-9-]+', text))
            for mp in sorted(used_motion):
                if mp != self_name and mp not in declared:
                    warns.append('DEPENDENCY? the ruling uses package %s but %s does not declare it and '
                                 'package.json is not Writable' % (mp, pj_rel))
    edit_crates = sorted(set(m.group(1) for w in lists['Writable'] for m in [re.match(r'crates/([^/]+)/', w)] if m))
    if len(edit_crates) == 1:
        ec = edit_crates[0]
        cargo = 'crates/%s/Cargo.toml' % ec
        if not covered(cargo, lists['Writable']):
            ctext = read_at(root, cargo, rev)
            used = set(re.findall(r'`(yu-[a-z0-9-]+)`', text)) | \
                set(x.replace('_', '-') for x in re.findall(r'\b(yu_[a-z0-9_]+)::', text))
            for c in sorted(used):
                if c != ec and 'crates/%s/Cargo.toml' % c in files and \
                        not re.search(r'^%s\s*(=|\.)' % re.escape(c), ctext, re.M):
                    warns.append('DEPENDENCY? the ruling uses crate %s but crates/%s/Cargo.toml does not declare it and '
                                 'Cargo.toml is not Writable' % (c, ec))
    for w in warns:
        print('WARN  ' + w)
    for p in problems:
        print('FAIL  ' + p)
    print('preflight: %d problem(s), %d warning(s)' % (len(problems), len(warns)))
    return 2 if problems else 0


# --------------------------- verify-delivery ------------------------------
def git(root, *args):
    r = subprocess.run(('git',) + args, cwd=root, capture_output=True, text=True, encoding='utf-8')
    if r.returncode != 0:
        raise Fail('git %s failed: %s' % (' '.join(args), r.stderr.strip()[:200]))
    return r.stdout


def git_ok(root, *args):
    """Run git without raising; returns (returncode, stdout, stderr)."""
    r = subprocess.run(('git',) + args, cwd=root, capture_output=True, text=True, encoding='utf-8')
    return r.returncode, r.stdout, r.stderr


def resolve_rev(root, rev, label):
    """Resolve a caller-supplied commit-ish to a full SHA, refusing anything git could read as an option."""
    if rev.startswith('-'):
        raise Fail('%s must not start with "-" (git option injection is rejected): %r' % (label, rev))
    rc, out, _err = git_ok(root, 'rev-parse', '--verify', '--quiet', '%s^{commit}' % rev)
    sha = out.strip()
    if rc != 0 or not sha:
        raise Fail('%s %r does not resolve to a commit' % (label, rev))
    return sha


def exit_commit_for(root, head, delivery):
    """The protocol-exit commit: HEAD when HEAD sits on the delivery, else the unique HEAD-ancestry child of it."""
    if not delivery:
        return head
    want = delivery.lower()
    head_parts = git(root, 'rev-list', '--parents', '-n', '1', head).strip().split()
    if len(head_parts) == 2 and head_parts[1].lower().startswith(want):
        return head
    candidates = []
    for line in git(root, 'rev-list', '--parents', head).splitlines():
        cols = line.split()
        if len(cols) == 2 and cols[1].lower().startswith(want):
            candidates.append(cols[0])
    head_parent = head_parts[1][:8] if len(head_parts) >= 2 else 'none'
    if not candidates:
        raise Fail('HEAD^ (%s) is not the claimed delivery %s and no single-parent protocol-exit commit in '
                   'HEAD ancestry has parent matching %s' % (head_parent, delivery, delivery))
    if len(candidates) > 1:
        raise Fail('ambiguous exit commits in HEAD ancestry for delivery %s: %s; pass --exit explicitly'
                   % (delivery, [c[:12] for c in candidates]))
    return candidates[0]


def check_exit_commit(root, a, head, exit_sha):
    """Verify the protocol-exit invariants at exit_sha (never at the live working tree)."""
    bad = []
    parts = git(root, 'rev-list', '--parents', '-n', '1', exit_sha).strip().split()
    if len(parts) < 2:
        raise Fail('exit commit %s has no parent; a protocol-exit commit must have a single parent' % exit_sha[:8])
    if len(parts) > 2:
        raise Fail('exit commit %s is a merge commit with %d parents; a protocol-exit commit must have a single parent'
                   % (exit_sha[:8], len(parts) - 1))
    parent = parts[1]
    if exit_sha == head:
        print('HEAD=%s parent=%s' % (head[:8], parent[:8]))
    else:
        print('HEAD=%s exit=%s parent=%s' % (head[:8], exit_sha[:8], parent[:8]))
    names = git(root, 'diff', '--name-only', parent, exit_sha, '--').split()
    nodefile = [n for n in names if n.startswith('specs/comms/') and n.endswith('.md') and 'NODE_REPORT' in n]
    others = [n for n in names if n not in nodefile and n != LEDGER]
    if others or len(nodefile) != 1 or LEDGER not in names:
        bad.append('exit commit must hold only one NODE_REPORT file and the ledger row; it holds: %s' % names)
    if a.delivery and not parent.lower().startswith(a.delivery.lower()):
        bad.append('HEAD^ (%s) is not the claimed delivery %s' % (parent[:8], a.delivery))
    parent_ledger = read_at(root, LEDGER, parent) if parent else ''
    exit_ledger = read_at(root, LEDGER, exit_sha)
    if not parent_ledger.strip() or not exit_ledger.strip():
        bad.append('cannot read %s at %s..%s' % (LEDGER, parent[:8], exit_sha[:8]))
    else:
        parent_lines = parent_ledger.splitlines()
        exit_lines = exit_ledger.splitlines()
        if exit_lines[:len(parent_lines)] != parent_lines:
            bad.append('%s was rewritten: the exit commit does not preserve every line of its parent %s '
                       '(append-only violated)' % (LEDGER, parent[:8]))
        else:
            added = [ln for ln in exit_lines[len(parent_lines):] if ln.strip()]
            if len(added) != 1:
                bad.append('exit commit must append exactly one ledger row; it appends %d: %s'
                           % (len(added), [x[:60] for x in added]))
            else:
                m = ROW_RE.match(added[0])
                if not m or m.group(2) != 'NODE_REPORT':
                    bad.append('the appended ledger row is not a NODE_REPORT row: %s' % added[0][:90])
                elif a.node and m.group(5) != a.node:
                    bad.append('the appended ledger row is for node %s, not %s' % (m.group(5), a.node))
    if len(nodefile) == 1:
        fm = parse_frontmatter(read_at(root, nodefile[0], exit_sha))
        if fm.get('type') != 'NODE_REPORT':
            bad.append('the exit commit NODE_REPORT frontmatter type is %r, not NODE_REPORT' % (fm.get('type'),))
        elif a.node and fm.get('node') != a.node:
            bad.append('the exit commit NODE_REPORT is for node %r, not %r' % (fm.get('node'), a.node))
    return bad, parent


def cmd_verify_delivery(root, a):
    bad = []
    head = git(root, 'rev-parse', 'HEAD').strip()
    delivery = getattr(a, 'delivery', None)
    if delivery:
        if delivery.startswith('-'):
            raise Fail('--delivery must not start with "-" (git option injection is rejected): %r' % (delivery,))
        if not all(ch in '0123456789abcdefABCDEF' for ch in delivery):
            raise Fail('--delivery must be a hex commit prefix, got %r' % (delivery,))
    baseline = getattr(a, 'baseline', None)
    if baseline and baseline.startswith('-'):
        raise Fail('--baseline must not start with "-" (git option injection is rejected): %r' % (baseline,))
    exit_rev = getattr(a, 'exit_rev', None)
    if exit_rev is not None:
        exit_sha = resolve_rev(root, exit_rev, '--exit')
    else:
        exit_sha = exit_commit_for(root, head, delivery)
    exit_bad, parent = check_exit_commit(root, a, head, exit_sha)
    bad.extend(exit_bad)
    if baseline and a.forbidden:
        fd = git(root, 'diff', resolve_rev(root, baseline, '--baseline'), parent, '--', *a.forbidden)
        if fd.strip():
            bad.append('forbidden-path diff is not empty (%d bytes)' % len(fd))
    dirty = [ln for ln in git(root, 'status', '--short').splitlines() if not ln.startswith('??')]
    allowed = tuple(a.allow_dirty or ())
    unexpected = [ln for ln in dirty if not any(x in ln for x in allowed)]
    if unexpected:
        bad.append('unexpected tracked modifications: %s' % unexpected[:5])
    raw_alive = pi_processes()
    ignored_pids = set()
    for p_str in (getattr(a, 'ignore_pi_pids', None) or ()):
        if not isinstance(p_str, str) or not POS_PID_RE.fullmatch(p_str):
            raise Fail('--ignore-pi-pids requires positive ASCII integer PIDs, got %r' % (p_str,))
        ignored_pids.add(p_str)
    ignored_alive = [p for p in raw_alive if p in ignored_pids]
    if ignored_alive:
        print('NOTE  ignored unrelated pi-coding-agent PIDs: %s' % ignored_alive)
    alive = [p for p in raw_alive if p not in ignored_pids]
    if alive:
        bad.append('executor processes still alive: %s' % alive)
    for b in bad:
        print('FAIL  ' + b)
    print('verify-delivery: ' + ('FAIL' if bad else 'PASS'))
    return 1 if bad else 0


# --------------------------------- lint -----------------------------------
LINT_SINCE_ID = 1               # strict checks apply from row 0001 on in svgvideo
NOT_STAGEABLE = ('.claude/worktrees/', '.kilo/worktrees/', '.kilocode/worktrees/')
CLOCK_TOLERANCE_S = 120


def parse_frontmatter(text):
    m = re.match(r'^---\r?\n(.*?)\r?\n---', text, re.S)
    out = {}
    if m:
        for ln in m.group(1).splitlines():
            k, sep, v = ln.partition(':')
            if sep:
                out[k.strip()] = v.strip().strip('"')
    return out


def message_files(root, problems=None):
    found = {}
    for sub in ('specs/comms', 'specs/tasks'):
        d = os.path.join(root, sub)
        if not os.path.isdir(d):
            continue
        for name in sorted(os.listdir(d)):
            if not name.endswith('.md'):
                continue
            path = os.path.join(d, name)
            try:
                fm = parse_frontmatter(read_text(path))
            except (OSError, UnicodeDecodeError) as exc:
                if problems is None:
                    raise
                problems.append('%s cannot be read (%s)' % (name, type(exc).__name__))
                continue
            mid = fm.get('msg_id', '')
            if not mid and re.match(r'^\d{4}-', name):
                mid = name[:4]
            if re.fullmatch(r'\d{4}', mid):
                found.setdefault(int(mid), []).append((path, fm))
    return found


def commit_time(root, rel):
    r = subprocess.run(['git', 'log', '--diff-filter=A', '--format=%aI', '-1', '--', rel], cwd=root,
                       capture_output=True, text=True, encoding='utf-8')
    s = r.stdout.strip()
    return datetime.datetime.fromisoformat(s) if s else None


ARCHIVED_RE = re.compile(r'^(\d{4})=(\S+)@([0-9a-f]{64})$')


def archive_pins(rows, files, problems):
    """CHANGE_REQUEST 2376 section 5: a CORRECTION may pin a preserved file for an EARLIER ledger row that has no
    canonical message file, in its frontmatter: `archived: 0002=<repo-relative path>@<sha256>[, 0003=...]`.
    Returns {pinned row id: {(path, sha256): [declaring ids]}}.  Nothing is renamed, wrapped or edited."""
    pins = {}
    for mid, typ, _node, _line in rows:
        entries = files.get(mid, [])
        if typ != 'CORRECTION' or len(entries) != 1 or entries[0][1].get('type') != 'CORRECTION':
            continue
        for part in [p.strip() for p in entries[0][1].get('archived', '').split(',') if p.strip()]:
            m = ARCHIVED_RE.match(part)
            if not m:
                problems.append('%04d: malformed archived entry %r' % (mid, part))
            elif int(m.group(1)) < mid:      # a declaration only reaches backwards
                pins.setdefault(int(m.group(1)), {}).setdefault((m.group(2), m.group(3)), []).append(mid)
    return pins


def done_gate_problem(mid, typ, node, fm, rows, files):
    """A NODE_RULING DONE needs an earlier AUDIT_VERDICT PASS for the same node.  Shared by canonical and archived rows:
    the archival exception waives the created_at checks only (CHANGE_REQUEST 2376 s5), never this gate."""
    if typ == 'NODE_RULING' and fm.get('ruling') == 'DONE':
        ok = any(r[1] == 'AUDIT_VERDICT' and r[2] == node and r[0] < mid and
                 files.get(r[0]) and files[r[0]][0][1].get('verdict') == 'PASS' for r in rows)
        if not ok:
            return '%04d: NODE_RULING DONE for %s has no earlier AUDIT_VERDICT with verdict PASS' % (mid, node)
    return None


def check_archived(root, mid, line, pin, declarers):
    """Validate one pinned preserved file against its ledger row.  Returns (problems, warning, frontmatter or None)."""
    rel, sha = pin
    row = ROW_RE.match(line)
    base = os.path.realpath(root)
    path = os.path.realpath(os.path.join(base, rel))
    try:
        inside = (not os.path.isabs(rel)) and os.path.commonpath([base, path]) == base
    except ValueError:               # e.g. a different drive on Windows
        inside = False
    if not inside:
        return ['%04d: archived file %s is outside the repository' % (mid, rel)], None, None
    if not os.path.isfile(path):
        return ['%04d: archived file %s does not exist' % (mid, rel)], None, None
    try:
        with open(path, 'rb') as fh:
            data = fh.read()
    except OSError as exc:            # exists but unreadable, or gone after the isfile check: a problem, not a traceback
        return ['%04d: archived file %s cannot be read (%s)' % (mid, rel, type(exc).__name__)], None, None
    actual = hashlib.sha256(data).hexdigest()
    if actual != sha:
        return ['%04d: archived file %s sha256 %s differs from the pinned %s' % (mid, rel, actual, sha)], None, None
    try:
        fm = parse_frontmatter(data.decode('utf-8'))
    except UnicodeDecodeError:
        return ['%04d: archived file %s is not valid UTF-8' % (mid, rel)], None, None
    problems = []
    for field, want in (('type', row.group(2)), ('from', row.group(3)), ('to', row.group(4)), ('node', row.group(5))):
        if fm.get(field) != want:
            problems.append('%04d: archived file %s %r differs from the ledger row %s %r' % (mid, field, fm.get(field), field, want))
    # identity, not just shape: a sha256 pins bytes, so also require the file to name THIS row (audit finding F1)
    ident = fm.get('msg_id') or fm.get('seq') or ''
    # ASCII digits only and a bounded length: str.isdigit() accepts characters int() rejects, and a huge digit string
    # hits the interpreter's int-conversion limit; neither may crash lint (re-audit finding).
    if not (re.fullmatch(r'[0-9]{1,9}', ident) and int(ident) == mid):
        problems.append('%04d: archived file carries no msg_id or seq equal to the row id' % mid)
    warning = 'WARN  %04d: no canonical message file; preserved file %s (sha256 %s) pinned by %s' % (
        mid, rel, sha, ', '.join('%04d' % d for d in declarers))
    return problems, (None if problems else warning), fm


def cmd_lint(root, since=LINT_SINCE_ID, staged=False):
    problems = []
    warnings = []
    if staged:
        names = git(root, 'diff', '--cached', '--name-only', '-z').split('\0')   # -z: no quoting of non-ASCII paths
        for n in names:
            n = n.strip()
            if n and any(n == b or n.startswith(b) for b in NOT_STAGEABLE):
                problems.append('staged path is not ours and must never be committed: ' + n)
    text = read_text(os.path.join(root, LEDGER))
    rows = []
    for ln in text.splitlines():
        head = re.match(r'^\| (\d{4}) \|', ln)
        if head and int(head.group(1)) >= since:
            m = ROW_RE.match(ln)
            if not m:
                problems.append('ledger row does not match the row grammar: %r' % ln[:80])
            else:
                rows.append((int(m.group(1)), m.group(2), m.group(3), m.group(4), m.group(5), ln))
    ids = [r[0] for r in rows]
    for a, b in zip(ids, ids[1:]):
        if b != a + 1:
            problems.append('ledger ids are not consecutive: %04d is followed by %04d' % (a, b))
    files = message_files(root)
    pins = archive_pins([(r[0], r[1], r[4], r[5]) for r in rows], files, problems)
    prev_time = None
    for mid, typ, frm, to, node, line in rows:
        if mid < since:
            continue
        entries = files.get(mid, [])
        if not entries and mid in pins:   # CHANGE_REQUEST 2376 section 5: accepted only with a valid pin, never silently
            if len(pins[mid]) > 1:
                problems.append('%04d: archived file declared with conflicting pins: %s' % (mid, '; '.join(
                    '%s@%s by %s' % (p, s, ','.join('%04d' % d for d in ds)) for (p, s), ds in sorted(pins[mid].items()))))
                continue
            (pin, declarers), = pins[mid].items()
            found, warn, afm = check_archived(root, mid, line, pin, declarers)
            problems.extend(found)
            if afm is not None:           # the DONE gate still applies; only the created_at checks are waived
                gate = done_gate_problem(mid, typ, node, afm, [(r[0], r[1], r[4], r[5]) for r in rows], files)
                if gate:
                    problems.append(gate)
                    warn = None
            if warn:
                warnings.append(warn)
            continue                      # created_at checks do not apply to a preserved file that carries none
        if len(entries) != 1:
            problems.append('%04d: expected exactly one message file, found %d' % (mid, len(entries)))
            continue
        path, fm = entries[0]
        rel = os.path.relpath(path, root).replace(os.sep, '/')
        for field, want in (('type', typ), ('from', frm), ('to', to), ('node', node)):
            if fm.get(field) != want:
                problems.append('%04d: file %s %r differs from the ledger row %s %r' % (mid, field, fm.get(field), field, want))
        try:
            created = datetime.datetime.fromisoformat(fm.get('created_at', ''))
        except ValueError:
            problems.append('%04d: created_at %r is not a parseable instant' % (mid, fm.get('created_at')))
            continue
        if created.tzinfo is None:
            problems.append('%04d: created_at has no UTC offset' % mid)
            continue
        if prev_time is not None and created < prev_time:
            problems.append('%04d: created_at %s is earlier than the previous message (%s)' % (
                mid, created.isoformat(), prev_time.isoformat()))
        prev_time = created
        added = commit_time(root, rel)
        if added is not None and (created - added).total_seconds() > CLOCK_TOLERANCE_S:
            problems.append('%04d: created_at %s is later than the commit that added the file (%s)' % (
                mid, created.isoformat(), added.isoformat()))
        gate = done_gate_problem(mid, typ, node, fm, [(r[0], r[1], r[4], r[5]) for r in rows], files)
        if gate:
            problems.append(gate)
    for w_ in warnings:
        print(w_)
    for p_ in problems:
        print('FAIL  ' + p_)
    print('lint: %d problem(s)' % len(problems))
    return 2 if problems else 0


# ---------------------------------- state ---------------------------------
# S1 of the workflow supplement: a read-only reduction of the ledger and the message frontmatter.  It derives nothing
# the records do not state.  A correction's effect exists only when an `effects:` frontmatter entry declares it:
#   effects: <source id>><kind>><target>[, ...]      (source = the CORRECTION whose effect it is; declarer >= source)
# kinds that take a ledger row as target: supersedes_dispatch, narrows, binding_unchanged, withdraws_authority;
# `not_approved>token` lists something the record says is NOT approved; `sequence>a+b+c` records a stated order.
NUM_RE = re.compile(r'^[0-9]{1,9}\Z')          # ASCII digits, bounded: str.isdigit()/\d accept characters int() rejects
POS_PID_RE = re.compile(r'^[1-9][0-9]{0,8}\Z') # strictly positive ASCII integer PID without leading zero or trailing \n
EFFECT_RE = re.compile(r'^([0-9]{1,9})>([a-z_]+)>(\S+)\Z')
EFFECT_ROW_KINDS = ('supersedes_dispatch', 'narrows', 'binding_unchanged', 'withdraws_authority')
EFFECT_KINDS = EFFECT_ROW_KINDS + ('not_approved', 'approved', 'sequence')
APPROVED_EFFECT_SOURCE_TYPES = ('CHANGE_REQUEST', 'CORRECTION', 'SCOPE_RULING')
DISPATCH_TYPES = ('FIX_PACKAGE', 'TASK_PACKAGE')
TOKEN_RE = re.compile(r'^[a-z0-9_]+\Z')
INDEX_STATUS_RE = re.compile(r'Status:\s*\*\*`([A-Z_]+)`')
RESULT_STATES = {'FAIL': 'FIX_REQUIRED', 'PASS': 'PASS_RULED', 'DONE': 'PASS_RULED'}


def ledger_rows(root):
    """Returns ({id: row}, [ids that occur more than once]).  The first row of a repeated id is the one used."""
    rows, dups = {}, []
    try:
        text = read_text(os.path.join(root, LEDGER))
    except (OSError, UnicodeDecodeError) as exc:
        raise Fail('cannot read %s (%s)' % (LEDGER, type(exc).__name__))
    for ln in text.splitlines():
        m = ROW_RE.match(ln)
        if m:
            rid = int(m.group(1))
            if rid in rows:
                dups.append(rid)
            else:
                rows[rid] = (rid, m.group(2), m.group(3), m.group(4), m.group(5), m.group(6), m.group(7), m.group(8))
    return rows, dups


def frontmatter_key_count(path, key):
    m = re.match(r'^---\r?\n(.*?)\r?\n---', read_text(path), re.S)
    return sum(1 for ln in (m.group(1).splitlines() if m else []) if ln.partition(':')[0].strip() == key)


def parse_effects(rows, files, node):
    """Returns (set of (source, declared_by, kind, target), problems).  Every declared entry is validated, whatever as_of."""
    effects, problems = set(), []
    for did in sorted(rows):
        r = rows[did]
        if r[4] != node or r[1] != 'CORRECTION':
            continue
        ents = files.get(did, [])
        if len(ents) != 1:          # a declaration that cannot be read must be visible, not skipped (audit of S1)
            problems.append('%04d: expected exactly one message file, found %d' % (did, len(ents)))
            continue
        if ents[0][1].get('type') != 'CORRECTION':
            problems.append('%04d: file type %r differs from the ledger row type CORRECTION' % (did, ents[0][1].get('type')))
            continue
        if frontmatter_key_count(ents[0][0], 'effects') > 1:
            problems.append('%04d: duplicate effects key in the frontmatter (the last one would silently win)' % did)
            continue
        for part in [p.strip() for p in ents[0][1].get('effects', '').split(',') if p.strip()]:
            m = EFFECT_RE.match(part)
            if not m:
                problems.append('%04d: malformed effect entry %r' % (did, part))
                continue
            src, kind, tgt = int(m.group(1)), m.group(2), m.group(3)
            if kind not in EFFECT_KINDS:
                problems.append('%04d: unknown effect kind %r in %r' % (did, kind, part))
            elif kind == 'approved' and (src not in rows or rows[src][1] not in APPROVED_EFFECT_SOURCE_TYPES
                                         or rows[src][6] == 'SUPERSEDED'):
                problems.append('%04d: approved effect source %d must be an active CHANGE_REQUEST, CORRECTION or SCOPE_RULING (%s)' % (
                    did, src, part))
            elif kind != 'approved' and (src not in rows or rows[src][1] != 'CORRECTION'):
                problems.append('%04d: effect source %d is not a CORRECTION row (%s)' % (did, src, part))
            elif did < src:
                problems.append('%04d: effect %s declared by %d before its source %d' % (did, part, did, src))
            elif node != 'PROTOCOL' and rows[src][4] not in (node, 'PROTOCOL'):
                problems.append('%04d: effect source %d belongs to node %s, not %s or PROTOCOL (%s)' % (
                    did, src, rows[src][4], node, part))
            elif kind in EFFECT_ROW_KINDS and not (NUM_RE.match(tgt) and int(tgt) in rows):
                problems.append('%04d: effect target %s is not a ledger row (%s)' % (did, tgt, part))
            elif kind in EFFECT_ROW_KINDS and int(tgt) >= src:
                problems.append('%04d: effect target %s is not earlier than its source %d (%s)' % (did, tgt, src, part))
            elif kind in EFFECT_ROW_KINDS and node != 'PROTOCOL' and rows[int(tgt)][4] not in (node, 'PROTOCOL'):
                problems.append('%04d: effect target %s belongs to node %s, not %s or PROTOCOL (%s)' % (
                    did, tgt, rows[int(tgt)][4], node, part))
            elif kind in EFFECT_ROW_KINDS and node == 'PROTOCOL' and rows[src][4] != 'PROTOCOL' \
                    and rows[int(tgt)][4] not in (rows[src][4], 'PROTOCOL'):
                problems.append('%04d: effect target %s belongs to node %s, not %s or PROTOCOL (%s)' % (
                    did, tgt, rows[int(tgt)][4], rows[src][4], part))
            elif kind == 'supersedes_dispatch' and rows[int(tgt)][1] not in DISPATCH_TYPES:
                problems.append('%04d: effect target %s is not a dispatch package (%s)' % (did, tgt, part))
            elif kind in ('not_approved', 'approved') and not TOKEN_RE.match(tgt):
                problems.append('%04d: malformed effect entry %r' % (did, part))
            elif kind == 'sequence' and not all(TOKEN_RE.match(t) for t in tgt.split('+')):
                problems.append('%04d: malformed effect entry %r' % (did, part))
            else:
                effects.add((src, did, kind, tgt))
    return effects, problems


def effective_node_effects(rows, files, node):
    """Return (effects, problems) applicable to `node`, combining `node`-declared effects with any `PROTOCOL`-declared
    effects whose source (and row target, if any) belongs to `node` or `PROTOCOL`. Shared by `compute_state` and
    `check_plan` so cross-node `PROTOCOL` declarations never diverge between consumers or leak across sibling nodes."""
    effects, problems = set(), []
    if node and any(r[4] == node for r in rows.values()):
        effs, probs = parse_effects(rows, files, node)
        effects |= effs
        problems.extend(probs)
    if node != 'PROTOCOL' and any(r[4] == 'PROTOCOL' for r in rows.values()):
        p_effs, p_probs = parse_effects(rows, files, 'PROTOCOL')
        problems.extend(p_probs)
        for e in p_effs:
            src, _did, kind, tgt = e
            if rows[src][4] in (node, 'PROTOCOL') and (kind not in EFFECT_ROW_KINDS or rows[int(tgt)][4] in (node, 'PROTOCOL')):
                effects.add(e)
    return effects, problems


def active_not_approved_map(effects, limit=None):
    """Reduce `not_approved` and `approved` token effects chronologically up to `limit` (inclusive).
    Returns `{token: earliest_unrevoked_not_approved_source_id}`: an `approved` entry at `s` clears any
    earlier `not_approved` (`<= s`), while a later `not_approved` (`> s`) reinstates it."""
    token_events = []
    for (s, d, k, t) in effects:
        if limit is not None and s > limit:
            continue
        if k in ('not_approved', 'approved'):
            # If the same source row declares both, `not_approved` (rank 1) wins conservatively over `approved` (rank 0)
            token_events.append((s, 0 if k == 'approved' else 1, d, k, t))
    token_events.sort()
    not_approved = {}
    for (s, _rank, _d, k, t) in token_events:
        if k == 'not_approved':
            not_approved[t] = min(s, not_approved.get(t, s))
        else:
            not_approved.pop(t, None)
    return not_approved


def compute_state(root, node, as_of=None):
    rows, dups = ledger_rows(root)
    if not any(r[4] == node for r in rows.values()):
        raise Fail('no ledger rows for node %r' % node)
    file_problems = []
    files = message_files(root, file_problems)
    tail = max(rows)
    limit = tail if as_of is None else as_of
    all_effects, problems = effective_node_effects(rows, files, node)
    problems += file_problems
    problems += ['duplicate ledger id %d (the first row is used)' % d for d in sorted(set(dups))
                 if rows[d][4] in (node, 'PROTOCOL')]
    active = sorted(e for e in all_effects if e[0] <= limit)       # attributed to the SOURCE: a late backfill still applies
    node_rows = sorted(r for r in rows.values() if r[4] == node and r[0] <= limit)

    def fm_of(rid):
        ents = files.get(rid, [])
        return ents[0][1] if len(ents) == 1 else {}

    rulings = [r for r in node_rows if r[1] == 'NODE_RULING']
    ruling = None
    node_state = 'NO_RULING'
    if rulings:
        fm = fm_of(rulings[-1][0])
        result = fm.get('verdict') or fm.get('ruling') or None
        ruling = {'id': rulings[-1][0], 'result': result}
        node_state = 'RULING_UNRECORDED' if result is None else RESULT_STATES.get(result, 'UNCLASSIFIED_RULING')
    no_authority = sorted({int(t) for (_s, _d, k, t) in active if k == 'withdraws_authority'})
    superseded = {int(t) for (_s, _d, k, t) in active if k == 'supersedes_dispatch'} | set(no_authority)
    after = ruling['id'] if ruling else 0
    valid = [r[0] for r in node_rows if r[1] in DISPATCH_TYPES and r[0] > after and r[0] not in superseded]
    not_approved = active_not_approved_map([e for e in active if e[0] not in superseded])
    blockers, conflicts = [], []
    if node_state == 'FIX_REQUIRED' and not valid:
        blockers.append('node is FIX_REQUIRED by ruling %d and no valid dispatch follows it' % ruling['id'])
    if not_approved:
        blockers.append('recorded as not approved: %s' % ', '.join(
            '%s (correction %d)' % (t, not_approved[t]) for t in sorted(not_approved)))
    # `valid` means "not shown to have lost effect", not "unexecuted": a package that was already delivered is not
    # excluded.  So the wording says what the records give, and never tells a session to run something again.
    packages = ', '.join(str(v) for v in valid)
    if valid and node_state in ('FIX_REQUIRED', 'NO_RULING') and 'fix_package' not in not_approved:
        allowed = ['Worker: package %s has dispatch authority in the records' % packages]
    elif valid and node_state in ('FIX_REQUIRED', 'NO_RULING'):
        allowed = ['Worker: none (package %s exists but fix_package is recorded as not approved)' % packages,
                   'USER: decide the next step']
    elif node_state == 'FIX_REQUIRED':
        allowed = ['Worker: none (no valid dispatch)', 'COMMANDER: append CORRECTION or CHANGE_REQUEST records',
                   'USER: decide the next step']
    else:
        allowed = ['COMMANDER: read the records; the next action is not derived here']
    # the INDEX is a projection of NOW, so only the current state is compared, and only when no repair is in flight
    # (FIX_REQUIRED with a valid package is the normal state of a repair round, and INDEX may then say IN_PROGRESS)
    if as_of is None and node_state == 'FIX_REQUIRED' and not valid:
        idx = os.path.join(root, 'specs', 'dev', node, 'INDEX.md')
        if os.path.isfile(idx):
            try:
                m = INDEX_STATUS_RE.search(read_text(idx))
            except (OSError, UnicodeDecodeError) as exc:
                m = None
                problems.append('specs/dev/%s/INDEX.md cannot be read (%s)' % (node, type(exc).__name__))
            if m and m.group(1) != 'FIX_REQUIRED':
                conflicts.append('specs/dev/%s/INDEX.md says %s but the ledger derives FIX_REQUIRED (ruling %d)' % (
                    node, m.group(1), ruling['id']))
    # S4: delivery (attempt records) and acceptance (the ruling and the audit verdict it cites) are reported apart
    audit_basis = None
    if ruling:
        ref = rows[ruling['id']][5].strip()
        if re.fullmatch(r'[0-9]{1,9}', ref) and int(ref) in rows and rows[int(ref)][1] == 'AUDIT_VERDICT' and int(ref) <= limit:
            audit_basis = {'id': int(ref), 'result': fm_of(int(ref)).get('verdict') or None}
    delivery = None
    if as_of is None:
        delivery = []
        try:
            check_name('node', node)
            attempts = load_attempts(root, node)
        except Fail as exc:
            problems.append(str(exc))
        else:
            for it in sorted({a['item'] for a in attempts}):
                mine = [a for a in attempts if a['item'] == it]
                delivery.append({'item': it, 'attempts': len(mine), 'last_outcome': effective(mine[-1])[0] or 'IN_FLIGHT'})
    evidence = set(valid)
    if ruling:
        evidence.add(ruling['id'])
    if audit_basis:
        evidence.add(audit_basis['id'])
    for (s, d, k, t) in active:
        evidence.update((s, d))
        if k in EFFECT_ROW_KINDS:
            evidence.add(int(t))
    return {
        'node': node, 'as_of': as_of, 'ledger_tail': tail, 'node_state': node_state, 'effective_ruling': ruling,
        'valid_dispatch': valid, 'delivery': delivery, 'acceptance': {'ruling': ruling, 'audit_basis': audit_basis},
        'effects': [{'source': s, 'declared_by': d, 'kind': k, 'target': t} for (s, d, k, t) in active
                    if k in EFFECT_ROW_KINDS],
        'not_approved': sorted(not_approved), 'no_authority': no_authority,
        'recorded_sequence': [{'source': s, 'order': t.split('+')} for (s, _d, k, t) in active if k == 'sequence'],
        'blockers': blockers, 'allowed_actions': allowed, 'conflicts': conflicts, 'problems': sorted(problems),
        'evidence': sorted(evidence),
    }


def emit(line):
    """print() that survives a console encoding (this host's pipes are gbk): escape what cannot be encoded."""
    try:
        print(line)
    except UnicodeEncodeError:
        print(line.encode('ascii', 'backslashreplace').decode('ascii'))


def cmd_state(root, node, as_of, as_json):
    st = compute_state(root, node, as_of)
    if as_json:
        emit(json.dumps(st, sort_keys=True, indent=2))
    else:
        r = st['effective_ruling']
        emit('state %s as_of=%s ledger_tail=%d' % (node, 'current' if as_of is None else as_of, st['ledger_tail']))
        emit('node_state: %s' % st['node_state'])
        emit('effective_ruling: %s' % ('none' if not r else '%d %s' % (r['id'], r['result'] or 'UNRECORDED')))
        emit('valid_dispatch: %s' % (', '.join(str(v) for v in st['valid_dispatch']) or 'none'))
        acc = st['acceptance']
        if not acc['ruling']:
            emit('acceptance: no NODE_RULING')
        else:
            b = acc['audit_basis']
            emit('acceptance: ruling %d %s; %s' % (acc['ruling']['id'], acc['ruling']['result'] or 'UNRECORDED',
                 'audit basis %d %s' % (b['id'], b['result'] or 'UNRECORDED') if b else 'no AUDIT_VERDICT cited'))
        if st['delivery'] is None:
            emit('delivery: not derived for an as-of query')
        elif not st['delivery']:
            emit('delivery: no attempt records')
        for x in st['delivery'] or []:
            emit('delivery: %s %s (%d attempt%s)' % (x['item'], x['last_outcome'], x['attempts'], '' if x['attempts'] == 1 else 's'))
        for e in st['effects']:
            emit('effect: %d %s %s (declared by %d)' % (e['source'], e['kind'], e['target'], e['declared_by']))
        if st['not_approved']:
            emit('not_approved: %s' % ', '.join(st['not_approved']))
        if st['no_authority']:
            emit('no_authority: %s' % ', '.join(str(i) for i in st['no_authority']))
        for s in st['recorded_sequence']:
            emit('recorded_sequence: %d: %s' % (s['source'], ' -> '.join(s['order'])))
        for b in st['blockers']:
            emit('blocker: %s' % b)
        for a in st['allowed_actions']:
            emit('allowed: %s' % a)
        emit('evidence: %s' % ', '.join(str(i) for i in st['evidence']))
        for c in st['conflicts']:
            emit('CONFLICT: %s' % c)
        for p_ in st['problems']:
            emit('PROBLEM: %s' % p_)
    return 2 if st['conflicts'] or st['problems'] else 0


# --------------------------------- attempt --------------------------------
# S3 of the workflow supplement (CHANGE_REQUEST 2376, Q1-Q3).  One JSON record per attempt at
#   specs/dev/<NODE>/attempts/<item>-<n>.json
# written only through this tool, by COMMANDER.  `end` is written once and never rewritten; an UNKNOWN end is resolved by
# appending one reconciliation entry.  Rules (Q2, Q3): an execution-blocked outcome (gateway empty reply, model
# unavailable, worker timeout) is a fact about the infrastructure, not a product failure: node state does not change and
# it does not count towards the product-failure cap; it is retried after a growing delay, at most twice, then it goes to
# USER.  Three product failures in a row go to USER.  An UNKNOWN outcome (the run ended without a handoff and the session
# or the work tree cannot be shown to be finished) blocks every new attempt until it is reconciled against the original
# session, process, work tree and commits; it is never treated as "not started".  A delivered item is finished.  USER
# reopens an item with a CHANGE_REQUEST on the node that comes after the escalation (`--authorised-by <ledger id>`).
ATTEMPT_OUTCOMES = ('DELIVERED', 'PRODUCT_FAILURE', 'EXECUTION_BLOCKED', 'UNKNOWN')
RECONCILED_OUTCOMES = ('DELIVERED', 'PRODUCT_FAILURE', 'EXECUTION_BLOCKED')
WORKTREE_STATES = ('clean', 'kept', 'discarded')
BLOCKED_BACKOFF_S = (60, 300)        # COMMANDER's default for "growing delay" (Q3 gives the count, not the seconds)
PRODUCT_FAILURE_CAP = 3
BLOCKED_CAP = 3                      # the first run plus the two retries of Q3
RECHECK_STATE_TYPES = ('NODE_RULING', 'SCOPE_RULING', 'CORRECTION', 'TASK_PACKAGE', 'FIX_PACKAGE', 'ACCEPTANCE_AMENDMENT')
NAME_RE = re.compile(r'^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$')
TOOL_RE = re.compile(r'^[A-Za-z0-9][A-Za-z0-9._:-]{0,80}$')
SESSION_RE = re.compile(r'^[A-Za-z0-9][A-Za-z0-9._:@-]{0,120}$')
SHA_RE = re.compile(r'^[0-9a-f]{7,40}$')
ATTEMPT_FILE_RE = re.compile(r'^(.+)-([0-9]{1,6})\.json$')


def check_name(label, value, regex=NAME_RE):
    if not isinstance(value, str) or not regex.match(value):
        raise Fail('%s %r must match %s' % (label, value, regex.pattern))
    return value


def check_text(label, value, required=False):
    s = '' if value is None else str(value)
    if required and not s.strip():
        raise Fail('%s must not be empty' % label)
    if len(s) > 300 or any(ord(c) < 32 or ord(c) == 127 for c in s):
        raise Fail('%s must be one line of at most 300 characters' % label)
    return s


def parse_instant(value):
    t = datetime.datetime.fromisoformat(value)
    if t.tzinfo is None:
        raise ValueError('instant without a UTC offset')
    return t


def resolve_commit(root, label, sha):
    if not isinstance(sha, str) or not SHA_RE.match(sha):
        raise Fail('%s %r is not a commit' % (label, sha))
    r = subprocess.run(['git', 'rev-parse', '--verify', '--quiet', sha + '^{commit}'], cwd=root,
                       capture_output=True, text=True, encoding='utf-8')
    full = r.stdout.strip()
    if r.returncode != 0 or not SHA_RE.match(full):
        raise Fail('%s %r is not a commit in this repository' % (label, sha))
    return full


def repo_file(root, rel, label):
    s = str(rel).replace('\\', '/')
    base = os.path.realpath(root)
    path = os.path.realpath(os.path.join(base, s))
    try:
        inside = (not os.path.isabs(s)) and os.path.commonpath([base, path]) == base
    except ValueError:
        inside = False
    if not inside:
        raise Fail('%s %s is outside the repository' % (label, s))
    if not os.path.isfile(path):
        raise Fail('%s %s does not exist' % (label, s))
    return os.path.relpath(path, base).replace(os.sep, '/')


def observed_state(root):
    """Facts read from the repository at the moment of the call; never taken from the operator."""
    dirty = [ln for ln in git(root, 'status', '--porcelain').splitlines() if ln.strip()]
    return {'head': git(root, 'rev-parse', 'HEAD').strip(), 'dirty_entries': len(dirty), 'ledger_tail': ledger_tail(root)[0]}


def attempt_dir(root, node):
    return os.path.join(root, 'specs', 'dev', node, 'attempts')


def attempt_rel(node, item, n):
    return 'specs/dev/%s/attempts/%s-%d.json' % (node, item, n)


def attempt_dump(rec):
    return (json.dumps(rec, sort_keys=True, indent=2, ensure_ascii=True) + chr(10)).encode('ascii')


def attempt_replace(root, rec):
    path = os.path.join(root, *attempt_rel(rec['node'], rec['item'], rec['n']).split('/'))
    tmp = path + '.tmp'
    with open(tmp, 'wb') as fh:
        fh.write(attempt_dump(rec))
    os.replace(tmp, path)


def check_attempt_record(rec, name, node, item, n, max_tail=None):
    if (not isinstance(rec, dict) or rec.get('node') != node or rec.get('item') != item or rec.get('n') != n
            or type(rec.get('n')) is not int):
        raise Fail('attempt record %s does not match its file name (node, item, n)' % name)
    def check_tail(obs, min_tail=0):
        tail = obs['ledger_tail'] if isinstance(obs, dict) else None
        if type(tail) is not int or tail < min_tail:
            raise ValueError('observed must carry an integer ledger_tail >= %d' % min_tail)
        if max_tail is not None and tail > max_tail:
            raise ValueError('observed ledger_tail %d exceeds current ledger tail %d' % (tail, max_tail))
        return tail

    try:
        parse_instant(rec['started_at'])
        t_start = rec['ledger_tail_at_start']
        if type(t_start) is not int or t_start < 1:
            raise ValueError('ledger_tail_at_start must be a positive integer')
        if max_tail is not None and t_start > max_tail:
            raise ValueError('ledger_tail_at_start %d exceeds current ledger tail %d' % (t_start, max_tail))
        end = rec['end']
        t_end = t_start
        if end is not None:
            if end['outcome'] not in ATTEMPT_OUTCOMES:
                raise ValueError('unknown outcome')
            if not isinstance(end['reason'], str):
                raise ValueError('an end needs a reason')
            t_end = check_tail(end['observed'], min_tail=t_start)
            if not isinstance(end['unfinished'], list) or not all(isinstance(u, str) for u in end['unfinished']):
                raise ValueError('unfinished must be a list of strings')
            if end['outcome'] == 'DELIVERED' and not isinstance(end['delivery'], str):
                raise ValueError('a DELIVERED end needs its delivery commit')
            parse_instant(end['at'])
        rc = rec['reconciliation']
        if not isinstance(rc, list) or len(rc) > 1:
            raise ValueError('reconciliation must be a list of at most one entry')
        for r in rc:
            if r['as'] not in RECONCILED_OUTCOMES:
                raise ValueError('unknown reconciled outcome')
            if r['session_state'] != 'ended' or r['worktree'] not in WORKTREE_STATES or not isinstance(r['reason'], str):
                raise ValueError('a reconciliation needs session_state ended, a known worktree and a reason')
            check_tail(r['observed'], min_tail=t_end)
            if r['as'] == 'DELIVERED' and not isinstance(r['delivery'], str):
                raise ValueError('a DELIVERED reconciliation needs its delivery commit')
            parse_instant(r['at'])
        if rc and (end is None or end['outcome'] != 'UNKNOWN'):
            raise ValueError('reconciliation without an UNKNOWN end')
        ab = rec.get('authorised_by')
        if ab is not None:
            if type(ab) is not int or ab < 1:
                raise ValueError('authorised_by must be a positive ledger id')
            if ab > t_start:
                raise ValueError('authorised_by %d exceeds ledger_tail_at_start %d' % (ab, t_start))
        ack = rec.get('acknowledged_tail')
        if ack is not None:
            if type(ack) is not int or ack < 1 or ack > t_start:
                raise ValueError('acknowledged_tail must be an integer in 1..ledger_tail_at_start')
    except (KeyError, TypeError, ValueError) as exc:
        raise Fail('attempt record %s is malformed (%s)' % (name, exc))


def load_attempts(root, node, item=None):
    d = attempt_dir(root, node)
    if os.path.exists(d) and not os.path.isdir(d):
        raise Fail('%s is not a directory' % attempt_rel(node, '*', 0).rsplit('/', 1)[0])
    if not os.path.isdir(d):
        return []
    max_tail = ledger_tail(root)[0] if os.path.isfile(os.path.join(root, LEDGER)) else None
    found = []
    for name in sorted(os.listdir(d)):
        m = ATTEMPT_FILE_RE.match(name)
        if not m or (item is not None and m.group(1) != item):
            continue
        if str(int(m.group(2))) != m.group(2):
            raise Fail('attempt record %s does not match its file name (number is not canonical)' % name)
        try:
            rec = json.loads(read_text(os.path.join(d, name)))
        except (OSError, UnicodeDecodeError, ValueError) as exc:
            raise Fail('attempt record %s cannot be read (%s)' % (name, type(exc).__name__))
        check_attempt_record(rec, name, node, m.group(1), int(m.group(2)), max_tail=max_tail)
        found.append(rec)
    found.sort(key=lambda r: (r['item'], r['n']))
    for it in sorted({r['item'] for r in found}):
        nums = [r['n'] for r in found if r['item'] == it]
        if nums != list(range(1, len(nums) + 1)):
            raise Fail('attempt numbers of %s are not consecutive: %s' % (it, nums))
    return found


def effective(rec):
    """(outcome, instant) of an attempt; (None, None) while it is in flight."""
    end = rec.get('end')
    if end is None:
        return None, None
    rc = rec.get('reconciliation') or []
    if rc:
        return rc[0]['as'], rc[0]['at']
    return end['outcome'], end['at']


def end_ledger_tail(rec):
    rc = rec.get('reconciliation') or []
    obs = (rc[0].get('observed') if rc else (rec.get('end') or {}).get('observed')) or {}
    tail = obs.get('ledger_tail')
    return tail if isinstance(tail, int) else rec.get('ledger_tail_at_start', 0)


def recheck_rows_since(rows, node, ref_tail):
    """S6 (CHANGE_REQUEST 2392): governing ledger rows on `node` or `PROTOCOL` appended after `ref_tail`
    require re-running `commander.py state <NODE>` before starting a retry."""
    if not rows:
        return []
    return sorted(rid for rid, r in rows.items()
                  if rid > ref_tail and r[1] in RECHECK_STATE_TYPES and r[4] in (node, 'PROTOCOL'))


def attempt_state(attempts, now, rows=None, node=None):
    """Pure reduction of the attempt records of ONE item: what the records allow next, and why."""
    window = attempts
    for i in range(len(attempts) - 1, -1, -1):
        if attempts[i].get('authorised_by') is not None:
            window = attempts[i:]            # USER reopened the item here: earlier failures no longer count
            break
    pf = 0
    for rec in reversed(window):
        o = effective(rec)[0]
        if o == 'PRODUCT_FAILURE':
            pf += 1
        elif o != 'EXECUTION_BLOCKED':
            break
    blocked = 0
    for rec in reversed(window):
        if effective(rec)[0] != 'EXECUTION_BLOCKED':
            break
        blocked += 1
    st = {'attempts': [{'n': r['n'], 'outcome': effective(r)[0] or 'IN_FLIGHT', 'at': effective(r)[1]} for r in attempts],
          'consecutive_product_failures': pf, 'blocked_streak': blocked, 'earliest_retry': None, 'recheck_rows': [],
          'unfinished': [{'n': r['n'], 'text': u} for r in attempts for u in (r.get('end') or {}).get('unfinished', [])]}
    in_flight = [r['n'] for r in attempts if r.get('end') is None]
    unknown = [r['n'] for r in attempts if (r.get('end') or {}).get('outcome') == 'UNKNOWN' and not r.get('reconciliation')]
    last = attempts[-1] if attempts else None
    last_outcome, last_at = effective(last) if last else (None, None)
    recheck = []
    if last is not None and not in_flight and not unknown and rows is not None and node is not None:
        ref = max(last['ledger_tail_at_start'], last.get('acknowledged_tail') or 0)
        recheck = recheck_rows_since(rows, node, ref)
        st['recheck_rows'] = recheck
    if last is not None and last_outcome == 'EXECUTION_BLOCKED' and blocked < BLOCKED_CAP:
        earliest_dt = parse_instant(last_at) + datetime.timedelta(seconds=BLOCKED_BACKOFF_S[blocked - 1])
        st['earliest_retry'] = earliest_dt.isoformat()
    else:
        earliest_dt = None
    if in_flight:
        nxt, why = 'IN_FLIGHT', 'attempt %d is still in flight (no end recorded)' % in_flight[0]
    elif unknown:
        nxt, why = 'RECONCILE_FIRST', 'attempt %d ended UNKNOWN: RECONCILE it against the original session, process, work tree and commits' % unknown[0]
    elif last is None:
        nxt, why = 'START_ALLOWED', 'no attempt yet'
    elif last_outcome == 'DELIVERED':
        nxt, why = 'DELIVERED', 'attempt %d delivered the item' % last['n']
    elif pf >= PRODUCT_FAILURE_CAP:
        nxt, why = 'ESCALATE_USER', '%d product failures in a row' % pf
    elif blocked >= BLOCKED_CAP:
        nxt, why = 'ESCALATE_USER', '%d execution-blocked attempts in a row (the first run and two retries)' % blocked
    elif recheck:
        ids = ', '.join('%04d' % i for i in recheck)
        nxt = 'RECHECK_STATE'
        why = ('new governing record(s) %s appeared since attempt %d started; re-run `python -B scripts/commander.py state %s` '
               'and pass --acknowledged-tail %d before retrying' % (ids, last['n'], node, recheck[-1]))
    elif last_outcome == 'EXECUTION_BLOCKED':
        if now < earliest_dt:
            nxt, why = 'WAIT_UNTIL', 'the last attempt was execution-blocked; the earliest retry is %s' % earliest_dt.isoformat()
        else:
            nxt, why = 'RETRY_ALLOWED', 'the last attempt was execution-blocked; the delay has passed'
    else:
        nxt, why = 'RETRY_ALLOWED', 'the last attempt was a product failure (%d in a row)' % pf
    st['next'], st['reason'] = nxt, why
    return st


def attempt_status(root, node, item, now=None):
    check_name('node', node)
    check_name('item', item)
    rows, _ = ledger_rows(root)
    st = attempt_state(load_attempts(root, node, item), now or real_now(), rows=rows, node=node)
    st['node'], st['item'] = node, item
    return st


def check_authorisation(rows, attempts, node, authorised_by):
    last = attempts[-1]
    ref = end_ledger_tail(last)
    if authorised_by not in rows:
        raise Fail('authorised_by %d is not a ledger row' % authorised_by)
    if authorised_by <= ref:
        raise Fail('authorised_by %d is not after the ledger tail (%d) recorded when attempt %d ended' % (authorised_by, ref, last['n']))
    row = rows[authorised_by]
    if row[1] != 'CHANGE_REQUEST':
        raise Fail('authorised_by %d is a %s, not a CHANGE_REQUEST' % (authorised_by, row[1]))
    if row[4] != node:
        raise Fail('authorised_by %d is on node %s, not %s' % (authorised_by, row[4], node))


def attempt_start(root, node, item, tool, session, baseline=None, authorised_by=None, acknowledged_tail=None, now=None):
    now = now or real_now()
    check_name('node', node)
    check_name('item', item)
    check_name('tool', tool, TOOL_RE)
    check_name('session', session, SESSION_RE)
    if acknowledged_tail is not None and (type(acknowledged_tail) is not int or acknowledged_tail < 1):
        raise Fail('acknowledged_tail must be a positive integer ledger id')
    rows, _ = ledger_rows(root)
    if not any(r[4] == node for r in rows.values()):
        raise Fail('no ledger row for node %r' % node)
    cur_tail = ledger_tail(root)[0]
    if acknowledged_tail is not None and acknowledged_tail > cur_tail:
        raise Fail('acknowledged_tail %d exceeds current ledger tail %d' % (acknowledged_tail, cur_tail))
    attempts = load_attempts(root, node, item)
    st = attempt_state(attempts, now, rows=rows, node=node)
    nxt = st['next']
    if nxt == 'IN_FLIGHT':
        raise Fail('%s; end it or reconcile before another attempt' % st['reason'])
    if nxt == 'RECONCILE_FIRST':
        raise Fail(st['reason'])
    if nxt in ('ESCALATE_USER', 'DELIVERED'):
        if authorised_by is None:
            what = 'escalated to USER' if nxt == 'ESCALATE_USER' else 'DELIVERED'
            raise Fail('item %s is %s (%s); a new attempt needs --authorised-by <ledger id of a CHANGE_REQUEST on node %s after it>'
                       % (item, what, st['reason'], node))
        check_authorisation(rows, attempts, node, authorised_by)
        if st['recheck_rows']:
            need = st['recheck_rows'][-1]
            ids = ', '.join('%04d' % i for i in st['recheck_rows'])
            if acknowledged_tail is None:
                raise Fail('RECHECK_STATE: governing record(s) %s also appeared since attempt %d started; re-run `python -B scripts/commander.py state %s` and pass --acknowledged-tail %d'
                           % (ids, attempts[-1]['n'], node, need))
            if acknowledged_tail < need:
                raise Fail('acknowledged_tail %d is earlier than governing row %d; re-run state %s first' % (acknowledged_tail, need, node))
        elif acknowledged_tail is not None:
            raise Fail('--acknowledged-tail only applies when governing records require RECHECK_STATE')
    else:
        if authorised_by is not None:
            raise Fail('--authorised-by only applies to an item that is escalated to USER or delivered')
        if nxt == 'RECHECK_STATE':
            need = st['recheck_rows'][-1]
            if acknowledged_tail is None:
                raise Fail('RECHECK_STATE: %s' % st['reason'])
            if acknowledged_tail < need:
                raise Fail('acknowledged_tail %d is earlier than governing row %d; re-run state %s first' % (acknowledged_tail, need, node))
            # Re-evaluate remaining gates (e.g. WAIT_UNTIL backoff) once the state recheck is acknowledged
            eff_rows = {rid: r for rid, r in rows.items() if rid > acknowledged_tail}
            st_after = attempt_state(attempts, now, rows=eff_rows, node=node)
            if st_after['next'] == 'WAIT_UNTIL':
                raise Fail(st_after['reason'])
        elif acknowledged_tail is not None:
            raise Fail('--acknowledged-tail only applies when governing records require RECHECK_STATE')
        if nxt == 'WAIT_UNTIL':
            raise Fail(st['reason'])
    base = resolve_commit(root, 'baseline', baseline or git(root, 'rev-parse', 'HEAD').strip())
    n = (attempts[-1]['n'] + 1) if attempts else 1
    rec = {'node': node, 'item': item, 'n': n, 'tool': tool, 'session': session, 'baseline': base,
           'started_at': now.isoformat(), 'ledger_tail_at_start': cur_tail,
           'authorised_by': authorised_by, 'end': None, 'reconciliation': []}
    if acknowledged_tail is not None:
        rec['acknowledged_tail'] = acknowledged_tail
    rel = attempt_rel(node, item, n)
    path = os.path.join(root, *rel.split('/'))
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
    except OSError as exc:
        raise Fail('cannot create %s (%s)' % (rel.rsplit('/', 1)[0], type(exc).__name__))
    try:
        with open(path, 'xb') as fh:             # exclusive: two sessions cannot both create the same attempt
            fh.write(attempt_dump(rec))
    except FileExistsError:
        raise Fail('attempt file %s already exists' % rel)
    return rel


def find_attempt(root, node, item, n):
    for rec in load_attempts(root, node, item):
        if rec['n'] == n:
            return rec
    raise Fail('no attempt %s-%s for node %s' % (item, n, node))


def attempt_end(root, node, item, n, outcome, reason, delivery=None, evidence=(), unfinished=(), now=None):
    now = now or real_now()
    check_name('node', node)
    check_name('item', item)
    if outcome not in ATTEMPT_OUTCOMES:
        raise Fail('outcome %r must be one of %s' % (outcome, ', '.join(ATTEMPT_OUTCOMES)))
    reason = check_text('reason', reason, required=True)
    left = [check_text('unfinished', u, required=True) for u in unfinished]
    rec = find_attempt(root, node, item, n)
    if rec['end'] is not None:
        raise Fail('attempt %s-%d already ended (%s)' % (item, n, rec['end']['outcome']))
    if outcome == 'DELIVERED' and not delivery:
        raise Fail('outcome DELIVERED needs --delivery <commit>')
    full = resolve_commit(root, 'delivery', delivery) if delivery else None
    ev = [repo_file(root, e, 'evidence') for e in evidence]
    rec['end'] = {'outcome': outcome, 'reason': reason, 'at': now.isoformat(), 'delivery': full, 'evidence': ev,
                  'unfinished': left, 'observed': observed_state(root)}
    attempt_replace(root, rec)
    return attempt_rel(node, item, n)


def attempt_reconcile(root, node, item, n, as_outcome, session_state, worktree, reason, delivery=None, now=None):
    now = now or real_now()
    check_name('node', node)
    check_name('item', item)
    rec = find_attempt(root, node, item, n)
    if (rec.get('end') or {}).get('outcome') != 'UNKNOWN' or rec.get('reconciliation'):
        raise Fail('attempt %s-%d is not an unreconciled UNKNOWN' % (item, n))
    if as_outcome == 'UNKNOWN':
        raise Fail('a reconciliation must resolve the UNKNOWN: DELIVERED, PRODUCT_FAILURE or EXECUTION_BLOCKED')
    if as_outcome not in RECONCILED_OUTCOMES:
        raise Fail('outcome %r must be one of %s' % (as_outcome, ', '.join(RECONCILED_OUTCOMES)))
    if session_state != 'ended':
        raise Fail('the original session is not confirmed ended (session_state=%r): check session, process and work tree first' % session_state)
    if worktree not in WORKTREE_STATES:
        raise Fail('worktree %r must be one of %s' % (worktree, ', '.join(WORKTREE_STATES)))
    reason = check_text('reason', reason, required=True)
    if as_outcome == 'DELIVERED' and not delivery:
        raise Fail('outcome DELIVERED needs --delivery <commit>')
    full = resolve_commit(root, 'delivery', delivery) if delivery else None
    rec['reconciliation'].append({'as': as_outcome, 'session_state': session_state, 'worktree': worktree, 'reason': reason,
                                  'delivery': full, 'at': now.isoformat(), 'observed': observed_state(root)})
    attempt_replace(root, rec)
    return attempt_rel(node, item, n)


def cmd_attempt(root, a):
    if a.attempt_cmd == 'start':
        emit('OK ' + attempt_start(root, a.node, a.item, a.tool, a.session, a.baseline, a.authorised_by, a.acknowledged_tail))
        return 0
    if a.attempt_cmd == 'end':
        emit('OK ' + attempt_end(root, a.node, a.item, a.n, a.outcome, a.reason, a.delivery, a.evidence or (), a.unfinished or ()))
        return 0
    if a.attempt_cmd == 'reconcile':
        emit('OK ' + attempt_reconcile(root, a.node, a.item, a.n, a.as_outcome, a.session_state, a.worktree, a.reason, a.delivery))
        return 0
    st = attempt_status(root, a.node, a.item)
    if a.json:
        print(json.dumps(st, sort_keys=True, indent=2))
    else:
        emit('attempts %s/%s' % (a.node, a.item))
        for r in st['attempts']:
            emit('attempt %d: %s%s' % (r['n'], r['outcome'], ' at ' + r['at'] if r['at'] else ''))
        emit('consecutive_product_failures: %d' % st['consecutive_product_failures'])
        emit('blocked_streak: %d' % st['blocked_streak'])
        for u in st['unfinished']:
            emit('unfinished (attempt %d): %s' % (u['n'], u['text']))
        if st.get('recheck_rows'):
            emit('recheck_rows: %s' % ', '.join('%04d' % i for i in st['recheck_rows']))
        emit('next: %s' % st['next'])
        if st['earliest_retry']:
            emit('earliest_retry: %s' % st['earliest_retry'])
        emit('reason: %s' % st['reason'])
    return 0 if st['next'] in ('START_ALLOWED', 'RETRY_ALLOWED') else 2


# ------------------------------- check-plan --------------------------------
# S2 (CHANGE_REQUEST 2392): read-only validation of a non-authoritative Planner work-item split proposal.
# Stated limits (CHANGE_REQUEST 2392 s3):
# - detects missing source or PENDING_USER mark only for numeric thresholds written with digits and a recognized unit;
#   it cannot detect thresholds written in words (e.g. "fifteen seconds").
# - source threshold extraction is lexical (excluding blockquotes, fenced blocks, and common English/Chinese negation
#   or candidate markers, or using explicit `approved_thresholds` declared on an approved_requirements entry), not
#   full natural-language parsing.
PLAN_TOP_KEYS = ('node', 'inputs', 'work_items')
PLAN_INPUT_KEYS = ('scope', 'approved_requirements', 'forbidden_paths', 'pending_user_questions')
PLAN_REQ_ENTRY_KEYS = ('msg_id', 'summary', 'approved_thresholds')
PLAN_ITEM_KEYS = ('id', 'requirement_ids', 'preconditions', 'observable_result', 'failure_example', 'evidence')
PLAN_ITEM_ALLOWED_KEYS = PLAN_ITEM_KEYS + ('notes',)
PLAN_TEXT_FIELDS = ('preconditions', 'observable_result', 'failure_example', 'evidence', 'notes')

_UNIT_CANON = {
    'ns': 'ns', 'nanosecond': 'ns', 'nanoseconds': 'ns', '纳秒': 'ns', '奈秒': 'ns',
    'us': 'us', 'µs': 'us', 'μs': 'us', 'microsecond': 'us', 'microseconds': 'us', '微秒': 'us',
    'ms': 'ms', 'millisecond': 'ms', 'milliseconds': 'ms', '毫秒': 'ms',
    's': 's', 'sec': 's', 'secs': 's', 'second': 's', 'seconds': 's', '秒': 's', '秒钟': 's', '秒鐘': 's',
    'm': 'min', 'min': 'min', 'mins': 'min', 'minute': 'min', 'minutes': 'min', '分': 'min', '分钟': 'min', '分鐘': 'min',
    'h': 'h', 'hr': 'h', 'hrs': 'h', 'hour': 'h', 'hours': 'h', '时': 'h', '時': 'h', '小时': 'h', '小時': 'h',
    'day': 'd', 'days': 'd', '天': 'd', '日': 'd',
    'byte': 'b', 'bytes': 'b', '字节': 'b', '字節': 'b', '位元組': 'b',
    'kb': 'kb', 'kib': 'kib', 'mb': 'mb', 'mib': 'mib', 'gb': 'gb', 'gib': 'gib', 'tb': 'tb', 'tib': 'tib',
    '%': '%', 'percent': '%', 'pct': '%',
    'retry': 'retries', 'retries': 'retries', '重试': 'retries', '重試': 'retries',
    'attempt': 'attempts', 'attempts': 'attempts', '次': 'attempts',
    'round': 'rounds', 'rounds': 'rounds', '轮': 'rounds', '輪': 'rounds',
    'process': 'processes', 'processes': 'processes', 'proc': 'processes', 'procs': 'processes', '进程': 'processes', '進程': 'processes', '處理程序': 'processes',
    'thread': 'threads', 'threads': 'threads', '线程': 'threads', '線程': 'threads', '執行緒': 'threads',
    'worker': 'workers', 'workers': 'workers',
}
_TIME_UNITS = ('ns', 'us', 'ms', 's', 'min', 'h', 'd')
_UNIT_ALT = '|'.join(sorted((re.escape(k) for k in _UNIT_CANON), key=len, reverse=True))
_NUM_TOK = r'(?:\d+(?:\.\d+)?(?:e[+-]?\d+)?)'
_MOD_GAP = (
    r'(?:'
    r'(?:\s+(?!(?:' + _UNIT_ALT + r')(?![A-Za-z0-9_]))[A-Za-z_-]{2,20}){1,3}\s+'
    r'|(?:\s*(?!(?:' + _UNIT_ALT + r'))[\u4e00-\u9fff]{1,6})\s*'
    r'|\s*'
    r')'
)
NUMERIC_THRESHOLD_RE = re.compile(
    r'(?<![A-Za-z0-9_./\\])'
    r'(?!(?:sha|md|utf|iso|rfc|http|ipv|v|r\d+-)\d)'
    r'(' + _NUM_TOK + r'(?:(?<!e)\s*(?:[-–—~]|/|to|至|到)\s*' + _NUM_TOK + r')*)'
    + _MOD_GAP +
    r'(' + _UNIT_ALT + r')(?![A-Za-z0-9_])',
    re.I | re.U,
)
NUMERIC_CONCAT_RE = re.compile(
    r'(?<=[A-Za-z_])(?<!sha)(?<!utf)(?<!ipv)(?<!md)(' + _NUM_TOK + r')\s*(' + _UNIT_ALT + r')(?![A-Za-z0-9_])',
    re.I | re.U,
)
RANGE_SPLIT_RE = re.compile(r'(?<!e)\s*(?:[-–—~]|/|to|至|到)\s*', re.I)
UNAPPROVED_CLAUSE_RE = re.compile(
    r'\b(?:not\s+approved|unapproved|exploratory|not\s+authorized|not\s+authorised|pending\s+user|pending_user|'
    r'never\s+approved|no\s+acceptance\s+budget|reject(?:ed|s|ing)?|declin(?:ed|es|ing)|refus(?:ed|es|ing)|'
    r'deni(?:ed|es)|disapprov(?:ed|es)|waiv(?:ed|er)|withdrawn|superseded|candidate|propos(?:ed|al)|tentative|'
    r'tbd|unconfirmed|undecided|not\s+decided|has\s+not\s+decided|to\s+be\s+(?:confirmed|decided|approved)|'
    r'does\s+not\s+(?:approve|authorize|authorise|satisfy|grant)|did\s+not\s+(?:approve|authorize|authorise)|'
    r'not\s+(?:yet\s+)?(?:satisfied|met|granted|confirmed|decided)|disallow(?:ed|s)?|forbid(?:den|s)?|'
    r'said\s+no\s+to|ruled\s+out|cancel(?:led|ed|s)?)\b|'
    r'未批准|未经批准|未獲批准|未授权|未授權|待\s*USER|待定|待确认|待確認|不批准|不予批准|'
    r'不接受|不同意|取消|作废|作廢|'
    r'否决|否決|驳回|駁回|拒绝|拒絕|撤回|候选|候選|提议|提議|建议|建議|尚未决定|尚未決定|未决|未決',
    re.I,
)
POSTFIX_PENDING_RE = re.compile(
    r'^\s*(?:\[\s*PENDING_USER\s*\]|\(\s*PENDING_USER\s*\)|[:=/-]?\s*PENDING_USER\b)'
)
REQUIREMENT_MSG_TYPES = ('CHANGE_REQUEST', 'SCOPE_RULING', 'TASK_PACKAGE', 'FIX_PACKAGE',
                         'ACCEPTANCE_AMENDMENT', 'NODE_RULING', 'CORRECTION')
FENCED_BLOCK_RE = re.compile(r'^[ \t]*(`{3,}|~{3,})[^\n]*\n.*?^[ \t]*\1[ \t]*$', re.M | re.S)


def _norm_unicode_digits(text):
    """NFKC-normalize fullwidth chars and convert any Unicode decimal digit (e.g. Arabic-Indic ١٥) to ASCII 0-9."""
    s = unicodedata.normalize('NFKC', (text or '').replace('\r\n', '\n').replace('\r', '\n'))
    out = []
    for ch in s:
        if not ch.isascii() and ch.isdigit():
            try:
                out.append(str(unicodedata.digit(ch)))
                continue
            except ValueError:
                pass
        out.append(ch)
    return ''.join(out)


def _canon_num(num_str):
    s = num_str.strip().lower()
    if 'e' in s:
        base, _, exp_s = s.partition('e')
        try:
            exp = int(exp_s)
        except ValueError:
            return s
        if abs(exp) <= 18:
            from decimal import Decimal
            d = (Decimal(base) * (Decimal(10) ** exp)).normalize()
            txt = format(d, 'f')
            return _canon_num(txt)
        return s
    if '.' in s:
        ip, _, fp = s.partition('.')
        ip_c = str(int(ip)) if ip.isascii() and ip.isdigit() and len(ip) <= 18 else (ip.lstrip('0') or '0')
        fp_c = fp.rstrip('0')
        return '%s.%s' % (ip_c, fp_c) if fp_c else ip_c
    return str(int(s)) if s.isascii() and s.isdigit() and len(s) <= 18 else (s.lstrip('0') or '0')


def _scan_clause_thresholds(cl):
    """Scan one normalized clause for digit+unit thresholds; postfix PENDING_USER only (1 marker -> 1 match)."""
    hits = []
    spans = []
    for m in NUMERIC_THRESHOLD_RE.finditer(cl):
        spans.append((m.start(), m.end(), m.group(1), m.group(2), m.group(0).strip()))
    for m in NUMERIC_CONCAT_RE.finditer(cl):
        if not any(not (m.end() <= s or m.start() >= e) for s, e, *_ in spans):
            spans.append((m.start(), m.end(), m.group(1), m.group(2), m.group(0).strip()))
    spans.sort(key=lambda x: x[0])
    for s, e, raw_nums, raw_unit, raw_full in spans:
        # Single ASCII letter units ('s', 'm', 'h') preceded by section/item/rule/clause words ('section 8.5 H', 'section 3.1 S') are headings, not units
        if len(raw_unit) == 1 and raw_unit.isascii() and re.search(r'\b(?:section|sec|item|clause|part|table|figure|step)\s*$', cl[:s], re.I):
            continue
        unit_c = _UNIT_CANON[raw_unit.lower()]
        after = cl[e:]
        marked = bool(POSTFIX_PENDING_RE.match(after))
        parts = [p for p in RANGE_SPLIT_RE.split(raw_nums) if p]
        for part in parts:
            num_c = _canon_num(part)
            hits.append(((num_c, unit_c), raw_full if len(parts) == 1 else ('%s %s' % (part, raw_unit)), marked))
    return hits


def extract_numeric_thresholds(text, skip_unapproved_clauses=False):
    """Return list of (canon_key, raw_match, token_marked_pending_user).
    Normalizes Unicode digits/fullwidth forms first. When skip_unapproved_clauses=True (for approved
    requirement source bodies), blockquotes and clauses/paragraphs with negation/rejection/candidate
    markers are excluded."""
    norm_text = _norm_unicode_digits(text)
    found = []
    in_unapproved_section = False
    for para in re.split(r'\n\s*\n', norm_text):
        p_strip = para.strip()
        if not p_strip:
            continue
        if re.match(r'^#{1,6}\s+', p_strip):
            in_unapproved_section = bool(UNAPPROVED_CLAUSE_RE.search(p_strip))
        if skip_unapproved_clauses and re.match(r'^not\s+approved\b|^未批准', p_strip, re.I):
            in_unapproved_section = True
        elif skip_unapproved_clauses and p_strip.startswith('#') and not UNAPPROVED_CLAUSE_RE.search(p_strip):
            in_unapproved_section = False
        for ln in para.splitlines():
            if skip_unapproved_clauses and ln.lstrip().startswith('>'):
                continue
            if skip_unapproved_clauses and (in_unapproved_section or UNAPPROVED_CLAUSE_RE.search(ln)):
                continue
            clauses = re.split(r'[;；。]|(?<!\d)\.\s+', ln)
            for cl in clauses:
                if skip_unapproved_clauses and UNAPPROVED_CLAUSE_RE.search(cl):
                    continue
                found.extend(_scan_clause_thresholds(cl))
    return found


def _message_body_without_frontmatter(text, strip_fences=False):
    norm = (text or '').replace('\r\n', '\n').replace('\r', '\n')
    body = re.sub(r'^---\n.*?\n---\n?', '', norm, count=1, flags=re.S)
    return FENCED_BLOCK_RE.sub('', body) if strip_fences else body


def check_plan(root, plan_path):
    """Validate a Planner proposal JSON file (read-only). Raises Fail on unreadable/non-UTF-8/invalid/deep JSON;
    returns {'node': ..., 'approved_thresholds': [...], 'pending_thresholds': [...], 'problems': [...]}."""
    try:
        raw = read_text(plan_path)
    except (OSError, UnicodeDecodeError) as exc:
        raise Fail('cannot read plan %s (%s)' % (plan_path, type(exc).__name__))
    if raw.startswith('\ufeff'):
        raise Fail('plan %s starts with a UTF-8 BOM; write plain UTF-8 JSON' % plan_path)
    try:
        plan = json.loads(raw)
    except (ValueError, RecursionError) as exc:
        raise Fail('plan %s is not valid JSON (%s)' % (plan_path, type(exc).__name__ if isinstance(exc, RecursionError) else exc))
    problems = []
    if not isinstance(plan, dict):
        return {'node': None, 'approved_thresholds': [], 'pending_thresholds': [],
                'problems': ['plan root must be a JSON object']}
    extra_top = sorted(set(plan) - set(PLAN_TOP_KEYS))
    if extra_top:
        problems.append('plan has unknown top-level key(s): %s' % ', '.join(repr(k) for k in extra_top))
    node = plan.get('node')
    if not isinstance(node, str) or not re.fullmatch(r'[A-Za-z0-9._-]+\Z', node):
        problems.append('plan.node must be a non-empty node identifier matching [A-Za-z0-9._-]+')
        node = None
    inputs = plan.get('inputs')
    if not isinstance(inputs, dict):
        problems.append('plan.inputs must be a JSON object carrying %s' % ', '.join(PLAN_INPUT_KEYS))
        inputs = {}
    else:
        for k in PLAN_INPUT_KEYS:
            if k not in inputs:
                problems.append('plan.inputs missing required key %r' % k)
        extra_in = sorted(set(inputs) - set(PLAN_INPUT_KEYS))
        if extra_in:
            problems.append('plan.inputs has unknown key(s): %s' % ', '.join(repr(k) for k in extra_in))
    scope = inputs.get('scope')
    if 'scope' in inputs and (not isinstance(scope, str) or not scope.strip()):
        problems.append('plan.inputs.scope must be a non-empty string')
    forbidden = inputs.get('forbidden_paths')
    if 'forbidden_paths' in inputs:
        if not isinstance(forbidden, list) or not forbidden or not all(isinstance(x, str) and x.strip() for x in forbidden):
            problems.append('plan.inputs.forbidden_paths must be a non-empty list of non-empty path strings')
    pending_qs = inputs.get('pending_user_questions')
    if 'pending_user_questions' in inputs:
        if not isinstance(pending_qs, list) or not all(isinstance(x, str) and x.strip() for x in pending_qs):
            problems.append('plan.inputs.pending_user_questions must be a list of non-empty strings')

    rows, _ = ledger_rows(root)
    f_probs = []
    files = message_files(root, f_probs)
    problems.extend(f_probs)
    all_rows_list = [(r[0], r[1], r[4], '| %04d | %s | %s | %s | %s | %s | %s | %s |' % r)
                     for r in sorted(rows.values())]
    pins = archive_pins(all_rows_list, files, problems)
    effects_by_node, e_probs = effective_node_effects(rows, files, node)
    problems.extend(e_probs)
    if node and not any(r[4] == node for r in rows.values()):
        problems.append('no ledger rows exist for plan.node %r' % node)
    invalidated_ids = {int(tgt) for (_src, _did, kind, tgt) in effects_by_node
                       if kind in ('withdraws_authority', 'supersedes_dispatch')}
    non_invalidated_effects = {e for e in effects_by_node if e[0] not in invalidated_ids}
    cur_not_approved = set(active_not_approved_map(non_invalidated_effects))

    approved_reqs = inputs.get('approved_requirements')
    approved_ids = set()
    seen_req_ids = set()
    approved_thresholds = set()
    if 'approved_requirements' in inputs:
        if not isinstance(approved_reqs, list) or not approved_reqs:
            problems.append('plan.inputs.approved_requirements must be a non-empty list')
        else:
            for idx, entry in enumerate(approved_reqs):
                if not isinstance(entry, dict):
                    problems.append('approved_requirements[%d] must be an object with msg_id and summary' % idx)
                    continue
                extra_rq = sorted(set(entry) - set(PLAN_REQ_ENTRY_KEYS))
                if extra_rq:
                    problems.append('approved_requirements[%d] has unknown key(s): %s' % (
                        idx, ', '.join(repr(k) for k in extra_rq)))
                mid = entry.get('msg_id')
                summ = entry.get('summary')
                if isinstance(mid, bool) or not isinstance(mid, int) or mid < 1:
                    problems.append('approved_requirements[%d].msg_id must be a positive integer' % idx)
                    continue
                if mid in seen_req_ids:
                    problems.append('approved_requirements[%d] duplicates msg_id %d' % (idx, mid))
                    continue
                seen_req_ids.add(mid)
                if not isinstance(summ, str) or not summ.strip():
                    problems.append('approved_requirements[%d].summary must be a non-empty string' % idx)
                if mid not in rows:
                    problems.append('approved_requirements[%d] cites non-existent ledger msg_id %d' % (idx, mid))
                    continue
                row = rows[mid]
                if node and row[4] not in (node, 'PROTOCOL'):
                    problems.append('approved_requirements[%d] msg_id %04d belongs to node %s, not %s' % (
                        idx, mid, row[4], node))
                    continue
                if row[1] not in REQUIREMENT_MSG_TYPES:
                    problems.append('approved_requirements[%d] msg_id %04d is %s (not an authoritative requirement/ruling record)' % (
                        idx, mid, row[1]))
                    continue
                if row[6] == 'SUPERSEDED' or mid in invalidated_ids:
                    problems.append('approved_requirements[%d] msg_id %04d is withdrawn or superseded and cannot be cited as approved' % (
                        idx, mid))
                    continue
                ents = files.get(mid, [])
                if not ents and mid in pins and len(pins[mid]) == 1:
                    (pin_rel_sha, _decl) = next(iter(pins[mid].items()))
                    msg_path = os.path.join(root, pin_rel_sha[0])
                elif len(ents) == 1:
                    msg_path = ents[0][0]
                else:
                    problems.append('approved_requirements[%d] msg_id %04d has %d message files (expected 1)' % (
                        idx, mid, len(ents)))
                    continue
                approved_ids.add(mid)
                try:
                    raw_msg = read_text(msg_path)
                except (OSError, UnicodeDecodeError) as exc:
                    problems.append('approved_requirements[%d] msg_id %04d cannot be read (%s)' % (
                        idx, mid, type(exc).__name__))
                    continue
                fm = parse_frontmatter(raw_msg)
                if row[1] == 'NODE_RULING' and fm.get('verdict') == 'FAIL':
                    continue
                body = _message_body_without_frontmatter(raw_msg, strip_fences=True)
                body_keys = {key for key, _raw, _marked in extract_numeric_thresholds(body, skip_unapproved_clauses=True)}
                eff_at_mid = set(active_not_approved_map(non_invalidated_effects, limit=mid))
                forbid_time_for_mid = bool((cur_not_approved | eff_at_mid) & {'acceptance_budget', 'acceptance_amendment'})
                if 'approved_thresholds' in entry:
                    decl = entry['approved_thresholds']
                    if not isinstance(decl, list) or not all(isinstance(x, str) and x.strip() for x in decl):
                        problems.append('approved_requirements[%d].approved_thresholds must be a list of strings' % idx)
                        continue
                    for d_str in decl:
                        d_hits = extract_numeric_thresholds(d_str, skip_unapproved_clauses=False)
                        if not d_hits:
                            problems.append('approved_requirements[%d].approved_thresholds entry %r has no recognized digit+unit threshold' % (
                                idx, d_str))
                        for key, _r, _m in d_hits:
                            if key not in body_keys:
                                problems.append('approved_requirements[%d].approved_thresholds entry %r (%s %s) does not appear in affirmative text of %04d' % (
                                    idx, d_str, key[0], key[1], mid))
                            elif forbid_time_for_mid and key[1] in _TIME_UNITS:
                                problems.append('approved_requirements[%d].approved_thresholds entry %r (%s %s) conflicts with node not_approved acceptance_budget' % (
                                    idx, d_str, key[0], key[1]))
                            else:
                                approved_thresholds.add((mid, key))
                else:
                    for key in body_keys:
                        if forbid_time_for_mid and key[1] in _TIME_UNITS:
                            continue
                        approved_thresholds.add((mid, key))

    all_approved_keys = {key for _mid, key in approved_thresholds}
    pending_thresholds = []
    if isinstance(scope, str) and scope.strip():
        for key, raw_tok, marked in extract_numeric_thresholds(scope, skip_unapproved_clauses=False):
            if key in all_approved_keys:
                continue
            if marked:
                pending_thresholds.append({'item': 'inputs', 'field': 'scope', 'threshold': raw_tok})
            else:
                problems.append(
                    'inputs.scope uses unapproved numeric threshold %r (%s %s) without postfix PENDING_USER mark' % (
                        raw_tok, key[0], key[1]))
    if isinstance(approved_reqs, list):
        for idx, entry in enumerate(approved_reqs):
            if not isinstance(entry, dict) or not isinstance(entry.get('summary'), str):
                continue
            mid = entry.get('msg_id')
            entry_keys = {key for m_id, key in approved_thresholds if m_id == mid}
            for key, raw_tok, marked in extract_numeric_thresholds(entry['summary'], skip_unapproved_clauses=False):
                if key in entry_keys:
                    continue
                if marked:
                    pending_thresholds.append({'item': 'inputs', 'field': 'approved_requirements[%d].summary' % idx, 'threshold': raw_tok})
                else:
                    problems.append(
                        'approved_requirements[%d].summary uses unapproved numeric threshold %r (%s %s) without postfix PENDING_USER mark' % (
                            idx, raw_tok, key[0], key[1]))

    items = plan.get('work_items')
    seen_ids = set()
    if not isinstance(items, list) or not items:
        problems.append('plan.work_items must be a non-empty list of work items')
    else:
        for idx, item in enumerate(items):
            if not isinstance(item, dict):
                problems.append('work_items[%d] must be a JSON object' % idx)
                continue
            for k in PLAN_ITEM_KEYS:
                if k not in item:
                    problems.append('work_items[%d] missing required field %r' % (idx, k))
            extra_it = sorted(set(item) - set(PLAN_ITEM_ALLOWED_KEYS))
            if extra_it:
                problems.append('work_items[%d] has unknown key(s): %s' % (idx, ', '.join(repr(k) for k in extra_it)))
            wid = item.get('id')
            if 'id' in item:
                if not isinstance(wid, str) or not re.fullmatch(r'[A-Za-z0-9._-]+\Z', wid):
                    problems.append('work_items[%d].id must match [A-Za-z0-9._-]+' % idx)
                    wid = '#%d' % idx
                elif wid in seen_ids:
                    problems.append('duplicate work_item id %r' % wid)
                else:
                    seen_ids.add(wid)
            else:
                wid = '#%d' % idx
            rids = item.get('requirement_ids')
            item_approved_keys = set()
            if 'requirement_ids' in item:
                if (not isinstance(rids, list) or not rids or
                        any(isinstance(x, bool) or not isinstance(x, int) for x in rids)):
                    problems.append('work_item %s requirement_ids must be a non-empty list of integer msg_ids' % wid)
                elif len(set(rids)) != len(rids):
                    problems.append('work_item %s requirement_ids contains duplicate msg_ids: %r' % (wid, rids))
                else:
                    for rid in rids:
                        if rid not in approved_ids:
                            problems.append('work_item %s cites requirement_id %s not in valid inputs.approved_requirements' % (
                                wid, rid))
                        else:
                            for mid, key in approved_thresholds:
                                if mid == rid:
                                    item_approved_keys.add(key)
            for tf in ('preconditions', 'observable_result', 'failure_example', 'evidence'):
                if tf in item and (not isinstance(item[tf], str) or not item[tf].strip()):
                    problems.append('work_item %s field %r must be a non-empty string' % (wid, tf))
            if 'notes' in item and not isinstance(item['notes'], str):
                problems.append('work_item %s optional field \'notes\' must be a string' % wid)
            for tf in PLAN_TEXT_FIELDS:
                val = item.get(tf)
                if not isinstance(val, str):
                    continue
                for key, raw_tok, marked in extract_numeric_thresholds(val, skip_unapproved_clauses=False):
                    if key in item_approved_keys:
                        continue
                    if marked:
                        pending_thresholds.append({'item': wid, 'field': tf, 'threshold': raw_tok})
                    else:
                        problems.append(
                            'work_item %s.%s uses unapproved numeric threshold %r (%s %s) without postfix PENDING_USER mark' % (
                                wid, tf, raw_tok, key[0], key[1]))
    if pending_thresholds and isinstance(pending_qs, list):
        q_keys = set()
        for q in pending_qs:
            if isinstance(q, str) and 'PENDING_USER' in q:
                for qk, _qr, _qm in extract_numeric_thresholds(q, skip_unapproved_clauses=False):
                    q_keys.add(qk)
        if not any(isinstance(q, str) and 'PENDING_USER' in q for q in pending_qs):
            problems.append('plan contains PENDING_USER thresholds %r but inputs.pending_user_questions lists no PENDING_USER question' % (
                [x['threshold'] for x in pending_thresholds],))
        else:
            for pt in pending_thresholds:
                pt_hits = extract_numeric_thresholds(pt['threshold'], skip_unapproved_clauses=False)
                for ptk, _ptr, _ptm in pt_hits:
                    if ptk not in q_keys:
                        problems.append(
                            'PENDING_USER threshold %r (%s %s) in %s.%s is not named in any PENDING_USER entry of inputs.pending_user_questions' % (
                                pt['threshold'], ptk[0], ptk[1], pt['item'], pt['field']))
    return {
        'node': node,
        'approved_thresholds': sorted('%s %s (from %04d)' % (k[0], k[1], mid) for mid, k in approved_thresholds),
        'pending_thresholds': pending_thresholds,
        'problems': problems,
    }


def cmd_check_plan(root, plan_path, as_json=False):
    res = check_plan(root, plan_path)
    if as_json:
        print(json.dumps(res, sort_keys=True, indent=2))
    else:
        emit('check-plan node=%s' % (res['node'] or 'unknown'))
        for pt in res['pending_thresholds']:
            emit('PENDING_USER  %s.%s: %s' % (pt['item'], pt['field'], pt['threshold']))
        for p in res['problems']:
            emit('FAIL  ' + p)
        emit('check-plan: %d problem(s)' % len(res['problems']))
    return 2 if res['problems'] else 0


# -------------------------------- affected --------------------------------
CROSS_LANG_RUST_CRATES = frozenset({'yu-protocol', 'yu-ipc', 'yu-core', 'yu-process-owner'})
ROOT_RUST_FILES = frozenset({'Cargo.toml', 'Cargo.lock', 'rust-toolchain.toml', 'rust-toolchain'})
ROOT_TS_FILES = frozenset({
    'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml',
    'tsconfig.json', 'tsconfig.base.json', 'vitest.config.ts',
    'eslint.config.mjs', '.dependency-cruiser.cjs',
})


def _load_pnpm_workspace_graph(root):
    """Load `@motion/*` (and any workspace `packages/*` / `apps/*`) package.json manifests and build
    reverse normal/dev dependency edges plus `pnpm-lock.yaml` integrity metadata."""
    by_name = {}
    for parent_dir in ('packages', 'apps'):
        abs_parent = os.path.join(root, parent_dir)
        if not os.path.isdir(abs_parent):
            continue
        for entry in sorted(os.listdir(abs_parent)):
            pkg_dir = os.path.join(abs_parent, entry)
            pj_path = os.path.join(pkg_dir, 'package.json')
            if not os.path.isfile(pj_path):
                continue
            try:
                pj = json.loads(read_text(pj_path))
            except (OSError, UnicodeDecodeError, ValueError):
                continue
            name = pj.get('name')
            if not name:
                continue
            rel_dir = ('%s/%s' % (parent_dir, entry)).replace('\\', '/')
            by_name[name] = {
                'name': name,
                'rel_dir': rel_dir,
                'scripts': dict(pj.get('scripts') or {}),
                'dependencies': dict(pj.get('dependencies') or {}),
                'devDependencies': dict(pj.get('devDependencies') or {}),
                'peerDependencies': dict(pj.get('peerDependencies') or {}),
            }

    rev_normal = {n: set() for n in by_name}
    rev_all = {n: set() for n in by_name}
    for pkg_name, info in by_name.items():
        for dep_name in set(info['dependencies']) | set(info['peerDependencies']):
            if dep_name in by_name and dep_name != pkg_name:
                rev_normal[dep_name].add(pkg_name)
                rev_all[dep_name].add((pkg_name, 'normal'))
        for dep_name in set(info['devDependencies']):
            if dep_name in by_name and dep_name != pkg_name:
                rev_all[dep_name].add((pkg_name, 'dev'))

    lock_path = os.path.join(root, 'pnpm-lock.yaml')
    lock_norm_sha = None
    if os.path.isfile(lock_path):
        with open(lock_path, 'rb') as fh:
            lock_norm_sha = hashlib.sha256(fh.read().replace(b'\r\n', b'\n')).hexdigest()
    git_lock_sha = None
    try:
        blob = subprocess.run(['git', 'show', 'HEAD:pnpm-lock.yaml'], cwd=root, capture_output=True)
        if blob.returncode == 0 and blob.stdout is not None:
            git_lock_sha = hashlib.sha256(blob.stdout.replace(b'\r\n', b'\n')).hexdigest()
    except OSError:
        git_lock_sha = None

    return {
        'packages': by_name,
        'rev_normal': rev_normal,
        'rev_all': rev_all,
        'pnpm_lock_sha256': lock_norm_sha,
        'pnpm_lock_matches_head': (git_lock_sha is None) or (lock_norm_sha == git_lock_sha),
    }


def _sha256_bytes_file(path):
    if not os.path.isfile(path):
        return None
    h = hashlib.sha256()
    with open(path, 'rb') as fh:
        while True:
            chunk = fh.read(65536)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def _norm_manifest_dir(path_str):
    return os.path.normcase(os.path.realpath(os.path.abspath(path_str)))


def _load_cargo_workspace_graph(root, metadata_runner=None):
    """Load the 15-crate workspace graph via `cargo metadata --no-deps --format-version 1 --locked --offline`
    while proving `Cargo.lock` is byte-identical before and after (never mutates lockfile)."""
    lock_path = os.path.join(root, 'Cargo.lock')
    lock_before = _sha256_bytes_file(lock_path)
    git_lock_sha = None
    try:
        blob = subprocess.run(
            ['git', 'show', 'HEAD:Cargo.lock'],
            cwd=root,
            capture_output=True,
        )
        if blob.returncode == 0 and blob.stdout is not None:
            git_lock_sha = hashlib.sha256(blob.stdout.replace(b'\r\n', b'\n')).hexdigest()
    except OSError:
        git_lock_sha = None

    if metadata_runner is None:
        r = subprocess.run(
            ['cargo', 'metadata', '--no-deps', '--format-version', '1', '--locked', '--offline'],
            cwd=root,
            capture_output=True,
            text=True,
            encoding='utf-8',
            errors='replace',
        )
        if r.returncode != 0:
            raise Fail('cargo metadata --locked --offline failed: %s' % ((r.stderr or r.stdout).strip()[:240]))
        raw_json = r.stdout
    else:
        raw_json = metadata_runner(root)

    lock_after = _sha256_bytes_file(lock_path)
    if lock_before != lock_after:
        raise Fail('Cargo.lock changed during cargo metadata (%s -> %s); refusing mutation' % (lock_before, lock_after))
    lock_norm_sha = None
    if os.path.isfile(lock_path):
        with open(lock_path, 'rb') as fh:
            lock_norm_sha = hashlib.sha256(fh.read().replace(b'\r\n', b'\n')).hexdigest()

    try:
        meta = json.loads(raw_json)
    except ValueError as exc:
        raise Fail('cargo metadata returned invalid JSON: %s' % exc)

    members = set(meta.get('workspace_members') or ())
    pkgs = meta.get('packages') or []
    by_dir = {}
    by_name = {}
    for pkg in pkgs:
        pid = pkg.get('id')
        if members and pid not in members:
            continue
        name = pkg.get('name')
        mpath = pkg.get('manifest_path')
        if not name or not mpath:
            continue
        mdir = _norm_manifest_dir(os.path.dirname(mpath))
        rel_dir = os.path.relpath(os.path.dirname(os.path.abspath(mpath)), os.path.abspath(root)).replace('\\', '/')
        by_dir[mdir] = name
        by_name[name] = {
            'name': name,
            'rel_dir': rel_dir,
            'manifest_dir': mdir,
            'dependencies': pkg.get('dependencies') or [],
        }

    # Build reverse edges: `dep_name -> list of (dependent_name, kind, features)`
    # Deduplicate by `(dependent_name, dep_name, kind)` while merging features (handles yu-core's
    # dual normal + dev `features=["test-seams"]` edges to `yu-process-owner`).
    rev_normal = {n: set() for n in by_name}
    rev_all = {n: set() for n in by_name}
    dev_seam_consumers = set()
    seen_edges = {}
    for pkg_name, info in by_name.items():
        for dep in info['dependencies']:
            dep_path = dep.get('path')
            dep_name = None
            if dep_path:
                dep_name = by_dir.get(_norm_manifest_dir(dep_path))
            if not dep_name and dep.get('name') in by_name:
                dep_name = dep.get('name')
            if not dep_name or dep_name not in by_name:
                continue
            kind = dep.get('kind') or 'normal'  # Cargo encodes normal deps as `"kind": null`
            feats = tuple(sorted(dep.get('features') or ()))
            edge_key = (pkg_name, dep_name, kind)
            prev = seen_edges.get(edge_key, set())
            seen_edges[edge_key] = prev | set(feats)
            rev_all[dep_name].add((pkg_name, kind))
            if kind in ('normal', 'build'):
                rev_normal[dep_name].add(pkg_name)
            if kind == 'dev' and 'test-seams' in feats:
                dev_seam_consumers.add((pkg_name, dep_name))

    return {
        'crates': by_name,
        'rev_normal': rev_normal,
        'rev_all': rev_all,
        'dev_seam_consumers': sorted(dev_seam_consumers),
        'cargo_lock_sha256': lock_norm_sha,
        'head_cargo_lock_sha256': git_lock_sha,
        'cargo_lock_matches_head': (git_lock_sha is None) or (lock_norm_sha == git_lock_sha),
    }


def _norm_rel_path(raw_path):
    p = (raw_path or '').strip().replace('\\', '/')
    while p.startswith('./'):
        p = p[2:]
    return p


def _parse_name_status_paths(diff_text):
    out = []
    for ln in (diff_text or '').splitlines():
        if not ln.strip():
            continue
        parts = ln.split('\t')
        # Normal `M\tpath`, delete `D\tpath`, or rename/copy `R100\told\tnew` (include BOTH sides!)
        for p in parts[1:]:
            norm = _norm_rel_path(p)
            if norm:
                out.append(norm)
    return out


def _validate_rev_range(rev_range):
    s = (rev_range or '').strip()
    if not s:
        raise Fail('rev_range must not be empty')
    if s.startswith('-'):
        raise Fail('invalid rev_range %r: must not start with "-"' % rev_range)
    if any(ch.isspace() or ord(ch) < 32 for ch in s):
        raise Fail('invalid rev_range %r: whitespace/control characters are not allowed' % rev_range)
    # Verify each endpoint resolves to a commit (`^{commit}`) so git flags or non-revisions never execute
    parts = s.split('...') if '...' in s else (s.split('..') if '..' in s else [s])
    if len(parts) > 2 or not any(parts):
        raise Fail('invalid rev_range %r' % rev_range)
    return s, [pt for pt in parts if pt]


def collect_changed_paths(root, rev_range=None, include_untracked=True):
    paths = []
    if rev_range is not None:
        clean_rev, endpoints = _validate_rev_range(rev_range)
        for ep in endpoints:
            if ep.startswith('-'):
                raise Fail('invalid revision endpoint %r in rev_range %r' % (ep, rev_range))
            git(root, 'rev-parse', '--verify', '%s^{commit}' % ep)
        raw = git(root, '-c', 'core.quotepath=off', 'diff', '--name-status', '-M', clean_rev, '--')
        paths.extend(_parse_name_status_paths(raw))
    else:
        raw = git(root, '-c', 'core.quotepath=off', 'diff', '--name-status', '-M', 'HEAD', '--')
        paths.extend(_parse_name_status_paths(raw))
        if include_untracked:
            untracked_dirs = [d for d in ('crates', 'packages', 'apps', 'e2e') if os.path.exists(os.path.join(root, d))]
            if untracked_dirs:
                untracked = git(
                    root, '-c', 'core.quotepath=off', 'ls-files', '--others', '--exclude-standard',
                    '--', *untracked_dirs,
                )
                for ln in untracked.splitlines():
                    norm = _norm_rel_path(ln)
                    if norm:
                        paths.append(norm)
    dedup = []
    seen = set()
    for p in paths:
        if p not in seen:
            seen.add(p)
            dedup.append(p)
    return dedup


def _compute_pnpm_affected(root, changed_paths):
    graph = _load_pnpm_workspace_graph(root)
    pkgs = graph['packages']
    rel_map = sorted(
        ((info['rel_dir'].rstrip('/') + '/', name) for name, info in pkgs.items()),
        key=lambda kv: -len(kv[0]),
    )
    root_ts_lower = {f.lower(): f for f in ROOT_TS_FILES}

    direct_pkgs = set()
    all_ts_triggered = False
    e2e_triggered = False
    categories = []
    unmapped = []

    for raw_p in changed_paths:
        p = _norm_rel_path(raw_p)
        if not p:
            continue
        p_low = p.lower()
        matched_pkg = None
        for prefix, pname in rel_map:
            pref_low = prefix.lower()
            if p_low.startswith(pref_low) or p_low == pref_low.rstrip('/'):
                matched_pkg = pname
                break
        if matched_pkg:
            direct_pkgs.add(matched_pkg)
            continue
        if p_low in root_ts_lower:
            all_ts_triggered = True
            categories.append('ROOT_TS_CONFIG:%s' % p)
            continue
        if p_low.startswith('e2e/'):
            e2e_triggered = True
            categories.append('E2E_SUITE:%s' % p)
            continue
        if p_low.startswith('scripts/'):
            categories.append('WORKFLOW_SCRIPTS:%s' % p)
            continue
        if (p_low.startswith('specs/') or p_low.startswith('docs/') or
                p_low.startswith('.claude/') or p_low.startswith('.agents/') or
                p_low.startswith('.vscode/') or p_low.startswith('.githooks/')):
            categories.append('GOVERNANCE_OR_DOCS:%s' % p)
            continue
        unmapped.append(p)

    direct_sorted = sorted(pkgs) if all_ts_triggered else sorted(direct_pkgs)

    normal_closure = set(direct_sorted)
    q = list(direct_sorted)
    while q:
        cur = q.pop(0)
        for parent in sorted(graph['rev_normal'].get(cur, ())):
            if parent not in normal_closure:
                normal_closure.add(parent)
                q.append(parent)

    test_closure = set(normal_closure)
    for node_p in list(normal_closure):
        for parent, kind in sorted(graph['rev_all'].get(node_p, ())):
            if kind == 'dev':
                test_closure.add(parent)

    transitive_only = sorted(test_closure - set(direct_sorted))
    all_affected_pkgs = sorted(test_closure)

    inner_loop_cmds = []
    for p_name in direct_sorted:
        scripts = pkgs[p_name]['scripts']
        if 'test' in scripts:
            inner_loop_cmds.append('pnpm --filter %s test' % p_name)
        if 'build' in scripts:
            inner_loop_cmds.append('pnpm --filter %s build' % p_name)

    closure_cmds = []
    for p_name in all_affected_pkgs:
        scripts = pkgs[p_name]['scripts']
        if 'test' in scripts:
            closure_cmds.append('pnpm --filter %s test' % p_name)
        if 'test:integration' in scripts:
            closure_cmds.append('pnpm --filter %s test:integration' % p_name)
        if 'test:repair' in scripts:
            closure_cmds.append('pnpm --filter %s test:repair' % p_name)

    ts_cmds = []
    if all_affected_pkgs or all_ts_triggered or e2e_triggered:
        ts_cmds.extend(['pnpm typecheck', 'pnpm lint', 'pnpm check:boundaries'])
        if all_ts_triggered:
            ts_cmds.append('pnpm test')
        if e2e_triggered or '@motion/mcp-server' in all_affected_pkgs or '@motion/core' in all_affected_pkgs:
            ts_cmds.extend(['pnpm test:e2e:happy', 'pnpm test:e2e:repair', 'pnpm test:e2e:security'])

    notes = []
    if not graph['pnpm_lock_matches_head']:
        notes.append('WARNING: working-tree pnpm-lock.yaml differs from HEAD:pnpm-lock.yaml (lockfile edits require USER authorization)')
    if all_ts_triggered:
        notes.append('Root workspace manifest/lockfile/tsconfig/boundary config changed: full workspace verification required')
    if unmapped:
        notes.append('Unmapped path(s) present (%s): inspect manually and run full suite if runtime behavior is touched' % ', '.join(unmapped))
    if not changed_paths:
        notes.append('No changed paths detected in requested range')
    notes.append('Advisory selector only: never skip or replace explicit authoritative commands in TASK_PACKAGE / FIX_PACKAGE')

    return {
        'advisory_only': True,
        'mode': 'pnpm',
        'changed_paths': list(changed_paths),
        'all_rust_triggered': False,
        'all_ts_triggered': all_ts_triggered,
        'direct_packages': direct_sorted,
        'transitive_packages': transitive_only,
        'all_affected_packages': all_affected_pkgs,
        'direct_crates': [],
        'transitive_crates': [],
        'all_affected_crates': [],
        'ts_gateway_triggered': bool(ts_cmds),
        'ts_reasons': sorted(set(direct_sorted + (['e2e'] if e2e_triggered else []) + (['root-ts-config'] if all_ts_triggered else []))),
        'categories': sorted(set(categories)),
        'unmapped_paths': unmapped,
        'pnpm_lock_sha256': graph['pnpm_lock_sha256'],
        'pnpm_lock_matches_head': graph['pnpm_lock_matches_head'],
        'cargo_lock_sha256': None,
        'cargo_lock_matches_head': True,
        'inner_loop_commands': inner_loop_cmds,
        'closure_commands': closure_cmds,
        'production_graph_commands': [],
        'ts_commands': ts_cmds,
        'notes': notes,
    }


def compute_affected(root, changed_paths, metadata_runner=None):
    if metadata_runner is None and not os.path.isfile(os.path.join(root, 'Cargo.toml')):
        return _compute_pnpm_affected(root, changed_paths)
    graph = _load_cargo_workspace_graph(root, metadata_runner=metadata_runner)
    crates = graph['crates']
    rel_map = sorted(
        ((info['rel_dir'].rstrip('/') + '/', name) for name, info in crates.items()),
        key=lambda kv: -len(kv[0]),
    )
    root_rust_lower = {f.lower(): f for f in ROOT_RUST_FILES}
    root_ts_lower = {f.lower(): f for f in ROOT_TS_FILES}

    direct_crates = set()
    all_rust_triggered = False
    ts_triggered = False
    ts_reasons = []
    categories = []
    unmapped = []

    for raw_p in changed_paths:
        p = _norm_rel_path(raw_p)
        if not p:
            continue
        p_low = p.lower()
        matched_crate = None
        for prefix, cname in rel_map:
            pref_low = prefix.lower()
            if p_low.startswith(pref_low) or p_low == pref_low.rstrip('/'):
                matched_crate = cname
                break
        if matched_crate:
            direct_crates.add(matched_crate)
            continue
        if p_low in root_rust_lower or p_low.startswith('.cargo/'):
            all_rust_triggered = True
            categories.append('ROOT_RUST_CONFIG:%s' % p)
            continue
        if p_low in root_ts_lower or p_low.startswith('packages/') or p_low.startswith('apps/'):
            ts_triggered = True
            ts_reasons.append(p)
            categories.append('TS_WORKSPACE:%s' % p)
            continue
        if p_low.startswith('scripts/'):
            categories.append('WORKFLOW_SCRIPTS:%s' % p)
            continue
        if (p_low.startswith('specs/') or p_low.startswith('docs/') or
                p_low.startswith('.claude/') or p_low.startswith('.agents/') or p_low.startswith('.vscode/')):
            categories.append('GOVERNANCE_OR_DOCS:%s' % p)
            continue
        unmapped.append(p)

    if all_rust_triggered:
        direct_sorted = sorted(crates)
    else:
        direct_sorted = sorted(direct_crates)

    # Reverse-dependency BFS with explicit `visited` set (safe even when Cargo dev-dependencies form cycles).
    # Note: a dev-dependency edge `A --(dev)--> B` makes `A`'s tests depend on `B`, NOT `A`'s normal rlib,
    # so once we step across a `dev` edge to `A`, `A`'s own reverse dependents are NOT transitively dirtied
    # unless `A` is also reached via normal/build edges!
    normal_closure = set(direct_sorted)
    q = list(direct_sorted)
    while q:
        cur = q.pop(0)
        for parent in sorted(graph['rev_normal'].get(cur, ())):
            if parent not in normal_closure:
                normal_closure.add(parent)
                q.append(parent)

    test_closure = set(normal_closure)
    for node_c in list(normal_closure):
        for parent, kind in sorted(graph['rev_all'].get(node_c, ())):
            if kind == 'dev':
                test_closure.add(parent)

    transitive_only = sorted(test_closure - set(direct_sorted))
    all_affected_crates = sorted(test_closure)

    cross_lang_crates = sorted(set(all_affected_crates) & CROSS_LANG_RUST_CRATES)
    if cross_lang_crates:
        ts_triggered = True
        ts_reasons.append('rust-cross-language-boundary:%s' % ','.join(cross_lang_crates))

    inner_loop_cmds = []
    for c in direct_sorted:
        inner_loop_cmds.append('cargo check -p %s --tests' % c)
    for c in direct_sorted:
        inner_loop_cmds.append('cargo test -p %s' % c)

    gate_cmds = []
    for c in all_affected_crates:
        gate_cmds.append('cargo test -p %s' % c)
        gate_cmds.append('cargo clippy -p %s -- -D warnings' % c)

    # Production no-dev feature-graph guard whenever `yu-core` or a `test-seams` provider is in closure
    seam_notes = []
    prod_graph_cmds = []
    for consumer, provider in graph['dev_seam_consumers']:
        if consumer in all_affected_crates or provider in all_affected_crates:
            prod_graph_cmds.append('cargo build -p %s' % consumer)
            seam_notes.append(
                '%s declares both normal and dev (test-seams) edges to %s: `cargo test -p %s` unifies test-seams; '
                'run `cargo build -p %s` to verify the production no-seam graph' % (consumer, provider, consumer, consumer)
            )

    ts_cmds = []
    if ts_triggered:
        ts_cmds = [
            'pnpm typecheck',
            'pnpm lint',
            'pnpm test:unit',
            'pnpm test:integration',
        ]

    notes = list(seam_notes)
    if 'yu-core' in transitive_only and direct_sorted and 'yu-core' not in direct_sorted:
        notes.append(
            'yu-core depends on 13 workspace crates, so full reverse closure includes yu-core and triggers TS/Gateway '
            'checks; iterate on DIRECT crates first, then run TRANSITIVE + TS checks before delivery'
        )
    if all_rust_triggered:
        notes.append('Root Rust manifest/lockfile/toolchain path changed: full workspace verification + baseline hash check required')
    if direct_sorted:
        notes.append('inner_loop `cargo check --tests` is Worker-only; closure/production_graph/ts_commands are second-auditor guard compatible')
    if not graph['cargo_lock_matches_head']:
        notes.append('WARNING: working-tree Cargo.lock differs from HEAD:Cargo.lock (root lockfile edits require USER authorization)')
    if unmapped:
        notes.append('Unmapped path(s) present (%s): inspect manually and run full suite if runtime behavior is touched' % ', '.join(unmapped))
    if not changed_paths:
        notes.append('No changed paths detected in requested range')
    notes.append('Advisory selector only: never skip or replace explicit authoritative commands in TASK_PACKAGE / FIX_PACKAGE')

    return {
        'advisory_only': True,
        'changed_paths': list(changed_paths),
        'all_rust_triggered': all_rust_triggered,
        'direct_crates': direct_sorted,
        'transitive_crates': transitive_only,
        'all_affected_crates': all_affected_crates,
        'ts_gateway_triggered': ts_triggered,
        'ts_reasons': ts_reasons,
        'categories': sorted(set(categories)),
        'unmapped_paths': unmapped,
        'cargo_lock_sha256': graph['cargo_lock_sha256'],
        'cargo_lock_matches_head': graph['cargo_lock_matches_head'],
        'inner_loop_commands': inner_loop_cmds,
        'closure_commands': gate_cmds,
        'production_graph_commands': prod_graph_cmds,
        'ts_commands': ts_cmds,
        'notes': notes,
    }


def cmd_affected(root, rev_range=None, explicit_paths=None, include_untracked=True, as_json=False):
    paths = list(explicit_paths) if explicit_paths is not None else collect_changed_paths(
        root, rev_range=rev_range, include_untracked=include_untracked)
    res = compute_affected(root, paths)
    if as_json:
        print(json.dumps(res, sort_keys=True, indent=2))
        return 0
    emit('affected (advisory only — does not override TASK_PACKAGE / FIX_PACKAGE commands)')
    emit('changed_paths: %d' % len(res['changed_paths']))
    if res.get('mode') == 'pnpm':
        emit('pnpm_lock_matches_head: %s' % ('yes' if res.get('pnpm_lock_matches_head', True) else 'NO (WARNING)'))
        emit('direct_packages: %s' % (', '.join(res.get('direct_packages', ())) or 'none'))
        emit('transitive_packages: %s' % (', '.join(res.get('transitive_packages', ())) or 'none'))
    else:
        emit('cargo_lock_matches_head: %s' % ('yes' if res['cargo_lock_matches_head'] else 'NO (WARNING)'))
        emit('direct_crates: %s' % (', '.join(res['direct_crates']) or 'none'))
        emit('transitive_crates: %s' % (', '.join(res['transitive_crates']) or 'none'))
        emit('ts_gateway_triggered: %s' % ('yes (%s)' % '; '.join(res['ts_reasons']) if res['ts_gateway_triggered'] else 'no'))
    if res['categories']:
        emit('other_categories: %s' % ', '.join(res['categories']))
    if res['unmapped_paths']:
        emit('unmapped_paths: %s' % ', '.join(res['unmapped_paths']))
    for cmd in res['inner_loop_commands']:
        emit('inner_loop: ' + cmd)
    for cmd in res['closure_commands']:
        emit('closure: ' + cmd)
    for cmd in res['production_graph_commands']:
        emit('production_graph: ' + cmd)
    for cmd in res['ts_commands']:
        emit('ts_check: ' + cmd)
    for n in res['notes']:
        emit('note: ' + n)
    return 0


# --------------------------------- watch ----------------------------------
def watch_snapshot(root):
    """One mechanical observation: no model, no judgement. Used by `watch`."""
    status = git(root, 'status', '--porcelain', '-z')
    numstat = git(root, 'diff', '--numstat', 'HEAD')
    added = removed = 0
    for ln in numstat.splitlines():
        parts = ln.split('\t')
        if len(parts) >= 2 and parts[0].isdigit() and parts[1].isdigit():
            added += int(parts[0])
            removed += int(parts[1])
    try:
        tail, _ = ledger_tail(root)
    except Fail:
        tail = 0
    return {
        'at': real_now().isoformat(),
        'pids': pi_processes(),
        'head': git(root, 'rev-parse', '--short', 'HEAD').strip(),
        'ledger_tail': tail,
        'dirty_entries': len([e for e in status.split('\0') if e]),
        'added': added,
        'removed': removed,
        'signature': hashlib.sha256((status + numstat).encode('utf-8', 'replace')).hexdigest()[:16],
    }


def ledger_has_report(root, node, after_id):
    text = read_text(os.path.join(root, LEDGER))
    for ln in text.splitlines():
        m = ROW_RE.match(ln)
        if m and int(m.group(1)) > after_id and m.group(2) == 'NODE_REPORT' and m.group(5) == node:
            return True
    return False


def cmd_watch(root, node, interval=60, stall_minutes=20, snap=None, sleep=None, clock=None, log_path=None, max_ticks=None):
    """Append one JSON line per tick to a repo-internal log (never tracked) and return when the state changes:
    0 = a NODE_REPORT row for the node appeared, 1 = the executor process is gone without one,
    2 = the executor is alive but nothing in the working tree/HEAD changed for `stall_minutes`.
    It only observes; it never kills or edits anything."""
    snap = snap or (lambda: watch_snapshot(root))
    sleep = sleep or time.sleep
    clock = clock or time.time
    if log_path is None:
        log_path = os.path.join(root, git(root, 'rev-parse', '--git-dir').strip(), 'svgvideo-workflow', 'watch.jsonl')
    os.makedirs(os.path.dirname(log_path), exist_ok=True)
    first = snap()
    start_tail = first['ledger_tail']
    last_change_at = None
    last_sig = None
    ticks = 0
    current = first
    while True:
        with open(log_path, 'a', encoding='utf-8') as fh:
            fh.write(json.dumps(dict(current, node=node)) + '\n')
        if ledger_has_report(root, node, start_tail):
            print('WATCH report: a NODE_REPORT row for %s appeared (ledger tail %s, head %s)' % (
                node, current['ledger_tail'], current['head']))
            return 0
        if not current['pids']:
            print('WATCH exited: no executor process is alive and no NODE_REPORT for %s was recorded (head %s, %s dirty entries, +%s -%s)' % (
                node, current['head'], current['dirty_entries'], current['added'], current['removed']))
            return 1
        sig = (current['signature'], current['head'])
        if sig != last_sig:
            last_sig = sig
            last_change_at = clock()
        elif clock() - last_change_at >= stall_minutes * 60:
            print('WATCH stalled: executor %s alive but no change in the working tree or HEAD for %d minutes (head %s, %s dirty entries, +%s -%s)' % (
                ','.join(current['pids']), stall_minutes, current['head'], current['dirty_entries'], current['added'], current['removed']))
            return 2
        ticks += 1
        if max_ticks is not None and ticks >= max_ticks:
            print('WATCH tick limit reached')
            return 3
        sleep(interval)
        current = snap()


def pi_processes():
    if os.name != 'nt':
        r = subprocess.run(['pgrep', '-fa', 'pi-coding-agent'], capture_output=True, text=True)
        return [ln for ln in r.stdout.splitlines() if ln.strip()]
    ps = ("Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'pi-coding-agent' -and "
          "$_.Name -eq 'node.exe' } | ForEach-Object { \"$($_.ProcessId)\" }")
    r = subprocess.run(['powershell.exe', '-NoProfile', '-Command', ps], capture_output=True, text=True)
    return [x.strip() for x in r.stdout.split() if x.strip().isdigit()]


def main(argv=None):
    p = argparse.ArgumentParser(prog='commander.py', description=__doc__.split('\n')[0])
    p.add_argument('--repo', default='.')
    sub = p.add_subparsers(dest='cmd', required=True)
    m = sub.add_parser('msg')
    m.add_argument('--type', required=True)
    m.add_argument('--from', dest='frm', required=True)
    m.add_argument('--to', required=True)
    m.add_argument('--node', required=True)
    m.add_argument('--in-reply-to', default='-')
    m.add_argument('--status', default='OPEN')
    m.add_argument('--requires-response', action='store_true')
    m.add_argument('--summary', required=True, help='one-line ledger summary (or @file to read it)')
    m.add_argument('--body', help='file holding the message body WITHOUT frontmatter')
    m.add_argument('--expect-id', type=int)
    m.add_argument('--extra', action='append', help='extra frontmatter key=value, e.g. verdict=PASS')
    m.add_argument('--dry-run', action='store_true')
    q = sub.add_parser('preflight')
    q.add_argument('ruling')
    q.add_argument('--rev', help='evaluate the ruling and the repository as of this commit (no checkout)')
    v = sub.add_parser('verify-delivery')
    v.add_argument('--node')
    v.add_argument('--delivery', help='expected HEAD^ (prefix ok)')
    v.add_argument('--exit', dest='exit_rev',
                   help='protocol exit commit (defaults to HEAD, or the unique HEAD-ancestry child of --delivery)')
    v.add_argument('--baseline')
    v.add_argument('--forbidden', nargs='*')
    v.add_argument('--allow-dirty', nargs='*')
    v.add_argument('--ignore-pi-pids', nargs='*',
                   help='documented other-session pi-coding-agent PIDs to disclose and exclude (CHANGE_REQUEST 2361)')
    lt = sub.add_parser('lint')
    lt.add_argument('--since-id', type=int, default=LINT_SINCE_ID)
    lt.add_argument('--staged', action='store_true')
    at = sub.add_parser('attempt')
    asub = at.add_subparsers(dest='attempt_cmd', required=True)
    for name in ('start', 'end', 'reconcile', 'status'):
        sp = asub.add_parser(name)
        sp.add_argument('--node', required=True)
        sp.add_argument('--item', required=True)
        if name in ('end', 'reconcile'):
            sp.add_argument('--n', type=int, required=True)
            sp.add_argument('--reason', required=True)
            sp.add_argument('--delivery')
        if name == 'start':
            sp.add_argument('--tool', required=True)
            sp.add_argument('--session', required=True)
            sp.add_argument('--baseline')
            sp.add_argument('--authorised-by', type=int)
            sp.add_argument('--acknowledged-tail', type=int,
                            help='S6: ledger id observed when re-running state after a mid-node ruling/CORRECTION')
        if name == 'end':
            sp.add_argument('--outcome', required=True)
            sp.add_argument('--evidence', action='append')
            sp.add_argument('--unfinished', action='append')
        if name == 'reconcile':
            sp.add_argument('--as', dest='as_outcome', required=True)
            sp.add_argument('--session-state', required=True)
            sp.add_argument('--worktree', required=True)
        if name == 'status':
            sp.add_argument('--json', action='store_true')
    stt = sub.add_parser('state')
    stt.add_argument('node')
    stt.add_argument('--as-of', type=int, help='replay the records up to this ledger id')
    stt.add_argument('--json', action='store_true')
    cp = sub.add_parser('check-plan')
    cp.add_argument('plan')
    cp.add_argument('--json', action='store_true')
    af = sub.add_parser('affected')
    af.add_argument('rev_range', nargs='?', default=None, help='optional git rev or A..B range (default: working tree vs HEAD)')
    af.add_argument('--paths', nargs='*', default=None, help='explicit repo-relative paths instead of git diff')
    af.add_argument('--no-untracked', action='store_true', help='ignore untracked files under crates/packages/apps')
    af.add_argument('--json', action='store_true')
    w = sub.add_parser('watch')
    w.add_argument('--node', required=True)
    w.add_argument('--interval', type=int, default=60)
    w.add_argument('--stall-minutes', type=int, default=20)
    sub.add_parser('pi-alive')
    a = p.parse_args(argv)
    root = os.path.abspath(a.repo)
    try:
        if a.cmd == 'msg':
            if a.summary.startswith('@'):
                a.summary = read_text(a.summary[1:]).strip()
            cmd_msg(root, a)
            return 0
        if a.cmd == 'preflight':
            return cmd_preflight(root, a.ruling, a.rev)
        if a.cmd == 'watch':
            return cmd_watch(root, a.node, a.interval, a.stall_minutes)
        if a.cmd == 'lint':
            return cmd_lint(root, a.since_id, a.staged)
        if a.cmd == 'state':
            return cmd_state(root, a.node, a.as_of, a.json)
        if a.cmd == 'check-plan':
            return cmd_check_plan(root, a.plan, a.json)
        if a.cmd == 'affected':
            return cmd_affected(root, rev_range=a.rev_range, explicit_paths=a.paths,
                                include_untracked=not a.no_untracked, as_json=a.json)
        if a.cmd == 'attempt':
            return cmd_attempt(root, a)
        if a.cmd == 'verify-delivery':
            return cmd_verify_delivery(root, a)
        if a.cmd == 'pi-alive':
            alive = pi_processes()
            print('alive: %s' % (alive or 'none'))
            return 0
    except Fail as exc:
        print('FAIL  ' + str(exc), file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
