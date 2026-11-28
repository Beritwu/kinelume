#!/usr/bin/env python3
"""Deterministic Cloud & Offline Provisioner + SHA-256 Verifier for MeloTTS (FP34).

Builds or verifies the offline MeloTTS bundle (`~/Tools/melotts`) from official
upstream sources pinned in `scripts/cloud/melotts-pins.manifest.json`, without
requiring a 2 GB manual upload from the local machine.

Features:
  - Cross-platform: Ubuntu 22.04/24.04, Google Colab, macOS, and Windows.
  - Supports Hugging Face mirror override via `--hf-endpoint` or `HF_ENDPOINT`
    (e.g. `HF_ENDPOINT=https://hf-mirror.com` on mainland China cloud VMs) while
    still enforcing 100% identical SHA-256 & byte-size verification on every file.
  - Materializes `hf-cache/hub/models--*` snapshots as plain regular files (no
    symlinks/junctions) so sandbox & offline transformers checks succeed.
  - Generates `<root>/PINS.json` matching `@motion/core/tts` (`pins.ts`) and
    optionally runs an offline synthesis smoke test via `fp34_melo_launcher.py`.

Usage:
  python3 scripts/cloud/setup-melotts.py                     # Full install + PINS.json + verify
  python3 scripts/cloud/setup-melotts.py --smoke             # Full install + offline WAV smoke test
  python3 scripts/cloud/setup-melotts.py --verify-only       # Read-only cryptographic verification
  python3 scripts/cloud/setup-melotts.py --skip-venv         # Download & verify models/caches only
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request
import zipfile
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parent.parent
MANIFEST_PATH = SCRIPT_DIR / "melotts-pins.manifest.json"
LOCKFILE_PATH = SCRIPT_DIR / "melotts-requirements.lock.txt"
LAUNCHER_PATH = REPO_ROOT / "packages" / "core" / "src" / "tts" / "native" / "fp34_melo_launcher.py"


def sha256_and_size(path: Path) -> tuple[str, int]:
    digest = hashlib.sha256()
    total = 0
    with path.open("rb") as fh:
        while True:
            chunk = fh.read(1024 * 1024)
            if not chunk:
                break
            digest.update(chunk)
            total += len(chunk)
    return digest.hexdigest(), total


def file_matches(path: Path, expected_sha256: str, expected_bytes: int) -> bool:
    if not path.is_file() or path.is_symlink():
        return False
    try:
        if path.stat().st_size != expected_bytes:
            return False
    except OSError:
        return False
    actual_sha, actual_bytes = sha256_and_size(path)
    return actual_bytes == expected_bytes and actual_sha == expected_sha256


def download_verified(
    url: str,
    dest: Path,
    expected_sha256: str,
    expected_bytes: int,
    retries: int = 6,
) -> None:
    if file_matches(dest, expected_sha256, expected_bytes):
        print(f"  [HIT]  {dest.name} ({expected_bytes} B, sha256 verified)")
        return

    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_suffix(dest.suffix + ".part")
    curl_bin = shutil.which("curl")

    for attempt in range(1, retries + 1):
        try:
            print(f"  [GET]  {url} -> {dest.name} (attempt {attempt}/{retries})")
            if curl_bin:
                cmd = [
                    curl_bin,
                    "-fL",
                    "--retry",
                    "3",
                    "--retry-delay",
                    "3",
                    "--connect-timeout",
                    "30",
                    "-C",
                    "-",
                    "-o",
                    str(part),
                    url,
                ]
                subprocess.run(cmd, check=True)
            else:
                existing = part.stat().st_size if part.exists() else 0
                headers = {"User-Agent": "svgvideo-cloud-bootstrap/1.0"}
                mode = "wb"
                if 0 < existing < expected_bytes:
                    headers["Range"] = f"bytes={existing}-"
                    mode = "ab"
                req = urllib.request.Request(url, headers=headers)
                with urllib.request.urlopen(req, timeout=120) as resp:
                    if mode == "ab" and getattr(resp, "status", 200) != 206:
                        mode = "wb"
                    with part.open(mode) as out:
                        shutil.copyfileobj(resp, out, length=1024 * 1024)

            actual_sha, actual_bytes = sha256_and_size(part)
            if actual_bytes != expected_bytes or actual_sha != expected_sha256:
                part.unlink(missing_ok=True)
                raise RuntimeError(
                    f"hash/size mismatch for {dest.name}: "
                    f"got {actual_bytes} B ({actual_sha[:12]}...), "
                    f"expected {expected_bytes} B ({expected_sha256[:12]}...)"
                )
            part.replace(dest)
            print(f"  [OK]   {dest.name} ({expected_bytes} B, sha256={expected_sha256[:12]}...)")
            return
        except Exception as exc:  # noqa: BLE001
            print(f"  [WARN] attempt {attempt} failed for {dest.name}: {exc}")
            if attempt == retries:
                raise
            time.sleep(min(5 * attempt, 20))


def copy_regular(src: Path, dst: Path) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    if dst.is_symlink() or dst.exists():
        if dst.is_file() and not dst.is_symlink() and dst.stat().st_size == src.stat().st_size:
            src_sha, _ = sha256_and_size(src)
            dst_sha, _ = sha256_and_size(dst)
            if src_sha == dst_sha:
                return
        dst.unlink()
    shutil.copy2(src, dst)


def venv_python_path(root: Path) -> Path:
    if os.name == "nt":
        return root / "venv" / "Scripts" / "python.exe"
    return root / "venv" / "bin" / "python"


def venv_python_pin_key() -> str:
    return "python/python.exe" if os.name == "nt" else "python/python"


def provision_venv(root: Path, manifest: dict) -> None:
    uv_bin = shutil.which("uv")
    if not uv_bin:
        fallback = Path.home() / ".local" / "bin" / ("uv.exe" if os.name == "nt" else "uv")
        if fallback.exists():
            uv_bin = str(fallback)
    if not uv_bin:
        raise RuntimeError("`uv` not found in PATH. Run scripts/cloud/bootstrap-linux.sh or install astral uv first.")

    commit = manifest["melotts_source_commit"]
    zip_bytes = int(manifest["melotts_source_zip_bytes"])
    zip_sha = manifest["melotts_source_zip_sha256"]

    src_dir = root / "src"
    src_dir.mkdir(parents=True, exist_ok=True)
    zip_path = src_dir / f"MeloTTS-{commit}.zip"
    zip_url = f"https://github.com/{manifest['melotts_source_repo']}/archive/{commit}.zip"
    download_verified(zip_url, zip_path, zip_sha, zip_bytes)

    unpacked_dir = src_dir / f"MeloTTS-{commit}"
    if not (unpacked_dir / "setup.py").exists():
        print(f"  [UNZIP] {zip_path.name} -> {unpacked_dir}")
        with zipfile.ZipFile(zip_path, "r") as zf:
            zf.extractall(src_dir)

    print("  [UV] Ensuring CPython 3.11.15 and virtual environment...")
    subprocess.run([uv_bin, "python", "install", "3.11.15"], check=True)

    py_bin = venv_python_path(root)
    if not py_bin.exists():
        subprocess.run(
            [uv_bin, "venv", "--python", "3.11.15", str(root / "venv")],
            check=True,
        )

    print("  [UV] Installing locked Python packages (CPU torch + MeloTTS runtime)...")
    uv_env = dict(os.environ, UV_INDEX_STRATEGY="unsafe-best-match")
    subprocess.run(
        [
            uv_bin,
            "pip",
            "install",
            "--python",
            str(py_bin),
            "-r",
            str(LOCKFILE_PATH),
        ],
        env=uv_env,
        check=True,
    )
    subprocess.run(
        [
            uv_bin,
            "pip",
            "install",
            "--python",
            str(py_bin),
            "--no-deps",
            str(unpacked_dir),
        ],
        check=True,
    )
    # Ensure the empty 'unidic' shell package is absent so MeCab uses 'unidic-lite' offline.
    subprocess.run(
        [uv_bin, "pip", "uninstall", "--python", str(py_bin), "unidic"],
        check=False,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )


def provision_models_and_caches(root: Path, manifest: dict, hf_endpoint: str) -> None:
    hf = hf_endpoint.rstrip("/")
    downloads_dir = root / "downloads"
    hf_hub_dir = root / "hf-cache" / "hub"
    hf_hub_dir.mkdir(parents=True, exist_ok=True)
    (hf_hub_dir / "version.txt").write_text("1", encoding="utf-8")

    print("=== Step 1: Downloading pinned MeloTTS & multilingual BERT files ===")
    for key, meta in manifest["files"].items():
        dest = downloads_dir / key
        url = f"{hf}/{meta['repo']}/resolve/{meta['commit']}/{meta['remote_path']}"
        download_verified(url, dest, meta["sha256"], int(meta["bytes"]))

    # Mirror multilingual BERT into hf-cache as plain regular files (no symlinks)
    bert_commit = manifest["bert_repo_commit"]
    bert_cache_root = hf_hub_dir / manifest["bert_hf_cache_dir_id"]
    (bert_cache_root / "refs").mkdir(parents=True, exist_ok=True)
    (bert_cache_root / "refs" / "main").write_text(bert_commit, encoding="utf-8")
    bert_snap_dir = bert_cache_root / "snapshots" / bert_commit
    for key in manifest["files"]:
        if key.startswith("bert/"):
            rel = key.split("/", 1)[1]
            copy_regular(downloads_dir / key, bert_snap_dir / rel)

    print("=== Step 2: Populating 5 language tokenizer HF snapshots ===")
    for repo_label, tok_meta in manifest["tokenizer_only_repos"].items():
        commit = tok_meta["snapshot_commit"]
        hf_repo = tok_meta["hf_repo"]
        cache_dir = hf_hub_dir / tok_meta["hf_cache_dir_id"]
        (cache_dir / "refs").mkdir(parents=True, exist_ok=True)
        (cache_dir / "refs" / "main").write_text(commit, encoding="utf-8")
        snap_dir = cache_dir / "snapshots" / commit
        print(f"  [REPO] {repo_label} @ {commit[:12]}")
        for rel_path, file_meta in tok_meta["files"].items():
            dest = snap_dir / rel_path
            url = f"{hf}/{hf_repo}/resolve/{commit}/{rel_path}"
            download_verified(url, dest, file_meta["sha256"], int(file_meta["bytes"]))

    print("=== Step 3: Populating offline NLTK corpora & taggers ===")
    nltk_dir = root / "nltk_data"
    nltk_dl_dir = nltk_dir / "dl"
    nltk_dl_dir.mkdir(parents=True, exist_ok=True)
    for name, zip_meta in manifest["nltk_data_zips"].items():
        zip_dest = nltk_dl_dir / f"{name}.zip"
        download_verified(
            zip_meta["source"],
            zip_dest,
            zip_meta["sha256"],
            int(zip_meta["bytes"]),
        )
        extract_target = nltk_dir / zip_meta["extract_subdir"]
        extract_target.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(zip_dest, "r") as zf:
            zf.extractall(extract_target)


def write_pins_json(root: Path, manifest: dict, skip_venv: bool) -> Path:
    files_out: dict[str, dict] = {}
    for key, meta in manifest["files"].items():
        files_out[key] = {
            "repo": meta["repo"],
            "bytes": meta["bytes"],
            "sha256": meta["sha256"],
            "official_lfs_sha256": meta["official_lfs_sha256"],
            "size_matches_official": meta["size_matches_official"],
            "hash_matches_official": meta["hash_matches_official"],
        }

    py_bin = venv_python_path(root)
    if not skip_venv and py_bin.exists():
        # Note: on Linux, `venv/bin/python` may be a symlink to the uv CPython binary;
        # read bytes through Path.open("rb") just like Node `readFileSync` in `pins.ts`.
        py_sha, py_bytes = sha256_and_size(py_bin)
        files_out[venv_python_pin_key()] = {
            "repo": "uv-managed CPython 3.11.15 venv launcher",
            "bytes": py_bytes,
            "sha256": py_sha,
        }

    if LAUNCHER_PATH.exists():
        launcher_sha, launcher_bytes = sha256_and_size(LAUNCHER_PATH)
        files_out["launcher/fp34_melo_launcher.py"] = {
            "repo": "motion repo packages/core/src/tts/native",
            "bytes": launcher_bytes,
            "sha256": launcher_sha,
        }

    tokenizer_out: dict[str, dict] = {}
    for label, tok_meta in manifest["tokenizer_only_repos"].items():
        tokenizer_out[label] = {
            "snapshot_commit": tok_meta["snapshot_commit"],
            "files": tok_meta["files"],
        }

    nltk_out: dict[str, dict] = {}
    for name, zip_meta in manifest["nltk_data_zips"].items():
        nltk_out[name] = {
            "bytes": zip_meta["bytes"],
            "sha256": zip_meta["sha256"],
            "source": zip_meta["source"],
        }

    pins_doc = {
        "note": "sha256 pins for ACR-FACTORY-FP34-002; generated/verified by scripts/cloud/setup-melotts.py",
        "files": files_out,
        "bert_repo_commit": manifest["bert_repo_commit"],
        "melo_chinese_repo_commit": manifest["melo_chinese_repo_commit"],
        "melotts_source_commit": manifest["melotts_source_commit"],
        "melotts_source_zip_sha256": manifest["melotts_source_zip_sha256"],
        "tokenizer_only_repos": tokenizer_out,
        "nltk_data_zips": nltk_out,
    }
    pins_path = root / "PINS.json"
    pins_path.write_text(json.dumps(pins_doc, indent=2) + "\n", encoding="utf-8")
    (root / "MELOTTS_COMMIT.txt").write_text(
        manifest["melotts_source_commit"] + "\n", encoding="utf-8"
    )
    return pins_path


def verify_installation(root: Path, manifest: dict, skip_venv: bool) -> list[str]:
    errors: list[str] = []
    downloads_dir = root / "downloads"
    hf_hub_dir = root / "hf-cache" / "hub"
    nltk_dl_dir = root / "nltk_data" / "dl"

    for key, meta in manifest["files"].items():
        target = downloads_dir / key
        if not file_matches(target, meta["sha256"], int(meta["bytes"])):
            errors.append(f"downloads/{key}: missing or SHA-256 mismatch")

    bert_commit = manifest["bert_repo_commit"]
    bert_snap_dir = hf_hub_dir / manifest["bert_hf_cache_dir_id"] / "snapshots" / bert_commit
    for key, meta in manifest["files"].items():
        if key.startswith("bert/"):
            rel = key.split("/", 1)[1]
            if not file_matches(bert_snap_dir / rel, meta["sha256"], int(meta["bytes"])):
                errors.append(f"hf-cache bert/{rel}: missing, symlink, or SHA-256 mismatch")

    for repo_label, tok_meta in manifest["tokenizer_only_repos"].items():
        snap_dir = hf_hub_dir / tok_meta["hf_cache_dir_id"] / "snapshots" / tok_meta["snapshot_commit"]
        for rel_path, file_meta in tok_meta["files"].items():
            if not file_matches(snap_dir / rel_path, file_meta["sha256"], int(file_meta["bytes"])):
                errors.append(f"hf-cache {repo_label}/{rel_path}: missing, symlink, or SHA-256 mismatch")

    for name, zip_meta in manifest["nltk_data_zips"].items():
        if not file_matches(nltk_dl_dir / f"{name}.zip", zip_meta["sha256"], int(zip_meta["bytes"])):
            errors.append(f"nltk_data/dl/{name}.zip: missing or SHA-256 mismatch")

    pins_file = root / "PINS.json"
    if not pins_file.is_file():
        errors.append("PINS.json missing at MeloTTS root")
    else:
        pins = json.loads(pins_file.read_text(encoding="utf-8"))
        if pins.get("melotts_source_commit") != manifest["melotts_source_commit"]:
            errors.append("PINS.json melotts_source_commit mismatch")
        files_map = pins.get("files", {})
        if "melo/checkpoint.pth" not in files_map:
            errors.append("PINS.json missing melo/checkpoint.pth")

    if not skip_venv:
        py_bin = venv_python_path(root)
        if not py_bin.exists():
            errors.append(f"MeloTTS venv python missing: {py_bin}")

    return errors


def run_offline_smoke(root: Path, manifest: dict) -> None:
    py_bin = venv_python_path(root)
    if not py_bin.exists():
        raise RuntimeError(f"Cannot run --smoke without venv python at {py_bin}")
    if not LAUNCHER_PATH.exists():
        raise RuntimeError(f"Launcher not found at {LAUNCHER_PATH}")

    print("=== Running offline MeloTTS synthesis smoke test (HF_HUB_OFFLINE=1) ===")
    with tempfile.TemporaryDirectory(prefix="melotts-smoke-") as out_dir:
        params = {
            "text": "云端语音离线合成自检通过。",
            "speed": 1.0,
            "speaker": "ZH",
            "outputName": "narration.wav",
            "engineVersion": manifest["melotts_source_commit"],
            "device": "cpu",
            "meloConfigPath": str(root / "downloads" / "melo" / "config.json"),
            "meloCkptPath": str(root / "downloads" / "melo" / "checkpoint.pth"),
            "hfHome": str(root / "hf-cache"),
            "nltkData": str(root / "nltk_data"),
        }
        b64 = base64.b64encode(json.dumps(params).encode("utf-8")).decode("ascii")
        res = subprocess.run(
            [str(py_bin), str(LAUNCHER_PATH), "--params-b64", b64, "--output-dir", out_dir],
            capture_output=True,
            text=True,
            check=False,
        )
        if res.returncode != 0:
            raise RuntimeError(
                f"Offline MeloTTS smoke failed (exit {res.returncode}):\n"
                f"STDOUT: {res.stdout}\nSTDERR: {res.stderr}"
            )
        wav_path = Path(out_dir) / "narration.wav"
        if not wav_path.is_file() or wav_path.stat().st_size <= 44:
            raise RuntimeError("Offline MeloTTS smoke exited 0 but produced no valid narration.wav")
        print(f"  [PASS] Offline narration.wav generated ({wav_path.stat().st_size} B)")
        if res.stdout.strip():
            print(f"  [FACTS] {res.stdout.strip().splitlines()[-1]}")


def main() -> int:
    parser = argparse.ArgumentParser(description="Provision or verify pinned offline MeloTTS bundle")
    default_root = os.environ.get("MELOTTS_ROOT") or str(Path.home() / "Tools" / "melotts")
    default_hf = os.environ.get("HF_ENDPOINT") or "https://huggingface.co"
    parser.add_argument("--root", default=default_root, help="Target MeloTTS root directory")
    parser.add_argument("--hf-endpoint", default=default_hf, help="Hugging Face base URL (or mirror)")
    parser.add_argument("--verify-only", action="store_true", help="Verify existing install without downloading")
    parser.add_argument("--skip-venv", action="store_true", help="Skip Python 3.11.15 venv setup/check")
    parser.add_argument("--smoke", action="store_true", help="Run offline WAV synthesis smoke test after verify")
    args = parser.parse_args()

    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    root = Path(args.root).expanduser().resolve()
    print(f"MeloTTS root: {root}")

    if not args.verify_only:
        root.mkdir(parents=True, exist_ok=True)
        if not args.skip_venv:
            provision_venv(root, manifest)
        provision_models_and_caches(root, manifest, args.hf_endpoint)
        pins_path = write_pins_json(root, manifest, args.skip_venv)
        print(f"Wrote {pins_path}")

    errors = verify_installation(root, manifest, args.skip_venv)
    if errors:
        print("\n[FAIL] MeloTTS cryptographic verification failed:", file=sys.stderr)
        for err in errors:
            print(f"  - {err}", file=sys.stderr)
        return 1

    print("[PASS] All 32 MeloTTS model weights, HF tokenizer snapshots, NLTK zips & PINS.json verified (SHA-256).")

    if args.smoke:
        run_offline_smoke(root, manifest)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
