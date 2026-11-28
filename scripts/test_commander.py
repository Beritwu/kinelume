import argparse
import datetime
import hashlib
import json
import os
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
import commander  # noqa: E402

LEDGER_HEAD = '| 0001 | TASK_PACKAGE | COMMANDER | OPENCODE | N1 | - | OPEN | first |\n| 0002 | NODE_REPORT | OPENCODE | AUDITOR | N1 | 0001 | OPEN | report |\n'


def wr(path, text):
    with open(path, 'w', encoding='utf-8') as fh:
        fh.write(text)


def make_repo(crlf=False):
    d = tempfile.mkdtemp(prefix='cmdr-test-')
    os.makedirs(os.path.join(d, 'specs', 'comms'))
    led = LEDGER_HEAD.replace('\n', '\r\n') if crlf else LEDGER_HEAD
    with open(os.path.join(d, 'specs/comms/LEDGER.md'), 'wb') as f:
        f.write(led.encode())
    with open(os.path.join(d, 'specs/PROJECT_INDEX.md'), 'wb') as f:
        f.write(b'> 0001-0002 (rows 1-2) range\n')
    return d


def ns(**kw):
    base = dict(type='CORRECTION', frm='COMMANDER', to='USER', node='N1', in_reply_to='0002', status='OPEN',
                requires_response=False, summary='one line', body=None, expect_id=None, extra=None, dry_run=False)
    base.update(kw)
    return argparse.Namespace(**base)


FIXED = datetime.datetime(2026, 10, 10, 21, 30, 12, tzinfo=datetime.timezone(datetime.timedelta(hours=8)))


class MsgTests(unittest.TestCase):
    def test_ledger_row_first_then_file_with_clock_time(self):
        d = make_repo()
        mid, rel = commander.cmd_msg(d, ns(), now=FIXED)
        self.assertEqual(mid, 3)
        led = open(os.path.join(d, 'specs/comms/LEDGER.md'), encoding='utf-8').read()
        self.assertTrue(led.rstrip('\n').split('\n')[-1].startswith('| 0003 | CORRECTION | COMMANDER | USER | N1 | 0002 | OPEN |'))
        body = open(os.path.join(d, rel), encoding='utf-8').read()
        self.assertIn('created_at: "2026-10-10T21:30:12+08:00"', body)
        self.assertIn('msg_id: "0003"', body)
        self.assertTrue(os.path.basename(rel) == '0003-COMMANDER-to-USER-CORRECTION-N1.md')
        idx = open(os.path.join(d, 'specs/PROJECT_INDEX.md'), encoding='utf-8').read()
        self.assertIn('> 0001-0003 (rows', idx)

    def test_an_opencode_message_leaves_the_project_index_unchanged(self):
        d = make_repo()
        path = os.path.join(d, 'specs/PROJECT_INDEX.md')
        before = open(path, 'rb').read()
        mid, _ = commander.cmd_msg(d, ns(type='NODE_REPORT', frm='Worker', to='AUDITOR'), now=FIXED)
        self.assertEqual(mid, 3)
        self.assertEqual(open(path, 'rb').read(), before)
        with self.assertRaises(commander.Fail):
            commander.cmd_msg(d, ns(type='NODE_REPORT', frm='OPENCODE', to='AUDITOR'), now=FIXED)
        commander.cmd_msg(d, ns(), now=FIXED)
        self.assertIn('> 0001-0004 (rows', open(path, encoding='utf-8').read())

    def test_no_flag_can_supply_a_time(self):
        with self.assertRaises(SystemExit):
            commander.main(['msg', '--type', 'CORRECTION', '--from', 'COMMANDER', '--to', 'USER', '--node', 'N1',
                            '--summary', 'x', '--created-at', '2026-01-01T00:00:00+08:00'])

    def test_real_clock_is_used_when_no_override(self):
        before = datetime.datetime.now().astimezone().replace(microsecond=0)
        d = make_repo()
        _, rel = commander.cmd_msg(d, ns())
        after = datetime.datetime.now().astimezone().replace(microsecond=0)
        txt = open(os.path.join(d, rel), encoding='utf-8').read()
        stamp = [ln for ln in txt.splitlines() if ln.startswith('created_at')][0].split('"')[1]
        t = datetime.datetime.fromisoformat(stamp)
        self.assertTrue(before <= t <= after, (before, t, after))

    def test_rejects_bad_summaries_and_existing_file_and_wrong_expected_id(self):
        d = make_repo()
        for bad in ('two\nlines', 'tab\there', 'pipe | here', '  ', 'cr\rx'):
            with self.assertRaises(commander.Fail):
                commander.cmd_msg(d, ns(summary=bad), now=FIXED)
        with self.assertRaises(commander.Fail):
            commander.cmd_msg(d, ns(expect_id=9), now=FIXED)
        commander.cmd_msg(d, ns(), now=FIXED)
        led_before = open(os.path.join(d, 'specs/comms/LEDGER.md'), 'rb').read()
        # pre-create the file the next id would use: nothing may be appended
        wr(os.path.join(d, 'specs/comms/0004-COMMANDER-to-USER-CORRECTION-N1.md'), 'x')
        with self.assertRaises(commander.Fail):
            commander.cmd_msg(d, ns(), now=FIXED)
        self.assertEqual(led_before, open(os.path.join(d, 'specs/comms/LEDGER.md'), 'rb').read())

    def test_body_with_frontmatter_rejected_and_extra_keys(self):
        d = make_repo()
        b = os.path.join(d, 'body.md')
        open(b, 'w').write('---\nmsg_id: "9"\n---\nx')
        with self.assertRaises(commander.Fail):
            commander.cmd_msg(d, ns(body=b), now=FIXED)
        open(b, 'w').write('# Title\ntext')
        _, rel = commander.cmd_msg(d, ns(body=b, type='AUDIT_VERDICT', frm='AUDITOR', to='COMMANDER',
                                         extra=['verdict=PASS']), now=FIXED)
        txt = open(os.path.join(d, rel), encoding='utf-8').read()
        self.assertIn('verdict: PASS', txt)
        self.assertIn('# Title', txt)

    def test_crlf_ledger_keeps_crlf_and_row_is_one_line(self):
        d = make_repo(crlf=True)
        commander.cmd_msg(d, ns(), now=FIXED)
        raw = open(os.path.join(d, 'specs/comms/LEDGER.md'), 'rb').read()
        self.assertTrue(raw.endswith(b'\r\n'))
        self.assertEqual(raw.count(b'\n'), raw.count(b'\r\n'))
        tail, _ = commander.ledger_tail(d)
        self.assertEqual(tail, 3)

    def test_task_package_goes_to_specs_tasks_with_real_clock_and_ledger_first(self):
        d = make_repo()
        mid, rel = commander.cmd_msg(d, ns(type='TASK_PACKAGE', frm='COMMANDER', to='Worker', node='N9'), now=FIXED)
        self.assertEqual(rel.replace(os.sep, '/'), 'specs/tasks/TASK-PACKAGE-N9.md')
        txt = open(os.path.join(d, rel), encoding='utf-8').read()
        self.assertIn('type: TASK_PACKAGE', txt)
        self.assertIn('created_at: "2026-10-10T21:30:12+08:00"', txt)
        self.assertIn('| 0003 | TASK_PACKAGE |', open(os.path.join(d, 'specs/comms/LEDGER.md'), encoding='utf-8').read())
        self.assertEqual(sorted(os.listdir(os.path.join(d, 'specs/comms'))), ['LEDGER.md'])

    def test_task_package_for_a_node_that_already_has_one_is_refused_and_appends_nothing(self):
        d = make_repo()
        commander.cmd_msg(d, ns(type='TASK_PACKAGE', frm='COMMANDER', to='Worker', node='N9'), now=FIXED)
        before = open(os.path.join(d, 'specs/comms/LEDGER.md'), 'rb').read()
        with self.assertRaises(commander.Fail):
            commander.cmd_msg(d, ns(type='TASK_PACKAGE', frm='COMMANDER', to='Worker', node='N9'), now=FIXED)
        self.assertEqual(before, open(os.path.join(d, 'specs/comms/LEDGER.md'), 'rb').read())

    def test_dry_run_writes_nothing(self):
        d = make_repo()
        before = open(os.path.join(d, 'specs/comms/LEDGER.md'), 'rb').read()
        commander.cmd_msg(d, ns(dry_run=True), now=FIXED)
        self.assertEqual(before, open(os.path.join(d, 'specs/comms/LEDGER.md'), 'rb').read())
        self.assertEqual(sorted(os.listdir(os.path.join(d, 'specs/comms'))), ['LEDGER.md'])

    def test_five_role_names_node_actor_and_worker_round_trip_and_worker_leaves_project_index_unchanged(self):
        d = make_repo()
        idx_path = os.path.join(d, 'specs/PROJECT_INDEX.md')
        before_idx = open(idx_path, 'rb').read()
        mid1, rel1 = commander.cmd_msg(
            d, ns(type='NODE_REPORT', frm='Worker', to='NodeActor', summary='worker delivered'), now=FIXED)
        self.assertEqual(mid1, 3)
        self.assertEqual(os.path.basename(rel1), '0003-Worker-to-NodeActor-NODE_REPORT-N1.md')
        self.assertEqual(open(idx_path, 'rb').read(), before_idx)
        mid2, rel2 = commander.cmd_msg(
            d, ns(type='CORRECTION', frm='NodeActor', to='COMMANDER', in_reply_to='0003',
                  summary='clerical note on delivery status'),
            now=FIXED)
        self.assertEqual(mid2, 4)
        self.assertEqual(os.path.basename(rel2), '0004-NodeActor-to-COMMANDER-CORRECTION-N1.md')
        self.assertIn('> 0001-0004 (rows', open(idx_path, encoding='utf-8').read())
        rows, dups = commander.ledger_rows(d)
        self.assertEqual(dups, [])
        self.assertEqual(rows[3][2:4], ('Worker', 'NodeActor'))
        self.assertEqual(rows[4][2:4], ('NodeActor', 'COMMANDER'))
        self.assertEqual(commander.cmd_lint(d, since=3), 0)
        for bad_role in ('worker', 'wroker', 'NODEACTOR', 'NODE_ACTOR', 'OPENCODE'):
            with self.assertRaises(commander.Fail):
                commander.cmd_msg(d, ns(frm=bad_role), now=FIXED)
        with self.assertRaises(commander.Fail):
            commander.cmd_msg(d, ns(to='OPENCODE'), now=FIXED)

    def test_lint_catches_unknown_roles_and_frontmatter_from_to_mismatches(self):
        d = make_repo()
        commander.cmd_msg(d, ns(type='NODE_REPORT', frm='Worker', to='AUDITOR', summary='ok'), now=FIXED)
        self.assertEqual(commander.cmd_lint(d, since=3), 0)
        # Hand-edit ledger row role to a typo (`wroker`) -> lint must fail
        led_path = os.path.join(d, 'specs/comms/LEDGER.md')
        orig_led = open(led_path, encoding='utf-8').read()
        wr(led_path, orig_led.replace('| Worker |', '| wroker |'))
        import io, contextlib
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            self.assertEqual(commander.cmd_lint(d, since=3), 2)
        self.assertIn('wroker', buf.getvalue())
        wr(led_path, orig_led)
        # Hand-edit canonical file frontmatter `from: NODEACTOR` while row says `Worker` -> lint must fail
        msg_path = os.path.join(d, 'specs/comms/0003-Worker-to-AUDITOR-NODE_REPORT-N1.md')
        orig_msg = open(msg_path, encoding='utf-8').read()
        wr(msg_path, orig_msg.replace('from: Worker', 'from: NODEACTOR'))
        buf2 = io.StringIO()
        with contextlib.redirect_stdout(buf2):
            self.assertEqual(commander.cmd_lint(d, since=3), 2)
        self.assertIn("file from 'NODEACTOR' differs from the ledger row from 'Worker'", buf2.getvalue())


RULING_BAD = '''# SCOPE_RULING
Grounding: `crates/yu-core/src/capability_registry.rs` holds the private fields; `crates/yu-core/src/runtime.rs` is edited.

**Writable**: `crates/yu-core/src/runtime.rs`; `crates/yu-core/tests/new.rs`.

**Read-only**: `crates/yu-capability/**`.

**Forbidden**: everything else, including `apps/**`.

Required: read the attempt binding (see SCOPE_RULING 0001).
'''


class PreflightTests(unittest.TestCase):
    def run_pf(self, text):
        d = make_repo()
        p = os.path.join(d, 'r.md')
        wr(p, text)
        import io, contextlib
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            code = commander.cmd_preflight(d, p)
        return code, buf.getvalue()

    def test_flags_the_file_the_required_work_needs_but_the_scope_never_classified(self):
        code, out = self.run_pf(RULING_BAD)
        self.assertEqual(code, 2)
        self.assertIn('UNCLASSIFIED: crates/yu-core/src/capability_registry.rs', out)

    def test_passes_once_it_is_classified(self):
        fixed = RULING_BAD.replace('**Read-only**: `crates/yu-capability/**`.',
                                   '**Read-only**: `crates/yu-capability/**`; `crates/yu-core/src/capability_registry.rs`.')
        code, out = self.run_pf(fixed)
        self.assertEqual(code, 0, out)

    def test_warns_on_unknown_referenced_message(self):
        code, out = self.run_pf(RULING_BAD.replace('0001', '0999'))
        self.assertIn('referenced SCOPE_RULING 0999 has no such ledger row', out)

    def test_no_writable_is_a_problem(self):
        code, out = self.run_pf('# empty ruling with `a/b.rs`\n')
        self.assertEqual(code, 2)
        self.assertIn('no Writable paths', out)

    def test_brace_expansion_and_glob_coverage(self):
        t = ('Edit `crates/x/src/{a,b}.rs`.\n\n**Writable**: `crates/x/src/{a,b}.rs`; `crates/x/tests/**`.\n\n'
             '**Read-only**: `docs/`.\n\n**Forbidden**: `apps/**`.\n')
        code, out = self.run_pf(t)
        self.assertEqual(code, 0, out)


class PreflightGitTests(unittest.TestCase):
    """Behaviours that need a real git repository (file resolution, pin triggers, dependency check, --rev)."""

    def repo(self, files):
        d = make_repo()
        sh(d, 'git', 'init', '-q')
        sh(d, 'git', 'config', 'user.email', 't@t')
        sh(d, 'git', 'config', 'user.name', 't')
        for rel, txt in files.items():
            full = os.path.join(d, rel)
            os.makedirs(os.path.dirname(full), exist_ok=True)
            wr(full, txt)
        sh(d, 'git', 'add', '-A')
        sh(d, 'git', 'commit', '-q', '-m', 'base')
        return d

    def run_pf(self, d, text, rev=None):
        import io, contextlib
        p = os.path.join(d, 'ruling.md')
        wr(p, text)
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            code = commander.cmd_preflight(d, p, rev)
        return code, buf.getvalue()

    def test_bare_file_name_resolves_to_its_unique_full_path(self):
        d = self.repo({'crates/yu-core/src/runtime.rs': 'x', 'crates/yu-core/Cargo.toml': ''})
        code, out = self.run_pf(d, 'Edit `runtime.rs`.\n\n**Writable**: `crates/yu-core/src/runtime.rs`.\n\n**Forbidden**: `apps/**`.\n')
        self.assertEqual(code, 0, out)

    def test_grounding_only_test_file_is_a_warning_but_non_test_source_is_a_failure(self):
        d = self.repo({'crates/yu-core/src/a.rs': 'x', 'crates/yu-core/src/reg.rs': 'x', 'crates/yu-core/tests/t.rs': 'x'})
        text = ('## Grounding\nSee `crates/yu-core/tests/t.rs` and `crates/yu-core/src/reg.rs`.\n\n## Required\nEdit it.\n\n'
                '**Writable**: `crates/yu-core/src/a.rs`.\n\n**Forbidden**: `apps/**`.\n')
        code, out = self.run_pf(d, text)
        self.assertEqual(code, 2)
        self.assertIn('WARN  UNCLASSIFIED (test file named only in Grounding): crates/yu-core/tests/t.rs', out)
        self.assertIn('FAIL  UNCLASSIFIED: crates/yu-core/src/reg.rs', out)

    def test_member_pin_triggers_only_when_root_cargo_toml_is_writable(self):
        d = self.repo({'Cargo.toml': 'members', 'crates/yu-a/tests/pin.rs': 'members.matches("x")', 'crates/yu-a/src/l.rs': 'x'})
        base = '**Writable**: `crates/yu-a/src/l.rs`%s.\n\n**Forbidden**: `apps/**`.\n'
        code, out = self.run_pf(d, 'A new workspace member is added.\n\n' + base % ', `Cargo.toml`')
        self.assertEqual(code, 2)
        self.assertIn('PIN-RISK (workspace-member count pin): crates/yu-a/tests/pin.rs', out)
        code, out = self.run_pf(d, 'A new workspace member is NOT added.\n\n' + base % '')
        self.assertEqual(code, 0, out)

    def test_router_pin_triggers_only_when_router_table_is_writable(self):
        d = self.repo({'crates/yu-protocol/src/router.rs': 'x', 'crates/yu-core/tests/pin.rs': 'ROUTER_COMMANDS.len()', 'crates/yu-core/src/r.rs': 'x'})
        code, out = self.run_pf(d, '**Writable**: `crates/yu-protocol/src/router.rs`.\n\n**Forbidden**: `apps/**`.\n')
        self.assertEqual(code, 2)
        self.assertIn('PIN-RISK (router table pin): crates/yu-core/tests/pin.rs', out)
        code, out = self.run_pf(d, 'The router is not touched.\n\n**Writable**: `crates/yu-core/src/r.rs`.\n\n**Forbidden**: `apps/**`.\n')
        self.assertEqual(code, 0, out)

    def test_pin_test_named_in_the_ruling_is_not_flagged(self):
        d = self.repo({'crates/yu-protocol/src/router.rs': 'x', 'crates/yu-core/tests/pin.rs': 'ROUTER_COMMANDS.len()'})
        code, out = self.run_pf(d, 'Moves `crates/yu-core/tests/pin.rs`.\n\n**Writable**: `crates/yu-protocol/src/router.rs`; `crates/yu-core/tests/pin.rs`.\n\n**Forbidden**: `apps/**`.\n')
        self.assertEqual(code, 0, out)

    def test_dependency_warning_when_cargo_toml_not_writable_and_crate_not_declared(self):
        d = self.repo({'crates/yu-a/Cargo.toml': '[dependencies]\nyu-c = { path = "../yu-c" }\n', 'crates/yu-b/Cargo.toml': '',
                       'crates/yu-c/Cargo.toml': '', 'crates/yu-a/src/l.rs': 'x'})
        code, out = self.run_pf(d, 'Uses crate `yu-b` and `yu-c`.\n\n**Writable**: `crates/yu-a/src/l.rs`.\n\n**Forbidden**: `apps/**`.\n')
        self.assertEqual(code, 0)
        self.assertIn('DEPENDENCY? the ruling uses crate yu-b', out)
        self.assertNotIn('uses crate yu-c', out)

    def test_file_declared_not_edited_in_prose_is_a_warning_not_a_failure(self):
        d = self.repo({'crates/yu-core/src/a.rs': 'x', 'crates/yu-core/src/b.rs': 'x'})
        text = ('The handler in `crates/yu-core/src/b.rs` is **not** edited.\n\n'
                '**Writable**: `crates/yu-core/src/a.rs`.\n\n**Forbidden**: `apps/**`.\n')
        code, out = self.run_pf(d, text)
        self.assertEqual(code, 0, out)
        self.assertIn('WARN  PROSE-FORBIDDEN: crates/yu-core/src/b.rs', out)
        # the same file named without a negation is still a failure
        text2 = ('Rewrite `crates/yu-core/src/b.rs` completely.\n\n'
                 '**Writable**: `crates/yu-core/src/a.rs`.\n\n**Forbidden**: `apps/**`.\n')
        code, out = self.run_pf(d, text2)
        self.assertEqual(code, 2)
        self.assertIn('FAIL  UNCLASSIFIED: crates/yu-core/src/b.rs', out)

    def test_one_negated_and_one_affirmative_mention_stays_a_failure(self):
        d = self.repo({'crates/yu-core/src/a.rs': 'x', 'crates/yu-core/src/b.rs': 'x'})
        text = ('`crates/yu-core/src/b.rs` is not edited.\nLater, change `crates/yu-core/src/b.rs` as well.\n\n'
                '**Writable**: `crates/yu-core/src/a.rs`.\n\n**Forbidden**: `apps/**`.\n')
        code, out = self.run_pf(d, text)
        self.assertEqual(code, 2, out)

    def test_rev_evaluates_the_repository_as_of_a_commit(self):
        d = self.repo({'crates/yu-core/src/a.rs': 'x'})
        sha = subprocess.run(['git', 'rev-parse', 'HEAD'], cwd=d, capture_output=True, text=True).stdout.strip()
        text = '**Writable**: `crates/yu-core/src/a.rs`.\n\n**Forbidden**: `apps/**`.\n'
        wr(os.path.join(d, 'r.md'), text)
        sh(d, 'git', 'add', 'r.md')
        sh(d, 'git', 'commit', '-q', '-m', 'ruling')
        sha2 = subprocess.run(['git', 'rev-parse', 'HEAD'], cwd=d, capture_output=True, text=True).stdout.strip()
        import io, contextlib
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            code = commander.cmd_preflight(d, 'r.md', sha2)
        self.assertEqual(code, 0, buf.getvalue())


REAL_REPLAYS = (
    # (message id, expected substring of the output): real COMMANDER drafting errors the tool must catch
    ('1866', 'PIN-RISK (workspace-member count pin): crates/yu-task-admission/tests/workspace_manifest.rs'),
    ('1888', 'DEPENDENCY? the ruling uses crate yu-graph-ir'),
    ('1923', 'UNCLASSIFIED: crates/yu-core/src/capability_registry.rs'),
)


