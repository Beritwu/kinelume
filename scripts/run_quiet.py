#!/usr/bin/env python3
"""Raw-evidence-preserving compact command runner for Worker / NodeActor in svgvideo.

Executes a build or test command while streaming unmodified raw stdout and stderr bytes
directly to out-of-repo files under `D:/svgvideo-work/run-logs` (never buffering via
`subprocess.PIPE`, avoiding pipe deadlocks and timing distortion), writes a JSON manifest
with exact `argv`, `cwd`, timestamps, RAM observations, and SHA-256 hashes of the raw
streams, and prints a single-line summary to stdout so subagent LLM context stays compact
without losing verifiable raw evidence for `REPORT.md` or audit checks.
"""
import argparse
import ctypes
import datetime
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import time

DEFAULT_LOG_ROOT = os.environ.get('SVGVIDEO_RUN_LOG_DIR', 'D:/svgvideo-work/run-logs')
RESOURCE_ABORT_EXIT = 125
TIMEOUT_EXIT = 124

RUNNING_PAREN_HDR_RE = re.compile(
    r'^\s*Running(?:\s+unittests)?\s+([^\r\n()]+?\([^\r\n()]*[\\/]+deps[\\/]+[^\r\n()]+\))\s*$'
)
RUNNING_BACKTICK_HDR_RE = re.compile(
    r'^\s*Running\s+`([^`\r\n]*[\\/]+deps[\\/]+[^`\r\n]+)`\s*$'
)
DOCTEST_HDR_RE = re.compile(r'^\s*Doc-tests\s+(\S+)\s*$')
CARGO_RESULT_RE = re.compile(
    r'^\s*test result:\s*(ok|FAILED)\.\s*'
    r'(\d+)\s+passed;\s*(\d+)\s+failed;\s*(\d+)\s+ignored;\s*'
    r'(\d+)\s+measured;\s*(\d+)\s+filtered out'
)
ANSI_RE = re.compile(r'\x1b\[[0-9;]*[A-Za-z]')
VITEST_TESTS_RE = re.compile(r'^\s*Tests\s+(?:(\d+)\s+failed\s*\|\s*)?(\d+)\s+passed\b')
NODE_TEST_PASS_RE = re.compile(r'^\s*(?:ℹ|#)\s*pass\s+(\d+)\s*$')
NODE_TEST_FAIL_RE = re.compile(r'^\s*(?:ℹ|#)\s*fail\s+(\d+)\s*$')


class RunnerError(Exception):
    pass


