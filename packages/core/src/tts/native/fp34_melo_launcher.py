#!/usr/bin/env python3
"""FP34-tts-provider (phase B) — host-owned MeloTTS narration launcher.

Runs INSIDE the FP30 AppContainer (Job Object + AppContainer). This is a
host-owned runtime asset, shipped next to the TTS module and added to the
sandbox `runtimeRoots` by the host (like `fp30_python_decoder_launcher.py`); it
is never caller-, job- or model-supplied.

Contract:
  * The ONLY inputs are a restricted JSON parameter document and the sandbox
    output directory (`--output-dir <dir>`, substituted by the isolation gate's
    `{outputDir}` slot). The document is read either as raw JSON (`--params <json>`)
    or base64-encoded UTF-8 JSON (`--params-b64 <b64>`) — the latter is what the
    TypeScript runner emits, because the sandbox helper quotes command-line tokens
    simply and a raw `"` would break the token. Exactly one of the two is accepted.
    Every path in the parameter document is host-configured (the pinned
    MeloTTS/model locations); the launcher refuses a document with unknown keys or
    missing required keys. It accepts NO arbitrary path, code, command or engine
    parameter from a model.
  * It sets the offline/cache environment for the pinned MeloTTS install, loads
    the pinned model, synthesises the text at the requested speed and writes ONE
    WAV (`narration.wav`) into the output directory. It makes NO network request.
  * The sandbox grants write ONLY to the output directory, so every transient
    cache it needs is placed in a subdirectory of the output directory and removed
    before exit (the gate ingests every remaining output file, so exactly one file
    — the WAV — must survive).
  * It prints ONE line of JSON facts to stdout (engine version, sample rate,
    duration, cold-start/model-load/synthesis seconds, byte size). Unknown lines
    are ignored by the isolation manifest parser, so this never pollutes it.

This grants no access and weakens no isolation guarantee.
"""

from __future__ import annotations

import base64
import binascii
import json
import os
import shutil
import struct
import sys
import time
import wave

# Required keys of the restricted parameter document. Anything else is refused.
REQUIRED_KEYS = (
    "text",
    "speed",
    "speaker",
    "outputName",
    "engineVersion",
    "device",
    "meloConfigPath",
    "meloCkptPath",
    "hfHome",
    "nltkData",
)
ALLOWED_KEYS = frozenset(REQUIRED_KEYS)

# Holds (mmap, file handle) pairs so a mapped safetensors file outlives its tensors.
_SAFETENSORS_KEEPALIVE: list = []


def _fail(message: str) -> int:
    sys.stderr.write("fp34_melo_launcher: " + message + "\n")
    return 2


def _parse_argv(argv: list[str]) -> tuple[str | None, str | None]:
    params_json: str | None = None
    params_b64: str | None = None
    output_dir: str | None = None
    index = 0
    while index < len(argv):
        token = argv[index]
        if token == "--params" and index + 1 < len(argv):
            params_json = argv[index + 1]
            index += 2
            continue
        if token == "--params-b64" and index + 1 < len(argv):
            params_b64 = argv[index + 1]
            index += 2
            continue
        if token == "--output-dir" and index + 1 < len(argv):
            output_dir = argv[index + 1]
            index += 2
            continue
        # No other option or positional argument is accepted.
        raise ValueError("unrecognised argument " + repr(token))
    if (params_json is None) == (params_b64 is None):
        raise ValueError("exactly one of --params / --params-b64 is required")
    if params_b64 is not None:
        try:
            params_json = base64.b64decode(params_b64, validate=True).decode("utf-8")
        except (binascii.Error, UnicodeDecodeError) as error:
            raise ValueError("--params-b64 is not valid base64-encoded UTF-8 JSON: " + str(error))
    return params_json, output_dir


def _load_params(params_json: str | None) -> dict[str, object]:
    if params_json is None:
        raise ValueError("--params <json> is required")
    document = json.loads(params_json)
    if not isinstance(document, dict):
        raise ValueError("--params must be a JSON object")
    keys = set(document.keys())
    unknown = keys - ALLOWED_KEYS
    if unknown:
        raise ValueError("refusing unknown parameter keys: " + ", ".join(sorted(unknown)))
    missing = [key for key in REQUIRED_KEYS if key not in document]
    if missing:
        raise ValueError("missing required parameter keys: " + ", ".join(missing))
    if not isinstance(document["text"], str) or document["text"] == "":
        raise ValueError("text must be a non-empty string")
    if document["outputName"] != "narration.wav":
        raise ValueError("outputName must be the fixed host value")
    return document