class RealHistoryReplayTests(unittest.TestCase):
    """Replays the repository's own old SCOPE_RULINGs at the commit that added them (skipped outside the real repo)."""

    def test_old_rulings_still_trip_the_check_that_would_have_caught_them(self):
        import glob, io, contextlib
        root = os.path.abspath(os.path.join(HERE, '..'))
        if not os.path.isdir(os.path.join(root, '.git')):
            self.skipTest('not running inside the real repository')
        for mid, expect in REAL_REPLAYS:
            hits = glob.glob(os.path.join(root, 'specs', 'comms', mid + '-*SCOPE_RULING*.md'))
            if not hits:
                self.skipTest('ruling %s not present' % mid)
            rel = os.path.relpath(hits[0], root).replace(os.sep, '/')
            sha = subprocess.run(['git', 'log', '--diff-filter=A', '--format=%h', '-1', '--', rel], cwd=root,
                                 capture_output=True, text=True).stdout.strip()
            if not sha:
                self.skipTest('no commit adds %s' % rel)
            buf = io.StringIO()
            with contextlib.redirect_stdout(buf):
                commander.cmd_preflight(root, rel, sha)
            self.assertIn(expect, buf.getvalue(), 'replay of %s' % mid)


def sh(d, *a):
    subprocess.run(a, cwd=d, check=True, capture_output=True)


def rev(d, *a):
    return subprocess.run(['git'] + list(a), cwd=d, check=True, capture_output=True, text=True).stdout.strip()


def report_frontmatter(node='N1', msg='0003'):
    return ('---\nmsg_id: "%s"\ntype: NODE_REPORT\nfrom: OPENCODE\nto: AUDITOR\nnode: %s\n'
            'in_reply_to: "0002"\ncreated_at: "2026-10-10T21:30:12+08:00"\nrequires_response: false\n---\n\n'
            'delivered\n' % (msg, node))


class VerifyDeliveryTests(unittest.TestCase):
    def setUp(self):
        # hermetic: a real Pi executor running on the host must not change the outcome of these tests
        self._real_pi = commander.pi_processes
        commander.pi_processes = lambda: []
        self.addCleanup(lambda: setattr(commander, 'pi_processes', self._real_pi))

    def build(self, exit_files=('specs/comms/0003-OPENCODE-to-AUDITOR-NODE_REPORT-N1.md',), extra_in_exit=False,
              report_node='N1', rewrite_prior_row=False):
        d = make_repo()
        sh(d, 'git', 'init', '-q')
        sh(d, 'git', 'config', 'user.email', 't@t')
        sh(d, 'git', 'config', 'user.name', 't')
        sh(d, 'git', 'add', '-A')
        sh(d, 'git', 'commit', '-q', '-m', 'baseline')
        base = rev(d, 'rev-parse', 'HEAD')
        os.makedirs(os.path.join(d, 'src'))
        wr(os.path.join(d, 'src/code.rs'), 'fn x(){}')
        sh(d, 'git', 'add', '-A')
        sh(d, 'git', 'commit', '-q', '-m', 'delivery')
        deliv = rev(d, 'rev-parse', 'HEAD')
        for f in exit_files:
            wr(os.path.join(d, f), report_frontmatter(node=report_node))
        ledger_path = os.path.join(d, 'specs/comms/LEDGER.md')
        if rewrite_prior_row:
            with open(ledger_path, encoding='utf-8') as fh:
                prior_ledger = fh.read()
            wr(ledger_path, prior_ledger.replace(
                '| 0002 | NODE_REPORT | OPENCODE | AUDITOR | N1 | 0001 | OPEN | report |',
                '| 0002 | NODE_REPORT | OPENCODE | AUDITOR | N1 | 0001 | OPEN | rewritten |'))
        with open(ledger_path, 'a') as fh:
            fh.write('| 0003 | NODE_REPORT | OPENCODE | AUDITOR | %s | 0002 | OPEN | done |\n' % report_node)
        if extra_in_exit:
            wr(os.path.join(d, 'src/sneaky.rs'), 'x')
        sh(d, 'git', 'add', '-A')
        sh(d, 'git', 'commit', '-q', '-m', 'exit')
        return d, base, deliv, rev(d, 'rev-parse', 'HEAD')

    def add_commander_commit(self, d):
        wr(os.path.join(d, 'specs/comms/0004-COMMANDER-to-ALL-NODE_RULING-N1.md'),
           '---\nmsg_id: "0004"\ntype: NODE_RULING\nfrom: COMMANDER\nto: ALL\nnode: N1\n'
           'in_reply_to: "0003"\ncreated_at: "2026-10-10T21:31:00+08:00"\nrequires_response: false\n---\n\nruling\n')
        with open(os.path.join(d, 'specs/comms/LEDGER.md'), 'a') as fh:
            fh.write('| 0004 | NODE_RULING | COMMANDER | ALL | N1 | 0003 | OPEN | pass |\n')
        wr(os.path.join(d, 'specs/PROJECT_INDEX.md'), '> 0001-0004 (rows 1-4) range\n')
        sh(d, 'git', 'add', '-A')
        sh(d, 'git', 'commit', '-q', '-m', 'commander ruling')
        return rev(d, 'rev-parse', 'HEAD')

    def args(self, **kw):
        base = dict(node='N1', delivery=None, baseline=None, forbidden=None, allow_dirty=None, exit_rev=None)
        base.update(kw)
        return argparse.Namespace(**base)

    def verify(self, d, **kw):
        import io, contextlib
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            code = commander.cmd_verify_delivery(d, self.args(**kw))
        return code, buf.getvalue()

    def test_pass_on_a_clean_exit_commit(self):
        d, base, deliv, _exit = self.build()
        code, out = self.verify(d, delivery=deliv[:8], baseline=base, forbidden=['apps'])
        self.assertEqual(code, 0, out)

    def test_fail_when_exit_commit_carries_product_code(self):
        d, base, deliv, _exit = self.build(extra_in_exit=True)
        code, out = self.verify(d, delivery=deliv[:8])
        self.assertEqual(code, 1)
        self.assertIn('exit commit must hold only', out)

    def test_fail_when_parent_is_not_the_claimed_delivery(self):
        d, base, deliv, exit_sha = self.build()
        # explicit exit: the exit commit is perfectly formed but its parent is not the claimed delivery
        code, out = self.verify(d, exit_rev=exit_sha[:8], delivery=base[:8])
        self.assertEqual(code, 1)
        self.assertIn('is not the claimed delivery', out)
        # auto-location: claiming the baseline as the delivery resolves a non-exit commit and still fails closed
        code, _out = self.verify(d, delivery=base[:8])
        self.assertEqual(code, 1)

    def test_fail_when_forbidden_path_changed(self):
        d, base, deliv, _exit = self.build()
        code, out = self.verify(d, delivery=deliv[:8], baseline=base, forbidden=['src'])
        self.assertEqual(code, 1)
        self.assertIn('forbidden-path diff is not empty', out)

    # --- F-0146 (V2-TOOLING-5): a later COMMANDER commit must not hide the protocol exit ---
    def test_pass_when_commander_commit_follows_exit_auto_located_by_delivery(self):
        d, base, deliv, exit_sha = self.build()
        commander_sha = self.add_commander_commit(d)
        self.assertNotEqual(commander_sha, exit_sha)
        code, out = self.verify(d, delivery=deliv[:8], baseline=base, forbidden=['apps'])
        self.assertEqual(code, 0, out)
        self.assertIn('exit=%s' % exit_sha[:8], out)

    def test_pass_with_explicit_exit_commit_flag(self):
        d, base, deliv, exit_sha = self.build()
        self.add_commander_commit(d)
        code, out = self.verify(d, exit_rev=exit_sha[:8], delivery=deliv[:8], baseline=base, forbidden=['apps'])
        self.assertEqual(code, 0, out)
        self.assertIn('exit=%s' % exit_sha[:8], out)
        # an absolute explicit exit keeps working even when --delivery is omitted
        code, out = self.verify(d, exit_rev=exit_sha, node='N1')
        self.assertEqual(code, 0, out)

    def test_fail_when_explicit_exit_commit_rewrites_prior_ledger_row_or_wrong_node(self):
        d, base, deliv, _exit = self.build(report_node='N2')
        code, out = self.verify(d, delivery=deliv[:8], node='N1')
        self.assertEqual(code, 1, out)
        self.assertIn('not N1', out)
        d2, base2, deliv2, _exit2 = self.build(rewrite_prior_row=True)
        code, out = self.verify(d2, delivery=deliv2[:8], node='N1')
        self.assertEqual(code, 1, out)
        self.assertIn('append-only violated', out)

    def test_fail_when_exit_commit_is_a_merge_or_option_injected_rev(self):
        d, base, deliv, _exit = self.build()
        branch = rev(d, 'rev-parse', '--abbrev-ref', 'HEAD')
        sh(d, 'git', 'checkout', '-q', '-b', 'side')
        wr(os.path.join(d, 'src/side.rs'), 'x')
        sh(d, 'git', 'add', '-A')
        sh(d, 'git', 'commit', '-q', '-m', 'side')
        sh(d, 'git', 'checkout', '-q', branch)
        sh(d, 'git', 'merge', '-q', '--no-ff', '-m', 'merge', 'side')
        merge_sha = rev(d, 'rev-parse', 'HEAD')
        self.assertRaises(commander.Fail, commander.cmd_verify_delivery, d, self.args(exit_rev=merge_sha))
        for kw in (dict(exit_rev='--help'), dict(delivery='-deadbeef'),
                   dict(baseline='-deadbeef', forbidden=['apps'])):
            self.assertRaises(commander.Fail, commander.cmd_verify_delivery, d, self.args(**kw))

    def test_fail_when_ambiguous_exit_commits_share_delivery_parent(self):
        d = make_repo()
        sh(d, 'git', 'init', '-q')
        sh(d, 'git', 'config', 'user.email', 't@t')
        sh(d, 'git', 'config', 'user.name', 't')
        sh(d, 'git', 'add', '-A')
        sh(d, 'git', 'commit', '-q', '-m', 'baseline')
        base = rev(d, 'rev-parse', 'HEAD')
        os.makedirs(os.path.join(d, 'src'))
        wr(os.path.join(d, 'src/code.rs'), 'fn x(){}')
        sh(d, 'git', 'add', '-A')
        sh(d, 'git', 'commit', '-q', '-m', 'delivery')
        deliv = rev(d, 'rev-parse', 'HEAD')
        sh(d, 'git', 'checkout', '-q', '-b', 'b1')
        wr(os.path.join(d, 'specs/comms/0003-OPENCODE-to-AUDITOR-NODE_REPORT-N1.md'), report_frontmatter())
        with open(os.path.join(d, 'specs/comms/LEDGER.md'), 'a') as fh:
            fh.write('| 0003 | NODE_REPORT | OPENCODE | AUDITOR | N1 | 0002 | OPEN | done |\n')
        sh(d, 'git', 'add', '-A')
        sh(d, 'git', 'commit', '-q', '-m', 'exit one')
        exit_one = rev(d, 'rev-parse', 'HEAD')
        sh(d, 'git', 'checkout', '-q', '-b', 'b2', deliv)
        wr(os.path.join(d, 'specs/comms/0004-OPENCODE-to-AUDITOR-NODE_REPORT-N1.md'), report_frontmatter(msg='0004'))
        wr(os.path.join(d, 'src/other.rs'), 'other')
        sh(d, 'git', 'add', '-A')
        sh(d, 'git', 'commit', '-q', '-m', 'exit two')
        sh(d, 'git', 'checkout', '-q', 'b1')
        sh(d, 'git', 'merge', '-q', '--no-ff', '-m', 'merge', 'b2')
        with self.assertRaises(commander.Fail) as ctx:
            commander.cmd_verify_delivery(d, self.args(delivery=deliv[:8], node='N1'))
        self.assertIn('ambiguous exit commits', str(ctx.exception))
        # --exit disambiguates: the first exit commit alone is clean
        code, out = self.verify(d, exit_rev=exit_one[:8], delivery=deliv[:8], node='N1', baseline=base)
        self.assertEqual(code, 0, out)

    def test_real_repository_historical_v2_tooling_2_and_v2_tooling_3_replays(self):
        if not os.path.isdir(os.path.join(REPO_ROOT, '.git')):
            self.skipTest('not a git checkout: %s' % REPO_ROOT)
        cases = [
            ('V2-TOOLING-2', '908300eefe9362218083b136e44fd878aad3bf47',
             'a47f512264ccc78a6b1f70fc8650287e63f0319b', ['crates', 'apps']),
            ('V2-TOOLING-3', '3894927cc97c36146f29cc19457f1d5b5bffe39d',
             '39417e4eb8af16e7c2afaeba1cfc23ccc5137306', ['crates']),
        ]
        for _node, deliv, base, _forbidden in cases:
            for sha in (deliv, base):
                rc = subprocess.run(['git', 'rev-parse', '--verify', '--quiet', '%s^{commit}' % sha],
                                    cwd=REPO_ROOT, capture_output=True)
                if rc.returncode != 0:
                    self.skipTest('historical commit %s is absent from this checkout' % sha)
        dirty = [ln for ln in subprocess.run(['git', 'status', '--short'], cwd=REPO_ROOT,
                                             capture_output=True, text=True).stdout.splitlines()
                 if ln.strip() and not ln.startswith('??')]
        allow_dirty = sorted({ln[3:].split(' -> ')[-1].strip() for ln in dirty} - {''})
        for node, deliv, base, forbidden in cases:
            code, out = self.verify(REPO_ROOT, node=node, delivery=deliv, baseline=base,
                                    forbidden=forbidden, allow_dirty=allow_dirty)
            self.assertEqual(code, 0, out)


