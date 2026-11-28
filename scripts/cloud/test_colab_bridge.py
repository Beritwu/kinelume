"""Offline transport/lifecycle and real subprocess tests; no Google allocation."""
import argparse
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import patch


def load(name, file):
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(file))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


bridge = load("bridge", "colab-bridge.py")
worker = load("worker", "colab-worker.py")
uploader = load("uploader", "colab-upload.py")


class FakeTransport(bridge.Bridge):
    def __init__(self, fail=None, cleanup_fail=False):
        super().__init__("colab", "oauth2")
        self.calls = []
        self.fail = fail
        self.cleanup_fail = cleanup_fail

    def call(self, *args, **kwargs):
        self.calls.append(args)
        if args[0] == self.fail or args[0] == "stop" and self.cleanup_fail:
            raise RuntimeError("Injected transport failure")
        if args[0] == "download":
            destination = Path(args[-1])
            spec = json.loads((self.job_dir / "job.json").read_text())
            if destination.name == "result.json":
                destination.write_text(json.dumps({
                    "id": spec["id"], "revision": spec["revision"], "status": "succeeded",
                    "artifacts_sha256": hashlib.sha256(b"bundle").hexdigest()}))
            else:
                destination.write_bytes(b"bundle")


class BridgeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.args = argparse.Namespace(command=["python3", "-c", "print('ok')"],
            job_dir=str(Path(self.temp.name) / "job"), gpu="T4", auth="oauth2",
            timeout=60, max_output_bytes=1024, no_bootstrap=True, dry_run=False)

    def test_success_retrieves_checksums_and_releases_owned_session(self):
        transport = FakeTransport()
        self.assertEqual(bridge.run(self.args, transport), 0)
        self.assertEqual([c[0] for c in transport.calls],
                         ["new", "upload", "exec", "download", "download", "download", "stop"])
        spec = json.loads((transport.job_dir / "job.json").read_text())
        self.assertTrue(spec["released"])
        self.assertEqual(transport.calls[-1], ("stop", "-s", spec["id"]))

    def test_failed_provision_upload_execution_or_download_always_attempts_release(self):
        for stage in ["new", "upload", "exec", "download"]:
            with self.subTest(stage=stage):
                self.args.job_dir = str(Path(self.temp.name) / stage)
                transport = FakeTransport(fail=stage)
                with self.assertRaises(RuntimeError):
                    bridge.run(self.args, transport)
                self.assertEqual(transport.calls[-1][0], "stop")

    def test_cleanup_failure_is_not_success(self):
        transport = FakeTransport(cleanup_fail=True)
        self.assertEqual(bridge.run(self.args, transport), 1)
        self.assertFalse(json.loads((transport.job_dir / "job.json").read_text())["released"])

    def test_dry_run_never_contacts_google(self):
        self.args.dry_run = True
        transport = FakeTransport()
        self.assertEqual(bridge.run(self.args, transport), 0)
        self.assertEqual(transport.calls, [])

    def test_cancelled_execution_releases_owned_session(self):
        transport = FakeTransport()
        original = transport.call
        def cancel(*args, **kwargs):
            if args[0] == "exec":
                raise KeyboardInterrupt()
            return original(*args, **kwargs)
        transport.call = cancel
        with self.assertRaises(KeyboardInterrupt):
            bridge.run(self.args, transport)
        self.assertEqual(transport.calls[-1][0], "stop")

    def test_background_transport_cannot_prompt_for_login(self):
        with patch.object(subprocess, "run") as run:
            run.return_value.returncode = 0
            bridge.Bridge("colab", "oauth2").call("usage")
            self.assertEqual(run.call_args.kwargs["stdin"], subprocess.DEVNULL)

    def test_checksum_corruption_rejected(self):
        transport = FakeTransport()
        transport.job_dir = Path(self.temp.name)
        spec = {"id": "vm-test", "revision": "abc"}
        bridge.write_json(transport.job_dir / "job.json", spec)
        original = transport.call
        def corrupt(*args, **kwargs):
            original(*args, **kwargs)
            if args[0] == "download" and args[-1].endswith("artifacts.tar.gz"):
                Path(args[-1]).write_bytes(b"tampered")
        transport.call = corrupt
        with self.assertRaisesRegex(RuntimeError, "checksum"):
            bridge.collect(transport, spec)


