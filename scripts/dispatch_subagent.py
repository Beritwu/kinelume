#!/usr/bin/env python3
"""Decoupled subagent dispatcher for svgvideo's five-role workflow (COMMS-PROTOCOL-V1).

Maps canonical workflow subagent roles (`NodeActor`, `Worker`, `AUDITOR`) to their
agent definitions under `.claude/agents/` and their model routes on the local
LiteLLM gateway (`http://127.0.0.1:4000`), enforcing routing, escalation,
failover, and halt rules:

- `Worker` (construction): `opencode-go/deepseek-v4.1-flash` primary, automatic
  failover to `commandcode/deepseek-v4.1-flash` on gateway error, timeout, or
  empty reply; if both fail, returns `EXECUTION_BLOCKED` (`RETRY_OR_ESCALATE`).
- `NodeActor` (mechanical supervisor, delivery gate, audit handoff & PASS/FIX
  triage): single-chain `grok-account/grok-4.7`; on failure, returns
  `EXECUTION_BLOCKED` (`HALT_OR_RETRY_PER_ATTEMPT_POLICY` per `commander.py attempt`
  retry/escalation rules, escalating to `USER` when retries are exhausted).
- `AUDITOR` (independent verification):
  * Default: `chatgpt/gpt-6.1-sol`.
  * Escalation: `chatgpt/gpt-6-astra` when `--rework` (`FIX` round) or
    `--audit-oversights >= 2`.
  * `gpt-6.1-sol` and `gpt-6-astra` share the `chatgpt/` upstream link, so one
    never acts as a failure fallback for the other.
  * Tiered quota / upstream unavailability fallback:
    - Routine `chatgpt/gpt-6.1-sol` -> `FALLBACK_NATIVE_SONNET`
      (`claude-sonnet-5-5-medium` in Antigravity host) when `native_sonnet_available`
      is True;
    - Escalated `chatgpt/gpt-6-astra` -> `FALLBACK_NATIVE_OPUS`
      (`claude-opus-5-5-medium` in Antigravity host) when `native_opus_available`
      is True;
    - If both `chatgpt/` and the corresponding native Claude tier are exhausted,
      returns `EXECUTION_BLOCKED` with `HALT_WAIT_USER`.

Both raw (`raw_stdout` / `raw_stderr`) and banner-stripped (`output` / `stderr`)
streams plus metadata of every invocation are persisted to
`D:/svgvideo-work/subagent-logs` (or `--log-dir` / `SVGVIDEO_SUBAGENT_LOG_DIR`)
so transcripts are never lost.
"""
import argparse
import datetime
import json
import os
import re
import shutil
import subprocess
import sys

DEFAULT_LOG_DIR = os.environ.get('SVGVIDEO_SUBAGENT_LOG_DIR', 'D:/svgvideo-work/subagent-logs')
WORKER_MODELS = ('opencode-go/deepseek-v4.1-flash', 'commandcode/deepseek-v4.1-flash')
NODE_ACTOR_MODEL = 'grok-account/grok-4.7'
AUDITOR_DEFAULT_MODEL = 'chatgpt/gpt-6.1-sol'
AUDITOR_ESCALATED_MODEL = 'chatgpt/gpt-6-astra'
NATIVE_SONNET_MODEL = 'claude-sonnet-5-5-medium'
NATIVE_OPUS_MODEL = 'claude-opus-5-5-medium'

ROLE_AGENTS = {
    'NodeActor': 'node-actor',
    'Worker': 'worker-executor',
    'AUDITOR': 'project-auditor',
}

CLI_BANNER_PATTERNS = (
    re.compile(r'^Permission allow rule \(.*\.claude[\\/].*settings(\.local)?\.json\): '),
    re.compile(r'^Warning: no stdin data received in \d+s, proceeding without it\.$'),
    re.compile(r'^\[claude-code:unrecognized_model\] \{'),
    re.compile(r"^We're changing auto mode to no longer charge for classifier requests in Claude Code\."),
)


class DispatchError(Exception):
    pass


def now_iso():
    return datetime.datetime.now().astimezone().replace(microsecond=0).isoformat()


def strip_cli_banners(text):
    lines = []
    for ln in (text or '').splitlines():
        if any(pat.search(ln) for pat in CLI_BANNER_PATTERNS):
            continue
        lines.append(ln)
    return '\n'.join(lines).strip()


def select_auditor_model(rework=False, audit_oversights=0):
    if isinstance(audit_oversights, bool) or not isinstance(audit_oversights, int) or audit_oversights < 0:
        raise DispatchError('audit_oversights must be a non-negative integer')
    if rework or audit_oversights >= 2:
        return AUDITOR_ESCALATED_MODEL
    return AUDITOR_DEFAULT_MODEL