def _configure_environment(params: dict[str, object], cache_dir: str) -> None:
    """Redirect every cache the pinned engine may write into the one writable
    directory (a cache subdirectory of the sandbox output directory), and force
    offline mode. The env is set BEFORE torch/melo import."""
    tmp_dir = os.path.join(cache_dir, "tmp")
    os.makedirs(tmp_dir, exist_ok=True)
    env = os.environ
    # Offline model data (read-only host pins).
    env["HF_HOME"] = str(params["hfHome"])
    env["HF_HUB_OFFLINE"] = "1"
    env["TRANSFORMERS_OFFLINE"] = "1"
    env["HF_HUB_DISABLE_TELEMETRY"] = "1"
    env["NLTK_DATA"] = str(params["nltkData"])
    # Never write .pyc into the read-only venv.
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    env["TOKENIZERS_PARALLELISM"] = "false"
    # Every transient cache -> the writable cache dir (removed before exit).
    env["TORCH_HOME"] = os.path.join(cache_dir, "torch")
    env["NUMBA_CACHE_DIR"] = os.path.join(cache_dir, "numba")
    env["MPLCONFIGDIR"] = os.path.join(cache_dir, "matplotlib")
    env["XDG_CACHE_HOME"] = os.path.join(cache_dir, "xdg")
    env["HF_HUB_CACHE"] = os.path.join(str(params["hfHome"]), "hub")
    env["HOME"] = cache_dir
    env["USERPROFILE"] = cache_dir
    env["TMP"] = tmp_dir
    env["TEMP"] = tmp_dir
    env["TMPDIR"] = tmp_dir


def _read_safetensors_mmap(path: str) -> dict:
    """Parse a safetensors file with a mmap-backed pure-Python reader.

    Inside the AppContainer the pinned ``safetensors`` Rust extension faults on a
    memory-mapped read of the pinned weights (Windows access violation), while a
    plain Python ``mmap`` of the same file works. The format is trivial (an 8-byte
    little-endian header length, a JSON header, then a raw tensor buffer), so the
    host-owned launcher maps the file itself and rebuilds zero-copy, file-backed
    tensors over the mapping with ``torch.frombuffer`` — the same memory profile the
    library's own mmap backend intends, without the faulting path. This grants no
    access and weakens no sandbox guarantee: the file is read through the same RX
    grant, in the same process, and the mapping is file-backed (not private commit).
    """
    import mmap
    import warnings

    import torch

    handle = open(path, "rb")
    try:
        mapping = mmap.mmap(handle.fileno(), 0, access=mmap.ACCESS_READ)
    except Exception:
        handle.close()
        raise
    header_len = struct.unpack_from("<Q", mapping, 0)[0]
    header = json.loads(bytes(mapping[8 : 8 + header_len]).decode("utf-8"))
    data_start = 8 + header_len
    torch_dtypes = {
        "F64": torch.float64,
        "F32": torch.float32,
        "F16": torch.float16,
        "BF16": torch.bfloat16,
        "I64": torch.int64,
        "I32": torch.int32,
        "I16": torch.int16,
        "I8": torch.int8,
        "U8": torch.uint8,
        "BOOL": torch.bool,
    }
    tensors: dict = {}
    for name, info in header.items():
        if name == "__metadata__":
            continue
        dtype = info["dtype"]
        shape = info["shape"]
        start, end = info["data_offsets"]
        torch_dtype = torch_dtypes.get(dtype)
        if torch_dtype is None:
            raise ValueError("unsupported safetensors dtype " + dtype)
        count = (end - start) // torch_dtype.itemsize
        with warnings.catch_warnings():
            warnings.filterwarnings("ignore", message="The given buffer is not writable")
            tensor = torch.frombuffer(mapping, dtype=torch_dtype, count=count, offset=data_start + start)
        tensors[name] = tensor.reshape(shape)
    # The mapping must outlive every tensor view; hold it for the process lifetime.
    _SAFETENSORS_KEEPALIVE.append((mapping, handle))
    return tensors


