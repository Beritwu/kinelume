#!/usr/bin/env python3
"""FP30-FIX-01 — host-owned Python decoder runtime adapter (runs inside the sandbox).

The FP30 AppContainer is deny-by-default: outside the staged input/output
directories the payload can read only the host-granted decoder runtime roots
(the venv, its base interpreter, the system FFmpeg; never the volume root). A
self-contained payload (FP30's ProbeProgram.exe) is happy with that. An
interpreted decoder such as the pinned kinocut is not: its own code (I-13: the
sole decoder) *assumes* it can walk the filesystem above its output directory.
Two such assumptions were observed on the host and are repaired here, inside the
sandbox, without granting the decoder anything new:

  * ``os.makedirs(path, exist_ok=True)`` recurses to the volume root when an
    ancestor is not stat-able, then fails on ``os.mkdir('C:\\')``. Bound: a safe
    ``os.makedirs`` that returns immediately when the target directory already
    exists (which it always does for the staged input/output directories).
  * ``kinocut.publication_windows.lock_directory_ancestry`` opens *every*
    ancestor of the output directory up to the volume root with
    ``CreateFileW(FILE_READ_ATTRIBUTES)``. Bound: a lock that anchors at the
    staged directory itself, preserving the reparse-point (symlink/junction)
    refusal and failing closed when the target is not a readable directory.

This is a host-owned runtime asset (like the native helper); it is never
caller-, job- or model-supplied. It grants no access and weakens no isolation
guarantee: the AppContainer, the Job Object quotas, the read-only input and the
write-only output are unchanged. It only stops the decoder from asking for paths
the sandbox deliberately hides.

usage: python fp30_python_decoder_launcher.py --entry <module>:<callable> \
         [--publication-module <module>] <decoder arg...>
"""

from __future__ import annotations

import importlib
import os
import sys


def _install_safe_makedirs() -> None:
    original = os.makedirs

    def _safe_makedirs(name, mode=0o777, exist_ok=False):  # type: ignore[no-untyped-def]
        try:
            if os.path.isdir(name):
                return None
        except OSError:
            pass
        return original(name, mode=mode, exist_ok=exist_ok)

    os.makedirs = _safe_makedirs  # type: ignore[assignment]


def _bounded_lock_directory_ancestry(directory: str):
    import ctypes
    from ctypes import wintypes

    target = os.path.abspath(directory)
    if not os.path.isdir(target):
        raise NotADirectoryError("publication directory is not a directory inside the sandbox: %s" % target)

    class FileInfo(ctypes.Structure):
        _fields_ = [
            ("attributes", wintypes.DWORD),
            ("created", wintypes.FILETIME),
            ("accessed", wintypes.FILETIME),
            ("written", wintypes.FILETIME),
            ("volume", wintypes.DWORD),
            ("size_high", wintypes.DWORD),
            ("size_low", wintypes.DWORD),
            ("links", wintypes.DWORD),
            ("index_high", wintypes.DWORD),
            ("index_low", wintypes.DWORD),
        ]

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    create = kernel.CreateFileW
    create.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, ctypes.c_void_p, wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE]
    create.restype = wintypes.HANDLE
    info = kernel.GetFileInformationByHandle
    info.argtypes = [wintypes.HANDLE, ctypes.POINTER(FileInfo)]
    info.restype = wintypes.BOOL
    close = kernel.CloseHandle
    close.argtypes = [wintypes.HANDLE]
    close.restype = wintypes.BOOL

    # FILE_READ_ATTRIBUTES, sharing read|write, OPEN_EXISTING,
    # FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT.
    handle = create(target, 0x80, 0x3, None, 3, 0x02200000, None)
    if handle == ctypes.c_void_p(-1).value:
        raise ctypes.WinError(ctypes.get_last_error())
    details = FileInfo()
    if not info(handle, ctypes.byref(details)):
        close(handle)
        raise ctypes.WinError(ctypes.get_last_error())
    if not details.attributes & 0x10 or details.attributes & 0x400:
        close(handle)
        raise ValueError("publication directory is a reparse point: %s" % target)
    return lambda: close(handle)


def _install_publication_bound(module_name: str) -> None:
    try:
        module = importlib.import_module(module_name)
    except Exception:
        return
    if hasattr(module, "lock_directory_ancestry"):
        module.lock_directory_ancestry = _bounded_lock_directory_ancestry  # type: ignore[attr-defined]


def main(argv: list[str]) -> int:
    entry: str | None = None
    publication_module: str | None = None
    index = 0
    while index < len(argv):
        token = argv[index]
        if token == "--entry" and index + 1 < len(argv):
            entry = argv[index + 1]
            index += 2
            continue
        if token == "--publication-module" and index + 1 < len(argv):
            publication_module = argv[index + 1]
            index += 2
            continue
        break
    decoder_argv = argv[index:]
    if entry is None:
        sys.stderr.write("fp30_python_decoder_launcher: --entry <module>:<callable> is required\n")
        return 2

    _install_safe_makedirs()
    if publication_module:
        _install_publication_bound(publication_module)

    module_name, _, attribute = entry.partition(":")
    if not module_name or not attribute:
        sys.stderr.write("fp30_python_decoder_launcher: --entry must be <module>:<callable>\n")
        return 2

    sys.argv = [entry, *decoder_argv]
    module = importlib.import_module(module_name)
    callable_entry = getattr(module, attribute)
    result = callable_entry()
    return result if isinstance(result, int) else 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
