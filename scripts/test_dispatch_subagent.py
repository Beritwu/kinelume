import json
import os
import tempfile
import unittest
import urllib.error
from unittest import mock

import sys
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import dispatch_subagent as ds  # noqa: E402


class DispatchSubagentTests(unittest.TestCase):
    def test_worker_policy_uses_dual_deepseek_providers_and_fails_over_on_gateway_error(self):
        calls = []

        def fake_runner(agent, model, prompt, timeout_s):
            calls.append((agent, model, timeout_s))
            if model == 'opencode-go/deepseek-v4.1-flash':
                return {'returncode': 1, 'stdout': '', 'stderr': 'HTTP Error 503: Service Unavailable', 'timed_out': False}
            return {'returncode': 0, 'stdout': 'delivered commit abc1234', 'stderr': '', 'timed_out': False}

        with tempfile.TemporaryDirectory() as log_dir:
            res = ds.dispatch(role='Worker', prompt='implement task', log_dir=log_dir, runner=fake_runner)
            self.assertEqual(res['status'], 'OK')
            self.assertEqual(res['model_used'], 'commandcode/deepseek-v4.1-flash')
            self.assertEqual([c[1] for c in calls], ['opencode-go/deepseek-v4.1-flash', 'commandcode/deepseek-v4.1-flash'])
            self.assertTrue(os.path.isfile(res['log_file']))

    def test_worker_returns_execution_blocked_when_both_deepseek_providers_fail_or_reply_empty(self):
        def fake_runner(agent, model, prompt, timeout_s):
            if 'opencode-go' in model:
                return {'returncode': 0, 'stdout': '   \n  ', 'stderr': '', 'timed_out': False}   # empty reply
            return {'returncode': 124, 'stdout': '', 'stderr': 'timeout', 'timed_out': True}

        with tempfile.TemporaryDirectory() as log_dir:
            res = ds.dispatch(role='Worker', prompt='implement task', log_dir=log_dir, runner=fake_runner)
            self.assertEqual(res['status'], 'EXECUTION_BLOCKED')
            self.assertEqual(res['action'], 'RETRY_OR_ESCALATE')
            self.assertEqual(len(res['attempts']), 2)

    def test_node_actor_is_single_chain_grok_and_halts_on_gateway_failure(self):
        def fake_runner(agent, model, prompt, timeout_s):
            self.assertEqual(agent, 'node-actor')
            self.assertEqual(model, 'grok-account/grok-4.7')
            return {'returncode': 1, 'stdout': '', 'stderr': '502 Bad Gateway', 'timed_out': False}

        with tempfile.TemporaryDirectory() as log_dir:
            res = ds.dispatch(role='NodeActor', prompt='check delivery', log_dir=log_dir, runner=fake_runner)
            self.assertEqual(res['status'], 'EXECUTION_BLOCKED')
            self.assertEqual(res['action'], 'HALT_OR_RETRY_PER_ATTEMPT_POLICY')
            self.assertEqual(len(res['attempts']), 1)

    def test_auditor_selects_gpt61_sol_by_default_and_escalates_to_gpt6_astra_on_rework_or_two_oversights(self):
        self.assertEqual(ds.select_auditor_model(rework=False, audit_oversights=0), 'chatgpt/gpt-6.1-sol')
        self.assertEqual(ds.select_auditor_model(rework=True, audit_oversights=0), 'chatgpt/gpt-6-astra')
        self.assertEqual(ds.select_auditor_model(rework=False, audit_oversights=1), 'chatgpt/gpt-6.1-sol')
        self.assertEqual(ds.select_auditor_model(rework=False, audit_oversights=2), 'chatgpt/gpt-6-astra')
        self.assertEqual(ds.select_auditor_model(rework=False, audit_oversights=3), 'chatgpt/gpt-6-astra')

    def test_auditor_does_not_cross_fallback_within_same_chatgpt_chain_and_signals_tiered_native_claude_fallback_on_quota(self):
        calls = []

        def quota_runner(agent, model, prompt, timeout_s):
            calls.append(model)
            return {'returncode': 1, 'stdout': '', 'stderr': 'Error 429: insufficient_quota / rate limit', 'timed_out': False}

        with tempfile.TemporaryDirectory() as log_dir:
            # Routine AUDITOR (gpt-6.1-sol) falls back to native Claude Sonnet 5.5
            res_routine = ds.dispatch(role='AUDITOR', prompt='audit node', rework=False, audit_oversights=0,
                                      log_dir=log_dir, runner=quota_runner)
            # gpt-6.1-sol and gpt-6-astra share the chatgpt/ link: must NOT retry gpt-6-astra on failure
            self.assertEqual(calls, ['chatgpt/gpt-6.1-sol'])
            self.assertEqual(res_routine['status'], 'FALLBACK_NATIVE_SONNET')
            self.assertEqual(res_routine['fallback_model'], 'claude-sonnet-5-5-medium')
            self.assertEqual(res_routine['action'], 'USE_ANTIGRAVITY_NATIVE_SONNET_OR_HALT_IF_EXHAUSTED')

            # Escalated AUDITOR (rework or >=2 oversights -> gpt-6-astra) falls back to native Claude Opus 5.5
            res_rework = ds.dispatch(role='AUDITOR', prompt='audit rework', rework=True, audit_oversights=0,
                                     log_dir=log_dir, runner=quota_runner)
            self.assertEqual(calls[-1], 'chatgpt/gpt-6-astra')
            self.assertEqual(res_rework['status'], 'FALLBACK_NATIVE_OPUS')
            self.assertEqual(res_rework['fallback_model'], 'claude-opus-5-5-medium')
            self.assertEqual(res_rework['action'], 'USE_ANTIGRAVITY_NATIVE_OPUS_OR_HALT_IF_EXHAUSTED')

            res_oversights = ds.dispatch(role='AUDITOR', prompt='audit oversights', rework=False, audit_oversights=2,
                                         log_dir=log_dir, runner=quota_runner)
            self.assertEqual(calls[-1], 'chatgpt/gpt-6-astra')
            self.assertEqual(res_oversights['status'], 'FALLBACK_NATIVE_OPUS')
            self.assertEqual(res_oversights['fallback_model'], 'claude-opus-5-5-medium')

            # Tier-specific exhaustion: routine halts when Sonnet is marked exhausted even if Opus is available
            res_sonnet_dead = ds.dispatch(role='AUDITOR', prompt='audit routine', rework=False, audit_oversights=0,
                                          native_sonnet_available=False, native_opus_available=True,
                                          log_dir=log_dir, runner=quota_runner)
            self.assertEqual(res_sonnet_dead['status'], 'EXECUTION_BLOCKED')
            self.assertEqual(res_sonnet_dead['action'], 'HALT_WAIT_USER')

            # Escalated halts when Opus is marked exhausted (or --no-native-claude)
            res_opus_dead = ds.dispatch(role='AUDITOR', prompt='audit rework', rework=True, audit_oversights=0,
                                        native_opus_available=False, log_dir=log_dir, runner=quota_runner)
            self.assertEqual(calls[-1], 'chatgpt/gpt-6-astra')
            self.assertEqual(res_opus_dead['status'], 'EXECUTION_BLOCKED')
            self.assertEqual(res_opus_dead['action'], 'HALT_WAIT_USER')

    def test_unknown_role_or_negative_oversights_rejected_cleanly(self):
        with self.assertRaises(ds.DispatchError):
            ds.dispatch(role='OPENCODE', prompt='legacy role rejected for new dispatch', runner=lambda *a: {})
        with self.assertRaises(ds.DispatchError):
            ds.select_auditor_model(rework=False, audit_oversights=-1)

    def test_strip_harness_noise_removes_sdk_banner_lines_only(self):
        raw = (
            'Permission allow rule (..\\..\\.claude\\settings.json): Bash(mv S1/*) has a wildcard\n'
            'Permission allow rule (..\\..\\.claude\\settings.local.json): Bash(git *) has a wildcard\n'
            'Warning: no stdin data received in 3s, proceeding without it.\n'
            '[claude-code:unrecognized_model] {"model":"chatgpt/gpt-6.1-sol"}\n'
            "We're changing auto mode to no longer charge for classifier requests in Claude Code. However, this session isn't eligible\n"
            '# AUDIT — N1\nPASS\n'
        )
        self.assertEqual(ds.strip_cli_banners(raw), '# AUDIT — N1\nPASS')
        # A real output line mentioning Permission allow rule without the settings warning shape is preserved
        legit = 'Permission allow rule (custom): keep this legitimate line'
        self.assertEqual(ds.strip_cli_banners(legit), legit)

    def test_claude_cli_runner_passes_prompt_via_stdin_without_argv_or_cmd_truncation(self):
        captured = {}

        def fake_run(cmd, **kw):
            captured['cmd'] = list(cmd)
            captured['kw'] = dict(kw)
            res = mock.Mock()
            res.returncode = 0
            res.stdout = b'OK\n'
            res.stderr = b'[claude-code:unrecognized_model] {"model":"grok-account/grok-4.7"}\n'
            return res

        weird_prompt = '--help\nline two with %PATH% & "quotes" | more\n' + ('x' * 9500)
        with mock.patch.object(ds, 'resolve_claude_binary', return_value='C:/fake/claude.exe'), \
                mock.patch('subprocess.run', side_effect=fake_run):
            out = ds.claude_cli_runner('node-actor', 'grok-account/grok-4.7', weird_prompt, 30, repo_root='C:/repo')
        self.assertEqual(out['returncode'], 0)
        # Prompt must NEVER be in argv (avoids cmd.exe truncation, %VAR% expansion, 8191-char limit, and --flag injection)
        self.assertNotIn(weird_prompt, captured['cmd'])
        self.assertFalse(any(a.startswith('--help') for a in captured['cmd']))
        self.assertEqual(captured['kw']['input'], weird_prompt.encode('utf-8'))
        self.assertNotIn('stdin', captured['kw'])
        self.assertNotIn('text', captured['kw'])

    def test_resolve_claude_binary_extracts_native_exe_from_npm_cmd_shim(self):
        with tempfile.TemporaryDirectory() as td:
            bin_dir = os.path.join(td, 'node_modules', '@anthropic-ai', 'claude-code', 'bin')
            os.makedirs(bin_dir)
            native_exe = os.path.join(bin_dir, 'claude.exe')
            open(native_exe, 'wb').write(b'MZ')
            shim = os.path.join(td, 'claude.cmd')
            open(shim, 'w', encoding='utf-8').write('@ECHO off\r\n"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe" %*\r\n')
            with mock.patch('shutil.which', side_effect=lambda name: shim if name in ('claude.cmd', 'claude') else None):
                resolved = ds.resolve_claude_binary()
            self.assertEqual(os.path.normcase(os.path.abspath(resolved)), os.path.normcase(os.path.abspath(native_exe)))

    def test_log_preserves_raw_stdout_and_stderr_and_survives_unwritable_log_dir(self):
        raw_out = '[claude-code:unrecognized_model] {"model":"grok-account/grok-4.7"}\nCLEAN_BODY\n'
        raw_err = 'Permission allow rule (..\\..\\.claude\\settings.json): Bash(mv S1/*) has a wildcard before the rest\nreal warn\n'

        def fake_runner(agent, model, prompt, timeout_s):
            return {'returncode': 0, 'stdout': raw_out, 'stderr': raw_err, 'timed_out': False}

        with tempfile.TemporaryDirectory() as log_dir:
            res = ds.dispatch(role='NodeActor', prompt='hello', log_dir=log_dir, runner=fake_runner)
            self.assertEqual(res['output'], 'CLEAN_BODY')
            saved = json.loads(open(res['log_file'], encoding='utf-8').read())
            self.assertEqual(saved['attempts'][0]['raw_stdout'], raw_out)
            self.assertEqual(saved['attempts'][0]['raw_stderr'], raw_err)
            self.assertEqual(saved['attempts'][0]['output'], 'CLEAN_BODY')

            # If log writing raises OSError (e.g. missing drive), dispatch still returns result with log_error
            bad_target = os.path.join(log_dir, 'file_not_dir')
            open(bad_target, 'w', encoding='utf-8').write('blocker')
            res2 = ds.dispatch(role='NodeActor', prompt='hello', log_dir=bad_target, runner=fake_runner)
            self.assertEqual(res2['status'], 'OK')
            self.assertEqual(res2['output'], 'CLEAN_BODY')
            self.assertIsNone(res2['log_file'])
            self.assertIn('log_error', res2)

    def test_cli_validates_missing_or_invalid_prompt_file_utf8_bom_and_non_positive_timeout(self):
        import io, contextlib
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            rc = ds.main(['--role', 'Worker', '--prompt-file', 'Z:/definitely_missing_prompt_2396.md'])
        self.assertEqual(rc, 1)
        self.assertIn('FAIL', err.getvalue())
        self.assertNotIn('Traceback', err.getvalue())

        with tempfile.TemporaryDirectory() as td:
            bad_utf8 = os.path.join(td, 'bad.md')
            open(bad_utf8, 'wb').write(b'\xff\xfe\x41')
            err2 = io.StringIO()
            with contextlib.redirect_stderr(err2):
                rc2 = ds.main(['--role', 'Worker', '--prompt-file', bad_utf8])
            self.assertEqual(rc2, 1)
            self.assertIn('FAIL', err2.getvalue())

            err3 = io.StringIO()
            with contextlib.redirect_stderr(err3):
                rc3 = ds.main(['--role', 'Worker', '--prompt', 'hi', '--timeout-s', '0'])
            self.assertEqual(rc3, 1)
            self.assertIn('timeout_s', err3.getvalue())

            bom_file = os.path.join(td, 'bom.md')
            open(bom_file, 'wb').write('\ufeffhello world'.encode('utf-8'))
            seen = []
            with mock.patch.object(ds, 'claude_cli_runner', side_effect=lambda a, m, p, t, **kw: (
                    seen.append(p) or {'returncode': 0, 'stdout': 'ok', 'stderr': '', 'timed_out': False})):
                out_buf = io.StringIO()
                with contextlib.redirect_stdout(out_buf):
                    rc4 = ds.main(['--role', 'NodeActor', '--prompt-file', bom_file, '--log-dir', td])
            self.assertEqual(rc4, 0)
            self.assertEqual(seen, ['hello world'])

    def test_auditor_subprocess_env_scrubs_rustc_wrapper_and_cargo_target_dir_case_insensitively(self):
        captured_envs = []

        def fake_run(cmd, **kw):
            captured_envs.append((list(cmd), dict(kw.get('env') or {})))
            res = mock.Mock()
            res.returncode = 0
            res.stdout = b'AUDIT OK\n'
            res.stderr = b''
            return res

        dirty_env = {
            'PATH': 'C:/bin',
            'RUSTC_WRAPPER': 'sccache',
            'cargo_build_rustc_wrapper': 'sccache.exe',
            'RUSTC_WORKSPACE_WRAPPER': 'wrap',
            'CARGO_BUILD_RUSTC_WORKSPACE_WRAPPER': 'wrap2',
            'CARGO_TARGET_DIR': 'D:/shared-target',
            'cargo_build_target_dir': 'D:/shared-target-2',
            'node_options': '--require ./preload.js',
            'KEEP_ME': '1',
        }
        with mock.patch.object(ds, 'resolve_claude_binary', return_value='C:/fake/claude.exe'), \
                mock.patch.dict(os.environ, dirty_env, clear=True), \
                mock.patch('subprocess.run', side_effect=fake_run):
            out_aud = ds.claude_cli_runner('project-auditor', 'chatgpt/gpt-6.1-sol', 'audit', 30, repo_root='C:/repo')
            out_sec = ds.claude_cli_runner('project-auditor', 'chatgpt/gpt-6.1-sol', 'audit', 30,
                                           repo_root='C:/repo', second_auditor_guard=True)
            out_wrk = ds.claude_cli_runner('worker-executor', 'opencode-go/deepseek-v4.1-flash', 'work', 30, repo_root='C:/repo')

        for run_res, (_cmd, env_used) in ((out_aud, captured_envs[0]), (out_sec, captured_envs[1])):
            upper_keys = {k.upper() for k in env_used}
            for forbidden in ds.AUDITOR_SCRUBBED_ENV_VARS:
                self.assertNotIn(forbidden, upper_keys)
            self.assertEqual(env_used.get('KEEP_ME'), '1')
            self.assertEqual(len(run_res['scrubbed_env']), 7)

        # Worker is allowed to inherit optional host sccache for inner-loop compilation
        wrk_env = captured_envs[2][1]
        self.assertEqual(wrk_env.get('RUSTC_WRAPPER'), 'sccache')
        self.assertEqual(out_wrk['scrubbed_env'], [])


if __name__ == '__main__':
    unittest.main(verbosity=2)