def resolve_claude_binary():
    """Prefer the native `claude.exe` binary directly on Windows so `cmd.exe` never
    parses arguments, expands `%VAR%`, truncates multi-line text, or hits the 8191-char limit."""
    found = shutil.which('claude.exe')
    if found and os.path.isfile(found):
        return found
    shim = shutil.which('claude.cmd') or shutil.which('claude')
    if not shim:
        return None
    if shim.lower().endswith(('.cmd', '.bat')) and os.path.isfile(shim):
        shim_dir = os.path.dirname(os.path.abspath(shim))
        direct = os.path.join(shim_dir, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe')
        if os.path.isfile(direct):
            return direct
        try:
            with open(shim, 'r', encoding='utf-8', errors='replace') as fh:
                txt = fh.read()
            m = re.search(r'"%dp0%[\\/]([^"]+?claude\.exe)"', txt, re.I)
            if m:
                cand = os.path.normpath(os.path.join(shim_dir, m.group(1)))
                if os.path.isfile(cand):
                    return cand
        except OSError:
            pass
    return shim


AUDITOR_SCRUBBED_ENV_VARS = (
    'RUSTC_WRAPPER',
    'CARGO_BUILD_RUSTC_WRAPPER',
    'RUSTC_WORKSPACE_WRAPPER',
    'CARGO_BUILD_RUSTC_WORKSPACE_WRAPPER',
    'CARGO_TARGET_DIR',
    'CARGO_BUILD_TARGET_DIR',
    'NODE_OPTIONS',
)


def build_subprocess_env(agent, second_auditor_guard=False, base_env=None):
    """Return a copy of the process environment, scrubbing shared cache/loader
    overrides for `AUDITOR` runs so zero-trust verification runs cleanly."""
    env = dict(os.environ if base_env is None else base_env)
    if agent in ('project-auditor', 'second-auditor') or second_auditor_guard:
        removed = []
        for key in list(env):
            if key.upper() in AUDITOR_SCRUBBED_ENV_VARS:
                removed.append(key)
                del env[key]
        return env, sorted(removed)
    return env, []


def claude_cli_runner(agent, model, prompt, timeout_s, repo_root=None, second_auditor_guard=False):
    exe = resolve_claude_binary()
    if not exe:
        return {'returncode': 127, 'stdout': '', 'stderr': 'claude CLI not found on PATH', 'timed_out': False, 'scrubbed_env': []}
    agent_name = 'second-auditor' if second_auditor_guard else agent
    # Never pass `prompt` in argv: deliver it exclusively on UTF-8 stdin so leading `-` flags,
    # multi-line prompts, `%VAR%` tokens, quotes, and >8 KB briefs arrive byte-identically.
    cmd = [exe, '-p', '--no-session-persistence', '--agent', agent_name, '--model', model]
    if agent in ('worker-executor', 'node-actor', 'project-auditor') and not second_auditor_guard:
        cmd[2:2] = ['--permission-mode', 'bypassPermissions']
    child_env, scrubbed_env = build_subprocess_env(agent_name, second_auditor_guard=second_auditor_guard)
    try:
        proc = subprocess.run(
            cmd,
            cwd=repo_root or os.getcwd(),
            env=child_env,
            input=prompt.encode('utf-8'),
            capture_output=True,
            timeout=timeout_s,
        )
        out = proc.stdout.decode('utf-8', 'replace') if isinstance(proc.stdout, bytes) else (proc.stdout or '')
        err = proc.stderr.decode('utf-8', 'replace') if isinstance(proc.stderr, bytes) else (proc.stderr or '')
        return {'returncode': proc.returncode, 'stdout': out, 'stderr': err, 'timed_out': False, 'scrubbed_env': scrubbed_env}
    except subprocess.TimeoutExpired as exc:
        out = exc.stdout.decode('utf-8', 'replace') if isinstance(exc.stdout, bytes) else (exc.stdout or '')
        err = exc.stderr.decode('utf-8', 'replace') if isinstance(exc.stderr, bytes) else (exc.stderr or '')
        return {
            'returncode': 124,
            'stdout': out,
            'stderr': err + '\n[dispatch_subagent: timeout]',
            'timed_out': True,
            'scrubbed_env': scrubbed_env,
        }


def write_dispatch_log(log_dir, role, record):
    os.makedirs(log_dir, exist_ok=True)
    stamp = datetime.datetime.now().strftime('%Y%m%d-%H%M%S-%f')
    safe_role = re.sub(r'[^A-Za-z0-9_-]', '_', role)
    path = os.path.join(log_dir, f'{stamp}-{safe_role}.json')
    with open(path, 'w', encoding='utf-8', newline='\n') as fh:
        json.dump(record, fh, indent=2, ensure_ascii=False)
        fh.write('\n')
    return path.replace(os.sep, '/')


def _persist_log(log_dir, role, result):
    try:
        result['log_file'] = write_dispatch_log(log_dir, role, result)
    except OSError as exc:
        result['log_file'] = None
        result['log_error'] = f'{type(exc).__name__}: {exc}'


def dispatch(role, prompt, rework=False, audit_oversights=0, native_opus_available=True,
             native_sonnet_available=True, timeout_s=900, log_dir=DEFAULT_LOG_DIR,
             repo_root=None, second_auditor_guard=False, runner=None):
    if role not in ROLE_AGENTS:
        raise DispatchError(f'role {role!r} must be one of {tuple(ROLE_AGENTS)}')
    if not isinstance(prompt, str) or not prompt.strip():
        raise DispatchError('prompt must be a non-empty string')
    if isinstance(timeout_s, bool) or not isinstance(timeout_s, (int, float)) or timeout_s <= 0:
        raise DispatchError('timeout_s must be a positive number')
    agent = ROLE_AGENTS[role]
    run_fn = runner or (lambda a, m, p, t: claude_cli_runner(
        a, m, p, t, repo_root=repo_root, second_auditor_guard=second_auditor_guard))

    if role == 'Worker':
        candidates = list(WORKER_MODELS)
    elif role == 'NodeActor':
        candidates = [NODE_ACTOR_MODEL]
    else:
        candidates = [select_auditor_model(rework=rework, audit_oversights=audit_oversights)]

    attempts = []
    for model in candidates:
        started = now_iso()
        raw = run_fn(agent, model, prompt, timeout_s)
        raw_out = raw.get('stdout') or ''
        raw_err = raw.get('stderr') or ''
        cleaned = strip_cli_banners(raw_out)
        ok = (raw.get('returncode') == 0) and (not raw.get('timed_out')) and bool(cleaned)
        entry = {
            'agent': agent,
            'model': model,
            'started_at': started,
            'ended_at': now_iso(),
            'returncode': raw.get('returncode'),
            'timed_out': bool(raw.get('timed_out')),
            'ok': ok,
            'raw_stdout': raw_out,
            'raw_stderr': raw_err,
            'output': cleaned,
            'stderr': strip_cli_banners(raw_err),
            'scrubbed_env': list(raw.get('scrubbed_env') or []),
        }
        attempts.append(entry)
        if ok:
            result = {
                'status': 'OK',
                'role': role,
                'agent': agent,
                'model_used': model,
                'action': 'PROCEED',
                'output': cleaned,
                'attempts': attempts,
            }
            _persist_log(log_dir, role, result)
            return result

    if role == 'AUDITOR':
        escalated = bool(rework or audit_oversights >= 2)
        if escalated and native_opus_available:
            result = {
                'status': 'FALLBACK_NATIVE_OPUS',
                'role': role,
                'agent': agent,
                'model_used': None,
                'fallback_model': NATIVE_OPUS_MODEL,
                'action': 'USE_ANTIGRAVITY_NATIVE_OPUS_OR_HALT_IF_EXHAUSTED',
                'reason': 'chatgpt upstream unavailable or quota exhausted on escalated audit; switch AUDITOR temporarily to native Claude Opus 5.5',
                'output': '',
                'attempts': attempts,
            }
        elif (not escalated) and native_sonnet_available:
            result = {
                'status': 'FALLBACK_NATIVE_SONNET',
                'role': role,
                'agent': agent,
                'model_used': None,
                'fallback_model': NATIVE_SONNET_MODEL,
                'action': 'USE_ANTIGRAVITY_NATIVE_SONNET_OR_HALT_IF_EXHAUSTED',
                'reason': 'chatgpt upstream unavailable or quota exhausted on routine audit; switch AUDITOR temporarily to native Claude Sonnet 5.5',
                'output': '',
                'attempts': attempts,
            }
        else:
            tier_label = 'Claude Opus 5.5' if escalated else 'Claude Sonnet 5.5'
            result = {
                'status': 'EXECUTION_BLOCKED',
                'role': role,
                'agent': agent,
                'model_used': None,
                'action': 'HALT_WAIT_USER',
                'reason': f'AUDITOR chatgpt chain and native {tier_label} fallback are both unavailable/exhausted; stop and wait for USER',
                'output': '',
                'attempts': attempts,
            }
    elif role == 'NodeActor':
        result = {
            'status': 'EXECUTION_BLOCKED',
            'role': role,
            'agent': agent,
            'model_used': None,
            'action': 'HALT_OR_RETRY_PER_ATTEMPT_POLICY',
            'reason': 'NodeActor single-chain model (grok-account/grok-4.7) unavailable; record EXECUTION_BLOCKED and follow retry/escalation policy or wait for USER',
            'output': '',
            'attempts': attempts,
        }
    else:
        result = {
            'status': 'EXECUTION_BLOCKED',
            'role': role,
            'agent': agent,
            'model_used': None,
            'action': 'RETRY_OR_ESCALATE',
            'reason': 'both DeepSeek V4.1 Flash providers failed, timed out, or returned an empty reply',
            'output': '',
            'attempts': attempts,
        }
    _persist_log(log_dir, role, result)
    return result


def main(argv=None):
    ap = argparse.ArgumentParser(description='Dispatch a decoupled workflow subagent (NodeActor, Worker, AUDITOR).')
    ap.add_argument('--role', required=True, choices=tuple(ROLE_AGENTS))
    ap.add_argument('--prompt-file', help='UTF-8 file containing the prompt')
    ap.add_argument('--prompt', help='Inline prompt text')
    ap.add_argument('--rework', action='store_true', help='Node is in a FIX/rework round (escalates AUDITOR to gpt-6-astra)')
    ap.add_argument('--audit-oversights', type=int, default=0, help='Prior audit oversights count (>=2 escalates to gpt-6-astra)')
    ap.add_argument('--no-native-sonnet', action='store_true', help='Mark Antigravity native Claude Sonnet 5.5 quota as exhausted')
    ap.add_argument('--no-native-opus', action='store_true', help='Mark Antigravity native Claude Opus 5.5 quota as exhausted')
    ap.add_argument('--no-native-claude', action='store_true', help='Mark both Antigravity native Claude Sonnet 5.5 and Opus 5.5 quotas as exhausted')
    ap.add_argument('--second-auditor-guard', action='store_true', help='Run AUDITOR under the strict second-auditor PreToolUse hook')
    ap.add_argument('--timeout-s', type=int, default=900)
    ap.add_argument('--log-dir', default=DEFAULT_LOG_DIR)
    ap.add_argument('--repo', default=os.path.abspath(os.path.join(os.path.dirname(__file__), '..')))
    ap.add_argument('--json', action='store_true')
    args = ap.parse_args(argv)

    if bool(args.prompt_file) == bool(args.prompt):
        print('FAIL  specify exactly one of --prompt-file or --prompt', file=sys.stderr)
        return 1
    if args.prompt_file:
        try:
            with open(args.prompt_file, 'r', encoding='utf-8-sig') as fh:
                prompt = fh.read()
        except (OSError, UnicodeDecodeError) as exc:
            print(f'FAIL  cannot read --prompt-file {args.prompt_file!r} ({type(exc).__name__}: {exc})', file=sys.stderr)
            return 1
    else:
        prompt = args.prompt.lstrip('\ufeff')
    try:
        res = dispatch(
            role=args.role,
            prompt=prompt,
            rework=args.rework,
            audit_oversights=args.audit_oversights,
            native_opus_available=not (args.no_native_opus or args.no_native_claude),
            native_sonnet_available=not (args.no_native_sonnet or args.no_native_claude),
            timeout_s=args.timeout_s,
            log_dir=args.log_dir,
            repo_root=args.repo,
            second_auditor_guard=args.second_auditor_guard,
        )
    except DispatchError as exc:
        print(f'FAIL  {exc}', file=sys.stderr)
        return 1

    if args.json:
        print(json.dumps(res, indent=2, ensure_ascii=True))
    else:
        print(f"status: {res['status']}")
        print(f"role: {res['role']} (agent={res['agent']})")
        print(f"model_used: {res.get('model_used') or 'none'}")
        if res.get('fallback_model'):
            print(f"fallback_model: {res['fallback_model']}")
        print(f"action: {res['action']}")
        print(f"log_file: {res.get('log_file') or 'none'}")
        if res.get('log_error'):
            print(f"log_error: {res['log_error']}")
        if res.get('reason'):
            print(f"reason: {res['reason']}")
        if res.get('output'):
            print('--- output ---')
            print(res['output'])
    return 0 if res['status'] == 'OK' else 2


if __name__ == '__main__':
    sys.exit(main())
