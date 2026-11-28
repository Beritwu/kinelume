#!/usr/bin/env python3
"""Video Master paid Colab bridge, using Google's official google-colab-cli.

Independent cloud tooling: does not add remote nodes to the frozen farm scheduler.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import time
import uuid

REPO = Path(__file__).resolve().parents[2]


def write_json(path, data):
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n")
    temporary.chmod(0o600)
    temporary.replace(path)


class Bridge:
    def __init__(self, cli, auth, job_dir=None):
        self.cli = cli
        self.auth = auth
        self.job_dir = job_dir

    def call(self, *args, timeout=120, interactive=False):
        command = [self.cli, "--auth", self.auth]
        if self.job_dir:
            command += ["--config", str(self.job_dir / "sessions.json")]
        command += list(args)
        if args[0] == "upload":
            # Use the same environment and pinned Contents client as the CLI.
            shebang = Path(self.cli).read_text().splitlines()[0]
            interpreter = shebang.removeprefix("#!").strip()
            if not interpreter.startswith("/") or not Path(interpreter).is_file():
                raise RuntimeError("Colab CLI needs an absolute Python shebang for chunked transfer")
            command = [interpreter, str(Path(__file__).with_name("colab-upload.py")),
                       str(self.job_dir / "sessions.json"), args[2], args[3], args[4]]
        # No shell expansion; background task requests never wait for OAuth input.
        options = {} if interactive else {"stdout": subprocess.PIPE, "stderr": subprocess.STDOUT, "text": True}
        result = subprocess.run(command, stdin=None if interactive else subprocess.DEVNULL,
                                timeout=timeout, check=False, **options)
        if not interactive and isinstance(result.stdout, str):
            print(re.sub(r"(colab-runtime-proxy-token=)[^\s&]+", r"\1[REDACTED]", result.stdout), end="", flush=True)
        if result.returncode:
            raise RuntimeError(f"Colab {args[0]} failed (exit {result.returncode})")


def collect(bridge, spec):
    directory = bridge.job_dir
    remote = "content/" + spec["id"]
    bridge.call("download", "-s", spec["id"], remote + "/result.json", str(directory / "result.json"))
    bridge.call("download", "-s", spec["id"], remote + "/execution.log", str(directory / "execution.log"))
    bridge.call("download", "-s", spec["id"], remote + "/artifacts.tar.gz", str(directory / "artifacts.tar.gz"))
    report = json.loads((directory / "result.json").read_text())
    with (directory / "artifacts.tar.gz").open("rb") as stream:
        actual = hashlib.file_digest(stream, "sha256").hexdigest()
    if report["id"] != spec["id"] or report["revision"] != spec["revision"] or actual != report["artifacts_sha256"]:
        raise RuntimeError("Returned job identity or artifact checksum mismatch")
    return report


def run(args, bridge):
    command = args.command
    if command and command[0] == "--":
        command = command[1:]
    if not command:
        command = ["node", "scripts/cloud/probe-webgl-gpu.mjs", "--require-hardware"]
    revision = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=REPO, text=True).strip()
    # Snapshot HEAD only; local secrets, node_modules and untracked files stay local.
    directory = Path(args.job_dir).expanduser().resolve()
    directory.mkdir(parents=True, exist_ok=False, mode=0o700)
    bridge.job_dir = directory
    spec = {"id": "vm-" + uuid.uuid4().hex, "revision": revision,
            "gpu": args.gpu, "auth": args.auth, "timeout": args.timeout,
            "bootstrap": not args.no_bootstrap, "command": command,
            "max_output_bytes": args.max_output_bytes, "state": "prepared"}
    write_json(directory / "job.json", spec)
    source_paths = getattr(args, "source_path", []) or [":(exclude)docs/research"]
    subprocess.run(["git", "archive", "--format=tar.gz", "-o", str(directory / "source.tar.gz"), revision,
                    *source_paths],
                   cwd=REPO, check=True)
    if args.dry_run:
        print(json.dumps(spec, indent=2))
        return 0
    deadline = time.monotonic() + args.timeout
    cleanup_error = None
    report = None
    failure = None
    try:
        # Record the session name before provisioning, including partial failures.
        spec["state"] = "allocating"
        write_json(directory / "job.json", spec)
        bridge.call("new", "-s", spec["id"], "--gpu", args.gpu,
                    timeout=min(300, args.timeout))
        spec["state"] = "running"
        write_json(directory / "job.json", spec)
        bridge.call("upload", "-s", spec["id"], str(directory / "source.tar.gz"),
                    "content/" + spec["id"] + "-source.tar.gz", timeout=min(300, args.timeout))
        worker = Path(__file__).with_name("colab-worker.py").read_text()
        script = directory / "execute.py"
        # Run as a kernel cell: __name__ is __main__, so remove CLI entry point.
        script.write_text(worker.split('if __name__ == "__main__":')[0] + "\nrun_job(" + repr(spec) + ")\n")
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError("Provisioning exhausted the job budget")
        bridge.call("exec", "-s", spec["id"], "--timeout", "0", "-f", str(script), timeout=remaining)
        report = collect(bridge, spec)
        spec["state"] = report["status"]
    except BaseException as error:
        failure = error
        spec["state"] = "interrupted" if isinstance(error, KeyboardInterrupt) else "failed"
    finally:
        # Only the fresh session this job owns is released. Never stop user notebooks.
        try:
            bridge.call("stop", "-s", spec["id"], timeout=90)
            spec["released"] = True
        except BaseException as error:
            cleanup_error = error
            spec["released"] = False
        write_json(directory / "job.json", spec)
    if cleanup_error:
        print("GPU release could not be confirmed. Retry the stop subcommand with this job directory.", file=sys.stderr)
    if failure:
        raise failure
    print(json.dumps({"status": report["status"], "released": spec["released"],
                      "result_dir": str(directory)}, indent=2))
    return 0 if report["status"] == "succeeded" and not cleanup_error else 1


def positive(value):
    result = int(value)
    if result <= 0:
        raise argparse.ArgumentTypeError("Must be positive")
    return result


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--colab-bin", default=shutil.which("colab") or str(Path.home() / ".local/bin/colab"))
    parser.add_argument("--auth", choices=["oauth2", "adc"], default="oauth2")
    commands = parser.add_subparsers(dest="action", required=True)
    commands.add_parser("login", help="Interactive Google login, without allocating a runtime")
    commands.add_parser("usage", help="Check subscription compute-unit balance; no allocation")
    job = commands.add_parser("run", help="Submit a committed workspace job and return artifacts")
    job.add_argument("--gpu", choices=["T4", "L4", "A100", "H100", "G4"], default="T4")
    job.add_argument("--job-dir", required=True, help="New local directory for job metadata and results")
    job.add_argument("--timeout", type=positive, default=1800, help="Total provisioning/execution budget in seconds")
    job.add_argument("--max-output-bytes", type=positive, default=536870912)
    job.add_argument("--no-bootstrap", action="store_true", help="For GPU-only scripts not using the VM Node toolchain")
    job.add_argument("--source-path", action="append", default=[], help="Only snapshot these Git paths; repeat to include more")
    job.add_argument("--dry-run", action="store_true", help="Prepare snapshot/spec without Google access or allocation")
    job.add_argument("command", nargs=argparse.REMAINDER)
    for action in ["recover", "stop"]:
        sub = commands.add_parser(action)
        sub.add_argument("--job-dir", required=True)
    args = parser.parse_args(argv)
    bridge = Bridge(args.colab_bin, args.auth)
    if args.action == "login":
        bridge.call("usage", interactive=True, timeout=600)
        return 0
    if args.action == "usage":
        bridge.call("usage")
        return 0
    if args.action == "run":
        return run(args, bridge)
    bridge.job_dir = Path(args.job_dir).expanduser().resolve()
    spec = json.loads((bridge.job_dir / "job.json").read_text())
    bridge.auth = spec["auth"]
    if not spec["id"].startswith("vm-") or not spec["id"][3:].isalnum():
        raise ValueError("Invalid job identity")
    if args.action == "recover":
        report = collect(bridge, spec)
        print(json.dumps(report, indent=2))
        return 0 if report["status"] == "succeeded" else 1
    bridge.call("stop", "-s", spec["id"])
    spec["released"] = True
    write_json(bridge.job_dir / "job.json", spec)
    return 0


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, lambda *_: (_ for _ in ()).throw(KeyboardInterrupt()))
    try:
        sys.exit(main())
    except (RuntimeError, ValueError, OSError, subprocess.SubprocessError) as error:
        print(f"[colab-bridge] {error}", file=sys.stderr)
        sys.exit(1)