class LintTests(unittest.TestCase):
    """cmd_lint on small real git repositories (ids start at 1, so since=1)."""

    def build(self, rows, files, commit=True, blobs=()):
        d = tempfile.mkdtemp(prefix='cmdr-lint-')
        os.makedirs(os.path.join(d, 'specs', 'comms'))
        wr(os.path.join(d, 'specs/comms/LEDGER.md'), ''.join(rows))
        for name, fm, body in files:
            lines = ['---'] + ['%s: %s' % kv for kv in fm] + ['---', body]
            wr(os.path.join(d, 'specs/comms', name), '\n'.join(lines) + '\n')
        for rel, data in blobs:   # raw bytes, so a test knows the exact sha256 of what is on disk
            os.makedirs(os.path.dirname(os.path.join(d, rel)), exist_ok=True)
            with open(os.path.join(d, rel), 'wb') as fh:
                fh.write(data)
        sh(d, 'git', 'init', '-q')
        sh(d, 'git', 'config', 'user.email', 't@t')
        sh(d, 'git', 'config', 'user.name', 't')
        if commit:
            sh(d, 'git', 'add', '-A')
            sh(d, 'git', 'commit', '-q', '-m', 'base')
        return d

    def run_lint(self, d, **kw):
        import io, contextlib
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            code = commander.cmd_lint(d, since=1, **kw)
        return code, buf.getvalue()

    @staticmethod
    def row(mid, typ, node='N1', frm='COMMANDER', to='OPENCODE', status='OPEN'):
        return '| %04d | %s | %s | %s | %s | - | %s | s |\n' % (mid, typ, frm, to, node, status)

    @staticmethod
    def fm(mid, typ, at, node='N1', frm='COMMANDER', to='OPENCODE', **extra):
        base = [('msg_id', '"%04d"' % mid), ('type', typ), ('from', frm), ('to', to),
                ('node', node), ('in_reply_to', '"-"'), ('created_at', '"%s"' % at), ('requires_response', 'false')]
        return base + list(extra.items())

    def now(self, delta_s=0):
        return (datetime.datetime.now().astimezone().replace(microsecond=0) + datetime.timedelta(seconds=delta_s)).isoformat()

    def two(self, at1, at2, typ2='CORRECTION', **extra2):
        rows = [self.row(1, 'CORRECTION'), self.row(2, typ2)]
        files = [('0001-COMMANDER-to-OPENCODE-CORRECTION-N1.md', self.fm(1, 'CORRECTION', at1), 'b'),
                 ('0002-COMMANDER-to-OPENCODE-%s-N1.md' % typ2, self.fm(2, typ2, at2, **extra2), 'b')]
        return rows, files

    def test_clean_repository_passes(self):
        rows, files = self.two(self.now(-30), self.now(-10))
        code, out = self.run_lint(self.build(rows, files))
        self.assertEqual(code, 0, out)

    def test_created_at_going_backwards_fails(self):
        rows, files = self.two(self.now(-10), self.now(-60))
        code, out = self.run_lint(self.build(rows, files))
        self.assertEqual(code, 2)
        self.assertIn('0002: created_at', out)
        self.assertIn('earlier than the previous message', out)

    def test_created_at_later_than_the_commit_that_added_it_fails(self):
        rows, files = self.two(self.now(-30), self.now(86400))
        code, out = self.run_lint(self.build(rows, files))
        self.assertEqual(code, 2)
        self.assertIn('later than the commit that added the file', out)

    def test_ledger_row_without_message_file_and_type_mismatch_fail(self):
        rows = [self.row(1, 'CORRECTION'), self.row(2, 'SCOPE_RULING')]
        files = [('0001-COMMANDER-to-OPENCODE-CORRECTION-N1.md', self.fm(1, 'CORRECTION', self.now(-30)), 'b')]
        code, out = self.run_lint(self.build(rows, files))
        self.assertEqual(code, 2)
        self.assertIn('0002: expected exactly one message file, found 0', out)
        rows2, files2 = self.two(self.now(-30), self.now(-10), typ2='CORRECTION')
        rows2[1] = self.row(2, 'SCOPE_RULING')
        code, out = self.run_lint(self.build(rows2, files2))
        self.assertIn("0002: file type 'CORRECTION' differs from the ledger row type 'SCOPE_RULING'", out)

    def test_non_consecutive_ids_and_bad_row_grammar_fail(self):
        rows = [self.row(1, 'CORRECTION'), self.row(3, 'CORRECTION'), '| 0004 | not a row\n']
        code, out = self.run_lint(self.build(rows, []))
        self.assertEqual(code, 2)
        self.assertIn('0001 is followed by 0003', out)
        self.assertIn('does not match the row grammar', out)

    def test_done_ruling_needs_an_earlier_pass_verdict(self):
        rows = [self.row(1, 'NODE_REPORT'), self.row(2, 'NODE_RULING', frm='COMMANDER')]
        files = [('0001-COMMANDER-to-OPENCODE-NODE_REPORT-N1.md', self.fm(1, 'NODE_REPORT', self.now(-30)), 'b'),
                 ('0002-COMMANDER-to-OPENCODE-NODE_RULING-N1.md', self.fm(2, 'NODE_RULING', self.now(-10), ruling='DONE'), 'b')]
        code, out = self.run_lint(self.build(rows, files))
        self.assertEqual(code, 2)
        self.assertIn('NODE_RULING DONE for N1 has no earlier AUDIT_VERDICT with verdict PASS', out)
        rows = [self.row(1, 'AUDIT_VERDICT'), self.row(2, 'NODE_RULING')]
        files = [('0001-COMMANDER-to-OPENCODE-AUDIT_VERDICT-N1.md', self.fm(1, 'AUDIT_VERDICT', self.now(-30), verdict='PASS'), 'b'),
                 ('0002-COMMANDER-to-OPENCODE-NODE_RULING-N1.md', self.fm(2, 'NODE_RULING', self.now(-10), ruling='DONE'), 'b')]
        code, out = self.run_lint(self.build(rows, files))
        self.assertEqual(code, 0, out)

    def test_staged_never_stage_paths_fail(self):
        rows, files = self.two(self.now(-30), self.now(-10))
        d = self.build(rows, files)
        os.makedirs(os.path.join(d, '.claude/worktrees/w1'))
        wr(os.path.join(d, '.claude/worktrees/w1/x.md'), 'x')
        sh(d, 'git', 'add', '-f', '.claude/worktrees/w1/x.md')
        code, out = self.run_lint(d, staged=True)
        self.assertEqual(code, 2)
        self.assertIn('staged path is not ours', out)
        # a non-ASCII file name must not slip past the check (git quotes it unless -z is used)
        wr(os.path.join(d, '.claude/worktrees/w1/\u4e2d\u6587.md'), 'x')
        sh(d, 'git', 'reset', '-q')
        sh(d, 'git', 'add', '-f', '.claude/worktrees/w1/\u4e2d\u6587.md')
        code, out = self.run_lint(d, staged=True)
        self.assertEqual(code, 2, out)
        self.assertIn('staged path is not ours', out)
        sh(d, 'git', 'reset', '-q')
        code, out = self.run_lint(d, staged=False)
        self.assertEqual(code, 0, out)

    # ---- archival exception (CHANGE_REQUEST 2376 section 5): a row with no canonical message file is accepted only
    # ---- when a LATER CORRECTION pins the preserved file by path and sha256, and the file agrees with the row.
    ARCHIVED = chr(10).join(['---', 'seq: 2', 'type: CHANGE_REQUEST', 'from: USER', 'to: COMMANDER', 'node: N1', '---', 'body', '']).encode()
    ARCHIVED_REL = 'specs/dev/DEV-2/CHANGE_REQUEST.md'

    def archived_repo(self, blob=None, sha=None, rel=None, decl_type='CORRECTION', declare_first=False, keep_blob=True,
                      value=None, decl_row_type=None, decl_file_type=None):
        """Row 2 has no canonical message file. A declaration (row 3, or row 1 when declare_first) points at a preserved file."""
        blob = self.ARCHIVED if blob is None else blob
        rel = rel or self.ARCHIVED_REL
        sha = sha or hashlib.sha256(blob).hexdigest()
        value = value or '0002=%s@%s' % (rel, sha)
        decl_id = 1 if declare_first else 3
        row_type, file_type = decl_row_type or decl_type, decl_file_type or decl_type
        decl = ('%04d-COMMANDER-to-OPENCODE-%s-N1.md' % (decl_id, file_type),
                self.fm(decl_id, file_type, self.now(-10), archived=value), 'b')
        archived_row = self.row(2, 'CHANGE_REQUEST', frm='USER', to='COMMANDER')
        if declare_first:
            rows, files = [self.row(1, row_type), archived_row], [decl]
        else:
            rows = [self.row(1, 'CORRECTION'), archived_row, self.row(3, row_type)]
            files = [('0001-COMMANDER-to-OPENCODE-CORRECTION-N1.md', self.fm(1, 'CORRECTION', self.now(-30)), 'b'), decl]
        return self.build(rows, files, blobs=[(rel, blob)] if keep_blob else [])

    def test_archived_row_with_a_matching_declaration_passes_with_a_warning(self):
        code, out = self.run_lint(self.archived_repo())
        self.assertEqual(code, 0, out)
        self.assertIn('WARN  0002', out)

    def test_archived_declaration_with_a_wrong_sha256_fails(self):
        code, out = self.run_lint(self.archived_repo(sha='0' * 64))
        self.assertEqual(code, 2)
        self.assertIn('0002: archived file', out)
        self.assertIn('sha256', out)

    def test_archived_declaration_pointing_at_a_missing_file_fails(self):
        code, out = self.run_lint(self.archived_repo(keep_blob=False))
        self.assertEqual(code, 2)
        self.assertIn('0002: archived file', out)
        self.assertIn('does not exist', out)

    def test_archived_path_outside_the_repository_fails(self):
        code, out = self.run_lint(self.archived_repo(rel='../outside.md', keep_blob=False))
        self.assertEqual(code, 2)
        self.assertIn('is outside the repository', out)

    def test_archived_file_whose_own_fields_disagree_with_the_row_fails(self):
        cases = (('type', b'type: CHANGE_REQUEST', b'type: SCOPE_RULING', 'CHANGE_REQUEST'),
                 ('from', b'from: USER', b'from: OPENCODE', 'USER'),
                 ('to', b'to: COMMANDER', b'to: USER', 'COMMANDER'),
                 ('node', b'node: N1', b'node: N2', 'N1'))
        for field, old, new, row_value in cases:
            code, out = self.run_lint(self.archived_repo(blob=self.ARCHIVED.replace(old, new)))
            self.assertEqual(code, 2, (field, out))
            want = '0002: archived file %s %r differs from the ledger row %s %r' % (
                field, new.split(b': ')[1].decode(), field, row_value)
            self.assertIn(want, out)

    def test_declaration_must_come_after_the_row_and_be_a_correction(self):
        for kw in ({'declare_first': True}, {'decl_type': 'SCOPE_RULING'}):
            code, out = self.run_lint(self.archived_repo(**kw))
            self.assertEqual(code, 2, (kw, out))
            self.assertIn('0002: expected exactly one message file, found 0', out)

    def test_declaration_row_type_and_file_type_are_each_required_to_be_a_correction(self):
        for kw in ({'decl_row_type': 'SCOPE_RULING'}, {'decl_file_type': 'SCOPE_RULING'}):
            code, out = self.run_lint(self.archived_repo(**kw))
            self.assertEqual(code, 2, (kw, out))
            self.assertIn('0002: expected exactly one message file, found 0', out)

    def test_absolute_path_is_refused_even_when_it_points_inside_the_repository(self):
        d = self.archived_repo()
        decl = os.path.join(d, 'specs/comms/0003-COMMANDER-to-OPENCODE-CORRECTION-N1.md')
        text = open(decl, encoding='utf-8').read()
        wr(decl, text.replace('0002=' + self.ARCHIVED_REL, '0002=' + os.path.join(d, self.ARCHIVED_REL).replace(chr(92), '/')))
        code, out = self.run_lint(d)
        self.assertEqual(code, 2, out)
        self.assertIn('is outside the repository', out)

    def test_archived_file_that_is_not_utf8_fails(self):
        code, out = self.run_lint(self.archived_repo(blob=bytes([0xff, 0xfe, 0x00, 0x41])))
        self.assertEqual(code, 2)
        self.assertIn('is not valid UTF-8', out)

    def test_a_pin_never_overrides_a_row_that_has_its_own_message_file(self):
        rows = [self.row(1, 'CORRECTION'), self.row(2, 'CHANGE_REQUEST', frm='USER', to='COMMANDER'), self.row(3, 'CORRECTION')]
        files = [('0001-COMMANDER-to-OPENCODE-CORRECTION-N1.md', self.fm(1, 'CORRECTION', self.now(-30)), 'b'),
                 ('0002-USER-to-COMMANDER-CHANGE_REQUEST-N1.md',
                  self.fm(2, 'CHANGE_REQUEST', self.now(-20), frm='USER', to='COMMANDER'), 'b'),
                 ('0003-COMMANDER-to-OPENCODE-CORRECTION-N1.md',
                  self.fm(3, 'CORRECTION', self.now(-10), archived='0002=%s@%s' % (self.ARCHIVED_REL, '2' * 64)), 'b')]
        code, out = self.run_lint(self.build(rows, files))
        self.assertEqual(code, 0, out)
        self.assertNotIn('WARN', out)

    def test_archived_file_must_carry_the_row_id_as_seq_or_msg_id(self):
        # CHANGE_REQUEST 2376 audit F1: a matching sha256 and matching fields alone must not let a row be pinned to
        # some other row's file (pinning row 2 to row 1's canonical file used to pass).
        for label, blob in (('absent', self.ARCHIVED.replace(b'seq: 2', b'')), ('other id', self.ARCHIVED.replace(b'seq: 2', b'seq: 9')),
                            ('not a number', self.ARCHIVED.replace(b'seq: 2', b'seq: two'))):
            code, out = self.run_lint(self.archived_repo(blob=blob))
            self.assertEqual(code, 2, (label, out))
            self.assertIn('0002: archived file carries no msg_id or seq equal to the row id', out)
        blob = self.ARCHIVED.replace(b'seq: 2', b'msg_id: "0002"')     # the canonical spelling is accepted as well
        code, out = self.run_lint(self.archived_repo(blob=blob))
        self.assertEqual(code, 0, out)

    def test_odd_digit_strings_in_the_identity_are_a_problem_not_a_crash(self):
        # re-audit: str.isdigit() accepts '²' and int() then raised ValueError (traceback, exit 1); a 5000-digit
        # string hits the interpreter's int-conversion limit the same way. Both must be ordinary lint problems.
        # '0000000002' is ten digits with the value 2: only the length bound rejects it, independent of the
        # interpreter's int-conversion limit (second-auditor observation 3)
        for label, ident in (('superscript two', '²'), ('arabic-indic two', '٢'), ('5000 digits', '1' * 5000),
                             ('ten digits, value 2', '0000000002')):
            blob = self.ARCHIVED.replace(b'seq: 2', ('seq: ' + ident).encode())
            code, out = self.run_lint(self.archived_repo(blob=blob))
            self.assertEqual(code, 2, (label, out))
            self.assertIn('0002: archived file carries no msg_id or seq equal to the row id', out)

    def test_an_archived_done_ruling_still_needs_an_earlier_pass_verdict(self):
        # second-auditor finding F1: the archival exception waives created_at ONLY; it must not waive this gate.
        blob = self.ARCHIVED.replace(b'type: CHANGE_REQUEST', b'type: NODE_RULING').replace(
            b'node: N1', b'node: N1' + bytes([10]) + b'ruling: DONE').replace(
            b'from: USER', b'from: COMMANDER').replace(b'to: COMMANDER', b'to: OPENCODE')
        self.assertEqual(commander.parse_frontmatter(blob.decode()).get('ruling'), 'DONE')   # fixture sanity: it is in the frontmatter
        value = '0002=%s@%s' % (self.ARCHIVED_REL, hashlib.sha256(blob).hexdigest())
        rows = [self.row(1, 'CORRECTION'), self.row(2, 'NODE_RULING'), self.row(3, 'CORRECTION')]
        files = [('0001-COMMANDER-to-OPENCODE-CORRECTION-N1.md', self.fm(1, 'CORRECTION', self.now(-30)), 'b'),
                 ('0003-COMMANDER-to-OPENCODE-CORRECTION-N1.md', self.fm(3, 'CORRECTION', self.now(-10), archived=value), 'b')]
        code, out = self.run_lint(self.build(rows, files, blobs=[(self.ARCHIVED_REL, blob)]))
        self.assertEqual(code, 2, out)
        self.assertIn('0002: NODE_RULING DONE for N1 has no earlier AUDIT_VERDICT with verdict PASS', out)
        self.assertNotIn('WARN  0002', out)     # a rejected row must not also be reported as accepted
        # and with an earlier PASS verdict for the node the same archived ruling is accepted (with its WARN)
        rows = [self.row(1, 'AUDIT_VERDICT'), self.row(2, 'NODE_RULING'), self.row(3, 'CORRECTION')]
        files = [('0001-COMMANDER-to-OPENCODE-AUDIT_VERDICT-N1.md', self.fm(1, 'AUDIT_VERDICT', self.now(-30), verdict='PASS'), 'b'),
                 ('0003-COMMANDER-to-OPENCODE-CORRECTION-N1.md', self.fm(3, 'CORRECTION', self.now(-10), archived=value), 'b')]
        code, out = self.run_lint(self.build(rows, files, blobs=[(self.ARCHIVED_REL, blob)]))
        self.assertEqual(code, 0, out)
        self.assertIn('WARN  0002', out)

    def test_an_unreadable_archived_file_is_a_problem_not_a_crash(self):
        # second-auditor observation 1: a file that exists but cannot be opened raised OSError out of lint
        d = self.archived_repo()
        target = os.path.realpath(os.path.join(d, self.ARCHIVED_REL))
        real_open = open

        def deny(path, *a, **k):
            if isinstance(path, str) and os.path.realpath(path) == target:
                raise PermissionError(13, 'denied')
            return real_open(path, *a, **k)

        with mock.patch('builtins.open', deny):
            code, out = self.run_lint(d)
        self.assertEqual(code, 2, out)
        self.assertIn('0002: archived file', out)
        self.assertIn('cannot be read', out)

    def test_two_declarations_with_different_pins_for_one_row_fail(self):
        good = hashlib.sha256(self.ARCHIVED).hexdigest()
        rows = [self.row(1, 'CORRECTION'), self.row(2, 'CHANGE_REQUEST', frm='USER', to='COMMANDER'),
                self.row(3, 'CORRECTION'), self.row(4, 'CORRECTION')]
        files = [('0001-COMMANDER-to-OPENCODE-CORRECTION-N1.md', self.fm(1, 'CORRECTION', self.now(-30)), 'b'),
                 ('0003-COMMANDER-to-OPENCODE-CORRECTION-N1.md',
                  self.fm(3, 'CORRECTION', self.now(-20), archived='0002=%s@%s' % (self.ARCHIVED_REL, good)), 'b'),
                 ('0004-COMMANDER-to-OPENCODE-CORRECTION-N1.md',
                  self.fm(4, 'CORRECTION', self.now(-10), archived='0002=%s@%s' % (self.ARCHIVED_REL, '1' * 64)), 'b')]
        code, out = self.run_lint(self.build(rows, files, blobs=[(self.ARCHIVED_REL, self.ARCHIVED)]))
        self.assertEqual(code, 2)
        self.assertIn('0002: archived file declared with conflicting pins', out)

    def test_malformed_archived_entry_fails(self):
        code, out = self.run_lint(self.archived_repo(value='not-an-entry'))
        self.assertEqual(code, 2)
        self.assertIn('malformed archived entry', out)


