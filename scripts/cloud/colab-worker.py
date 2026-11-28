#!/usr/bin/env python3
"""Remote half of the opt-in Colab bridge; executed inside the Colab kernel."""
import hashlib
import json
import os
from pathlib import Path
import signal
import subprocess
import tarfile
import time

CONTENT_ROOT = Path("/content")


def execute(argv, cwd, log, deadline, env):
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise TimeoutError("Job wall-clock budget exhausted")
    with log.open("ab") as stream:
        process = subprocess.Popen(argv, cwd=cwd, env=env, stdout=stream,
                                   stderr=subprocess.STDOUT, start_new_session=True)
        try:
            return process.wait(timeout=remaining)
        except BaseException:
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            process.wait()
            raise


def run_job(spec):
    root = CONTENT_ROOT / spec["id"]
    root.mkdir(parents=True, exist_ok=True)
    repo = root / "repo"
    repo.mkdir(exist_ok=True)
    output = root / "artifacts"
    output.mkdir(exist_ok=True)
    log = root / "execution.log"
    report = {"id": spec["id"], "revision": spec["revision"], "status": "failed"}
    deadline = time.monotonic() + spec["timeout"]
    env = dict(os.environ, SVGVIDEO_COLAB_OUTPUT_DIR=str(output))
    try:
        # Accept only regular files/directories from the committed source snapshot.
        with tarfile.open(CONTENT_ROOT / (spec["id"] + "-source.tar.gz")) as archive:
            members = archive.getmembers()
            for member in members:
                path = Path(member.name)
                if path.is_absolute() or ".." in path.parts or not (member.isfile() or member.isdir()):
                    raise ValueError("Unsafe source archive member")
            archive.extractall(repo, members=members, filter="data")
        gpu_log = root / "gpu.txt"
        if execute(["nvidia-smi", "--query-gpu=name,driver_version,memory.total",
                    "--format=csv"], repo, gpu_log, deadline, env):
            raise RuntimeError("NVIDIA GPU unavailable")
        report["gpu"] = gpu_log.read_text()
        if spec["bootstrap"]:
            # git archive intentionally omits .git; bootstrap configures local hooks.
            if execute(["git", "init", "--quiet"], repo, log, deadline, env):
                raise RuntimeError("Cannot initialize snapshot workspace metadata")
            if execute(["bash", "scripts/cloud/colab-gpu-verify.sh"], repo, log, deadline, env):
                raise RuntimeError("GPU bootstrap or hardware WebGL verification failed")
        # Bootstrap installs fnm-managed Node and writes this environment profile.
        command = ["bash", "-c", '[ ! -f "$HOME/.svgvideo.env" ] || . "$HOME/.svgvideo.env"; exec "$@"',
                   "svgvideo-colab", *spec["command"]]
        report["exit_code"] = execute(command, repo, log, deadline, env)
        report["status"] = "succeeded" if report["exit_code"] == 0 else "failed"
    except Exception as error:
        report["error"] = str(error)
    finally:
        # Never follow artifact symlinks or return arbitrary files outside output.
        artifacts = []
        total = 0
        for path in sorted(output.rglob("*")):
            if path.is_symlink() or not path.is_file():
                continue
            total += path.stat().st_size
            if total > spec["max_output_bytes"]:
                report["status"] = "failed"
                report["error"] = "Artifact byte budget exceeded"
                artifacts = []
                break
            artifacts.append(path)
        with tarfile.open(root / "artifacts.tar.gz", "w:gz", dereference=False) as archive:
            for path in artifacts:
                archive.add(path, arcname=str(path.relative_to(output)), recursive=False)
        bundle = root / "artifacts.tar.gz"
        with bundle.open("rb") as stream:
            report["artifacts_sha256"] = hashlib.file_digest(stream, "sha256").hexdigest()
        report["artifact_count"] = len(artifacts)
        (root / "result.json").write_text(json.dumps(report, indent=2) + "\n")
        if not log.exists():
            log.touch()
        print(json.dumps({"status": report["status"], "artifact_count": len(artifacts)}), flush=True)


if __name__ == "__main__":
    import sys
    run_job(json.loads(Path(sys.argv[1]).read_text()))
