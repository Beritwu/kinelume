"""Build the Windows x64 MCPB from a checked-out, pnpm-installed workspace."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile


ROOT = Path(__file__).resolve().parents[1]
PACKAGING = ROOT / "packaging"
SOURCE_DIRS = {"apps", "packages", "docs", "scripts", "e2e"}
ROOT_FILES = {"package.json", "pnpm-workspace.yaml", "pnpm-lock.yaml", "tsconfig.base.json", "README.md"}
REQUIRED_SOURCE = {
    "apps/mcp-server/src/main.ts",
    "apps/mcp-server/src/skills/reference-cli.ts",
    "apps/mcp-server/src/generation/cli.ts",
    "packages/core/src/cost/cli/main.ts",
    "apps/mcp-app/src/workbench/generated/studio-client-runtime.ts",
    "e2e/repair-path/ts-resolve-loader.mjs",
}
MEDIA_FILES = ("kinocut", "ffmpeg", "ffprobe", "canvasChrome")
MEDIA_DIRS = ("puppeteerCache",)


def git(*args):
    return subprocess.check_output(["git", "-C", str(ROOT), *args])


def packed_json(value):
    return (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode("utf-8")


def descendant(root, relative):
    candidate = (root / relative).resolve()
    if not candidate.is_relative_to(root) or candidate == root:
        raise ValueError(f"Path outside packaging input: {relative}")
    return candidate


def add_workspace(payload):
    tracked = [p.decode("utf-8") for p in git("ls-files", "-z").split(b"\0") if p]
    source = sorted(p for p in tracked if p.split("/")[0] in SOURCE_DIRS or p in ROOT_FILES)
    missing = REQUIRED_SOURCE.difference(source)
    if missing:
        raise ValueError("Missing tracked product files: " + ", ".join(sorted(missing)))
    for name in source:
        payload.write(descendant(ROOT, name), name)

    virtual = ROOT / "node_modules" / ".pnpm"
    if not virtual.is_dir():
        raise ValueError("Install the frozen workspace dependencies with the isolated pnpm linker.")
    physical_packages = sorted(p.name for p in virtual.iterdir() if p.is_dir() and p.name != "node_modules")
    # Windows pnpm peer-dependency suffixes can otherwise exceed the legacy MAX_PATH of native tools.
    short_names = {name: f"p{i:x}" for i, name in enumerate(physical_packages)}

    def compact(path):
        parts = list(path.relative_to(ROOT).parts)
        if len(parts) > 2 and parts[:2] == ["node_modules", ".pnpm"]:
            parts[2] = short_names.get(parts[2], parts[2])
        return "/".join(parts)

    links = []
    archived = set()
    workspace_modules = [ROOT / "node_modules"]
    for p in source:
        parts = p.split("/")
        if len(parts) == 3 and parts[-1] == "package.json" and parts[0] in {"apps", "packages"}:
            folder = ROOT / parts[0] / parts[1] / "node_modules"
            if folder.is_dir():
                workspace_modules.append(folder)
    if not (ROOT / "apps/mcp-server/node_modules/@motion/core/package.json").is_file():
        raise ValueError("Missing @motion/core workspace dependency. Run pnpm install --frozen-lockfile.")

    def visit(directory):
        for item in sorted(os.scandir(directory), key=lambda e: e.name):
            path = Path(item.path)
            if path.parent.name == "node_modules" and item.name in {
                ".bin", ".cache", ".remotion", ".modules.yaml", ".pnpm-workspace-state-v1.json",
                ".ignored", ".vite", ".vite-temp", ".cache-vitest",
            }:
                continue
            if path.parent == virtual and item.name == "lock.yaml":
                continue
            name = compact(path)
            if item.is_symlink() or os.path.isjunction(path):
                target = path.resolve(strict=True)
                if not target.is_relative_to(ROOT):
                    raise ValueError(f"Dependency link outside the checked-out workspace: {path}")
                links.append([name, compact(target), "dir" if target.is_dir() else "file"])
            elif item.is_dir(follow_symlinks=False):
                visit(path)
            elif item.is_file(follow_symlinks=False):
                payload.write(path, name)
                archived.add(name)

    for folder in workspace_modules:
        visit(folder)
    if not archived:
        raise ValueError("No installed dependency files were collected.")
    # Every link resolves to physical files in this bundle; runtime never follows build-host paths.
    present_files = archived | set(source)
    directories = set()
    for name in present_files:
        parent = name.rpartition("/")[0]
        while parent and parent not in directories:
            directories.add(parent)
            parent = parent.rpartition("/")[0]
    for entry, target, kind in links:
        if target not in (directories if kind == "dir" else present_files):
            raise ValueError(f"Package link would be broken: {entry} -> {target}")
    payload.writestr("bundle-links.json", packed_json(links))


def media_layout(root):
    layout = json.loads((root / "layout.json").read_text(encoding="utf-8-sig"))
    for key in MEDIA_FILES + MEDIA_DIRS:
        value = layout[key]
        if not isinstance(value, str) or "\\" in value or ":" in value or any(
            part in {"", ".", ".."} for part in value.split("/")
        ):
            raise ValueError(f"Invalid media layout entry: {key}")
        candidate = descendant(root, value)
        if key in MEDIA_FILES and (not candidate.is_file() or not candidate.stat().st_size):
            raise ValueError(f"Missing media executable {key}: {candidate}")
        if key in MEDIA_DIRS and not candidate.is_dir():
            raise ValueError(f"Missing media directory {key}: {candidate}")


def sink_files(archive, folder, prefix):
    for directory, dirs, files in os.walk(folder):
        dirs.sort()
        for name in sorted(files):
            source = Path(directory, name)
            relative = source.relative_to(folder)
            archive.write(descendant(folder, relative), f"{prefix}/{relative.as_posix()}")


def build(args):
    if sys.version_info < (3, 12) or sys.platform != "win32":
        raise RuntimeError("Use Python 3.12+ on the Windows x64 release runner.")
    manifest = json.loads((PACKAGING / "manifest.json").read_text(encoding="utf-8"))
    version = args.version or manifest["version"]
    if not re.fullmatch(r"(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?", version):
        raise ValueError("Expected a semantic version, for example 0.1.0.")
    manifest["version"] = version
    media = args.media_dir.resolve(strict=True)
    node = args.node_dir.resolve(strict=True)
    media_layout(media)
    # The official win-x64 Node zip contains both node.exe and the distribution licenses.
    version_arch = subprocess.check_output(
        [str(node / "node.exe"), "-p", "process.versions.node+' '+process.arch"], text=True,
    ).strip()
    node_version, arch = version_arch.split()
    major, minor, *_ = map(int, node_version.split(".")[:3])
    if arch != "x64" or not ((major == 22 and minor >= 13) or major == 24):
        raise ValueError(f"Incompatible Node distribution: {version_arch}")
    if not (node / "LICENSE").is_file():
        raise ValueError("Missing official Node distribution LICENSE.")
    out = args.output.resolve()
    if out.suffix.lower() not in {".zip", ".mcpb"}:
        raise ValueError("The output must have the .mcpb or .zip extension.")
    if out.is_relative_to(media) or out.is_relative_to(node):
        raise ValueError("Choose an output outside the bundled dependency directories.")
    out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="vm-package-", dir=out.parent) as work:
        temp = Path(work)
        payload = temp / "app.zip"
        with ZipFile(payload, "w", compression=ZIP_DEFLATED, compresslevel=4) as app:
            add_workspace(app)
        with payload.open("rb") as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        artifact = temp / "kinelume.mcpb"
        with ZipFile(artifact, "w", compression=ZIP_DEFLATED, compresslevel=4) as archive:
            archive.writestr("manifest.json", packed_json(manifest))
            archive.writestr("runtime.json", packed_json({
                "app_sha256": digest, "node": node_version, "version": version,
                "commit": git("rev-parse", "HEAD").decode().strip(),
            }))
            archive.write(payload, "app.zip", compress_type=ZIP_STORED)
            archive.write(node / "node.exe", "runtime/node.exe")
            archive.write(node / "LICENSE", "runtime/LICENSE")
            archive.write(PACKAGING / "launch.cjs", "server/launch.cjs")
            archive.write(PACKAGING / "start.cmd", "start.cmd")
            archive.write(PACKAGING / "INSTALL.md", "INSTALL.md")
            sink_files(archive, media, "media")
        os.replace(artifact, out)
    print(out)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--version")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--media-dir", type=Path, required=True)
    parser.add_argument("--node-dir", type=Path, required=True)
    build(parser.parse_args())