class AttemptTests(unittest.TestCase):
    """`commander.py attempt` (S3, CHANGE_REQUEST 2376 Q1-Q3): one JSON record per attempt at
    specs/dev/<NODE>/attempts/<item>-<n>.json, written only through this tool. Three product failures in a row, or
    three execution-blocked attempts in a row (the first run plus two retries), escalate to USER; an UNKNOWN outcome
    blocks any new attempt until it is reconciled; a delivered item is finished."""

    T0 = datetime.datetime(2026, 11, 7, 12, 0, 0, tzinfo=datetime.timezone(datetime.timedelta(hours=8)))

    def at(self, seconds):
        return self.T0 + datetime.timedelta(seconds=seconds)

    def repo(self, extra_rows=()):
        d = tempfile.mkdtemp(prefix='cmdr-attempt-')
        os.makedirs(os.path.join(d, 'specs', 'comms'))
        with open(os.path.join(d, 'specs/comms/LEDGER.md'), 'wb') as fh:
            fh.write((LEDGER_HEAD + ''.join(extra_rows)).encode())
        wr(os.path.join(d, 'evidence.txt'), 'e')
        for cmd in (('init', '-q'), ('config', 'user.email', 't@t'), ('config', 'user.name', 't'), ('add', '-A'), ('commit', '-q', '-m', 'base')):
            sh(d, 'git', *cmd)
        return d

    @staticmethod
    def head(d):
        return subprocess.run(['git', 'rev-parse', 'HEAD'], cwd=d, capture_output=True, text=True).stdout.strip()

    def start(self, d, now=0, **kw):
        a = dict(node='N1', item='w1', tool='opencode-executor', session='agent-1')
        a.update(kw)
        return commander.attempt_start(d, now=self.at(now), **a)

    def end(self, d, n, outcome, now=0, **kw):
        a = dict(node='N1', item='w1', reason='because')
        a.update(kw)
        return commander.attempt_end(d, n=n, outcome=outcome, now=self.at(now), **a)

    def status(self, d, now=0, item='w1'):
        return commander.attempt_status(d, 'N1', item, now=self.at(now))

    def fail(self, fn, *a, **kw):
        if isinstance(fn, str):
            return super().fail(fn)
        with self.assertRaises(commander.Fail) as cm:
            fn(*a, **kw)
        return str(cm.exception)

    def test_start_writes_one_record_and_refuses_a_second_attempt_while_one_is_in_flight(self):
        d = self.repo()
        self.assertEqual(self.status(d)['next'], 'START_ALLOWED')
        rel = self.start(d)
        self.assertEqual(rel, 'specs/dev/N1/attempts/w1-1.json')
        rec = json.loads(open(os.path.join(d, rel), encoding='utf-8').read())
        self.assertEqual((rec['node'], rec['item'], rec['n'], rec['tool'], rec['session'], rec['end']),
                         ('N1', 'w1', 1, 'opencode-executor', 'agent-1', None))
        self.assertEqual(rec['baseline'], self.head(d))
        self.assertEqual(rec['ledger_tail_at_start'], 2)
        self.assertEqual(self.status(d)['next'], 'IN_FLIGHT')
        self.assertIn('in flight', self.fail(self.start, d, session='agent-2'))

    def test_the_record_files_are_plain_json_with_lf_endings_and_ascii_only(self):
        d = self.repo()
        self.start(d)
        path = os.path.join(d, 'specs/dev/N1/attempts/w1-1.json')
        raw = open(path, 'rb').read()
        self.assertNotIn(b'\r', raw)
        raw.decode('ascii')
        reason = chr(0x4e2d) + chr(0x6587) + ' reason'                 # non-ASCII text must be escaped, not written as UTF-8
        self.end(d, 1, 'PRODUCT_FAILURE', reason=reason)
        raw = open(path, 'rb').read()
        raw.decode('ascii')
        self.assertEqual(json.loads(raw.decode('ascii'))['end']['reason'], reason)

    def test_end_records_the_outcome_once_and_numbers_the_next_attempt(self):
        d = self.repo()
        self.start(d)
        self.end(d, 1, 'PRODUCT_FAILURE', unfinished=['tests red'])
        self.assertIn('already ended', self.fail(self.end, d, 1, 'PRODUCT_FAILURE'))
        self.assertEqual(self.status(d)['next'], 'RETRY_ALLOWED')
        self.assertEqual(self.start(d, now=10), 'specs/dev/N1/attempts/w1-2.json')

    def test_delivered_needs_a_real_commit_and_finishes_the_item(self):
        d = self.repo()
        self.start(d)
        self.assertIn('delivery', self.fail(self.end, d, 1, 'DELIVERED'))
        self.assertIn('not a commit', self.fail(self.end, d, 1, 'DELIVERED', delivery='deadbeef'))
        self.end(d, 1, 'DELIVERED', delivery=self.head(d), evidence=['evidence.txt'])
        st = self.status(d)
        self.assertEqual(st['next'], 'DELIVERED')
        self.assertIn('DELIVERED', self.fail(self.start, d, now=5))

    def test_execution_blocked_retries_grow_in_delay_and_escalate_on_the_third(self):
        d = self.repo()
        self.start(d, now=0)
        self.end(d, 1, 'EXECUTION_BLOCKED', now=100)
        st = self.status(d, now=130)
        self.assertEqual(st['next'], 'WAIT_UNTIL')
        self.assertEqual(st['earliest_retry'], self.at(100 + commander.BLOCKED_BACKOFF_S[0]).isoformat())
        self.assertIn('earliest', self.fail(self.start, d, now=130))
        self.start(d, now=100 + commander.BLOCKED_BACKOFF_S[0])
        self.end(d, 2, 'EXECUTION_BLOCKED', now=1000)
        self.assertEqual(self.status(d, now=1000 + commander.BLOCKED_BACKOFF_S[1] - 1)['next'], 'WAIT_UNTIL')
        self.start(d, now=1000 + commander.BLOCKED_BACKOFF_S[1])
        self.end(d, 3, 'EXECUTION_BLOCKED', now=5000)
        st = self.status(d, now=99999)
        self.assertEqual(st['next'], 'ESCALATE_USER')
        self.assertEqual(st['blocked_streak'], 3)
        self.assertEqual(st['consecutive_product_failures'], 0)         # blocked attempts are not product failures
        self.assertIn('USER', self.fail(self.start, d, now=99999))

    def test_three_product_failures_escalate_and_blocked_attempts_neither_count_nor_reset(self):
        d = self.repo()
        for n, outcome in enumerate(['PRODUCT_FAILURE', 'EXECUTION_BLOCKED', 'PRODUCT_FAILURE', 'PRODUCT_FAILURE'], 1):
            self.start(d, now=n * 10000)
            self.end(d, n, outcome, now=n * 10000 + 1)
            if n == 3:
                self.assertEqual(self.status(d, now=n * 10000 + 2)['consecutive_product_failures'], 2)
        st = self.status(d, now=999999)
        self.assertEqual((st['next'], st['consecutive_product_failures']), ('ESCALATE_USER', 3))

    def test_a_user_record_after_the_escalation_reopens_the_item_with_fresh_counts(self):
        d = self.repo()
        for n in (1, 2, 3):
            self.start(d, now=n * 10000)
            self.end(d, n, 'PRODUCT_FAILURE', now=n * 10000 + 1)
        self.assertEqual(self.status(d, now=99999)['next'], 'ESCALATE_USER')
        self.assertIn('ledger row', self.fail(self.start, d, now=99999, authorised_by=9))
        self.assertIn('not after', self.fail(self.start, d, now=99999, authorised_by=1))        # exists, but old
        with open(os.path.join(d, 'specs/comms/LEDGER.md'), 'ab') as fh:
            fh.write(b'| 0003 | NODE_REPORT | OPENCODE | AUDITOR | N1 | 0001 | OPEN | r |\n')
            fh.write(b'| 0004 | CHANGE_REQUEST | USER | COMMANDER | N1 | 0003 | OPEN | go on |\n')
        self.assertIn('CHANGE_REQUEST', self.fail(self.start, d, now=99999, authorised_by=3))   # wrong type
        self.start(d, now=99999, authorised_by=4)
        self.end(d, 4, 'PRODUCT_FAILURE', now=100000)
        st = self.status(d, now=200000)
        self.assertEqual((st['next'], st['consecutive_product_failures']), ('RETRY_ALLOWED', 1))

    def test_an_unknown_outcome_blocks_everything_until_it_is_reconciled(self):
        d = self.repo()
        self.start(d)
        self.end(d, 1, 'UNKNOWN', reason='exited_without_handoff')
        self.assertEqual(self.status(d)['next'], 'RECONCILE_FIRST')
        self.assertIn('RECONCILE', self.fail(self.start, d, now=50))
        rec = lambda **kw: commander.attempt_reconcile(d, node='N1', item='w1', n=1, reason='checked', now=self.at(60), **kw)
        self.assertIn('not confirmed ended', self.fail(rec, as_outcome='EXECUTION_BLOCKED', session_state='running', worktree='kept'))
        self.assertIn('UNKNOWN', self.fail(rec, as_outcome='UNKNOWN', session_state='ended', worktree='kept'))
        self.assertIn('delivery', self.fail(rec, as_outcome='DELIVERED', session_state='ended', worktree='kept'))
        rec(as_outcome='EXECUTION_BLOCKED', session_state='ended', worktree='kept')
        st = self.status(d, now=70)
        self.assertEqual((st['next'], st['blocked_streak']), ('WAIT_UNTIL', 1))
        self.assertEqual(self.start(d, now=60 + commander.BLOCKED_BACKOFF_S[0]), 'specs/dev/N1/attempts/w1-2.json')

    def test_reconciliation_appends_and_never_rewrites_the_original_end(self):
        d = self.repo()
        self.start(d)
        self.end(d, 1, 'UNKNOWN', reason='exited_without_handoff', unfinished=['half done'])
        path = os.path.join(d, 'specs/dev/N1/attempts/w1-1.json')
        before = json.loads(open(path, encoding='utf-8').read())
        commander.attempt_reconcile(d, node='N1', item='w1', n=1, as_outcome='DELIVERED', session_state='ended',
                                    worktree='clean', reason='found the commit', delivery=self.head(d), now=self.at(60))
        after = json.loads(open(path, encoding='utf-8').read())
        self.assertEqual(after['end'], before['end'])
        self.assertEqual(len(after['reconciliation']), 1)
        self.assertEqual(after['reconciliation'][0]['as'], 'DELIVERED')
        self.assertIn('head', after['reconciliation'][0]['observed'])
        self.assertEqual(self.status(d)['next'], 'DELIVERED')

    def test_inputs_are_validated(self):
        d = self.repo()
        self.assertIn('item', self.fail(self.start, d, item='../x'))
        self.assertIn('node', self.fail(self.start, d, node='a/b'))
        self.assertIn('session', self.fail(self.start, d, session='has space'))
        self.assertIn('not a commit', self.fail(self.start, d, baseline='nothere1'))
        self.start(d)
        self.assertIn('reason', self.fail(self.end, d, 1, 'PRODUCT_FAILURE', reason=''))
        self.assertIn('reason', self.fail(self.end, d, 1, 'PRODUCT_FAILURE', reason='two' + chr(10) + 'lines'))
        self.assertIn('outcome', self.fail(self.end, d, 1, 'MAYBE'))
        self.assertIn('evidence', self.fail(self.end, d, 1, 'PRODUCT_FAILURE', evidence=['../outside.txt']))
        self.assertIn('evidence', self.fail(self.end, d, 1, 'PRODUCT_FAILURE', evidence=['missing.txt']))
        self.assertIn('no attempt', self.fail(self.end, d, 7, 'PRODUCT_FAILURE'))

    def test_status_is_read_only_and_gives_the_same_answer_every_time(self):
        d = self.repo()
        self.start(d)
        self.end(d, 1, 'PRODUCT_FAILURE')

        def snapshot():
            return sorted((os.path.relpath(os.path.join(r, f), d), os.path.getmtime(os.path.join(r, f)),
                           os.path.getsize(os.path.join(r, f))) for r, _, fs in os.walk(d) for f in fs if '.git' not in r)

        before = snapshot()
        first, second = self.status(d, now=5), self.status(d, now=5)
        self.assertEqual(first, second)
        self.assertEqual(snapshot(), before)

    def test_a_damaged_record_is_a_failure_not_a_guess(self):
        d = self.repo()
        self.start(d)
        path = os.path.join(d, 'specs/dev/N1/attempts/w1-1.json')
        with open(path, 'wb') as fh:
            fh.write(bytes([0xff, 0xfe]))
        self.assertIn('cannot be read', self.fail(self.status, d))
        with open(path, 'wb') as fh:
            fh.write(b'{"n": 2, "item": "w1", "node": "N1"}')
        self.assertIn('does not match', self.fail(self.status, d))

    def test_two_sessions_cannot_both_create_the_same_attempt_number(self):
        d = self.repo()
        self.start(d)
        with mock.patch.object(commander, 'load_attempts', return_value=[]):      # the second session saw a stale directory
            self.assertIn('already exists', self.fail(self.start, d, session='agent-2'))

    # ---- gaps found by the mutation sweep of S3
    def append_rows(self, d, *rows):
        with open(os.path.join(d, 'specs/comms/LEDGER.md'), 'ab') as fh:
            for r in rows:
                fh.write((r + chr(10)).encode())

    def three_failures(self, d):
        for n in (1, 2, 3):
            self.start(d, now=n * 10000)
            self.end(d, n, 'PRODUCT_FAILURE', now=n * 10000 + 1)

    def test_authorised_by_is_refused_when_nothing_needs_authorising(self):
        d = self.repo()
        self.append_rows(d, '| 0003 | CHANGE_REQUEST | USER | COMMANDER | N1 | 0001 | OPEN | go |')
        self.assertIn('only applies', self.fail(self.start, d, authorised_by=3))
        self.start(d)
        self.end(d, 1, 'PRODUCT_FAILURE')
        self.assertIn('only applies', self.fail(self.start, d, now=10, authorised_by=3))

    def test_authorisation_must_be_a_later_change_request_on_the_same_node(self):
        d = self.repo()
        self.three_failures(d)                      # the last attempt ended with ledger tail 2
        self.append_rows(d, '| 0003 | CHANGE_REQUEST | USER | COMMANDER | N2 | 0001 | OPEN | another node |')
        self.assertIn('not after', self.fail(self.start, d, now=99999, authorised_by=2))        # equal to the tail
        self.assertIn('is on node N2', self.fail(self.start, d, now=99999, authorised_by=3))

    def test_a_decision_filed_while_the_last_attempt_ran_does_not_reopen_the_item(self):
        d = self.repo()
        for n in (1, 2):
            self.start(d, now=n * 10000)
            self.end(d, n, 'PRODUCT_FAILURE', now=n * 10000 + 1)
        self.start(d, now=30000)
        self.append_rows(d, '| 0003 | CHANGE_REQUEST | USER | COMMANDER | N1 | 0001 | OPEN | filed during attempt 3 |')
        self.end(d, 3, 'PRODUCT_FAILURE', now=30001)
        self.assertEqual(self.status(d, now=99999)['next'], 'ESCALATE_USER')
        self.assertIn('not after', self.fail(self.start, d, now=99999, authorised_by=3))
        self.append_rows(d, '| 0004 | CHANGE_REQUEST | USER | COMMANDER | N1 | 0003 | OPEN | after the escalation |')
        self.assertEqual(self.start(d, now=99999, authorised_by=4), 'specs/dev/N1/attempts/w1-4.json')

    def test_hand_edited_records_are_caught(self):
        d = self.repo()                                                    # a missing number
        self.start(d)
        self.end(d, 1, 'PRODUCT_FAILURE')
        self.start(d, now=10)
        os.remove(os.path.join(d, 'specs/dev/N1/attempts/w1-1.json'))
        self.assertIn('not consecutive', self.fail(self.status, d))
        d = self.repo()                                                    # a number not written canonically
        self.start(d)
        att = os.path.join(d, 'specs/dev/N1/attempts')
        with open(os.path.join(att, 'w1-1.json'), 'rb') as src, open(os.path.join(att, 'w1-01.json'), 'wb') as dst:
            dst.write(src.read())
        self.assertIn('not canonical', self.fail(self.status, d))
        d = self.repo()                                                    # a reconciliation on an end that was not UNKNOWN
        self.start(d)
        self.end(d, 1, 'PRODUCT_FAILURE')
        p = os.path.join(d, 'specs/dev/N1/attempts/w1-1.json')
        rec = json.loads(open(p, encoding='utf-8').read())
        rec['reconciliation'] = [{'as': 'DELIVERED', 'at': rec['end']['at']}]
        with open(p, 'wb') as fh:
            fh.write(commander.attempt_dump(rec))
        self.assertIn('malformed', self.fail(self.status, d))

    def test_reconcile_refuses_bad_input_and_a_second_reconciliation(self):
        d = self.repo()
        self.start(d)
        self.end(d, 1, 'UNKNOWN', reason='exited_without_handoff')
        rec = lambda **kw: commander.attempt_reconcile(d, node='N1', item='w1', n=1, reason='checked', now=self.at(60), **kw)
        self.assertIn('must resolve', self.fail(rec, as_outcome='UNKNOWN', session_state='ended', worktree='kept'))
        self.assertIn('worktree', self.fail(rec, as_outcome='EXECUTION_BLOCKED', session_state='ended', worktree='elsewhere'))
        rec(as_outcome='EXECUTION_BLOCKED', session_state='ended', worktree='kept')
        self.assertIn('not an unreconciled UNKNOWN', self.fail(rec, as_outcome='PRODUCT_FAILURE', session_state='ended', worktree='kept'))

    def test_a_malformed_commit_never_reaches_git(self):
        d = self.repo()
        with mock.patch.object(commander.subprocess, 'run', side_effect=AssertionError('git must not be called')):
            for bad in ('--output=x', 'not a sha', '', 'g' * 8):
                self.assertIn('is not a commit', self.fail(commander.resolve_commit, d, 'delivery', bad))

    def test_evidence_outside_the_repository_is_refused_even_when_the_file_exists(self):
        d = self.repo()
        outside = os.path.join(os.path.dirname(d), 'attempt-outside-%d.txt' % os.getpid())
        wr(outside, 'x')
        try:
            self.start(d)
            msg = self.fail(self.end, d, 1, 'PRODUCT_FAILURE', evidence=['../' + os.path.basename(outside)])
        finally:
            os.remove(outside)
        self.assertIn('outside the repository', msg)

    def test_a_node_with_no_ledger_row_cannot_get_an_attempt(self):
        d = self.repo()
        self.assertIn('no ledger row', self.fail(self.start, d, node='N9'))
        self.assertFalse(os.path.exists(os.path.join(d, 'specs', 'dev', 'N9')))

    # ---- gaps and weak validation found by the S3 audit (observations O1, O2, O4)
    def test_the_delays_are_sixty_then_three_hundred_seconds(self):
        self.assertEqual(commander.BLOCKED_BACKOFF_S, (60, 300))     # literal values, not the constant used on both sides
        d = self.repo()
        self.start(d, now=0)
        self.end(d, 1, 'EXECUTION_BLOCKED', now=1000)
        self.assertEqual(self.status(d, now=1000)['earliest_retry'], self.at(1060).isoformat())
        self.start(d, now=1060)
        self.end(d, 2, 'EXECUTION_BLOCKED', now=2000)
        self.assertEqual(self.status(d, now=2000)['earliest_retry'], self.at(2300).isoformat())
        self.assertEqual(self.status(d, now=2299)['next'], 'WAIT_UNTIL')
        self.assertEqual(self.status(d, now=2300)['next'], 'RETRY_ALLOWED')

    def test_streaks_for_mixed_histories(self):
        def history(outcomes):
            return [{'n': i, 'item': 'w1', 'node': 'N1', 'authorised_by': None, 'reconciliation': [],
                     'end': {'outcome': o, 'at': self.at(i * 10000).isoformat()}} for i, o in enumerate(outcomes, 1)]
        # (outcomes, consecutive product failures, blocked streak, next)
        cases = [('EB PF EB PF EB', 2, 1, 'RETRY_ALLOWED'), ('PF EB EB PF', 2, 0, 'RETRY_ALLOWED'),
                 ('EB EB PF EB EB', 1, 2, 'RETRY_ALLOWED'), ('PF PF EB PF', 3, 0, 'ESCALATE_USER'),
                 ('EB EB EB', 0, 3, 'ESCALATE_USER'), ('PF EB PF EB PF', 3, 0, 'ESCALATE_USER'),
                 ('PF PF DE', 0, 0, 'DELIVERED'), ('EB EB PF', 1, 0, 'RETRY_ALLOWED')]
        names = {'PF': 'PRODUCT_FAILURE', 'EB': 'EXECUTION_BLOCKED', 'DE': 'DELIVERED'}
        for seq, pf, blocked, nxt in cases:
            st = commander.attempt_state(history([names[x] for x in seq.split()]), self.at(10 ** 7))
            self.assertEqual((st['consecutive_product_failures'], st['blocked_streak'], st['next']), (pf, blocked, nxt), seq)

    def test_text_limits_and_required_fields(self):
        d = self.repo()
        self.start(d)
        self.assertIn('reason', self.fail(self.end, d, 1, 'PRODUCT_FAILURE', reason='x' * 301))
        self.assertIn('unfinished', self.fail(self.end, d, 1, 'PRODUCT_FAILURE', unfinished=['']))
        self.end(d, 1, 'UNKNOWN', reason='x' * 300)                      # exactly 300 is allowed
        rec = lambda **kw: commander.attempt_reconcile(d, node='N1', item='w1', n=1, now=self.at(60), as_outcome='EXECUTION_BLOCKED',
                                                       session_state='ended', worktree='kept', **kw)
        self.assertIn('reason', self.fail(rec, reason=''))

    def test_record_keys_are_written_sorted(self):
        d = self.repo()
        self.start(d)
        raw = open(os.path.join(d, 'specs/dev/N1/attempts/w1-1.json'), encoding='ascii').read()
        keys = json.loads(raw, object_pairs_hook=lambda pairs: [k for k, _ in pairs])
        self.assertEqual(keys, sorted(keys))

    def test_hand_edited_records_with_missing_or_odd_fields_are_rejected(self):
        def damaged(edit):
            d = self.repo()
            self.start(d)
            self.end(d, 1, 'UNKNOWN', reason='r')
            p = os.path.join(d, 'specs/dev/N1/attempts/w1-1.json')
            rec = json.loads(open(p, encoding='ascii').read())
            edit(rec)
            with open(p, 'wb') as fh:
                fh.write(commander.attempt_dump(rec))
            return self.fail(self.status, d)

        def full(rec):
            return {'as': 'EXECUTION_BLOCKED', 'session_state': 'ended', 'worktree': 'kept', 'reason': 'r', 'at': rec['end']['at'],
                    'observed': {'ledger_tail': 2}}
        edits = (lambda r: r.update(reconciliation=[{'as': 'DELIVERED', 'at': r['end']['at']}]),            # missing keys
                 lambda r: r.update(reconciliation=[dict(full(r), session_state='running')]),
                 lambda r: r.update(reconciliation=[dict(full(r), worktree='elsewhere')]),
                 lambda r: r.update(reconciliation=[dict(full(r), reason=None)]),
                 lambda r: r.update(reconciliation=[full(r), full(r)]),                                      # two entries
                 lambda r: r.update(n=1.0),
                 lambda r: r.update(authorised_by='4'),
                 lambda r: r['end'].pop('reason'),
                 lambda r: r['end'].update(outcome='DELIVERED', delivery=None),
                 lambda r: r.update(reconciliation=[dict(full(r), delivery=None, **{'as': 'DELIVERED'})]),
                 lambda r: r['end'].update(observed='abc'),
                 lambda r: r['end'].update(observed=[1]),
                 lambda r: r['end'].pop('observed'),
                 lambda r: r['end'].update(observed={}),
                 lambda r: r['end'].update(observed={'ledger_tail': True}),
                 lambda r: r['end'].update(observed={'ledger_tail': '2'}),
                 lambda r: r.update(ledger_tail_at_start='x'),
                 lambda r: r.update(ledger_tail_at_start=None),
                 lambda r: r.update(ledger_tail_at_start=True),
                 lambda r: r.pop('ledger_tail_at_start'),
                 lambda r: r.update(reconciliation=[dict(full(r), observed={'ledger_tail': None})]))
        for i, edit in enumerate(edits):
            msg = damaged(edit)
            self.assertRegex(msg, 'malformed|does not match', (i, msg))

    def test_work_items_have_independent_attempts_and_outcomes(self):
        d = self.repo()
        self.start(d, item='w1')
        self.assertEqual(self.status(d, item='w2')['next'], 'START_ALLOWED')
        self.assertEqual(self.start(d, item='w2'), 'specs/dev/N1/attempts/w2-1.json')
        self.end(d, 1, 'PRODUCT_FAILURE', item='w1')
        self.assertEqual(self.status(d, item='w1')['next'], 'RETRY_ALLOWED')
        self.assertEqual(self.status(d, item='w2')['next'], 'IN_FLIGHT')
        self.end(d, 1, 'DELIVERED', item='w2', delivery=self.head(d))
        self.assertEqual(self.status(d, item='w2')['next'], 'DELIVERED')
        self.assertEqual(self.start(d, item='w1', now=10), 'specs/dev/N1/attempts/w1-2.json')
        self.assertEqual([(r['item'], r['n']) for r in commander.load_attempts(d, 'N1')],
                         [('w1', 1), ('w1', 2), ('w2', 1)])

    def test_a_hand_edited_observation_cannot_crash_or_weaken_the_authorisation(self):
        d = self.repo()
        self.three_failures(d)
        self.append_rows(d, '| 0003 | CHANGE_REQUEST | USER | COMMANDER | N1 | 0001 | OPEN | after |')
        p = os.path.join(d, 'specs/dev/N1/attempts/w1-3.json')
        good = open(p, encoding='ascii').read()
        for edit in (lambda r: r['end'].update(observed='abc'), lambda r: r['end'].update(observed=[1]),
                     lambda r: r.update(ledger_tail_at_start='x'),
                     lambda r: (r['end'].pop('observed'), r.pop('ledger_tail_at_start'))):
            rec = json.loads(good)
            edit(rec)
            with open(p, 'wb') as fh:
                fh.write(commander.attempt_dump(rec))
            self.assertIn('malformed', self.fail(self.start, d, now=99999, authorised_by=3))

    def test_unfinished_items_of_every_attempt_stay_visible_in_status(self):
        d = self.repo()
        self.start(d)
        self.end(d, 1, 'PRODUCT_FAILURE', unfinished=['tests red', 'docs missing'])
        self.start(d, now=10)
        self.end(d, 2, 'DELIVERED', now=11, delivery=self.head(d), unfinished=['follow-up cleanup'])
        st = self.status(d, now=20)
        self.assertEqual(st['unfinished'], [{'n': 1, 'text': 'tests red'}, {'n': 1, 'text': 'docs missing'},
                                            {'n': 2, 'text': 'follow-up cleanup'}])
        import io, contextlib
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            commander.cmd_attempt(d, mock.Mock(attempt_cmd='status', node='N1', item='w1', json=False))
        self.assertIn('unfinished (attempt 1): tests red', out.getvalue())
        self.assertIn('unfinished (attempt 2): follow-up cleanup', out.getvalue())

    def test_a_hand_edited_unfinished_field_that_is_not_a_list_of_strings_is_rejected(self):
        for bad in ('text', [1], [None], {'a': 'b'}):
            d = self.repo()
            self.start(d)
            self.end(d, 1, 'PRODUCT_FAILURE', unfinished=['x'])
            p = os.path.join(d, 'specs/dev/N1/attempts/w1-1.json')
            rec = json.loads(open(p, encoding='ascii').read())
            rec['end']['unfinished'] = bad
            with open(p, 'wb') as fh:
                fh.write(commander.attempt_dump(rec))
            self.assertIn('malformed', self.fail(self.status, d), bad)

    def test_unrelated_files_in_the_attempts_directory_are_ignored(self):
        d = self.repo()
        self.start(d)
        for name in ('README.md', 'notes.txt', 'w1-x.json', 'w1.json'):
            wr(os.path.join(d, 'specs/dev/N1/attempts', name), 'x')
        self.assertEqual(self.status(d)['next'], 'IN_FLIGHT')

    def test_a_file_where_a_directory_belongs_is_a_failure_line(self):
        d = self.repo()
        os.makedirs(os.path.join(d, 'specs', 'dev', 'N1'))
        wr(os.path.join(d, 'specs', 'dev', 'N1', 'attempts'), 'x')
        self.assertIn('not a directory', self.fail(self.start, d))
        self.assertIn('not a directory', self.fail(self.status, d))
        d = self.repo()
        os.makedirs(os.path.join(d, 'specs', 'dev'))
        wr(os.path.join(d, 'specs', 'dev', 'N1'), 'x')                 # the node "directory" is a file
        self.assertIn('cannot create', self.fail(self.start, d))

    def test_the_command_line_runs_the_whole_cycle(self):
        import io, contextlib
        d = self.repo()
        base = ['--repo', d, 'attempt']

        def run(*argv):
            out, err = io.StringIO(), io.StringIO()
            with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                code = commander.main(base + list(argv))
            return code, out.getvalue(), err.getvalue()

        self.assertEqual(run('status', '--node', 'N1', '--item', 'w1')[0], 0)
        self.assertEqual(run('start', '--node', 'N1', '--item', 'w1', '--tool', 'opencode-executor', '--session', 'a1')[0], 0)
        code, out, _ = run('status', '--node', 'N1', '--item', 'w1')
        self.assertEqual(code, 2)
        self.assertIn('next: IN_FLIGHT', out)
        self.assertEqual(run('end', '--node', 'N1', '--item', 'w1', '--n', '1', '--outcome', 'DELIVERED',
                             '--reason', 'done', '--delivery', self.head(d), '--evidence', 'evidence.txt')[0], 0)
        code, out, _ = run('status', '--node', 'N1', '--item', 'w1', '--json')
        self.assertEqual((code, json.loads(out)['next']), (2, 'DELIVERED'))
        code, _, err = run('start', '--node', 'N1', '--item', 'w1', '--tool', 'x', '--session', 'a2')
        self.assertEqual(code, 1)
        self.assertIn('FAIL', err)

    def test_s6_new_ruling_or_correction_requires_state_recheck_before_retry_and_acknowledges_after_state_check(self):
        # S6 (CHANGE_REQUEST 2392): when a new NODE_RULING, SCOPE_RULING, CORRECTION, TASK_PACKAGE, FIX_PACKAGE, or
        # ACCEPTANCE_AMENDMENT arrives on the same node (or PROTOCOL) since the last attempt started (including while
        # it was running), `attempt status` reports `RECHECK_STATE` (exit 2) and `attempt start` refuses until
        # `--acknowledged-tail <id>` confirms `commander.py state <NODE>` was re-run at or after the latest governing row.
        d = self.repo()
        self.start(d, now=0)
        self.end(d, 1, 'PRODUCT_FAILURE', now=10)
        self.assertEqual(self.status(d, now=20)['next'], 'RETRY_ALLOWED')

        # Unrelated node N2 CORRECTION does NOT block N1
        self.append_rows(d, '| 0003 | CORRECTION | COMMANDER | ALL | N2 | 0001 | OPEN | other node |')
        self.assertEqual(self.status(d, now=20)['next'], 'RETRY_ALLOWED')

        # Same-node CORRECTION (row 4) after attempt 1 triggered RECHECK_STATE
        self.append_rows(d, '| 0004 | CORRECTION | COMMANDER | ALL | N1 | 0001 | OPEN | narrowed scope |')
        st = self.status(d, now=20)
        self.assertEqual(st['next'], 'RECHECK_STATE')
        self.assertEqual(st['recheck_rows'], [4])
        self.assertIn('state N1', st['reason'])

        # Starting without --acknowledged-tail or with a stale tail (< 4) or non-existent future tail is refused
        self.assertIn('RECHECK_STATE', self.fail(self.start, d, now=20))
        self.assertIn('earlier than', self.fail(self.start, d, now=20, acknowledged_tail=3))
        self.assertIn('exceeds', self.fail(self.start, d, now=20, acknowledged_tail=99))

        # F1 regression check: a governing row filed WHILE attempt 2 is running MUST also trigger RECHECK_STATE
        self.assertEqual(self.start(d, now=20, acknowledged_tail=4), 'specs/dev/N1/attempts/w1-2.json')
        self.append_rows(d, '| 0005 | CORRECTION | COMMANDER | ALL | PROTOCOL | 0004 | OPEN | mid-flight protocol rule |')
        self.end(d, 2, 'EXECUTION_BLOCKED', now=30)
        # While in RECHECK_STATE after EXECUTION_BLOCKED, earliest_retry is still visible (O2) and enforced
        st_mid = self.status(d, now=40)
        self.assertEqual(st_mid['next'], 'RECHECK_STATE')
        self.assertEqual(st_mid['recheck_rows'], [5])
        self.assertIsNotNone(st_mid['earliest_retry'])
        self.assertIn('earliest retry', self.fail(self.start, d, now=40, acknowledged_tail=5))
        # Once backoff passes, RECHECK_STATE still blocks until row 5 is acknowledged
        st2 = self.status(d, now=30 + commander.BLOCKED_BACKOFF_S[0] + 5)
        self.assertEqual(st2['next'], 'RECHECK_STATE')
        self.assertEqual(st2['recheck_rows'], [5])
        self.assertEqual(self.start(d, now=30 + commander.BLOCKED_BACKOFF_S[0] + 5, acknowledged_tail=5),
                         'specs/dev/N1/attempts/w1-3.json')

        # F2 regression check: reopening an ESCALATE_USER or DELIVERED item via --authorised-by CANNOT skip RECHECK_STATE
        d_reopen = self.repo()
        self.three_failures(d_reopen)
        self.append_rows(
            d_reopen,
            '| 0003 | CHANGE_REQUEST | USER | COMMANDER | N1 | 0002 | OPEN | reopen |',
            '| 0004 | CORRECTION | COMMANDER | ALL | N1 | 0003 | OPEN | post-cr correction |',
        )
        self.assertIn('RECHECK_STATE', self.fail(self.start, d_reopen, now=99999, authorised_by=3))
        self.assertIn('earlier than', self.fail(self.start, d_reopen, now=99999, authorised_by=3, acknowledged_tail=3))
        self.assertEqual(self.start(d_reopen, now=99999, authorised_by=3, acknowledged_tail=4),
                         'specs/dev/N1/attempts/w1-4.json')

        # F3 regression check: passing --acknowledged-tail when NOT in RECHECK_STATE is refused;
        # hand-edited acknowledged_tail (bool, <=0, or > ledger_tail_at_start) is rejected
        d_clean = self.repo()
        self.assertIn('only applies', self.fail(self.start, d_clean, now=0, acknowledged_tail=2))
        p3 = os.path.join(d, 'specs/dev/N1/attempts/w1-3.json')
        good3 = open(p3, encoding='ascii').read()
        for bad_ack in (True, 0, -1, 99999, '5'):
            rec3 = json.loads(good3)
            rec3['acknowledged_tail'] = bad_ack
            with open(p3, 'wb') as fh:
                fh.write(commander.attempt_dump(rec3))
            self.assertIn('malformed', self.fail(self.status, d), bad_ack)

        # R2-F1 regression check: hand-edited ledger_tail_at_start or observed.ledger_tail > current ledger tail is rejected
        for edit_fn in (
            lambda r: r.update(ledger_tail_at_start=99999, acknowledged_tail=99999),
            lambda r: r.update(ledger_tail_at_start=0),
            lambda r: r.update(ledger_tail_at_start=99999),
        ):
            rec3 = json.loads(good3)
            edit_fn(rec3)
            with open(p3, 'wb') as fh:
                fh.write(commander.attempt_dump(rec3))
            self.assertIn('malformed', self.fail(self.status, d))
        with open(p3, 'wb') as fh:
            fh.write(good3.encode('ascii'))

    def test_s6_three_distinct_scenarios_yield_retry_escalate_and_pause_recompute(self):
        # S6 acceptance: gateway empty reply -> WAIT_UNTIL/RETRY_ALLOWED; 3 consecutive product failures -> ESCALATE_USER;
        # mid-flight/post-attempt CORRECTION -> RECHECK_STATE.
        d1 = self.repo()
        self.start(d1, now=0)
        self.end(d1, 1, 'EXECUTION_BLOCKED', reason='gateway empty reply', now=10)
        self.assertEqual(self.status(d1, now=20)['next'], 'WAIT_UNTIL')
        self.assertEqual(self.status(d1, now=10 + commander.BLOCKED_BACKOFF_S[0])['next'], 'RETRY_ALLOWED')

        d2 = self.repo()
        self.three_failures(d2)
        self.assertEqual(self.status(d2, now=99999)['next'], 'ESCALATE_USER')

        # Mid-flight SCOPE_RULING while attempt 1 is running -> after end, status MUST be RECHECK_STATE
        d3 = self.repo()
        self.start(d3, now=0)
        self.append_rows(d3, '| 0003 | SCOPE_RULING | COMMANDER | Worker | N1 | 0001 | OPEN | updated scope |')
        self.end(d3, 1, 'PRODUCT_FAILURE', now=5)
        self.assertEqual(self.status(d3, now=10)['next'], 'RECHECK_STATE')
        self.assertEqual(self.status(d3, now=10)['recheck_rows'], [3])