def now_iso():
    return datetime.datetime.now().astimezone().replace(microsecond=0).isoformat()


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, 'rb') as fh:
        while True:
            chunk = fh.read(65536)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def query_available_ram_mib():
    """Return available physical RAM in MiB on Windows via GlobalMemoryStatusEx, or None."""
    if os.name != 'nt':
        return None
    try:
        class MEMORYSTATUSEX(ctypes.Structure):
            _fields_ = [
                ('dwLength', ctypes.c_ulong),
                ('dwMemoryLoad', ctypes.c_ulong),
                ('ullTotalPhys', ctypes.c_ulonglong),
                ('ullAvailPhys', ctypes.c_ulonglong),
                ('ullTotalPageFile', ctypes.c_ulonglong),
                ('ullAvailPageFile', ctypes.c_ulonglong),
                ('ullTotalVirtual', ctypes.c_ulonglong),
                ('ullAvailVirtual', ctypes.c_ulonglong),
                ('ullAvailExtendedVirtual', ctypes.c_ulonglong),
            ]
        stat = MEMORYSTATUSEX()
        stat.dwLength = ctypes.sizeof(MEMORYSTATUSEX)
        if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(stat)):
            return int(stat.ullAvailPhys // (1024 * 1024))
    except Exception:
        return None
    return None


def query_free_disk_gib(path):
    target = os.path.abspath(path)
    while not os.path.exists(target):
        parent = os.path.dirname(target)
        if parent == target:
            break
        target = parent
    try:
        usage = shutil.disk_usage(target)
        return round(usage.free / float(1024 ** 3), 2)
    except OSError:
        return None


def is_inside_repo(candidate_path, repo_root):
    if not repo_root:
        return False
    cand = os.path.normcase(os.path.realpath(os.path.abspath(candidate_path)))
    root = os.path.normcase(os.path.realpath(os.path.abspath(repo_root)))
    return cand == root or cand.startswith(root + os.sep)


def parse_test_streams(stdout_text, stderr_text):
    """Parse Vitest, Node `node:test`, and Cargo test summaries."""
    targets = []

    stderr_headers = []
    for ln in (stderr_text or '').splitlines():
        m_doc = DOCTEST_HDR_RE.match(ln)
        if m_doc:
            stderr_headers.append(('doctest', m_doc.group(1)))
            continue
        m_par = RUNNING_PAREN_HDR_RE.match(ln)
        if m_par:
            stderr_headers.append(('binary', m_par.group(1).strip()))
            continue
        m_bt = RUNNING_BACKTICK_HDR_RE.match(ln)
        if m_bt:
            cmd_inside = m_bt.group(1).strip()
            exe_tok = cmd_inside.split()[0].lower() if cmd_inside.split() else ''
            base_exe = os.path.basename(exe_tok)
            if base_exe not in ('rustc', 'rustc.exe', 'rustdoc', 'rustdoc.exe'):
                stderr_headers.append(('binary', cmd_inside))

    stdout_results = []
    for ln in (stdout_text or '').splitlines():
        m_res = CARGO_RESULT_RE.match(ln)
        if m_res:
            stdout_results.append((
                m_res.group(1),
                int(m_res.group(2)),
                int(m_res.group(3)),
                int(m_res.group(4)),
                int(m_res.group(5)),
                int(m_res.group(6)),
            ))

    headers_paired = bool(stdout_results) and (len(stderr_headers) == len(stdout_results))
    if stdout_results:
        for idx, (status, passed, failed, ignored, measured, filtered) in enumerate(stdout_results):
            if headers_paired:
                kind, name = stderr_headers[idx]
            elif idx < len(stderr_headers) and len(stderr_headers) > len(stdout_results):
                kind, name = stderr_headers[idx]
            else:
                kind, name = 'unknown', f'target_{idx + 1}'
            targets.append({
                'kind': kind,
                'target': name,
                'status': status,
                'passed': passed,
                'failed': failed,
                'ignored': ignored,
                'measured': measured,
                'filtered_out': filtered,
            })

    non_doc = [t for t in targets if t['kind'] == 'binary']
    doc_only = [t for t in targets if t['kind'] == 'doctest']
    unknown_only = [t for t in targets if t['kind'] == 'unknown']
    non_doc_passed = sum(t['passed'] for t in non_doc)
    non_doc_failed = sum(t['failed'] for t in non_doc)
    non_doc_ignored = sum(t['ignored'] for t in non_doc)
    non_doc_filtered = sum(t['filtered_out'] for t in non_doc)
    doc_passed = sum(t['passed'] for t in doc_only)
    doc_failed = sum(t['failed'] for t in doc_only)
    unknown_passed = sum(t['passed'] for t in unknown_only)
    unknown_failed = sum(t['failed'] for t in unknown_only)

    vitest_passed = 0
    vitest_failed = 0
    node_passed = 0
    node_failed = 0
    if not targets:
        combined_lines = [ANSI_RE.sub('', ln) for ln in (stdout_text or '').splitlines()]
        for ln in combined_lines:
            m_vt = VITEST_TESTS_RE.match(ln)
            if m_vt:
                vitest_failed += int(m_vt.group(1) or 0)
                vitest_passed += int(m_vt.group(2))
                continue
            m_np = NODE_TEST_PASS_RE.match(ln)
            if m_np:
                node_passed += int(m_np.group(1))
                continue
            m_nf = NODE_TEST_FAIL_RE.match(ln)
            if m_nf:
                node_failed += int(m_nf.group(1))

    if targets:
        framework = 'cargo'
        passed_cnt, failed_cnt = non_doc_passed, non_doc_failed
    elif vitest_passed or vitest_failed:
        framework = 'vitest'
        passed_cnt, failed_cnt = vitest_passed, vitest_failed
    elif node_passed or node_failed:
        framework = 'node:test'
        passed_cnt, failed_cnt = node_passed, node_failed
    else:
        framework = 'generic'
        passed_cnt, failed_cnt = 0, 0

    return {
        'framework': framework,
        'headers_paired': headers_paired,
        'targets': targets,
        'non_doc_targets': len(non_doc),
        'doc_targets': len(doc_only),
        'unknown_targets': len(unknown_only),
        'passed': passed_cnt,
        'failed': failed_cnt,
        'ignored': non_doc_ignored,
        'filtered_out': non_doc_filtered,
        'doc_passed': doc_passed,
        'doc_failed': doc_failed,
        'unknown_passed': unknown_passed,
        'unknown_failed': unknown_failed,
    }


CARGO_GLOBAL_VALUE_OPTS = frozenset({'--color', '--config', '--explain', '--manifest-path', '-C', '-Z'})
PNPM_TEST_TOKENS = frozenset({
    'test', 'test:unit', 'test:integration', 'test:repair',
    'test:e2e:happy', 'test:e2e:repair', 'test:n04',
})


def looks_like_test_command(argv, expect_tests=False):
    if expect_tests:
        return True
    if not argv:
        return False
    prog = os.path.basename(argv[0]).lower()
    if prog in ('cargo', 'cargo.exe'):
        sub_argv = list(argv[1:])
        if '--' in sub_argv:
            sub_argv = sub_argv[:sub_argv.index('--')]
        i = 0
        while i < len(sub_argv):
            tok = sub_argv[i]
            if tok.startswith('+'):
                i += 1
                continue
            if tok in CARGO_GLOBAL_VALUE_OPTS:
                i += 2
                continue
            if tok.startswith('-'):
                i += 1
                continue
            if tok == 'test':
                if '--no-run' in sub_argv or '--list' in sub_argv:
                    return False
                if '--doc' in sub_argv:
                    return 'doctest_only'
                return True
            if tok == 'nextest':
                return 'run' in sub_argv and '--no-run' not in sub_argv
            return False
    if prog in ('pnpm', 'pnpm.cmd', 'pnpm.exe', 'npm', 'npm.cmd', 'vitest', 'vitest.cmd'):
        if prog.startswith('vitest'):
            return True
        return any(tok in PNPM_TEST_TOKENS for tok in argv[1:])
    if prog in ('node', 'node.exe'):
        return '--test' in argv[1:]
    return False


def resolve_windows_executable(argv):
    """Resolve `.cmd`/`.bat` shims (e.g. `pnpm` -> `pnpm.cmd`) on Windows when `shell=False`."""
    if os.name != 'nt' or not argv:
        return list(argv)
    prog = argv[0]
    if os.path.isfile(prog):
        return list(argv)
    found = shutil.which(prog)
    if found:
        out = list(argv)
        out[0] = found
        return out
    return list(argv)


def kill_process_tree(pid):
    if os.name == 'nt':
        r = subprocess.run(
            ['taskkill', '/T', '/F', '/PID', str(pid)],
            capture_output=True,
            text=True,
            encoding='utf-8',
            errors='replace',
        )
        return {'method': 'taskkill /T /F', 'returncode': r.returncode, 'detail': (r.stdout + ' ' + r.stderr).strip()}
    try:
        os.killpg(os.getpgid(pid), 9)
        return {'method': 'killpg(SIGKILL)', 'returncode': 0, 'detail': ''}
    except OSError as exc:
        return {'method': 'killpg(SIGKILL)', 'returncode': 1, 'detail': str(exc)}


def run_command_quiet(argv, log_dir=DEFAULT_LOG_ROOT, label='cmd', cwd=None, repo_root=None,
                      timeout_s=None, min_ram_mib=0, stop_ram_mib=0, min_disk_gib=0.0,
                      expect_tests=False, clean_wrapper=False, ram_probe=query_available_ram_mib,
                      disk_probe=query_free_disk_gib):
    if not argv or not isinstance(argv, (list, tuple)):
        raise RunnerError('command argv must be a non-empty list (pass `-- <command> ...`)')
    work_cwd = os.path.abspath(cwd or os.getcwd())
    eff_repo = os.path.abspath(repo_root) if repo_root else work_cwd
    abs_log_dir = os.path.abspath(log_dir)
    if is_inside_repo(abs_log_dir, eff_repo):
        raise RunnerError(f'log_dir {abs_log_dir!r} is inside repository {eff_repo!r}; logs must be written outside the repo (e.g. {DEFAULT_LOG_ROOT})')
    if timeout_s is not None and (isinstance(timeout_s, bool) or timeout_s <= 0):
        raise RunnerError('timeout_s must be positive when set')

    os.makedirs(abs_log_dir, exist_ok=True)
    safe_label = re.sub(r'[^A-Za-z0-9._-]+', '_', label).strip('_') or 'cmd'
    stamp = datetime.datetime.now().strftime('%Y%m%d-%H%M%S-%f')
    prefix = os.path.join(abs_log_dir, f'{stamp}-{safe_label}')
    out_path = prefix + '.stdout.log'
    err_path = prefix + '.stderr.log'
    meta_path = prefix + '.meta.json'

    start_ram = ram_probe()
    free_disk = disk_probe(abs_log_dir)
    if min_ram_mib and start_ram is not None and start_ram < min_ram_mib:
        meta = {
            'status': 'RESOURCE_ABORT',
            'abort_reason': f'start AvailableBytes {start_ram} MiB < min_ram_mib {min_ram_mib} MiB',
            'argv': list(argv),
            'cwd': work_cwd,
            'started_at': now_iso(),
            'ended_at': now_iso(),
            'returncode': RESOURCE_ABORT_EXIT,
            'ram_start_mib': start_ram,
            'ram_min_mib': start_ram,
            'disk_free_gib': free_disk,
        }
        with open(meta_path, 'w', encoding='utf-8', newline='\n') as fh:
            json.dump(meta, fh, indent=2, ensure_ascii=False)
            fh.write('\n')
        return meta, meta_path.replace(os.sep, '/')

    if min_disk_gib and free_disk is not None and free_disk < min_disk_gib:
        meta = {
            'status': 'RESOURCE_ABORT',
            'abort_reason': f'log volume free {free_disk} GiB < min_disk_gib {min_disk_gib} GiB',
            'argv': list(argv),
            'cwd': work_cwd,
            'started_at': now_iso(),
            'ended_at': now_iso(),
            'returncode': RESOURCE_ABORT_EXIT,
            'ram_start_mib': start_ram,
            'ram_min_mib': start_ram,
            'disk_free_gib': free_disk,
        }
        with open(meta_path, 'w', encoding='utf-8', newline='\n') as fh:
            json.dump(meta, fh, indent=2, ensure_ascii=False)
            fh.write('\n')
        return meta, meta_path.replace(os.sep, '/')

    child_env = dict(os.environ)
    scrubbed = []
    if clean_wrapper:
        for k in list(child_env):
            if k.upper() in ('RUSTC_WRAPPER', 'CARGO_BUILD_RUSTC_WRAPPER',
                             'RUSTC_WORKSPACE_WRAPPER', 'CARGO_BUILD_RUSTC_WORKSPACE_WRAPPER',
                             'NODE_OPTIONS'):
                scrubbed.append(k)
                del child_env[k]

    exec_argv = resolve_windows_executable(argv)
    creationflags = getattr(subprocess, 'CREATE_NEW_PROCESS_GROUP', 0) if os.name == 'nt' else 0
    popen_kw = {
        'cwd': work_cwd,
        'env': child_env,
        'stdin': subprocess.DEVNULL,
    }
    if os.name == 'nt':
        popen_kw['creationflags'] = creationflags
    else:
        popen_kw['start_new_session'] = True

    started_at = now_iso()
    t0 = time.monotonic()
    min_observed_ram = start_ram
    timed_out = False
    ram_aborted = False
    kill_info = None

    try:
        with open(out_path, 'wb') as out_fh, open(err_path, 'wb') as err_fh:
            proc = subprocess.Popen(exec_argv, stdout=out_fh, stderr=err_fh, **popen_kw)
            while True:
                rc = proc.poll()
                cur_ram = ram_probe()
                if cur_ram is not None:
                    min_observed_ram = cur_ram if min_observed_ram is None else min(min_observed_ram, cur_ram)
                    if stop_ram_mib and rc is None and cur_ram < stop_ram_mib:
                        ram_aborted = True
                        kill_info = kill_process_tree(proc.pid)
                        try:
                            proc.wait(timeout=10)
                        except subprocess.TimeoutExpired:
                            proc.kill()
                            proc.wait(timeout=5)
                        break
                if rc is not None:
                    break
                if timeout_s is not None and (time.monotonic() - t0) >= timeout_s:
                    timed_out = True
                    kill_info = kill_process_tree(proc.pid)
                    try:
                        proc.wait(timeout=10)
                    except subprocess.TimeoutExpired:
                        proc.kill()
                        proc.wait(timeout=5)
                    break
                time.sleep(0.05)
    except OSError as exc:
        raise RunnerError(f'failed to execute {argv[0]!r}: {type(exc).__name__}: {exc}')

    elapsed_s = round(time.monotonic() - t0, 3)
    ended_at = now_iso()
    if ram_aborted:
        exit_code = RESOURCE_ABORT_EXIT
    elif timed_out:
        exit_code = TIMEOUT_EXIT
    else:
        exit_code = int(proc.returncode)

    out_sha = sha256_file(out_path)
    err_sha = sha256_file(err_path)
    out_bytes = os.path.getsize(out_path)
    err_bytes = os.path.getsize(err_path)
    with open(out_path, 'rb') as fh:
        out_txt = fh.read().decode('utf-8', 'replace')
    with open(err_path, 'rb') as fh:
        err_txt = fh.read().decode('utf-8', 'replace')

    parsed = parse_test_streams(out_txt, err_txt)
    test_expected = looks_like_test_command(argv, expect_tests=expect_tests)
    warnings = []
    if exit_code == 0 and test_expected:
        total_ran = parsed['passed'] + parsed['failed'] + parsed['doc_passed'] + parsed['doc_failed']
        if parsed['framework'] == 'cargo':
            if test_expected == 'doctest_only':
                doc_total = parsed['doc_passed'] + parsed['doc_failed'] + parsed.get('unknown_passed', 0) + parsed.get('unknown_failed', 0)
                if doc_total == 0:
                    warnings.append('WARN_ZERO_TESTS')
            elif (parsed['passed'] + parsed['failed']) == 0 or not parsed.get('headers_paired', False):
                warnings.append('WARN_ZERO_TESTS')
        elif total_ran == 0:
            warnings.append('WARN_ZERO_TESTS')

    if ram_aborted:
        status = 'RESOURCE_ABORT'
    elif timed_out:
        status = 'TIMEOUT'
    elif exit_code != 0:
        status = 'FAIL'
    elif warnings:
        status = 'WARN_ZERO_TESTS'
    else:
        status = 'PASS'

    meta = {
        'status': status,
        'argv': list(argv),
        'cwd': work_cwd.replace(os.sep, '/'),
        'started_at': started_at,
        'ended_at': ended_at,
        'elapsed_s': elapsed_s,
        'returncode': exit_code,
        'timed_out': timed_out,
        'ram_aborted': ram_aborted,
        'ram_start_mib': start_ram,
        'ram_min_mib': min_observed_ram,
        'disk_free_gib': free_disk,
        'scrubbed_env': sorted(scrubbed),
        'kill_info': kill_info,
        'warnings': warnings,
        'stdout_log': out_path.replace(os.sep, '/'),
        'stdout_bytes': out_bytes,
        'stdout_sha256': out_sha,
        'stderr_log': err_path.replace(os.sep, '/'),
        'stderr_bytes': err_bytes,
        'stderr_sha256': err_sha,
        'parsed': parsed,
    }
    with open(meta_path, 'w', encoding='utf-8', newline='\n') as fh:
        json.dump(meta, fh, indent=2, ensure_ascii=False)
        fh.write('\n')
    return meta, meta_path.replace(os.sep, '/')


def format_one_line_summary(meta, meta_path):
    st = meta['status']
    rc = meta['returncode']
    if 'parsed' not in meta:
        return f"{st} [exit={rc}] reason={meta.get('abort_reason', '')} meta={meta_path}"
    p = meta['parsed']
    parts = [f'{st} [exit={rc}', f'elapsed={meta["elapsed_s"]}s']
    if p['framework'] in ('cargo', 'vitest', 'node:test') or p['passed'] or p['failed']:
        parts.append(f"passed={p['passed']}")
        parts.append(f"failed={p['failed']}")
        if p['ignored']:
            parts.append(f"ignored={p['ignored']}")
        if p['filtered_out']:
            parts.append(f"filtered_out={p['filtered_out']}")
        if p['doc_passed'] or p['doc_failed']:
            parts.append(f"doc={p['doc_passed']}/{p['doc_failed']}")
        if p.get('unknown_passed') or p.get('unknown_failed'):
            parts.append(f"unattributed={p['unknown_passed']}/{p['unknown_failed']}")
    head = ', '.join(parts) + ']'
    return f"{head} stdout={meta['stdout_log']} stderr={meta['stderr_log']} meta={meta_path}"


def main(argv=None):
    raw_argv = list(sys.argv[1:] if argv is None else argv)
    if '--' in raw_argv:
        sep = raw_argv.index('--')
        opt_part, cmd_part = raw_argv[:sep], raw_argv[sep + 1:]
    else:
        opt_part, cmd_part = raw_argv, []

    ap = argparse.ArgumentParser(
        prog='run_quiet.py',
        description='Run a command writing byte-exact raw stdout/stderr outside the repo and printing a 1-line summary.',
    )
    ap.add_argument('--log-dir', default=DEFAULT_LOG_ROOT, help='Out-of-repo directory for raw logs and manifest')
    ap.add_argument('--label', default='cmd', help='Short filename label for log files')
    ap.add_argument('--cwd', default=None, help='Working directory for child command')
    ap.add_argument('--repo', default=os.path.abspath(os.path.join(os.path.dirname(__file__), '..')),
                    help='Repository root (used to forbid writing logs inside the repo)')
    ap.add_argument('--timeout-s', type=float, default=None, help='Optional timeout in seconds (kills process tree)')
    ap.add_argument('--min-ram-mib', type=int, default=0, help='Minimum AvailableBytes in MiB required before starting (e.g. 2048)')
    ap.add_argument('--stop-ram-mib', type=int, default=0, help='Abort as RESOURCE_ABORT if AvailableBytes drops below this MiB (e.g. 700)')
    ap.add_argument('--min-disk-gib', type=float, default=0.0, help='Minimum free disk GiB on log volume (e.g. 8)')
    ap.add_argument('--expect-tests', action='store_true', help='Flag WARN_ZERO_TESTS if exit 0 ran 0 tests')
    ap.add_argument('--clean-wrapper', action='store_true',
                    help='Unset compiler/runtime wrapper environment variables for clean evidence runs')
    ap.add_argument('--json', action='store_true', help='Print full metadata JSON instead of 1-line summary')
    args = ap.parse_args(opt_part)

    try:
        meta, meta_path = run_command_quiet(
            cmd_part,
            log_dir=args.log_dir,
            label=args.label,
            cwd=args.cwd,
            repo_root=args.repo,
            timeout_s=args.timeout_s,
            min_ram_mib=args.min_ram_mib,
            stop_ram_mib=args.stop_ram_mib,
            min_disk_gib=args.min_disk_gib,
            expect_tests=args.expect_tests,
            clean_wrapper=args.clean_wrapper,
        )
    except RunnerError as exc:
        print(f'FAIL  {exc}', file=sys.stderr)
        return 2

    if args.json:
        out = dict(meta)
        out['meta_path'] = meta_path
        print(json.dumps(out, indent=2, ensure_ascii=True))
    else:
        print(format_one_line_summary(meta, meta_path))
    return int(meta['returncode'])


def exit_with_exact_code(code):
    """Terminate the current process with the exact 32-bit exit code on Windows (avoiding
    CPython `sys.exit()` C-long overflow to `-1` on unsigned NTSTATUS codes >= 0x80000000)."""
    sys.stdout.flush()
    sys.stderr.flush()
    if os.name == 'nt':
        ctypes.windll.kernel32.ExitProcess(ctypes.c_uint32(int(code) & 0xFFFFFFFF))
    sys.exit(int(code))


if __name__ == '__main__':
    exit_with_exact_code(main())