class WorkerTests(unittest.TestCase):
    def test_real_job_returns_artifact_and_nonzero_exit_is_failure(self):
        for exit_code in [0, 7]:
            with self.subTest(exit_code=exit_code), tempfile.TemporaryDirectory() as temp:
                root = Path(temp)
                spec = {"id": "vm-test", "revision": "abc", "timeout": 10,
                        "bootstrap": False, "max_output_bytes": 1024,
                        "command": [sys.executable, "-c",
                            "import os,pathlib,sys;pathlib.Path(os.environ['SVGVIDEO_COLAB_OUTPUT_DIR'],'proof.txt').write_text('GPU job artifact');sys.exit(" + str(exit_code) + ")"]}
                with tarfile.open(root / "vm-test-source.tar.gz", "w:gz") as archive:
                    member = tarfile.TarInfo("README.md")
                    member.size = 4
                    archive.addfile(member, io.BytesIO(b"test"))
                original = worker.execute
                def local_execute(argv, *args):
                    if argv[0] == "nvidia-smi":
                        argv = [sys.executable, "-c", "print('NVIDIA test fixture')"]
                    return original(argv, *args)
                with patch.object(worker, "CONTENT_ROOT", root), patch.object(worker, "execute", local_execute), patch.dict(os.environ, {"HOME": temp}):
                    worker.run_job(spec)
                report = json.loads((root / "vm-test/result.json").read_text())
                self.assertEqual(report["status"], "succeeded" if exit_code == 0 else "failed")
                self.assertEqual(report["exit_code"], exit_code)
                with tarfile.open(root / "vm-test/artifacts.tar.gz") as archive:
                    self.assertEqual(archive.extractfile("proof.txt").read(), b"GPU job artifact")

    def test_subprocess_timeout_terminates_child(self):
        import time
        with tempfile.TemporaryDirectory() as temp:
            with self.assertRaises(subprocess.TimeoutExpired):
                worker.execute([sys.executable, "-c", "import time; time.sleep(20)"],
                    temp, Path(temp) / "log", time.monotonic() + 0.1, dict(os.environ))

    def test_source_path_traversal_fails_closed(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            with tarfile.open(root / "vm-test-source.tar.gz", "w:gz") as archive:
                member = tarfile.TarInfo("../escape")
                member.size = 1
                archive.addfile(member, io.BytesIO(b"x"))
            spec = {"id": "vm-test", "revision": "abc", "timeout": 10,
                    "bootstrap": False, "max_output_bytes": 1024, "command": ["true"]}
            with patch.object(worker, "CONTENT_ROOT", root):
                worker.run_job(spec)
            report = json.loads((root / "vm-test/result.json").read_text())
            self.assertEqual(report["status"], "failed")
            self.assertFalse((root / "vm-test/escape").exists())


class UploadTests(unittest.TestCase):
    def test_chunked_transfer_is_byte_exact_and_final_chunk_is_marked(self):
        import base64
        for size in [0, 17, 1024 * 1024 + 17, 2 * 1024 * 1024]:
            with self.subTest(size=size), tempfile.TemporaryDirectory() as temp:
                root = Path(temp)
                data = os.urandom(size)
                (root / "source").write_bytes(data)
                (root / "sessions.json").write_text('{"vm-test": {}}')
                calls = []
                class Client:
                    def __init__(self, state):
                        pass
                    def _request(self, method, remote, json_data):
                        calls.append(json_data)
                modules = {
                    "colab_cli.contents": SimpleNamespace(ContentsClient=Client),
                    "colab_cli.state": SimpleNamespace(SessionState=lambda **kwargs: kwargs),
                }
                with patch.dict(sys.modules, modules):
                    uploader.upload(root / "sessions.json", "vm-test", root / "source", "content/source")
                self.assertEqual(b"".join(base64.b64decode(p["content"]) for p in calls), data)
                if size > 1024 * 1024:
                    self.assertEqual(calls[0]["chunk"], 1)
                    self.assertEqual(calls[-1]["chunk"], -1)
                else:
                    self.assertNotIn("chunk", calls[0])


if __name__ == "__main__":
    unittest.main()