class MutateCoreTests(unittest.TestCase):
    """scripts/pi-audit/mutate-core.test.mjs (S7: a mutation is KILLED only when a test failed; compile errors, timeouts,
    refusals, non-test failures and broken baselines are named for what they are). It is a node:test file, so this runs it."""

    def test_the_node_suite_passes(self):
        import shutil
        node = shutil.which('node')
        suite = os.path.join(HERE, 'pi-audit', 'mutate-core.test.mjs')
        if not node or not os.path.isfile(suite):
            self.skipTest('node or the suite is not available')
        env = {k: v for k, v in os.environ.items() if k != 'NODE_TEST_CONTEXT'}
        # node prints UTF-8 (check marks, info signs); the Windows default codec here is gbk and would drop stdout
        r = subprocess.run([node, '--test', suite], capture_output=True, text=True, encoding='utf-8', errors='replace',
                           env=env, timeout=280)
        self.assertEqual(r.returncode, 0, ((r.stdout or '') + (r.stderr or ''))[-2000:])


class StateTests(unittest.TestCase):
    """`commander.py state <NODE>` (S1): a read-only, deterministic reduction of the ledger and the message frontmatter.
    It derives nothing the records do not state: unknown results stay unknown, and a correction's effect exists only
    when an `effects:` entry declares it (`<source id>><kind>><target>`, comma separated)."""

    def repo(self, rows, files=(), node_index=None, node='N1'):
        d = tempfile.mkdtemp(prefix='cmdr-state-')
        os.makedirs(os.path.join(d, 'specs', 'comms'))
        wr(os.path.join(d, 'specs/comms/LEDGER.md'), ''.join(
            '| %04d | %s | %s | %s | %s | %s | OPEN | s |\n' % (i, typ, frm, to, nd, rep) for i, typ, frm, to, nd, rep in rows))
        for i, typ, frm, to, nd, rep, extra in files:
            lines = ['---', 'msg_id: "%04d"' % i, 'type: %s' % typ, 'from: %s' % frm, 'to: %s' % to, 'node: %s' % nd,
                     'in_reply_to: "%s"' % rep, 'created_at: "2026-11-01T00:00:00+08:00"', 'requires_response: false']
            lines += ['%s: %s' % kv for kv in extra] + ['---', 'body', '']
            wr(os.path.join(d, 'specs/comms', '%04d-%s-to-%s-%s-%s.md' % (i, frm, to, typ, nd)), chr(10).join(lines))
        if node_index:
            os.makedirs(os.path.join(d, 'specs', 'dev', node))
            wr(os.path.join(d, 'specs/dev', node, 'INDEX.md'), '# %s\n\nStatus: **`%s`**.\n' % (node, node_index))
        return d

    # a small history modelled on V2-R7aR-3: FAIL ruling 1, a dispatch 2 that a correction 3 supersedes, backfill 4
    ROWS = [(1, 'NODE_RULING', 'COMMANDER', 'ALL', 'N1', '-'), (2, 'FIX_PACKAGE', 'COMMANDER', 'OPENCODE', 'N1', 1),
            (3, 'CORRECTION', 'COMMANDER', 'OPENCODE', 'N1', 2), (4, 'CORRECTION', 'COMMANDER', 'ALL', 'N1', 3)]

    def files(self, effects4, verdict='FAIL'):
        return [(1, 'NODE_RULING', 'COMMANDER', 'ALL', 'N1', '-', [('verdict', verdict)] if verdict else []),
                (2, 'FIX_PACKAGE', 'COMMANDER', 'OPENCODE', 'N1', 1, []),
                (3, 'CORRECTION', 'COMMANDER', 'OPENCODE', 'N1', 2, []),
                (4, 'CORRECTION', 'COMMANDER', 'ALL', 'N1', 3, [('effects', effects4)] if effects4 else [])]

    def state(self, d, **kw):
        return commander.compute_state(d, 'N1', **kw)

    def test_a_failed_ruling_with_no_declared_effect_leaves_the_later_package_valid(self):
        st = self.state(self.repo(self.ROWS, self.files('')))
        self.assertEqual(st['node_state'], 'FIX_REQUIRED')
        self.assertEqual(st['effective_ruling'], {'id': 1, 'result': 'FAIL'})
        self.assertEqual(st['valid_dispatch'], [2])

    def test_a_declared_supersession_removes_the_dispatch_and_names_its_evidence(self):
        st = self.state(self.repo(self.ROWS, self.files('3>supersedes_dispatch>2')))
        self.assertEqual(st['valid_dispatch'], [])
        self.assertIn({'source': 3, 'declared_by': 4, 'kind': 'supersedes_dispatch', 'target': '2'}, st['effects'])
        self.assertTrue(any('no valid dispatch' in b and '1' in b for b in st['blockers']), st['blockers'])
        self.assertNotIn('has dispatch authority', ' '.join(st['allowed_actions']))

    def test_the_ruling_stays_binding_when_a_correction_says_so_and_unapproved_items_are_listed(self):
        eff = '3>binding_unchanged>1,3>not_approved>acceptance_budget,3>not_approved>fix_package,3>sequence>records+prototype'
        st = self.state(self.repo(self.ROWS, self.files(eff)))
        self.assertEqual(st['effective_ruling'], {'id': 1, 'result': 'FAIL'})
        self.assertEqual(st['not_approved'], ['acceptance_budget', 'fix_package'])
        self.assertEqual(st['recorded_sequence'], [{'source': 3, 'order': ['records', 'prototype']}])
        self.assertTrue(any('fix_package' in b for b in st['blockers']), st['blockers'])

    def test_an_unrecorded_ruling_result_stays_unknown_and_is_not_guessed(self):
        st = self.state(self.repo(self.ROWS, self.files('', verdict=None)))
        self.assertEqual(st['node_state'], 'RULING_UNRECORDED')
        self.assertEqual(st['effective_ruling'], {'id': 1, 'result': None})

    def test_effects_are_attributed_to_their_source_so_a_late_backfill_applies_to_an_earlier_as_of(self):
        d = self.repo(self.ROWS, self.files('3>supersedes_dispatch>2'))
        self.assertEqual(self.state(d, as_of=3)['valid_dispatch'], [])      # declared by 4, sourced at 3
        self.assertEqual(self.state(d, as_of=2)['valid_dispatch'], [2])     # source 3 is after 2: not yet in force
        self.assertEqual(self.state(d, as_of=1)['valid_dispatch'], [])      # the package itself does not exist yet

    def test_malformed_or_impossible_effects_are_problems_not_silently_ignored(self):
        for eff, want in (('9>supersedes_dispatch>2', 'source 9 is not a CORRECTION row'),
                          ('3>supersedes_dispatch>9', 'target 9 is not a ledger row'),
                          ('3>invents_things>2', 'unknown effect kind'),
                          ('nonsense', 'malformed effect entry'),
                          ('4>binding_unchanged>1', None)):
            st = self.state(self.repo(self.ROWS, self.files(eff)))
            if want:
                self.assertTrue(any(want in p for p in st['problems']), (eff, st['problems']))
            else:
                self.assertEqual(st['problems'], [], eff)

    def test_an_effect_cannot_be_declared_before_its_source_exists(self):
        files = self.files('')
        files[2] = (3, 'CORRECTION', 'COMMANDER', 'OPENCODE', 'N1', 2, [('effects', '4>binding_unchanged>1')])
        st = self.state(self.repo(self.ROWS, files))
        self.assertTrue(any('declared by 3 before its source 4' in p for p in st['problems']), st['problems'])

    def test_a_node_index_status_that_disagrees_with_the_ledger_is_reported_as_a_conflict(self):
        st = self.state(self.repo(self.ROWS, self.files('3>supersedes_dispatch>2'), node_index='IN_PROGRESS'))
        self.assertTrue(any('INDEX.md' in c and 'IN_PROGRESS' in c and 'FIX_REQUIRED' in c for c in st['conflicts']), st['conflicts'])
        st = self.state(self.repo(self.ROWS, self.files('3>supersedes_dispatch>2'), node_index='FIX_REQUIRED'))
        self.assertEqual(st['conflicts'], [])

    def test_the_command_is_deterministic_read_only_and_exits_nonzero_on_a_conflict(self):
        import io, contextlib
        d = self.repo(self.ROWS, self.files('3>supersedes_dispatch>2'), node_index='IN_PROGRESS')

        def snapshot():
            return sorted((os.path.relpath(os.path.join(r, f), d), os.path.getmtime(os.path.join(r, f)),
                           os.path.getsize(os.path.join(r, f))) for r, _, fs in os.walk(d) for f in fs)

        before, outs, codes = snapshot(), [], []
        for _ in range(2):
            buf = io.StringIO()
            with contextlib.redirect_stdout(buf):
                codes.append(commander.cmd_state(d, 'N1', None, False))
            outs.append(buf.getvalue())
        self.assertEqual(outs[0], outs[1])
        self.assertEqual(codes, [2, 2])
        self.assertIn('CONFLICT', outs[0])
        self.assertEqual(snapshot(), before)
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            commander.cmd_state(d, 'N1', None, True)
        import json
        self.assertEqual(json.loads(buf.getvalue())['node'], 'N1')

    def test_a_package_issued_before_the_effective_ruling_is_not_a_valid_dispatch(self):
        rows = [(1, 'FIX_PACKAGE', 'COMMANDER', 'OPENCODE', 'N1', '-'), (2, 'NODE_RULING', 'COMMANDER', 'ALL', 'N1', 1)]
        files = [(1, 'FIX_PACKAGE', 'COMMANDER', 'OPENCODE', 'N1', '-', []),
                 (2, 'NODE_RULING', 'COMMANDER', 'ALL', 'N1', 1, [('verdict', 'FAIL')])]
        st = self.state(self.repo(rows, files))
        self.assertEqual(st['effective_ruling'], {'id': 2, 'result': 'FAIL'})
        self.assertEqual(st['valid_dispatch'], [])        # package 1 was answered by the FAIL ruling 2

    def test_an_effect_source_must_be_a_correction_even_when_it_is_a_real_row(self):
        st = self.state(self.repo(self.ROWS, self.files('2>supersedes_dispatch>2')))      # row 2 is a FIX_PACKAGE
        self.assertTrue(any('source 2 is not a CORRECTION row' in p for p in st['problems']), st['problems'])

    def test_the_index_conflict_check_applies_to_the_current_state_only(self):
        d = self.repo(self.ROWS, self.files('3>supersedes_dispatch>2'), node_index='IN_PROGRESS')
        self.assertEqual(self.state(d, as_of=4)['conflicts'], [])          # a replay is not compared with today's INDEX
        self.assertNotEqual(self.state(d)['conflicts'], [])

    def test_output_is_identical_across_processes_and_hash_seeds(self):
        # the headline claim of S1: a fresh session gets the same answer. Python randomises str hashing per process,
        # so any set-ordering leak would show up as different bytes across seeds.
        eff = ('3>supersedes_dispatch>2,3>binding_unchanged>1,3>narrows>2,3>not_approved>b_token,3>not_approved>a_token,'
               '3>not_approved>c_token,3>sequence>x+y+z,3>withdraws_authority>1')
        d = self.repo(self.ROWS, self.files(eff))
        outs = set()
        for seed in ('0', '1', '2', '99', '12345'):
            for extra in ([], ['--json']):
                r = subprocess.run([sys.executable, '-B', os.path.join(HERE, 'commander.py'), '--repo', d, 'state', 'N1'] + extra,
                                   capture_output=True, text=True, env=dict(os.environ, PYTHONHASHSEED=seed))
                self.assertEqual(r.returncode, 0, r.stderr)
                outs.add((tuple(extra), r.stdout))
        self.assertEqual(len(outs), 2, 'one text form and one json form, whatever the hash seed')

    # ---- audit of S1 (project-auditor): claim C and D were falsified; each case below was reproduced by the auditor
    def test_non_ascii_and_huge_numbers_in_effects_are_problems_not_crashes(self):
        for eff in ('3>supersedes_dispatch>²', '3>narrows>' + '1' * 5000, '3' * 5000 + '>narrows>2', '3>narrows>'):
            st = self.state(self.repo(self.ROWS, self.files(eff)))      # must return, never raise
            self.assertTrue(st['problems'], eff[:30])

    def test_impossible_effect_targets_are_problems(self):
        for eff, want in (('3>supersedes_dispatch>1', 'is not a dispatch package'),      # row 1 is a NODE_RULING
                          ('3>supersedes_dispatch>3', 'is not earlier than its source'),
                          ('3>narrows>4', 'is not earlier than its source'),
                          ('3>withdraws_authority>4', 'is not earlier than its source')):
            st = self.state(self.repo(self.ROWS, self.files(eff)))
            self.assertTrue(any(want in p for p in st['problems']), (eff, st['problems']))

    def test_unreadable_declarations_are_reported_not_skipped(self):
        d = self.repo(self.ROWS, self.files('3>binding_unchanged>1'))
        wr(os.path.join(d, 'specs/comms/0004-ALL-to-ALL-CORRECTION-N1.md'),
           chr(10).join(['---', 'msg_id: "0004"', 'type: CORRECTION', 'node: N1', '---', 'second copy', '']))
        self.assertTrue(any('0004: expected exactly one message file, found 2' in p for p in self.state(d)['problems']))
        st = self.state(self.repo(self.ROWS, self.files('')[:3]))                          # row 4 has no file at all
        self.assertTrue(any('0004: expected exactly one message file, found 0' in p for p in st['problems']), st['problems'])
        files = self.files('')
        files[3] = (4, 'CORRECTION', 'COMMANDER', 'ALL', 'N1', 3, [('effects', '3>binding_unchanged>1'), ('effects', '3>narrows>2')])
        self.assertTrue(any('0004: duplicate effects key' in p for p in self.state(self.repo(self.ROWS, files))['problems']))
        rows = list(self.ROWS) + [(4, 'CORRECTION', 'COMMANDER', 'ALL', 'N1', 3)]
        self.assertTrue(any('duplicate ledger id 4' in p for p in self.state(self.repo(rows, self.files('')))['problems']))

    def test_token_effects_are_validated(self):
        for eff in ('3>not_approved>Bad Token', '3>not_approved>a-b', '3>sequence>a++b', '3>sequence>A+b'):
            st = self.state(self.repo(self.ROWS, self.files(eff)))
            self.assertTrue(any('malformed effect entry' in p for p in st['problems']), (eff, st['problems']))

    def test_allowed_actions_never_authorise_execution_outside_a_fix_required_node(self):
        for verdict in ('PASS', None, 'BLOCKED'):
            rows = [(1, 'NODE_RULING', 'COMMANDER', 'ALL', 'N1', '-'), (2, 'FIX_PACKAGE', 'COMMANDER', 'OPENCODE', 'N1', 1)]
            files = [(1, 'NODE_RULING', 'COMMANDER', 'ALL', 'N1', '-', [('verdict', verdict)] if verdict else []),
                     (2, 'FIX_PACKAGE', 'COMMANDER', 'OPENCODE', 'N1', 1, [])]
            st = self.state(self.repo(rows, files))
            self.assertNotIn('has dispatch authority', ' '.join(st['allowed_actions']), (verdict, st['node_state']))
        # a valid FIX_PACKAGE while the records say fix_package is not approved is not an authorisation either
        st = self.state(self.repo(self.ROWS, self.files('3>not_approved>fix_package')))
        self.assertEqual(st['valid_dispatch'], [2])
        self.assertNotIn('has dispatch authority', ' '.join(st['allowed_actions']))
        self.assertIn('fix_package is recorded as not approved', ' '.join(st['allowed_actions']))
        # and with no such statement it is the normal repair-in-flight state
        st = self.state(self.repo(self.ROWS, self.files('')))
        self.assertIn('Worker: package 2 has dispatch authority in the records', st['allowed_actions'])

    def test_not_approved_items_fold_into_one_blocker_citing_their_earliest_source(self):
        st = self.state(self.repo(self.ROWS, self.files('4>not_approved>b_item,3>not_approved>b_item,3>not_approved>a_item')))
        folded = [b for b in st['blockers'] if 'not approved' in b]
        self.assertEqual(len(folded), 1, st['blockers'])
        self.assertIn('a_item (correction 3)', folded[0])
        self.assertIn('b_item (correction 3)', folded[0])

    def test_dispatch_types_node_filter_and_evidence(self):
        rows = [(1, 'TASK_PACKAGE', 'COMMANDER', 'OPENCODE', 'N1', '-'), (2, 'SCOPE_RULING', 'COMMANDER', 'OPENCODE', 'N1', 1),
                (3, 'NODE_REPORT', 'OPENCODE', 'AUDITOR', 'N1', 1), (4, 'FIX_PACKAGE', 'COMMANDER', 'OPENCODE', 'N2', '-'),
                (5, 'NODE_RULING', 'COMMANDER', 'ALL', 'N2', 4)]
        files = [(5, 'NODE_RULING', 'COMMANDER', 'ALL', 'N2', 4, [('verdict', 'PASS')])]
        st = self.state(self.repo(rows, files))
        self.assertEqual(st['valid_dispatch'], [1])             # only TASK/FIX packages of this node count
        self.assertEqual(st['node_state'], 'NO_RULING')          # the other node's ruling is not this node's
        self.assertIn('Worker: package 1 has dispatch authority in the records', st['allowed_actions'])
        st = self.state(self.repo(self.ROWS, self.files('3>supersedes_dispatch>2,3>withdraws_authority>1')))
        self.assertEqual(st['evidence'], [1, 2, 3, 4])
        self.assertEqual(st['no_authority'], [1])

    # ---- second audit of S1, claim A: unreadable or non-encodable input must be a PROBLEM or a FAIL line, never a traceback
    def test_unreadable_message_files_are_problems_and_do_not_blind_the_command(self):
        d = self.repo(self.ROWS, self.files('3>supersedes_dispatch>2'))
        for bad in ('zzz-unrelated.md', '0003-unreadable.md'):       # the second sorts right after the real 0003 file
            with open(os.path.join(d, 'specs/comms', bad), 'wb') as fh:
                fh.write(bytes([0xff, 0xfe, 0x41]))                  # not UTF-8
        os.makedirs(os.path.join(d, 'specs/comms/folder.md'))       # a directory named *.md
        st = self.state(d)
        self.assertEqual(st['valid_dispatch'], [])                   # the readable records still decide
        self.assertTrue(any('zzz-unrelated.md cannot be read' in p for p in st['problems']), st['problems'])
        self.assertTrue(any('folder.md cannot be read' in p for p in st['problems']), st['problems'])
        # an unreadable file must be skipped, not filed under the previous file's frontmatter (round-3 audit, F2)
        self.assertFalse(any('expected exactly one message file' in p for p in st['problems']), st['problems'])

    def test_a_non_utf8_ledger_or_index_is_reported_not_raised(self):
        import io, contextlib
        d = self.repo(self.ROWS, self.files('3>supersedes_dispatch>2'), node_index='IN_PROGRESS')
        with open(os.path.join(d, 'specs/dev/N1/INDEX.md'), 'wb') as fh:
            fh.write(bytes([0xff, 0xfe]))
        st = self.state(d)
        self.assertTrue(any('INDEX.md cannot be read' in p for p in st['problems']), st['problems'])
        d2 = self.repo(self.ROWS, self.files(''))
        with open(os.path.join(d2, 'specs/comms/LEDGER.md'), 'wb') as fh:
            fh.write(bytes([0xff, 0xfe]))
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            self.assertEqual(commander.main(['--repo', d2, 'state', 'N1']), 1)
        self.assertIn('FAIL', err.getvalue())

    def test_a_console_that_cannot_encode_the_text_does_not_crash_the_report(self):
        import io, contextlib
        d = self.repo(self.ROWS, self.files('²>narrows>1'))     # superscript two: not encodable in gbk
        raw = io.BytesIO()
        console = io.TextIOWrapper(raw, encoding='gbk', errors='strict')
        with contextlib.redirect_stdout(console):
            code = commander.cmd_state(d, 'N1', None, False)
        console.flush()
        self.assertEqual(code, 2)
        self.assertIn(b'malformed effect entry', raw.getvalue())
        self.assertIn(b'\\xb2', raw.getvalue())                       # shown escaped, not dropped

    def test_a_declaring_file_of_another_type_is_reported(self):
        files = self.files('3>binding_unchanged>1')
        files[3] = (4, 'SCOPE_RULING', 'COMMANDER', 'ALL', 'N1', 3, [('effects', '3>supersedes_dispatch>2')])
        st = self.state(self.repo(self.ROWS, files))
        self.assertTrue(any('0004: file type' in p for p in st['problems']), st['problems'])
        self.assertEqual(st['valid_dispatch'], [2])                    # its effects were not taken

    def test_the_first_row_of_a_repeated_ledger_id_is_the_one_used(self):
        rows = list(self.ROWS) + [(2, 'NODE_RULING', 'COMMANDER', 'ALL', 'N1', 1)]
        st = self.state(self.repo(rows, self.files('')))
        self.assertEqual(st['valid_dispatch'], [2])                    # row 2 stays the FIX_PACKAGE; the later duplicate is ignored
        self.assertTrue(any('duplicate ledger id 2' in p for p in st['problems']), st['problems'])

    def test_a_ruled_node_never_prints_the_not_approved_package_line(self):
        rows = [(1, 'NODE_RULING', 'COMMANDER', 'ALL', 'N1', '-'), (2, 'FIX_PACKAGE', 'COMMANDER', 'OPENCODE', 'N1', 1),
                (3, 'CORRECTION', 'COMMANDER', 'ALL', 'N1', 2)]
        files = [(1, 'NODE_RULING', 'COMMANDER', 'ALL', 'N1', '-', [('verdict', 'PASS')]),
                 (2, 'FIX_PACKAGE', 'COMMANDER', 'OPENCODE', 'N1', 1, []),
                 (3, 'CORRECTION', 'COMMANDER', 'ALL', 'N1', 2, [('effects', '3>not_approved>fix_package')])]
        st = self.state(self.repo(rows, files))
        self.assertEqual(st['node_state'], 'PASS_RULED')
        self.assertEqual(st['allowed_actions'], ['COMMANDER: read the records; the next action is not derived here'])

    def test_the_two_preserved_originals_are_protected_from_line_ending_conversion(self):
        # Verify .gitattributes enforces LF on specs/** and protects any preserved SHA-pinned originals present in the repo.
        root = os.path.abspath(os.path.join(HERE, '..'))
        ga = os.path.join(root, '.gitattributes')
        if not os.path.isfile(ga) or not os.path.isdir(os.path.join(root, '.git')):
            self.skipTest('not running inside the real repository')
        lines = [ln.strip() for ln in open(ga, encoding='utf-8').read().splitlines()]
        self.assertIn('specs/** text eol=lf', lines)
        for path in ('specs/dev/DEV-2370/CHANGE_REQUEST.md', 'specs/dev/DEV-2371/FIX_PACKAGE.md'):
            if os.path.isfile(os.path.join(root, path)):
                self.assertIn(path + ' -text', lines)

    def test_a_package_declared_to_carry_no_authority_is_not_a_valid_dispatch(self):
        # audit of S1: withdraws_authority was declared but unused. Its target here is the FIX_PACKAGE (row 2).
        st = self.state(self.repo(self.ROWS, self.files('3>withdraws_authority>2')))
        self.assertEqual(st['no_authority'], [2])
        self.assertEqual(st['valid_dispatch'], [])
        self.assertNotIn('has dispatch authority', ' '.join(st['allowed_actions']))

    def test_problems_and_conflicts_decide_the_exit_code_independently(self):
        import io, contextlib
        for eff, index, want in (('nonsense', None, 2), ('3>supersedes_dispatch>2', 'IN_PROGRESS', 2), ('', 'IN_PROGRESS', 0), ('', None, 0)):
            d = self.repo(self.ROWS, self.files(eff), node_index=index)
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(commander.cmd_state(d, 'N1', None, False), want, (eff, index))

    def test_index_check_only_compares_a_fix_required_node_with_no_repair_in_flight(self):
        # repair in flight: FIX_REQUIRED plus a valid package is the normal state, INDEX says IN_PROGRESS: no conflict
        d = self.repo(self.ROWS, self.files(''), node_index='IN_PROGRESS')
        self.assertEqual(self.state(d)['valid_dispatch'], [2])
        self.assertEqual(self.state(d)['conflicts'], [])
        # no valid package left: the same INDEX is stale
        d = self.repo(self.ROWS, self.files('3>supersedes_dispatch>2'), node_index='IN_PROGRESS')
        self.assertNotEqual(self.state(d)['conflicts'], [])
        # other states are not compared at all
        rows = [(1, 'NODE_RULING', 'COMMANDER', 'ALL', 'N1', '-')]
        d = self.repo(rows, [(1, 'NODE_RULING', 'COMMANDER', 'ALL', 'N1', '-', [('verdict', 'PASS')])], node_index='IN_PROGRESS')
        self.assertEqual(self.state(d)['conflicts'], [])

    def test_real_history_replayed_to_2373_after_the_effects_backfill(self):
        # CHANGE_REQUEST 2376 / audit brief: 2371 has lost dispatch effect, 2369's FAIL is still in force, the 15 s
        # budget is not approved, and the recorded order is: correct the records, then the isolated prototype.
        root = os.path.abspath(os.path.join(HERE, '..'))
        led = os.path.join(root, 'specs', 'comms', 'LEDGER.md')
        if not os.path.isfile(led) or not os.path.isdir(os.path.join(root, '.git')):
            self.skipTest('not running inside the real repository')
        text = open(led, encoding='utf-8').read()
        backfills = [os.path.join(root, 'specs', 'comms', n) for n in sorted(os.listdir(os.path.join(root, 'specs', 'comms')))
                     if n.startswith('2382-')]
        if '| 2373 |' not in text or not backfills or not commander.parse_frontmatter(
                open(backfills[0], encoding='utf-8').read()).get('effects'):
            self.skipTest('effects backfill not present')
        st = commander.compute_state(root, 'V2-R7aR-3', as_of=2373)
        self.assertEqual(st['effective_ruling'], {'id': 2369, 'result': 'FAIL'})
        self.assertNotIn(2371, st['valid_dispatch'])
        self.assertIn('acceptance_budget', st['not_approved'])
        order = [o for s in st['recorded_sequence'] for o in s['order']]
        self.assertLess(order.index('correct_records'), order.index('isolated_prototype'))
        self.assertLess(order.index('isolated_prototype'), order.index('final_requirements'))


