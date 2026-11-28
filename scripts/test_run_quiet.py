import hashlib
import io
import json
import os
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import run_quiet as rq  # noqa: E402


class RunQuietTests(unittest.TestCase):
    def test_multi_target_cargo_output_ignores_zero_doctests_and_bin_targets_when_real_tests_pass(self):
        stderr_txt = (
            '   Compiling yu-core v0.1.0\n'
            '    Finished `test` profile [unoptimized + debuginfo] target(s) in 0.42s\n'
            '     Running unittests src/lib.rs (target/debug/deps/yu_core-111.exe)\n'
            '     Running unittests src/main.rs (target/debug/deps/yu_core-222.exe)\n'
            '     Running tests/integration.rs (target/debug/deps/integration-333.exe)\n'
            '   Doc-tests yu_core\n'
        )
        stdout_txt = (
            'running 20 tests\n'
            'test result: ok. 20 passed; 0 failed; 1 ignored; 0 measured; 0 filtered out; finished in 0.05s\n\n'
            'running 0 tests\n'
            'test result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s\n\n'
            'running 6 tests\n'
            'test result: ok. 6 passed; 0 failed; 0 ignored; 0 measured; 3 filtered out; finished in 0.11s\n\n'
            'running 0 tests\n'
            'test result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s\n'
        )
        parsed = rq.parse_test_streams(stdout_txt, stderr_txt)
        self.assertEqual(parsed['framework'], 'cargo')
        self.assertEqual(parsed['non_doc_targets'], 3)
        self.assertEqual(parsed['doc_targets'], 1)
        self.assertEqual(parsed['passed'], 26)
        self.assertEqual(parsed['failed'], 0)
        self.assertEqual(parsed['ignored'], 1)
        self.assertEqual(parsed['filtered_out'], 3)
        self.assertEqual(parsed['doc_passed'], 0)

    def test_zero_tests_across_all_targets_flags_warn_zero_tests_while_preserving_exit_zero(self):
        with tempfile.TemporaryDirectory() as repo_dir, tempfile.TemporaryDirectory() as log_dir:
            py_code = (
                'import sys\n'
                'sys.stderr.write("     Running tests/workspace_manifest.rs (target/debug/deps/wm.exe)\\n")\n'
                'sys.stdout.write("running 0 tests\\ntest result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 12 filtered out\\n")\n'
            )
            buf = io.StringIO()
            with redirect_stdout(buf):
                rc = rq.main([
                    '--log-dir', log_dir, '--repo', repo_dir, '--label', 'zero-check', '--expect-tests',
                    '--', sys.executable, '-c', py_code,
                ])
            self.assertEqual(rc, 0)
            line = buf.getvalue().strip()
            self.assertTrue(line.startswith('WARN_ZERO_TESTS [exit=0'), line)
            self.assertIn('filtered_out=12', line)

    def test_raw_bytes_and_sha256_preserved_without_utf8_corruption_and_nonzero_exit_passed_through(self):
        with tempfile.TemporaryDirectory() as repo_dir, tempfile.TemporaryDirectory() as log_dir:
            raw_payload = b'line1\r\nnon-utf8:\xff\xfe\x80\n'
            py_code = (
                'import sys\n'
                f'sys.stdout.buffer.write({raw_payload!r})\n'
                'sys.stderr.buffer.write(b"err-bytes\\n")\n'
                'sys.exit(101)\n'
            )
            meta, meta_path = rq.run_command_quiet(
                [sys.executable, '-c', py_code],
                log_dir=log_dir,
                label='raw-bytes',
                cwd=repo_dir,
                repo_root=repo_dir,
            )
            self.assertEqual(meta['status'], 'FAIL')
            self.assertEqual(meta['returncode'], 101)
            self.assertEqual(open(meta['stdout_log'], 'rb').read(), raw_payload)
            self.assertEqual(meta['stdout_sha256'], hashlib.sha256(raw_payload).hexdigest())
            self.assertTrue(os.path.isfile(meta_path))

            buf = io.StringIO()
            with redirect_stdout(buf):
                cli_rc = rq.main(['--log-dir', log_dir, '--repo', repo_dir, '--', sys.executable, '-c', 'import sys; sys.exit(101)'])
            self.assertEqual(cli_rc, 101)

    def test_refuses_log_dir_inside_repository_root(self):
        with tempfile.TemporaryDirectory() as repo_dir:
            inside = os.path.join(repo_dir, 'logs')
            err = io.StringIO()
            with redirect_stderr(err):
                rc = rq.main(['--log-dir', inside, '--repo', repo_dir, '--', sys.executable, '-c', 'print(1)'])
            self.assertEqual(rc, 2)
            self.assertIn('inside repository', err.getvalue())
            self.assertFalse(os.path.exists(inside))

    def test_ram_and_disk_guards_return_distinct_resource_abort_exit(self):
        with tempfile.TemporaryDirectory() as repo_dir, tempfile.TemporaryDirectory() as log_dir:
            meta, _ = rq.run_command_quiet(
                [sys.executable, '-c', 'print("never runs")'],
                log_dir=log_dir,
                cwd=repo_dir,
                repo_root=repo_dir,
                min_ram_mib=2048,
                ram_probe=lambda: 1500,
                disk_probe=lambda _p: 50.0,
            )
            self.assertEqual(meta['status'], 'RESOURCE_ABORT')
            self.assertEqual(meta['returncode'], rq.RESOURCE_ABORT_EXIT)

            meta_d, _ = rq.run_command_quiet(
                [sys.executable, '-c', 'print("never runs")'],
                log_dir=log_dir,
                cwd=repo_dir,
                repo_root=repo_dir,
                min_disk_gib=8.0,
                ram_probe=lambda: 4096,
                disk_probe=lambda _p: 3.5,
            )
            self.assertEqual(meta_d['status'], 'RESOURCE_ABORT')
            self.assertEqual(meta_d['returncode'], rq.RESOURCE_ABORT_EXIT)

    def test_timeout_kills_process_tree_and_returns_124(self):
        with tempfile.TemporaryDirectory() as repo_dir, tempfile.TemporaryDirectory() as log_dir:
            meta, _ = rq.run_command_quiet(
                [sys.executable, '-c', 'import time; time.sleep(10)'],
                log_dir=log_dir,
                cwd=repo_dir,
                repo_root=repo_dir,
                timeout_s=0.25,
            )
            self.assertEqual(meta['status'], 'TIMEOUT')
            self.assertTrue(meta['timed_out'])
            self.assertEqual(meta['returncode'], rq.TIMEOUT_EXIT)
            self.assertIsNotNone(meta['kill_info'])

    def test_clean_wrapper_strips_rustc_wrapper_vars_for_hash_or_timing_runs(self):
        with tempfile.TemporaryDirectory() as repo_dir, tempfile.TemporaryDirectory() as log_dir:
            with mock.patch.dict(os.environ, {'RUSTC_WRAPPER': 'sccache', 'CARGO_BUILD_RUSTC_WRAPPER': 'sccache'}, clear=False):
                meta, _ = rq.run_command_quiet(
                    [sys.executable, '-c', 'import os; print("RW=" + os.environ.get("RUSTC_WRAPPER", "UNSET"))'],
                    log_dir=log_dir,
                    cwd=repo_dir,
                    repo_root=repo_dir,
                    clean_wrapper=True,
                )
            self.assertEqual(meta['returncode'], 0)
            self.assertIn('RUSTC_WRAPPER', meta['scrubbed_env'])
            self.assertIn('RW=UNSET', open(meta['stdout_log'], encoding='utf-8').read())

    def test_stray_running_stderr_lines_and_partial_crash_preserve_target_order_pairing(self):
        # F5 regression: child test prints `Running helper...` on stderr, plus 2 real targets + Doc-tests
        stderr_txt = (
            '     Running unittests src/lib.rs (target/debug/deps/lib-111.exe)\n'
            'Running helper daemon on port 9000\n'
            '     Running tests/it.rs (target/debug/deps/it-222.exe)\n'
            '   Doc-tests yu_core\n'
        )
        stdout_txt = (
            'test result: ok. 5 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.01s\n'
            'test result: ok. 7 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.02s\n'
            'test result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s\n'
        )
        parsed = rq.parse_test_streams(stdout_txt, stderr_txt)
        self.assertEqual(parsed['passed'], 12)
        self.assertEqual(parsed['doc_passed'], 0)
        self.assertEqual([t['kind'] for t in parsed['targets']], ['binary', 'binary', 'doctest'])

        # Partial run where 2nd target crashed before emitting `test result:` (2 headers, 1 result):
        # 1st result MUST pair with 1st header (`binary`), never with last header (`doctest`)!
        stderr_crash = (
            '     Running unittests src/lib.rs (target/debug/deps/lib-111.exe)\n'
            '   Doc-tests yu_core\n'
        )
        stdout_crash = (
            'test result: ok. 5 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.01s\n'
        )
        parsed_c = rq.parse_test_streams(stdout_crash, stderr_crash)
        self.assertEqual(parsed_c['passed'], 5)
        self.assertEqual(parsed_c['doc_passed'], 0)

    def test_zero_non_doc_tests_warns_even_when_doctests_pass_unless_cargo_test_doc(self):
        # F6 regression: 0 unit tests + 3 passing doctests must still warn `WARN_ZERO_TESTS`
        with tempfile.TemporaryDirectory() as repo_dir, tempfile.TemporaryDirectory() as log_dir:
            py_code = (
                'import sys\n'
                'sys.stderr.write("     Running unittests src/lib.rs (target/debug/deps/lib-1.exe)\\n   Doc-tests yu_core\\n")\n'
                'sys.stdout.write("test result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out\\n'
                'test result: ok. 3 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out\\n")\n'
            )
            meta, _ = rq.run_command_quiet(
                [sys.executable, '-c', py_code],
                log_dir=log_dir,
                cwd=repo_dir,
                repo_root=repo_dir,
                expect_tests=True,
            )
            self.assertEqual(meta['status'], 'WARN_ZERO_TESTS')
            self.assertEqual(meta['parsed']['passed'], 0)
            self.assertEqual(meta['parsed']['doc_passed'], 3)

        # O5 regression: `cargo --config k=v test -p yu-core` is recognized as a test command
        self.assertTrue(rq.looks_like_test_command(['cargo', '--config', 'build.jobs=1', 'test', '-p', 'yu-core']))
        self.assertEqual(rq.looks_like_test_command(['cargo', 'test', '--doc', '-p', 'yu-core']), 'doctest_only')

    @unittest.skipUnless(os.name == 'nt', 'Windows 32-bit NTSTATUS exit code test')
    def test_windows_ntstatus_high_bit_exit_code_passed_through_subprocess_verbatim(self):
        # F4 regression: 0xC0000005 (3221225477) must NOT overflow CPython sys.exit() into -1 (4294967295)
        import subprocess
        with tempfile.TemporaryDirectory() as repo_dir, tempfile.TemporaryDirectory() as log_dir:
            proc = subprocess.run(
                [
                    sys.executable, '-B', os.path.join(HERE, 'run_quiet.py'),
                    '--log-dir', log_dir, '--repo', repo_dir,
                    '--', 'cmd.exe', '/c', 'exit -1073741819',
                ],
                capture_output=True,
                text=True,
            )
            self.assertEqual(proc.returncode & 0xFFFFFFFF, 0xC0000005)

    def test_cargo_verbose_quiet_and_parenthesized_child_lines_never_miscount_doctests_as_unit_tests(self):
        # R2-F1(a): `cargo test -v` emits `Running \`...rustc.exe ...\`` and `Running \`...rustdoc.exe --test ...\``
        # alongside `Running \`...\\target\\debug\\deps\\pq-123.exe\`` and `Doc-tests pq`.
        # With 0 unit tests + 1 doctest, passed MUST be 0 and doc_passed MUST be 1!
        stderr_v = (
            '   Compiling pq v0.1.0 (D:\\yu-work\\pq)\n'
            '     Running `C:\\rust\\bin\\rustc.exe --crate-name pq src\\lib.rs --out-dir D:\\yu-work\\pq\\target\\debug\\deps`\n'
            '     Running `C:\\rust\\bin\\rustc.exe --crate-name pq src\\lib.rs --test --out-dir D:\\yu-work\\pq\\target\\debug\\deps`\n'
            '    Finished `test` profile target(s) in 0.10s\n'
            '     Running `D:\\yu-work\\pq\\target\\debug\\deps\\pq-296ccb3d.exe`\n'
            '   Doc-tests pq\n'
            '     Running `C:\\rust\\bin\\rustdoc.exe --crate-name pq --test src\\lib.rs -L dependency=D:\\yu-work\\pq\\target\\debug\\deps`\n'
        )
        stdout_v = (
            'running 0 tests\n'
            'test result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s\n\n'
            'running 1 test\n'
            'test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.20s\n'
        )
        pv = rq.parse_test_streams(stdout_v, stderr_v)
        self.assertTrue(pv['headers_paired'])
        self.assertEqual(pv['passed'], 0)
        self.assertEqual(pv['doc_passed'], 1)

        # R2-F1(b): `cargo test -q` suppresses all stderr headers -> targets are `unknown` (`headers_paired=False`),
        # so `run_command_quiet` MUST emit `WARN_ZERO_TESTS` rather than falsely claiming `passed=1`!
        with tempfile.TemporaryDirectory() as repo_dir, tempfile.TemporaryDirectory() as log_dir:
            py_q = (
                'import sys\n'
                'sys.stdout.write("running 0 tests\\ntest result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out\\n'
                'running 1 test\\ntest result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out\\n")\n'
            )
            meta_q, _ = rq.run_command_quiet(
                [sys.executable, '-c', py_q],
                log_dir=log_dir,
                cwd=repo_dir,
                repo_root=repo_dir,
                expect_tests=True,
            )
            self.assertEqual(meta_q['status'], 'WARN_ZERO_TESTS')
            self.assertEqual(meta_q['parsed']['passed'], 0)
            self.assertEqual(meta_q['parsed']['unknown_passed'], 1)

        # R2-F1(c): stray child stderr line with parentheses `Running worker (pid=123)` MUST be ignored!
        stderr_child_paren = (
            '     Running unittests src/lib.rs (target/debug/deps/lib-111.exe)\n'
            'Running worker (pid=123)\n'
            '     Running tests/it.rs (target/debug/deps/it-222.exe)\n'
            '   Doc-tests pq\n'
        )
        stdout_child_paren = (
            'test result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out\n'
            'test result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out\n'
            'test result: ok. 3 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out\n'
        )
        pc = rq.parse_test_streams(stdout_child_paren, stderr_child_paren)
        self.assertTrue(pc['headers_paired'])
        self.assertEqual(pc['passed'], 0)
        self.assertEqual(pc['doc_passed'], 3)


if __name__ == '__main__':
    unittest.main(verbosity=2)