def _install_safetensors_in_memory() -> None:
    """Bound the pinned BERT load to a fault-free mmap read inside the AppContainer
    (see {@link _read_safetensors_mmap}). transformers binds ``safe_load_file`` at
    import, so we replace that binding. It falls back to the library's ``pread``
    backend if the pure reader is unavailable."""
    try:
        import safetensors.torch as safetensors_torch
        import transformers.modeling_utils as modeling_utils
    except Exception:
        return

    def _load_file(filename, device="cpu"):
        try:
            tensors = _read_safetensors_mmap(filename)
        except Exception as error:  # noqa: BLE001 - fall back to the library backend
            sys.stderr.write("FP34-WARN: pure safetensors reader unavailable: %r\n" % (error,))
            sys.stderr.flush()
            tensors = safetensors_torch.load_file(filename, backend="pread")
        if device is not None and str(device) != "cpu":
            return {key: value.to(device) for key, value in tensors.items()}
        return tensors

    modeling_utils.safe_load_file = _load_file


def _preimport_filelock() -> None:
    """Import ``filelock`` before the engine needs it.

    ``filelock._strict`` probes hard links at import time by creating a
    ``tempfile.TemporaryDirectory``; inside the AppContainer that directory cannot
    be removed while the process lives, so it would survive in the output directory
    and break the gate's single-output assumption. The launcher hides ``os.link``
    for the duration of that one import (the probe then reports "not honored" and
    creates no directory) and restores it immediately. The strict lock hardening is
    irrelevant here: the pinned engine uses filelock only for HF cache locks.
    """
    had_link = hasattr(os, "link")
    saved = os.link if had_link else None
    if had_link:
        del os.link
    try:
        import filelock  # noqa: F401
    except Exception:
        pass
    finally:
        if had_link and saved is not None:
            os.link = saved


def _remove_cache(cache_dir: str) -> None:
    """Remove the transient cache; the gate ingests every surviving output file, so
    exactly one file (the WAV) must remain. Retries because a Windows handle may be
    released a moment after the last writer."""
    for attempt in range(10):
        if not os.path.exists(cache_dir):
            return
        try:
            shutil.rmtree(cache_dir)
            return
        except FileNotFoundError:
            return
        except Exception as error:  # noqa: BLE001 - best-effort, reported
            sys.stderr.write("FP34-WARN: cache cleanup attempt %d failed: %r\n" % (attempt, error))
            sys.stderr.flush()
            time.sleep(0.3)


def main(argv: list[str]) -> int:
    try:
        params_json, output_dir = _parse_argv(argv)
        params = _load_params(params_json)
    except Exception as error:  # noqa: BLE001 - typed refusal, nearest cause
        return _fail(str(error))
    if output_dir is None or not os.path.isdir(output_dir):
        return _fail("--output-dir must name the existing sandbox output directory")

    cache_dir = os.path.join(output_dir, "_melo_cache")
    _configure_environment(params, cache_dir)
    _preimport_filelock()

    cold_start = time.time()
    try:
        import torch  # noqa: F401

        _install_safetensors_in_memory()
        from melo.api import TTS  # noqa: PLC0415

        cold_start_secs = time.time() - cold_start

        load_start = time.time()
        model = TTS(
            language="ZH",
            device=str(params["device"]),
            config_path=str(params["meloConfigPath"]),
            ckpt_path=str(params["meloCkptPath"]),
        )
        model_load_secs = time.time() - load_start

        speakers = dict(model.hps.data.spk2id)
        speaker_id = speakers[str(params["speaker"])]
        output_path = os.path.join(output_dir, str(params["outputName"]))

        synth_start = time.time()
        model.tts_to_file(
            str(params["text"]),
            speaker_id,
            output_path,
            speed=float(params["speed"]),
            quiet=True,
        )
        synth_secs = time.time() - synth_start

        with wave.open(output_path) as handle:
            sample_rate = handle.getframerate()
            frames = handle.getnframes()
            duration_secs = frames / float(sample_rate)
        size_bytes = os.path.getsize(output_path)

        facts = {
            "kind": "melo-tts-facts",
            "engineVersion": str(params["engineVersion"]),
            "sampleRate": sample_rate,
            "durationSecs": round(duration_secs, 4),
            "coldStartSecs": round(cold_start_secs, 3),
            "modelLoadSecs": round(model_load_secs, 3),
            "synthSecs": round(synth_secs, 3),
            "sizeBytes": size_bytes,
            "speaker": str(params["speaker"]),
            "speed": float(params["speed"]),
        }
        sys.stdout.write(json.dumps(facts, ensure_ascii=False) + "\n")
        sys.stdout.flush()
        return 0
    except Exception as error:  # noqa: BLE001 - surface the failure to stderr
        sys.stderr.write("fp34_melo_launcher failed: " + repr(error) + "\n")
        return 1
    finally:
        # Exactly one file (the WAV) may survive in the output directory.
        _remove_cache(cache_dir)


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