class DeliveryAcceptanceTests(unittest.TestCase):
    """S4 (CHANGE_REQUEST 2376 supplement): `state` shows delivery (from attempt records) and acceptance (from the
    NODE_RULING and the AUDIT_VERDICT it cites) as two separate things. A delivered item is not an accepted node."""

    T0 = datetime.datetime(2026, 11, 7, 12, 0, 0, tzinfo=datetime.timezone(datetime.timedelta(hours=8)))

    def repo(self, rows, files):
        d = StateTests.repo(None, rows, files)
        for cmd in (('init', '-q'), ('config', 'user.email', 't@t'), ('config', 'user.name', 't'), ('add', '-A'), ('commit', '-q', '-m', 'base')):
            sh(d, 'git', *cmd)
        return d

    def head(self, d):
        return subprocess.run(['git', 'rev-parse', 'HEAD'], cwd=d, capture_output=True, text=True).stdout.strip()

    def ledger(self, with_audit_basis=True):
        rows = [(1, 'AUDIT_VERDICT', 'AUDITOR', 'COMMANDER', 'N1', '-'),
                (2, 'NODE_RULING', 'COMMANDER', 'ALL', 'N1', 1 if with_audit_basis else '-')]
        files = [(1, 'AUDIT_VERDICT', 'AUDITOR', 'COMMANDER', 'N1', '-', [('verdict', 'PASS')]),
                 (2, 'NODE_RULING', 'COMMANDER', 'ALL', 'N1', 1 if with_audit_basis else '-', [('verdict', 'DONE')])]
        return rows, files

    def test_a_delivered_item_does_not_make_the_node_accepted(self):
        rows, files = self.ledger()
        d = self.repo(rows[:1], files[:1])                      # an audit verdict exists, no ruling yet
        commander.attempt_start(d, 'N1', 'w1', 'opencode-executor', 'a1', now=self.T0)
        commander.attempt_end(d, 'N1', 'w1', 1, 'DELIVERED', 'done', delivery=self.head(d), now=self.T0)
        st = commander.compute_state(d, 'N1')
        self.assertEqual(st['delivery'], [{'item': 'w1', 'attempts': 1, 'last_outcome': 'DELIVERED'}])
        self.assertEqual(st['node_state'], 'NO_RULING')
        self.assertEqual(st['acceptance'], {'ruling': None, 'audit_basis': None})

    def test_acceptance_names_the_audit_verdict_the_ruling_cites(self):
        rows, files = self.ledger()
        st = commander.compute_state(self.repo(rows, files), 'N1')
        self.assertEqual(st['acceptance'], {'ruling': {'id': 2, 'result': 'DONE'}, 'audit_basis': {'id': 1, 'result': 'PASS'}})
        self.assertIn(1, st['evidence'])

    def test_a_ruling_that_cites_no_audit_verdict_shows_no_basis(self):
        rows, files = self.ledger(with_audit_basis=False)
        st = commander.compute_state(self.repo(rows, files), 'N1')
        self.assertEqual(st['acceptance']['audit_basis'], None)
        self.assertEqual(st['acceptance']['ruling']['id'], 2)

    def test_a_blocked_attempt_is_a_delivery_fact_and_leaves_acceptance_alone(self):
        rows, files = self.ledger()
        d = self.repo(rows[:1], files[:1])
        commander.attempt_start(d, 'N1', 'w1', 'opencode-executor', 'a1', now=self.T0)
        commander.attempt_end(d, 'N1', 'w1', 1, 'EXECUTION_BLOCKED', 'gateway empty reply', now=self.T0)
        commander.attempt_start(d, 'N1', 'w2', 'opencode-executor', 'a2', now=self.T0)
        st = commander.compute_state(d, 'N1')
        self.assertEqual([(x['item'], x['last_outcome']) for x in st['delivery']], [('w1', 'EXECUTION_BLOCKED'), ('w2', 'IN_FLIGHT')])
        self.assertEqual(st['node_state'], 'NO_RULING')

    def test_an_as_of_query_does_not_derive_delivery_and_a_damaged_record_is_a_problem(self):
        rows, files = self.ledger()
        d = self.repo(rows, files)
        commander.attempt_start(d, 'N1', 'w1', 'opencode-executor', 'a1', now=self.T0)
        self.assertIsNone(commander.compute_state(d, 'N1', as_of=2)['delivery'])
        with open(os.path.join(d, 'specs/dev/N1/attempts/w1-1.json'), 'wb') as fh:
            fh.write(b'{}')
        st = commander.compute_state(d, 'N1')
        self.assertEqual(st['delivery'], [])
        self.assertTrue(any('does not match' in p for p in st['problems']), st['problems'])

    def test_the_text_output_labels_the_two_separately(self):
        import io, contextlib
        rows, files = self.ledger()
        d = self.repo(rows, files)
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            commander.cmd_state(d, 'N1', None, False)
        text = out.getvalue()
        self.assertIn('acceptance: ruling 2 DONE; audit basis 1 PASS', text)
        self.assertIn('delivery: no attempt records', text)
        out = io.StringIO()
        d = self.repo(*[x[:1] for x in self.ledger()])
        commander.attempt_start(d, 'N1', 'w1', 'opencode-executor', 'a1', now=self.T0)
        with contextlib.redirect_stdout(out):
            commander.cmd_state(d, 'N1', None, False)
        self.assertIn('delivery: w1 IN_FLIGHT (1 attempt)', out.getvalue())
        self.assertIn('acceptance: no NODE_RULING', out.getvalue())


class WatchTests(unittest.TestCase):
    def snap_seq(self, items):
        it = iter(items)
        return lambda: next(it)

    @staticmethod
    def snap(pids=('1',), sig='a', head='h', tail=2, dirty=1):
        return {'at': 'x', 'pids': list(pids), 'head': head, 'ledger_tail': tail, 'dirty_entries': dirty,
                'added': 3, 'removed': 1, 'signature': sig}

    def run_watch(self, d, snaps, stall=20, clock_values=None, max_ticks=50):
        import io, contextlib
        clock_iter = iter(clock_values) if clock_values else None
        clock = (lambda: next(clock_iter)) if clock_iter else (lambda: 0)
        log = os.path.join(d, 'watch.jsonl')
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            code = commander.cmd_watch(d, 'N1', interval=1, stall_minutes=stall, snap=self.snap_seq(snaps),
                                       sleep=lambda s: None, clock=clock, log_path=log, max_ticks=max_ticks)
        return code, buf.getvalue(), log

    def test_returns_0_when_a_node_report_row_for_the_node_appears(self):
        d = make_repo()
        first = self.snap()
        def appending():
            yield first
            with open(os.path.join(d, 'specs/comms/LEDGER.md'), 'a') as fh:
                fh.write('| 0003 | NODE_REPORT | OPENCODE | AUDITOR | N1 | 0001 | OPEN | done |\n')
            yield self.snap(tail=3)
        gen = appending()
        import io, contextlib
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            code = commander.cmd_watch(d, 'N1', interval=1, stall_minutes=20, snap=lambda: next(gen),
                                       sleep=lambda s: None, clock=lambda: 0, log_path=os.path.join(d, 'w.jsonl'))
        self.assertEqual(code, 0)
        self.assertIn('WATCH report', buf.getvalue())

    def test_a_node_report_for_another_node_or_an_older_id_does_not_count(self):
        d = make_repo()           # the base ledger already has a NODE_REPORT for N1 at id 2
        code, out, _ = self.run_watch(d, [self.snap(), self.snap(pids=[])])
        self.assertEqual(code, 1, out)
        self.assertIn('WATCH exited', out)

    def test_returns_1_when_the_executor_is_gone_without_a_report(self):
        d = make_repo()
        code, out, log = self.run_watch(d, [self.snap(), self.snap(pids=[])])
        self.assertEqual(code, 1)
        lines = open(log, encoding='utf-8').read().strip().split('\n')
        self.assertEqual(len(lines), 2)
        self.assertEqual(__import__('json').loads(lines[0])['node'], 'N1')

    def test_returns_2_only_when_alive_and_unchanged_for_the_stall_window(self):
        d = make_repo()
        # clock: start 0, then 600 s, then 1300 s: the window is 20 min = 1200 s
        snaps = [self.snap(), self.snap(), self.snap()]
        code, out, _ = self.run_watch(d, snaps, clock_values=[0, 600, 1300])
        self.assertEqual(code, 2, out)
        self.assertIn('WATCH stalled', out)

    def test_any_change_resets_the_stall_clock(self):
        d = make_repo()
        snaps = [self.snap(sig='a'), self.snap(sig='b'), self.snap(sig='b'), self.snap(pids=[])]
        code, out, _ = self.run_watch(d, snaps, clock_values=[0, 1000, 1500, 2000])
        self.assertEqual(code, 1, out)          # 'b' appeared at 1000, so 1500 and 2000 are within 1200 s of it

    def test_a_new_commit_counts_as_change(self):
        d = make_repo()
        snaps = [self.snap(head='h1'), self.snap(head='h2'), self.snap(head='h2', pids=[])]
        code, out, _ = self.run_watch(d, snaps, clock_values=[0, 1300, 1301])
        self.assertEqual(code, 1, out)

    def test_real_snapshot_reads_a_git_repository(self):
        d = make_repo()
        sh(d, 'git', 'init', '-q')
        sh(d, 'git', 'config', 'user.email', 't@t')
        sh(d, 'git', 'config', 'user.name', 't')
        sh(d, 'git', 'add', '-A')
        sh(d, 'git', 'commit', '-q', '-m', 'base')
        s1 = commander.watch_snapshot(d)
        wr(os.path.join(d, 'new.txt'), 'x')
        s2 = commander.watch_snapshot(d)
        self.assertNotEqual(s1['signature'], s2['signature'])
        self.assertEqual(s1['ledger_tail'], 2)
        self.assertEqual(s2['dirty_entries'], s1['dirty_entries'] + 1)


from test_dispatch_subagent import DispatchSubagentTests  # noqa: E402,F401


class PlanCheckTests(unittest.TestCase):
    """S2 (CHANGE_REQUEST 2392): read-only Planner proposal validation (`check-plan`).
    Four required inputs, five required fields per work item, and numeric thresholds (digits + unit)
    not present in the cited approved requirement messages must carry `PENDING_USER`."""

    def make_plan_repo(self):
        rows = [
            (2362, 'FIX_PACKAGE', 'COMMANDER', 'OPENCODE', 'V2-R7aR-3', '2356'),
            (2369, 'NODE_RULING', 'COMMANDER', 'ALL', 'V2-R7aR-3', '2368'),
            (2372, 'CORRECTION', 'COMMANDER', 'OPENCODE', 'V2-R7aR-3', '2371'),
            (2373, 'CORRECTION', 'COMMANDER', 'ALL', 'V2-R7aR-3', '2372'),
            (2374, 'CHANGE_REQUEST', 'USER', 'COMMANDER', 'PROTOCOL', '2373'),
        ]
        files = [
            (2362, 'FIX_PACKAGE', 'COMMANDER', 'OPENCODE', 'V2-R7aR-3', '2356', []),
            (2369, 'NODE_RULING', 'COMMANDER', 'ALL', 'V2-R7aR-3', '2368', [('verdict', 'FAIL')]),
            (2372, 'CORRECTION', 'COMMANDER', 'OPENCODE', 'V2-R7aR-3', '2371', []),
            (2373, 'CORRECTION', 'COMMANDER', 'ALL', 'V2-R7aR-3', '2372', [('effects', '2373>not_approved>acceptance_budget')]),
            (2374, 'CHANGE_REQUEST', 'USER', 'COMMANDER', 'PROTOCOL', '2373', []),
        ]
        d = StateTests.repo(None, rows, files)
        p2362 = os.path.join(d, 'specs/comms/2362-COMMANDER-to-OPENCODE-FIX_PACKAGE-V2-R7aR-3.md')
        with open(p2362, 'a', encoding='utf-8') as fh:
            fh.write('\nRun load matrix under 24 busy processes. Resource guard requires 2048 MiB AvailableBytes.\n')
        p2369 = os.path.join(d, 'specs/comms/2369-COMMANDER-to-ALL-NODE_RULING-V2-R7aR-3.md')
        with open(p2369, 'a', encoding='utf-8') as fh:
            fh.write('\nR4-09 failed.\n```markdown\nDelivered hosts produce 15 s named HANG.\n```\n')
        p2373 = os.path.join(d, 'specs/comms/2373-COMMANDER-to-ALL-CORRECTION-V2-R7aR-3.md')
        with open(p2373, 'a', encoding='utf-8') as fh:
            fh.write('\nNot approved by this record:\n'
                     '- No acceptance budget is approved. The candidate values discussed for the prototype '
                     '(15 s live dispatch for both registered hosts, 122 s overall) remain exploratory and unapproved.\n')
        return d

    def valid_plan(self):
        return {
            'node': 'V2-R7aR-3',
            'inputs': {
                'scope': 'Isolated prototype for combined R5-A/R5-B before final implementation requirements',
                'approved_requirements': [
                    {'msg_id': 2362, 'summary': 'Load matrix 24 busy processes and 2048 MiB resource guard'},
                    {'msg_id': 2369, 'summary': 'R4-09 / R4-08 fourth-round FAIL baseline'},
                    {'msg_id': 2373, 'summary': 'Complete R5 redo then isolated prototype before final requirements'},
                ],
                'forbidden_paths': ['crates/yu-core/src/**', 'specs/v2/**', 'specs/PROJECT_INDEX.md'],
                'pending_user_questions': [
                    'PENDING_USER: whether 15 s live dispatch budget and 122 s overall budget become final acceptance standards'
                ],
            },
            'work_items': [
                {
                    'id': 'w1-prototype',
                    'requirement_ids': [2362, 2369, 2373],
                    'preconditions': 'specs/comms/2373-COMMANDER-to-ALL-CORRECTION-V2-R7aR-3.md is recorded and 2048 MiB RAM is free',
                    'observable_result': 'Prototype logs phase elapsed time under 24 processes against candidate 15 seconds [PENDING_USER] budget',
                    'failure_example': 'Phase elapsed exceeds candidate 15s (PENDING_USER) or 122s PENDING_USER without emitting diagnostic trace',
                    'evidence': 'Prototype raw JSON log and deterministic replay exit code in scratch directory',
                }
            ],
        }

    def write_plan(self, d, plan, name='plan.json'):
        p = os.path.join(d, name)
        with open(p, 'w', encoding='utf-8') as fh:
            json.dump(plan, fh, indent=2)
        return p

    def test_valid_v2_r7ar3_plan_with_pending_user_15s_passes(self):
        d = self.make_plan_repo()
        p = self.write_plan(d, self.valid_plan())
        res = commander.check_plan(d, p)
        self.assertEqual(res['problems'], [])
        self.assertEqual(commander.main(['--repo', d, 'check-plan', p]), 0)

    def test_v2_r7ar3_unapproved_15s_budget_without_pending_user_is_rejected(self):
        """S2 acceptance: even though '15 s' appears inside 2373's 'Not approved' paragraph,
        using '15 seconds' or '15s' or '15 秒' without PENDING_USER MUST fail check-plan,
        and a single PENDING_USER on one threshold cannot silently cover a second unmarked threshold."""
        d = self.make_plan_repo()
        for phrase in ('15 seconds', '15s', '15 秒', '122 s'):
            plan = self.valid_plan()
            plan['work_items'][0]['observable_result'] = 'Dispatch finishes within %s budget' % phrase
            plan['work_items'][0]['failure_example'] = 'Process crashes with exit code 1'
            p = self.write_plan(d, plan)
            res = commander.check_plan(d, p)
            self.assertTrue(any('PENDING_USER' in prob for prob in res['problems']), (phrase, res['problems']))
            self.assertEqual(commander.main(['--repo', d, 'check-plan', p]), 2)
        plan2 = self.valid_plan()
        plan2['work_items'][0]['observable_result'] = 'Finishes within 15s (PENDING_USER) and 300s overall'
        res2 = commander.check_plan(d, self.write_plan(d, plan2))
        self.assertTrue(any('300s' in prob for prob in res2['problems']), res2['problems'])
        self.assertEqual(commander._canon_num('10.0'), '10')
        self.assertEqual(commander._canon_num('0.0'), '0')

    def test_non_authoritative_node_report_cannot_be_cited_as_approved_requirement(self):
        rows = [
            (1, 'TASK_PACKAGE', 'COMMANDER', 'Worker', 'N1', '-'),
            (2, 'NODE_REPORT', 'Worker', 'AUDITOR', 'N1', '0001'),
        ]
        files = [
            (1, 'TASK_PACKAGE', 'COMMANDER', 'Worker', 'N1', '-', []),
            (2, 'NODE_REPORT', 'Worker', 'AUDITOR', 'N1', '0001', []),
        ]
        d = StateTests.repo(None, rows, files)
        with open(os.path.join(d, 'specs/comms/0002-Worker-to-AUDITOR-NODE_REPORT-N1.md'), 'a', encoding='utf-8') as fh:
            fh.write('\nWorker self-claimed 15s budget.\n')
        plan = self.valid_plan()
        plan['node'] = 'N1'
        plan['inputs']['approved_requirements'] = [{'msg_id': 2, 'summary': 'worker report'}]
        plan['work_items'][0]['requirement_ids'] = [2]
        res = commander.check_plan(d, self.write_plan(d, plan))
        self.assertTrue(any('NODE_REPORT' in prob for prob in res['problems']), res['problems'])

    def test_approved_numeric_threshold_from_non_negated_requirement_needs_no_mark(self):
        """2048 MiB and 24 processes appear in approved non-negated text of 2369, so they pass without PENDING_USER;
        identifiers like R4-09, V2-R7aR-3, msg 2369, sha256 or paths are not false-flagged as thresholds."""
        d = self.make_plan_repo()
        plan = self.valid_plan()
        plan['work_items'][0]['observable_result'] = (
            'Under 24 busy processes with 2048 MiB free, R4-09 diagnostic runs on V2-R7aR-3 (msg 2369)')
        plan['work_items'][0]['failure_example'] = 'Fails R4-09 check in crates/yu-core/tests/v2_r7ar_3.rs'
        p = self.write_plan(d, plan)
        res = commander.check_plan(d, p)
        self.assertEqual(res['problems'], [])

    def test_mutation_removing_any_required_input_or_work_item_field_fails(self):
        """S2 acceptance (mutation sensitivity): dropping any of the 4 inputs or 5 work-item fields fails."""
        d = self.make_plan_repo()
        for key in ('scope', 'approved_requirements', 'forbidden_paths', 'pending_user_questions'):
            plan = self.valid_plan()
            del plan['inputs'][key]
            res = commander.check_plan(d, self.write_plan(d, plan))
            self.assertTrue(res['problems'], key)
        for field in ('id', 'requirement_ids', 'preconditions', 'observable_result', 'failure_example', 'evidence'):
            plan = self.valid_plan()
            del plan['work_items'][0][field]
            res = commander.check_plan(d, self.write_plan(d, plan))
            self.assertTrue(res['problems'], field)
            plan2 = self.valid_plan()
            plan2['work_items'][0][field] = [] if field == 'requirement_ids' else '   '
            res2 = commander.check_plan(d, self.write_plan(d, plan2))
            self.assertTrue(res2['problems'], field)

    def test_uncited_wrong_node_or_superseded_requirement_id_is_rejected(self):
        d = self.make_plan_repo()
        # Requirement id not in inputs.approved_requirements
        plan = self.valid_plan()
        plan['work_items'][0]['requirement_ids'] = [9999]
        self.assertTrue(commander.check_plan(d, self.write_plan(d, plan))['problems'])
        # Requirement id on a different node (2374 is PROTOCOL, not V2-R7aR-3 — Wait: PROTOCOL or node? Test non-existent 9999 and another node N2)
        rows = [(1, 'TASK_PACKAGE', 'COMMANDER', 'Worker', 'N1', '-'),
                (2, 'TASK_PACKAGE', 'COMMANDER', 'Worker', 'N2', '-')]
        files = [(1, 'TASK_PACKAGE', 'COMMANDER', 'Worker', 'N1', '-', []),
                 (2, 'TASK_PACKAGE', 'COMMANDER', 'Worker', 'N2', '-', [])]
        d2 = StateTests.repo(None, rows, files)
        plan2 = self.valid_plan()
        plan2['node'] = 'N1'
        plan2['inputs']['approved_requirements'] = [{'msg_id': 2, 'summary': 'wrong node'}]
        plan2['work_items'][0]['requirement_ids'] = [2]
        plan2['work_items'][0]['preconditions'] = 'ready'
        plan2['work_items'][0]['observable_result'] = 'done'
        plan2['work_items'][0]['failure_example'] = 'fails'
        self.assertTrue(commander.check_plan(d2, self.write_plan(d2, plan2))['problems'])

    def test_withdrawn_or_superseded_message_cannot_be_cited_as_approved_requirement(self):
        rows = [
            (1, 'CHANGE_REQUEST', 'USER', 'COMMANDER', 'N1', '-'),
            (2, 'CORRECTION', 'COMMANDER', 'ALL', 'N1', '0001'),
        ]
        files = [
            (1, 'CHANGE_REQUEST', 'USER', 'COMMANDER', 'N1', '-', []),
            (2, 'CORRECTION', 'COMMANDER', 'ALL', 'N1', '0001', [('effects', '2>withdraws_authority>1')]),
        ]
        d = StateTests.repo(None, rows, files)
        plan = self.valid_plan()
        plan['node'] = 'N1'
        plan['inputs']['approved_requirements'] = [{'msg_id': 1, 'summary': 'withdrawn CR'}]
        plan['work_items'][0]['requirement_ids'] = [1]
        plan['work_items'][0]['preconditions'] = 'ready'
        plan['work_items'][0]['observable_result'] = 'done'
        plan['work_items'][0]['failure_example'] = 'fails'
        res = commander.check_plan(d, self.write_plan(d, plan))
        self.assertTrue(any('withdrawn' in p or 'superseded' in p for p in res['problems']), res['problems'])

    def test_malformed_json_non_utf8_and_odd_types_never_traceback(self):
        d = self.make_plan_repo()
        bad = os.path.join(d, 'bad.json')
        with open(bad, 'wb') as fh:
            fh.write(b'\xff\xfe{not utf8')
        self.assertEqual(commander.main(['--repo', d, 'check-plan', bad]), 1)
        with open(bad, 'w', encoding='utf-8') as fh:
            fh.write('{not valid json')
        self.assertEqual(commander.main(['--repo', d, 'check-plan', bad]), 1)
        # F5 regression: deeply nested JSON must return clean rc 1, never RecursionError traceback
        with open(bad, 'w', encoding='utf-8') as fh:
            fh.write('[' * 20000 + ']' * 20000)
        self.assertEqual(commander.main(['--repo', d, 'check-plan', bad]), 1)
        for odd in ([], 'str', 123, {'node': True, 'inputs': [], 'work_items': {}}):
            p = self.write_plan(d, odd)
            res = commander.check_plan(d, p)
            self.assertTrue(res['problems'], odd)
            self.assertEqual(commander.main(['--repo', d, 'check-plan', p]), 2)

    def test_unicode_ranges_postfix_marker_unknown_keys_and_negated_sources(self):
        """Regression suite for S2 round-1 audit F1-F4 and O1-O2."""
        d = self.make_plan_repo()
        # F1 + R2-F1: Unicode digits, fullwidth, ranges, slash lists, glued tokens, traditional Chinese,
        # CJK classifiers + modifiers (15 个进程, 3 個執行緒, 5 个空闲线程), negative sci notation (1e-3 s), days, multi-word gap
        for tok in ('١٥ s', '１５秒', '15ｓ', '15-20 s', '15/30 s', 'budget15s',
                    '15 分鐘', '2 小時', '3 輪', '15 分', '15 days', '15 wall clock seconds',
                    '1e1 s', '1e-3 s', '15 个进程', '16 个忙碌进程', '3 個執行緒'):
            plan = self.valid_plan()
            plan['work_items'][0]['observable_result'] = 'Dispatch finishes within ' + tok
            plan['work_items'][0]['failure_example'] = 'Process crashes'
            res = commander.check_plan(d, self.write_plan(d, plan))
            self.assertTrue(any('PENDING_USER' in p for p in res['problems']), (tok, res['problems']))
        self.assertEqual(commander.extract_numeric_thresholds('24 个忙碌进程'), [(('24', 'processes'), '24 个忙碌进程', False)])
        self.assertEqual(commander.extract_numeric_thresholds('1e-3 s'), [(('0.001', 's'), '1e-3 s', False)])
        # F2: postfix-only marker: a single PENDING_USER between two numbers never marks the second number
        for expr in ('within 15s PENDING_USER 300s overall', '15s - PENDING_USER - 300s'):
            plan = self.valid_plan()
            plan['work_items'][0]['observable_result'] = expr
            res = commander.check_plan(d, self.write_plan(d, plan))
            self.assertTrue(any('300s' in p for p in res['problems']), (expr, res['problems']))
        # F3: unknown keys and scope/summary thresholds are rejected
        plan_uk = self.valid_plan()
        plan_uk['work_items'][0]['acceptance_budget'] = 'finish within 15 s'
        self.assertTrue(any('unknown key' in p for p in commander.check_plan(d, self.write_plan(d, plan_uk))['problems']))
        plan_sc = self.valid_plan()
        plan_sc['inputs']['scope'] = 'Prototype must finish within 15 s'
        self.assertTrue(any('inputs.scope' in p for p in commander.check_plan(d, self.write_plan(d, plan_sc))['problems']))
        # O1 & O2: duplicate requirement_ids and unmentioned PENDING_USER thresholds in pending_user_questions
        plan_dup = self.valid_plan()
        plan_dup['work_items'][0]['requirement_ids'] = [2362, 2362, 2373]
        self.assertTrue(any('duplicate' in p for p in commander.check_plan(d, self.write_plan(d, plan_dup))['problems']))
        plan_q = self.valid_plan()
        plan_q['inputs']['pending_user_questions'] = ['PENDING_USER: whether 15 s is approved']  # omits 122 s!
        self.assertTrue(any('122s' in p for p in commander.check_plan(d, self.write_plan(d, plan_q))['problems']))
        # F4: rejected/declined/refused/quoted/candidate/CRLF-fenced numbers in source CR are NOT treated as approved
        rows = [(1, 'CHANGE_REQUEST', 'USER', 'COMMANDER', 'N1', '-')]
        files = [(1, 'CHANGE_REQUEST', 'USER', 'COMMANDER', 'N1', '-', [])]
        d2 = StateTests.repo(None, rows, files)
        p1 = os.path.join(d2, 'specs/comms/0001-USER-to-COMMANDER-CHANGE_REQUEST-N1.md')
        with open(p1, 'rb') as fh:
            hdr = fh.read().decode('utf-8')
        neg_body = (
            hdr + '\r\n'
            'USER rejected the 4096 MiB guard.\r\n'
            'The 8 processes matrix was declined.\r\n'
            'A 50% budget was refused.\r\n'
            'This record does not approve 64 MiB.\r\n'
            '7 workers 被否决。\r\n'
            '9 threads 已駁回\r\n'
            '> Quoted proposal: 12 processes\r\n'
            'Candidate 5 attempts, to be confirmed by USER later.\r\n'
            '   ```markdown\r\n'
            '   Approved 999 MiB inside indented CRLF fence.\r\n'
            '   ```\r\n'
        )
        with open(p1, 'wb') as fh:
            fh.write(neg_body.encode('utf-8'))
        for unapproved_tok in ('4096 MiB', '8 processes', '50%', '64 MiB', '7 workers', '9 threads', '12 processes', '5 attempts', '999 MiB'):
            pl = self.valid_plan()
            pl['node'] = 'N1'
            pl['inputs']['scope'] = 'Bounded check'
            pl['inputs']['approved_requirements'] = [{'msg_id': 1, 'summary': 'CR 1'}]
            pl['inputs']['pending_user_questions'] = []
            pl['work_items'][0]['requirement_ids'] = [1]
            pl['work_items'][0]['preconditions'] = 'ready'
            pl['work_items'][0]['observable_result'] = 'Uses ' + unapproved_tok
            pl['work_items'][0]['failure_example'] = 'fails'
            res_n = commander.check_plan(d2, self.write_plan(d2, pl))
            self.assertTrue(any('PENDING_USER' in p for p in res_n['problems']), (unapproved_tok, res_n['problems']))

    def test_workflow_planner_agent_definition_is_read_only_and_inherits_session_model(self):
        root = os.path.abspath(os.path.join(HERE, '..'))
        agent_path = os.path.join(root, '.claude', 'agents', 'workflow-planner.md')
        if not os.path.isfile(agent_path):
            agent_path = os.path.join(HERE, 'workflow-planner.md')
        if not os.path.isfile(agent_path):
            self.skipTest('workflow-planner.md not present in standalone scratch layout')
        with open(agent_path, encoding='utf-8') as fh:
            txt = fh.read()
        fm = commander.parse_frontmatter(txt)
        self.assertEqual(fm.get('name'), 'workflow-planner')
        tools = [t.strip() for t in fm.get('tools', '').split(',') if t.strip()]
        self.assertEqual(tools, ['Read', 'Glob', 'Grep'])
        self.assertNotIn('model', fm, 'CR 2392 s3: Planner model is not set until USER names one')
        self.assertIn('PENDING_USER', txt)


class AffectedTests(unittest.TestCase):
    def fake_metadata_json(self, root, extra_dev_cycle=False):
        def pkg(name, deps):
            mdir = os.path.join(root, 'crates', name)
            os.makedirs(mdir, exist_ok=True)
            mpath = os.path.join(mdir, 'Cargo.toml')
            if not os.path.isfile(mpath):
                wr(mpath, '[package]\nname = "%s"\n' % name)
            return {
                'id': 'path+file:///%s#0.1.0' % name,
                'name': name,
                'manifest_path': mpath,
                'dependencies': deps,
            }

        def dep(name, kind=None, features=None):
            return {
                'name': name,
                'path': os.path.join(root, 'crates', name),
                'kind': kind,
                'features': list(features or ()),
            }

        po_deps = [dep('yu-protocol')]
        if extra_dev_cycle:
            # Legal Cargo dev-dependency cycle: yu-process-owner --(dev)--> yu-core
            po_deps.append(dep('yu-core', kind='dev'))
        packages = [
            pkg('yu-protocol', []),
            pkg('yu-ipc', [dep('yu-protocol')]),
            pkg('yu-graph-ir', []),
            pkg('yu-graph-compiler', [dep('yu-graph-ir')]),
            pkg('yu-process-owner', po_deps),
            # Mirrors real crates/yu-core/Cargo.toml: dual normal + dev(test-seams) edges to yu-process-owner!
            pkg('yu-core', [
                dep('yu-protocol'),
                dep('yu-ipc'),
                dep('yu-graph-ir'),
                dep('yu-process-owner', kind=None),
                dep('yu-process-owner', kind='dev', features=['test-seams']),
            ]),
        ]
        return json.dumps({
            'workspace_members': [p['id'] for p in packages],
            'packages': packages,
        })

    def test_reverse_closure_dedupes_dual_yu_core_edges_handles_dev_cycles_and_emits_guard_compatible_commands(self):
        with tempfile.TemporaryDirectory() as d:
            wr(os.path.join(d, 'Cargo.lock'), '# frozen lock\n')
            res = commander.compute_affected(
                d,
                ['crates/yu-process-owner/src/lib.rs'],
                metadata_runner=lambda r: self.fake_metadata_json(r, extra_dev_cycle=True),
            )
            self.assertTrue(res['advisory_only'])
            self.assertEqual(res['direct_crates'], ['yu-process-owner'])
            self.assertEqual(res['transitive_crates'], ['yu-core'])
            self.assertTrue(res['ts_gateway_triggered'])
            # Guard-compatible commands: `cargo test -p <crate>` (no `+toolchain` prefix breaking argv[2]=='-p')
            self.assertIn('cargo test -p yu-process-owner', res['closure_commands'])
            self.assertIn('cargo test -p yu-core', res['closure_commands'])
            self.assertIn('cargo build -p yu-core', res['production_graph_commands'])
            self.assertTrue(any('test-seams' in n for n in res['notes']))
            self.assertIn('pnpm test:integration', res['ts_commands'])

    def test_isolated_crate_does_not_falsely_trigger_yu_core_or_ts_gateway(self):
        with tempfile.TemporaryDirectory() as d:
            wr(os.path.join(d, 'Cargo.lock'), '# frozen lock\n')
            res = commander.compute_affected(
                d,
                ['crates/yu-graph-compiler/src/lib.rs'],
                metadata_runner=lambda r: self.fake_metadata_json(r),
            )
            self.assertEqual(res['direct_crates'], ['yu-graph-compiler'])
            self.assertEqual(res['transitive_crates'], [])
            self.assertFalse(res['ts_gateway_triggered'])
            self.assertEqual(res['ts_commands'], [])

    def test_root_rust_files_and_unmapped_paths_never_silently_report_empty(self):
        with tempfile.TemporaryDirectory() as d:
            wr(os.path.join(d, 'Cargo.lock'), '# frozen lock\n')
            res_root = commander.compute_affected(
                d,
                ['rust-toolchain.toml'],
                metadata_runner=lambda r: self.fake_metadata_json(r),
            )
            self.assertTrue(res_root['all_rust_triggered'])
            self.assertEqual(len(res_root['direct_crates']), 6)

            res_unmapped = commander.compute_affected(
                d,
                ['mystery/unknown_tool.txt', 'scripts/commander.py'],
                metadata_runner=lambda r: self.fake_metadata_json(r),
            )
            self.assertEqual(res_unmapped['unmapped_paths'], ['mystery/unknown_tool.txt'])
            self.assertIn('WORKFLOW_SCRIPTS:scripts/commander.py', res_unmapped['categories'])
            self.assertTrue(any('Unmapped path(s)' in n for n in res_unmapped['notes']))

    def test_refuses_if_cargo_metadata_mutates_cargo_lock(self):
        with tempfile.TemporaryDirectory() as d:
            lock_p = os.path.join(d, 'Cargo.lock')
            wr(lock_p, 'version = 3\n')

            def mutating_runner(r):
                wr(os.path.join(r, 'Cargo.lock'), 'version = 4 # mutated!\n')
                return self.fake_metadata_json(r)

            with self.assertRaises(commander.Fail) as ctx:
                commander.compute_affected(d, ['crates/yu-ipc/src/lib.rs'], metadata_runner=mutating_runner)
            self.assertIn('Cargo.lock changed', str(ctx.exception))

    def test_parse_name_status_captures_deletes_and_both_sides_of_renames_and_untracked_crates(self):
        diff_sample = (
            'D\tcrates/yu-ipc/src/old.rs\n'
            'R095\tcrates/yu-protocol/src/v1.rs\tcrates/yu-graph-ir/src/v2.rs\n'
        )
        parsed = commander._parse_name_status_paths(diff_sample)
        self.assertEqual(parsed, [
            'crates/yu-ipc/src/old.rs',
            'crates/yu-protocol/src/v1.rs',
            'crates/yu-graph-ir/src/v2.rs',
        ])
        with tempfile.TemporaryDirectory() as d:
            subprocess.run(['git', 'init', '-q'], cwd=d, check=True)
            subprocess.run(['git', 'config', 'user.email', 't@t'], cwd=d, check=True)
            subprocess.run(['git', 'config', 'user.name', 't'], cwd=d, check=True)
            os.makedirs(os.path.join(d, 'crates', 'yu-ipc', 'src'))
            wr(os.path.join(d, 'crates', 'yu-ipc', 'src', 'lib.rs'), '// init\n')
            subprocess.run(['git', 'add', '.'], cwd=d, check=True)
            subprocess.run(['git', 'commit', '-q', '-m', 'init'], cwd=d, check=True)
            # Add an untracked file under crates/yu-graph-compiler
            os.makedirs(os.path.join(d, 'crates', 'yu-graph-compiler', 'src'))
            wr(os.path.join(d, 'crates', 'yu-graph-compiler', 'src', 'new_untracked.rs'), '// new\n')
            collected = commander.collect_changed_paths(d, include_untracked=True)
            self.assertIn('crates/yu-graph-compiler/src/new_untracked.rs', collected)

    def test_dotfiles_preserve_leading_dot_for_cargo_and_claude_categories_and_case_insensitive_paths(self):
        with tempfile.TemporaryDirectory() as d:
            wr(os.path.join(d, 'Cargo.lock'), '# frozen lock\n')
            # F1 regression: `.cargo/config.toml` and `.claude/...` / `.agents/...` must NOT lose leading `.`!
            res_dot = commander.compute_affected(
                d,
                ['.cargo/config.toml', '.claude/agents/node-actor.md', '.agents/skills/commander-workflow/SKILL.md'],
                metadata_runner=lambda r: self.fake_metadata_json(r),
            )
            self.assertTrue(res_dot['all_rust_triggered'])
            self.assertEqual(res_dot['unmapped_paths'], [])
            self.assertIn('ROOT_RUST_CONFIG:.cargo/config.toml', res_dot['categories'])
            self.assertIn('GOVERNANCE_OR_DOCS:.claude/agents/node-actor.md', res_dot['categories'])
            self.assertIn('GOVERNANCE_OR_DOCS:.agents/skills/commander-workflow/SKILL.md', res_dot['categories'])

            # O2: Windows case-variant path still matches crate prefix
            res_case = commander.compute_affected(
                d,
                ['./CRATES/yu-ipc/src/lib.rs'],
                metadata_runner=lambda r: self.fake_metadata_json(r),
            )
            self.assertEqual(res_case['direct_crates'], ['yu-ipc'])

    def test_rev_range_blocks_git_option_injection_and_non_ascii_untracked_filenames_are_unquoted(self):
        with tempfile.TemporaryDirectory() as d:
            subprocess.run(['git', 'init', '-q'], cwd=d, check=True)
            subprocess.run(['git', 'config', 'user.email', 't@t'], cwd=d, check=True)
            subprocess.run(['git', 'config', 'user.name', 't'], cwd=d, check=True)
            os.makedirs(os.path.join(d, 'crates', 'yu-ipc', 'src'))
            wr(os.path.join(d, 'crates', 'yu-ipc', 'src', 'lib.rs'), '// init\n')
            subprocess.run(['git', 'add', '.'], cwd=d, check=True)
            subprocess.run(['git', 'commit', '-q', '-m', 'init'], cwd=d, check=True)

            # F2 regression: `--output=...` or `-p` in rev_range must raise Fail and NEVER write injected file
            injected = os.path.join(d, 'INJECTED.txt').replace('\\', '/')
            for bad_rev in (f'--output={injected}', '-p', '--stat', 'HEAD..--output=' + injected):
                with self.assertRaises(commander.Fail):
                    commander.collect_changed_paths(d, rev_range=bad_rev)
            self.assertFalse(os.path.exists(os.path.join(d, 'INJECTED.txt')))

            # F3 regression: non-ASCII untracked path under crates/yu-ipc must NOT be octal-quoted by git quotepath
            non_ascii_file = os.path.join(d, 'crates', 'yu-ipc', 'src', '新文件.rs')
            wr(non_ascii_file, '// non-ascii\n')
            wr(os.path.join(d, 'Cargo.lock'), '# frozen lock\n')
            collected = commander.collect_changed_paths(d, include_untracked=True)
            self.assertIn('crates/yu-ipc/src/新文件.rs', collected)
            res = commander.compute_affected(d, collected, metadata_runner=lambda r: self.fake_metadata_json(r))
            self.assertEqual(res['direct_crates'], ['yu-ipc'])
            self.assertTrue(res['ts_gateway_triggered'])


class ApprovedEffectAndIgnorePiPidTests(unittest.TestCase):
    """Workflow track (CHANGE_REQUEST 2422 D3/D4):
    1. A later CHANGE_REQUEST + CORRECTION declaring `<cr_id>>approved><token>` supersedes an earlier
       `<corr_id>>not_approved><token>` for `as_of >= cr_id` while preserving historical `as_of < cr_id` replay,
       and `check-plan` enforces `forbid_time_thresholds` per requirement `msg_id` chronological order.
    2. `verify-delivery --ignore-pi-pids` filters documented unrelated `pi-coding-agent` PIDs (`CHANGE_REQUEST 2361`)
       with an explicit disclosure line while still failing on any non-ignored live PID."""

    def test_approved_effect_clears_earlier_not_approved_only_at_or_after_approval_source_and_validates_source_type(self):
        rows = [
            (1, 'NODE_RULING', 'COMMANDER', 'ALL', 'N1', '-'),
            (2, 'CORRECTION', 'COMMANDER', 'ALL', 'N1', 1),
            (3, 'CHANGE_REQUEST', 'COMMANDER', 'ALL', 'N1', 2),
            (4, 'CORRECTION', 'COMMANDER', 'ALL', 'N1', 3),
            (5, 'FIX_PACKAGE', 'COMMANDER', 'Worker', 'N1', 3),
        ]
        files = [
            (1, 'NODE_RULING', 'COMMANDER', 'ALL', 'N1', '-', [('verdict', 'FAIL')]),
            (2, 'CORRECTION', 'COMMANDER', 'ALL', 'N1', 1, [
                ('effects', '2>not_approved>fix_package,2>not_approved>acceptance_budget,2>not_approved>release'),
            ]),
            (3, 'CHANGE_REQUEST', 'COMMANDER', 'ALL', 'N1', 2, []),
            (4, 'CORRECTION', 'COMMANDER', 'ALL', 'N1', 3, [
                ('effects', '3>approved>fix_package,3>approved>acceptance_budget'),
            ]),
            (5, 'FIX_PACKAGE', 'COMMANDER', 'Worker', 'N1', 3, []),
        ]
        d = StateTests.repo(None, rows, files)

        # Replay at as_of=2: before CR 3, all three tokens remain not_approved
        st_2 = commander.compute_state(d, 'N1', as_of=2)
        self.assertEqual(st_2['not_approved'], ['acceptance_budget', 'fix_package', 'release'])

        # Current state: fix_package and acceptance_budget cleared by CR 3 (declared by 4), release remains not_approved
        st_cur = commander.compute_state(d, 'N1')
        self.assertEqual(st_cur['not_approved'], ['release'])
        self.assertEqual(st_cur['valid_dispatch'], [5])
        self.assertIn('Worker: package 5 has dispatch authority in the records', st_cur['allowed_actions'])
        self.assertEqual(st_cur['problems'], [])

        # If a LATER correction (row 6) re-marks fix_package not_approved (source 6 > source 3), it becomes blocked again
        rows_reblock = rows + [(6, 'CORRECTION', 'COMMANDER', 'ALL', 'N1', 5)]
        files_reblock = files + [(6, 'CORRECTION', 'COMMANDER', 'ALL', 'N1', 5, [('effects', '6>not_approved>fix_package')])]
        st_reblock = commander.compute_state(StateTests.repo(None, rows_reblock, files_reblock), 'N1')
        self.assertIn('fix_package', st_reblock['not_approved'])
        self.assertIn('fix_package is recorded as not approved', ' '.join(st_reblock['allowed_actions']))

        # Invalid source type (FIX_PACKAGE row 5 cannot be source of `approved`) or malformed token is a problem
        bad_files = list(files)
        bad_files[3] = (4, 'CORRECTION', 'COMMANDER', 'ALL', 'N1', 3, [('effects', '1>approved>fix_package')])
        st_bad_src = commander.compute_state(StateTests.repo(None, rows, bad_files), 'N1')
        self.assertTrue(any('approved' in p and 'source' in p for p in st_bad_src['problems']), st_bad_src['problems'])

        bad_tok_files = list(files)
        bad_tok_files[3] = (4, 'CORRECTION', 'COMMANDER', 'ALL', 'N1', 3, [('effects', '3>approved>Bad Token')])
        st_bad_tok = commander.compute_state(StateTests.repo(None, rows, bad_tok_files), 'N1')
        self.assertTrue(any('malformed effect entry' in p for p in st_bad_tok['problems']), st_bad_tok['problems'])

    def test_check_plan_respects_chronological_approved_budget_superseding_earlier_not_approved(self):
        with tempfile.TemporaryDirectory() as d:
            os.makedirs(os.path.join(d, 'specs', 'comms'))
            wr(os.path.join(d, 'specs/comms/LEDGER.md'), '\n'.join([
                '| ID | Type | From | To | Node | In-Reply-To | Status | Summary |',
                '|---|---|---|---|---|---|---|---|',
                '| 0001 | CORRECTION | COMMANDER | ALL | N1 | - | OPEN | budget not approved yet |',
                '| 0002 | CHANGE_REQUEST | USER | COMMANDER | N1 | 0001 | OPEN | interim note while still unapproved |',
                '| 0003 | CHANGE_REQUEST | COMMANDER | ALL | N1 | 0002 | OPEN | USER approves 15 seconds phase budget |',
                '| 0004 | CORRECTION | COMMANDER | ALL | N1 | 0003 | OPEN | declare 0003 approval effect |',
            ]) + '\n')
            for mid, mtype, frm, to, extra, body in [
                (1, 'CORRECTION', 'COMMANDER', 'ALL', ['effects: 1>not_approved>acceptance_budget'], 'Not approved at row 1.\n'),
                (2, 'CHANGE_REQUEST', 'USER', 'COMMANDER', [], 'Mentions 15 seconds while row 1 not_approved is still in force.\n'),
                (3, 'CHANGE_REQUEST', 'COMMANDER', 'ALL', [], 'USER approves the 15 seconds phase budget and 300 seconds overall budget.\n'),
                (4, 'CORRECTION', 'COMMANDER', 'ALL', ['effects: 3>approved>acceptance_budget'], 'Records row 3 approval.\n'),
            ]:
                fn = f'{mid:04d}-{frm}-to-{to}-{mtype}-N1.md'
                fm = [
                    '---', f'msg_id: "{mid:04d}"', f'type: {mtype}', f'from: {frm}', f'to: {to}',
                    'node: N1', 'in_reply_to: "-"', 'created_at: "2026-11-13T08:00:00+08:00"',
                    'requires_response: false',
                ] + extra + ['---', '', body]
                wr(os.path.join(d, 'specs/comms', fn), '\n'.join(fm))

            # Citing row 2 (while row 1's not_approved was still active at msg_id=2) is rejected
            plan_old = {
                'node': 'N1',
                'inputs': {
                    'scope': 'Enforce 15 seconds phase budget.',
                    'approved_requirements': [{'msg_id': 2, 'summary': 'Interim', 'approved_thresholds': ['15 seconds']}],
                    'forbidden_paths': ['crates/yu-ipc'],
                    'pending_user_questions': [],
                },
                'work_items': [{
                    'id': 'W1', 'requirement_ids': [2], 'preconditions': 'clean clone',
                    'observable_result': 'halts at 15 seconds', 'failure_example': 'hangs forever', 'evidence': 'log',
                }],
            }
            plan_old_p = os.path.join(d, 'plan_old.json')
            wr(plan_old_p, json.dumps(plan_old))
            res_old = commander.check_plan(d, plan_old_p)
            self.assertTrue(any('not_approved acceptance_budget' in p for p in res_old['problems']), res_old['problems'])

            # Citing row 3 (which approved acceptance_budget after row 1) passes cleanly with 0 problems!
            plan_new = dict(plan_old)
            plan_new['inputs'] = dict(plan_old['inputs'], approved_requirements=[
                {'msg_id': 3, 'summary': 'Approved 15 seconds phase budget and 300 seconds overall budget'}
            ])
            plan_new['work_items'] = [{
                'id': 'W1', 'requirement_ids': [3], 'preconditions': 'clean clone',
                'observable_result': 'halts at 15 seconds', 'failure_example': 'hangs forever', 'evidence': 'log',
            }]
            plan_new_p = os.path.join(d, 'plan_new.json')
            wr(plan_new_p, json.dumps(plan_new))
            res_new = commander.check_plan(d, plan_new_p)
            self.assertEqual(res_new['problems'], [])

    def test_verify_delivery_ignore_pi_pids_filters_documented_unrelated_pid_only(self):
        import io, contextlib
        with tempfile.TemporaryDirectory() as d:
            for cmd in (('init', '-q'), ('config', 'user.email', 't@t'), ('config', 'user.name', 't')):
                sh(d, 'git', *cmd)
            os.makedirs(os.path.join(d, 'specs', 'comms'))
            wr(os.path.join(d, 'specs/comms/LEDGER.md'), '| ID | Type | From | To | Node | In-Reply-To | Status | Summary |\n')
            sh(d, 'git', 'add', 'specs/comms/LEDGER.md')
            sh(d, 'git', 'commit', '-q', '-m', 'delivery')
            deliv = subprocess.run(['git', 'rev-parse', 'HEAD'], cwd=d, capture_output=True, text=True).stdout.strip()
            wr(os.path.join(d, 'specs/comms/LEDGER.md'),
               '| ID | Type | From | To | Node | In-Reply-To | Status | Summary |\n'
               '| 0001 | NODE_REPORT | Worker | AUDITOR | N1 | - | OPEN | delivered |\n')
            wr(os.path.join(d, 'specs/comms/0001-Worker-to-AUDITOR-NODE_REPORT-N1.md'),
               '---\nmsg_id: "0001"\ntype: NODE_REPORT\nfrom: Worker\nto: AUDITOR\nnode: N1\n'
               'in_reply_to: "-"\ncreated_at: "2026-10-10T21:30:12+08:00"\nrequires_response: false\n---\n')
            sh(d, 'git', 'add', 'specs/comms/LEDGER.md', 'specs/comms/0001-Worker-to-AUDITOR-NODE_REPORT-N1.md')
            sh(d, 'git', 'commit', '-q', '-m', 'exit')

            with mock.patch.object(commander, 'pi_processes', return_value=['38004']):
                # Without --ignore-pi-pids: fails on 38004
                buf1 = io.StringIO()
                with contextlib.redirect_stdout(buf1):
                    rc1 = commander.main(['--repo', d, 'verify-delivery', '--node', 'N1', '--delivery', deliv[:8]])
                self.assertEqual(rc1, 1)
                self.assertIn('38004', buf1.getvalue())

                # With --ignore-pi-pids 38004: passes and emits explicit disclosure NOTE
                buf2 = io.StringIO()
                with contextlib.redirect_stdout(buf2):
                    rc2 = commander.main(['--repo', d, 'verify-delivery', '--node', 'N1', '--delivery', deliv[:8],
                                          '--ignore-pi-pids', '38004'])
                self.assertEqual(rc2, 0, buf2.getvalue())
                self.assertIn('NOTE  ignored unrelated pi-coding-agent PIDs: [\'38004\']', buf2.getvalue())
                self.assertIn('verify-delivery: PASS', buf2.getvalue())

            # If a second non-ignored PID is alive alongside 38004, it STILL fails!
            with mock.patch.object(commander, 'pi_processes', return_value=['38004', '99999']):
                buf3 = io.StringIO()
                with contextlib.redirect_stdout(buf3):
                    rc3 = commander.main(['--repo', d, 'verify-delivery', '--node', 'N1', '--delivery', deliv[:8],
                                          '--ignore-pi-pids', '38004'])
                self.assertEqual(rc3, 1)
                self.assertIn('99999', buf3.getvalue())

            # F3 boundary probes: zero, all-zeros, leading zero, trailing newline, sign, wildcard, full-width, >9 digits
            with mock.patch.object(commander, 'pi_processes', return_value=[]):
                for bad_pid in ('0', '000', '012', '12\n', '12\r\n', ' 12', '12 ', '-1', '+1', '*', '', '１２３', '1' * 10):
                    with self.subTest(bad_pid=bad_pid):
                        err_buf = io.StringIO()
                        out_buf = io.StringIO()
                        with contextlib.redirect_stdout(out_buf), contextlib.redirect_stderr(err_buf):
                            rc_bad = commander.main(['--repo', d, 'verify-delivery', '--node', 'N1',
                                                     '--delivery', deliv[:8], '--ignore-pi-pids', bad_pid])
                        self.assertNotEqual(rc_bad, 0, (bad_pid, out_buf.getvalue(), err_buf.getvalue()))
                        self.assertNotIn('verify-delivery: PASS', out_buf.getvalue())

    def test_cross_node_protocol_and_node_effects_agree_between_state_and_check_plan(self):
        # F2: PROTOCOL correction declaring an effect sourced on N1 (or PROTOCOL) must agree in state & check-plan,
        # populate state evidence with (source, declarer), preserve as_of replay, and never leak N1 sources into N2.
        with tempfile.TemporaryDirectory() as d:
            os.makedirs(os.path.join(d, 'specs', 'comms'))
            wr(os.path.join(d, 'specs/comms/LEDGER.md'), '\n'.join([
                '| ID | Type | From | To | Node | In-Reply-To | Status | Summary |',
                '|---|---|---|---|---|---|---|---|',
                '| 0001 | CORRECTION | COMMANDER | ALL | N1 | - | OPEN | N1 budget and fix_package not approved |',
                '| 0002 | CORRECTION | COMMANDER | ALL | N1 | 0001 | OPEN | backfill N1 not_approved |',
                '| 0003 | CHANGE_REQUEST | COMMANDER | ALL | N1 | 0002 | OPEN | USER approves 15 seconds on N1 |',
                '| 0004 | CORRECTION | COMMANDER | ALL | PROTOCOL | 0003 | OPEN | PROTOCOL declares N1 row 3 approval |',
                '| 0005 | CORRECTION | COMMANDER | ALL | N2 | - | OPEN | N2 budget not approved |',
                '| 0006 | CHANGE_REQUEST | COMMANDER | ALL | N2 | 0005 | OPEN | N2 mentions 15 seconds while unapproved |',
            ]) + '\n')
            specs = [
                (1, 'CORRECTION', 'COMMANDER', 'ALL', 'N1', [], 'N1 not approved.\n'),
                (2, 'CORRECTION', 'COMMANDER', 'ALL', 'N1',
                 ['effects: 1>not_approved>acceptance_budget,1>not_approved>fix_package'], 'Declare row 1.\n'),
                (3, 'CHANGE_REQUEST', 'COMMANDER', 'ALL', 'N1', [], 'Approves 15 seconds phase budget on N1.\n'),
                (4, 'CORRECTION', 'COMMANDER', 'ALL', 'PROTOCOL',
                 ['effects: 3>approved>acceptance_budget,3>approved>fix_package'], 'Cross-node PROTOCOL declaration.\n'),
                (5, 'CORRECTION', 'COMMANDER', 'ALL', 'N2',
                 ['effects: 5>not_approved>acceptance_budget'], 'N2 budget remains unapproved.\n'),
                (6, 'CHANGE_REQUEST', 'COMMANDER', 'ALL', 'N2', [], 'Mentions 15 seconds without budget approval.\n'),
            ]
            for mid, mtype, frm, to, nd, extra, body in specs:
                fn = f'{mid:04d}-{frm}-to-{to}-{mtype}-{nd}.md'
                fm = [
                    '---', f'msg_id: "{mid:04d}"', f'type: {mtype}', f'from: {frm}', f'to: {to}',
                    f'node: {nd}', 'in_reply_to: "-"', 'created_at: "2026-11-13T08:00:00+08:00"',
                    'requires_response: false',
                ] + extra + ['---', '', body]
                wr(os.path.join(d, 'specs/comms', fn), '\n'.join(fm))

            # 1) N1 current state sees PROTOCOL-declared approval and records both source (3) and declarer (4) in evidence
            st_n1 = commander.compute_state(d, 'N1')
            self.assertEqual(st_n1['problems'], [])
            self.assertEqual(st_n1['not_approved'], [])
            self.assertIn(3, st_n1['evidence'])
            self.assertIn(4, st_n1['evidence'])

            # 2) N1 historical replay as_of=2 is untouched
            st_n1_hist = commander.compute_state(d, 'N1', as_of=2)
            self.assertEqual(st_n1_hist['not_approved'], ['acceptance_budget', 'fix_package'])
            self.assertNotIn(3, st_n1_hist['evidence'])
            self.assertNotIn(4, st_n1_hist['evidence'])

            # 3) check-plan on N1 agrees with compute_state(N1)
            p_n1 = os.path.join(d, 'plan_n1.json')
            wr(p_n1, json.dumps({
                'node': 'N1',
                'inputs': {
                    'scope': 'Use 15 seconds phase budget.',
                    'approved_requirements': [{'msg_id': 3, 'summary': 'N1 approval', 'approved_thresholds': ['15 seconds']}],
                    'forbidden_paths': ['crates/yu-ipc'],
                    'pending_user_questions': [],
                },
                'work_items': [{
                    'id': 'W1', 'requirement_ids': [3], 'preconditions': 'clean',
                    'observable_result': 'halts at 15 seconds', 'failure_example': 'hangs', 'evidence': 'log',
                }],
            }))
            res_n1 = commander.check_plan(d, p_n1)
            self.assertEqual(res_n1['problems'], [])

            # 4) N2 does NOT inherit N1's row-3 approval through PROTOCOL row 4 in either compute_state or check_plan
            st_n2 = commander.compute_state(d, 'N2')
            self.assertEqual(st_n2['not_approved'], ['acceptance_budget'])
            self.assertNotIn(3, st_n2['evidence'])
            p_n2 = os.path.join(d, 'plan_n2.json')
            wr(p_n2, json.dumps({
                'node': 'N2',
                'inputs': {
                    'scope': 'Use 15 seconds phase budget.',
                    'approved_requirements': [{'msg_id': 6, 'summary': 'N2 note', 'approved_thresholds': ['15 seconds']}],
                    'forbidden_paths': ['crates/yu-ipc'],
                    'pending_user_questions': [],
                },
                'work_items': [{
                    'id': 'W1', 'requirement_ids': [6], 'preconditions': 'clean',
                    'observable_result': 'halts at 15 seconds', 'failure_example': 'hangs', 'evidence': 'log',
                }],
            }))
            res_n2 = commander.check_plan(d, p_n2)
            self.assertTrue(any('not_approved acceptance_budget' in p for p in res_n2['problems']), res_n2['problems'])

            # 5) A product node N2 cannot declare effects sourced on sibling product node N1
            wr(os.path.join(d, 'specs/comms/0005-COMMANDER-to-ALL-CORRECTION-N2.md'), '\n'.join([
                '---', 'msg_id: "0005"', 'type: CORRECTION', 'from: COMMANDER', 'to: ALL',
                'node: N2', 'in_reply_to: "-"', 'created_at: "2026-11-13T08:00:00+08:00"',
                'requires_response: false', 'effects: 3>approved>acceptance_budget', '---', '', 'Illegal cross-sibling.\n',
            ]))
            st_n2_bad = commander.compute_state(d, 'N2')
            self.assertTrue(any('belongs to node N1' in p for p in st_n2_bad['problems']), st_n2_bad['problems'])

    def test_real_repository_svgvideo_protocol_ledger_and_pnpm_affected_graph(self):
        repo_root = os.path.dirname(HERE)
        st_proto = commander.compute_state(repo_root, 'PROTOCOL')
        self.assertEqual(st_proto['problems'], [])
        self.assertEqual(st_proto['conflicts'], [])
        self.assertEqual(commander.cmd_lint(repo_root, since=1, staged=False), 0)

        # Verify `@motion/*` pnpm reverse-dependency closure on svgvideo's real packages:
        # editing `packages/protocol/src/index.ts` directly affects `@motion/protocol`, and transitively
        # affects `@motion/core`, `@motion/mcp-server`, `@motion/test-support`, etc., plus e2e & boundary gates!
        res = commander.compute_affected(repo_root, ['packages/protocol/src/index.ts'])
        self.assertEqual(res['mode'], 'pnpm')
        self.assertEqual(res['direct_packages'], ['@motion/protocol'])
        self.assertIn('@motion/core', res['transitive_packages'])
        self.assertIn('@motion/mcp-server', res['transitive_packages'])
        self.assertIn('pnpm --filter @motion/protocol test', res['inner_loop_commands'])
        self.assertIn('pnpm check:boundaries', res['ts_commands'])
        self.assertIn('pnpm test:e2e:happy', res['ts_commands'])


if __name__ == '__main__':
    unittest.main(verbosity=2)
