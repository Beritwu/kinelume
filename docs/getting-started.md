# Getting started with Kinelume

**English** · [简体中文](./getting-started.zh-CN.md) · [Project home](../README.md)

Kinelume runs locally and connects to an AI client through MCP. Choose the Windows bundle to use the packaged runtime, or run from source to develop and configure the toolchain yourself.

## 1. Windows bundle

### Requirements

- Windows 10 version 1803 or later, or Windows 11, on x64 hardware.
- A writable local NTFS profile for the runtime and project data.
- An MCPB-compatible desktop client, or a client that can launch a local stdio MCP server.
- An MCP Apps-capable client to display the interactive workbench. Ordinary stdio MCP support provides the tools; it does not by itself provide the workbench UI.

The [v1.0.0 release](https://github.com/Beritwu/kinelume/releases/tag/v1.0.0) includes `kinelume-1.0.0-windows-x64.mcpb` (405,482,479 bytes) and `SHA256SUMS.txt`. The bundle contains Node.js, JavaScript dependencies, Chrome, Kinocut, and FFmpeg/FFprobe. Install Blender separately when using Blender scenes; the current bundle does not contain it.

### Install with an MCPB client

1. Download the MCPB file and checksum file from the release page.
2. Check the download in PowerShell, comparing the result with `SHA256SUMS.txt`:

   ```powershell
   Get-FileHash .\kinelume-1.0.0-windows-x64.mcpb -Algorithm SHA256
   ```

3. Open or import the MCPB file using the client's extension installer.
4. Enable Kinelume in that client. For the visual workbench, use its MCP Apps interface.

### Manual installation for a stdio client

Extract the MCPB as a ZIP archive into a permanent directory, for example `C:\Kinelume`. From that directory, prepare the runtime once:

```powershell
.\start.cmd --prepare
```

Then configure the client with the actual absolute paths:

```json
{
  "mcpServers": {
    "kinelume": {
      "command": "C:\\Kinelume\\runtime\\node.exe",
      "args": ["--experimental-transform-types", "C:\\Kinelume\\server\\launch.cjs"]
    }
  }
}
```

The launcher sets its own working directory. Running `start.cmd` without arguments starts the same stdio server; it waits for the MCP client rather than opening a desktop window.

The default data directory is `%LOCALAPPDATA%\VideoMaster\data`. Keep it across upgrades: it holds the project database, assets, previews, and exports. The `VideoMaster` directory name remains for compatibility. Set `MOTION_MCP_DATA_DIR` in the client's server environment to choose another **local, persistent** directory.

For Blender scenes, install Blender 4.2 LTS and set `MOTION_BLENDER_BIN` to its executable in the client's server environment. See [runtime configuration](#4-runtime-configuration).

## 2. Run from source

### Prerequisites

| Component         | Requirement                                                                                                                                                                     |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node.js           | Use a current Node.js 24.x release. The repository accepts Node 22–24, and the project store additionally requires the Node runtime's SQLite version to be **3.51.3 or later**. |
| pnpm              | **11.5.3**, pinned by the root `package.json`.                                                                                                                                  |
| Git               | Required to clone the repository and install the pinned Kinocut source.                                                                                                         |
| Python            | Python 3 for the developer diagnostics and maintenance scripts; Python 3.12 is the provisioning choice for Kinocut.                                                             |
| Chrome / Chromium | Required for native video rendering. Set `MOTION_CHROME_BIN` to the installed executable, especially on Windows and macOS.                                                      |
| FFmpeg / FFprobe  | Required for media export and probing; make them available on `PATH`.                                                                                                           |
| Kinocut           | Use the pinned build described below and set `KINOCUT_BIN`.                                                                                                                     |
| Blender           | Blender 4.2 LTS for Blender scenes. Set `MOTION_BLENDER_BIN` to its executable.                                                                                                 |

Check the Node runtime you will give to the MCP client:

```bash
node --version
node -p "process.versions.sqlite"
```

If SQLite is older than 3.51.3, update Node within the supported version range. Installing a separate `sqlite3` command does not change Node's built-in SQLite.

### Install the workspace

Run these commands in a terminal:

```bash
git clone https://github.com/Beritwu/kinelume.git
cd kinelume
corepack enable
corepack prepare pnpm@11.5.3 --activate
pnpm install --frozen-lockfile
pnpm run dev:doctor
pnpm run mcp:smoke
```

If Corepack is unavailable, install `pnpm@11.5.3` with your Node installation's package manager, then continue with `pnpm install --frozen-lockfile`.

`dev:doctor` reports the local tools and missing prerequisites. `dev:doctor --strict` checks the full toolchain, including Chrome and Blender. `mcp:smoke` starts a temporary workspace, performs a stdio handshake, checks the nine-tool surface, and shuts down. It checks the connection; a video render is the next separate check.

Keep terminal commands such as `pnpm run mcp:start` in the repository root. The client configuration below uses absolute paths and does not rely on the client's starting directory. If your client also exposes a working-directory setting, select the repository root.

### Install the pinned Kinocut build

Image-sequence export checks both the version and the patched implementation. The current pin is **Kinocut 1.16.1**, source commit [`5fd7ce56b993b3ebe1ba4e6658450f8a6a75bc97`](https://github.com/Beritwu/kinocut/commit/5fd7ce56b993b3ebe1ba4e6658450f8a6a75bc97). Installing an arbitrary release with the same version number is insufficient.

Install that source into a Python 3.12 virtual environment:

```bash
python -m pip install "git+https://github.com/Beritwu/kinocut.git@5fd7ce56b993b3ebe1ba4e6658450f8a6a75bc97"
```

Here, `python` must be the executable from the virtual environment you chose. Set `KINOCUT_BIN` to its `bin/kino` executable on Linux/macOS or `Scripts/kino.exe` on Windows. Check it with `kino --version` and `kino info --help`; the latter must include `--exact`. The export integration performs the further implementation checks when rendering.

The legacy `scripts/cloud/bootstrap-linux.sh` still refers to a removed Remotion package. Use the explicit setup above for the current source tree.

## 3. Connect a source checkout to your client

Use your client's stdio MCP configuration. Replace every sample path with an absolute path on your own machine:

```json
{
  "mcpServers": {
    "kinelume": {
      "command": "/absolute/path/to/node",
      "args": [
        "--experimental-transform-types",
        "--import",
        "/absolute/path/to/kinelume/e2e/repair-path/register-ts-loader.mjs",
        "/absolute/path/to/kinelume/apps/mcp-server/src/main.ts"
      ],
      "env": {
        "MOTION_MCP_DATA_DIR": "/absolute/path/to/kinelume-data",
        "MOTION_CHROME_BIN": "/absolute/path/to/chrome",
        "KINOCUT_BIN": "/absolute/path/to/kino"
      }
    }
  }
}
```

On Windows, use JSON-escaped paths such as `C:\\Program Files\\nodejs\\node.exe`. Add `MOTION_BLENDER_BIN` to `env` when using Blender scenes. Values in this JSON are literal paths; expand variables such as `%LOCALAPPDATA%` or `$HOME` before pasting them.

Keep `--experimental-transform-types` and the resolver passed to `--import`: the source entry runs TypeScript and resolves the workspace's `.js` import specifiers to `.ts` files.

For a source checkout, the default data directory is under the operating system's temporary directory. Setting `MOTION_MCP_DATA_DIR` as above gives your projects a persistent home. Use a local filesystem that supports SQLite WAL; a network share is unsuitable.

## 4. Runtime configuration

Set these values in the MCP client's server environment, not only in an unrelated terminal session:

| Variable                | Purpose                                                                                           |
| ----------------------- | ------------------------------------------------------------------------------------------------- |
| `MOTION_MCP_DATA_DIR`   | Persistent local project database, assets, previews, and exports.                                 |
| `MOTION_MCP_PROJECT_ID` | Workspace identifier; defaults to `mcp-workspace`.                                                |
| `MOTION_CHROME_BIN`     | Absolute Chrome/Chromium executable path for the native renderer. `CHROME_BIN` is also supported. |
| `MOTION_BLENDER_BIN`    | Absolute Blender executable path. `BLENDER_BIN` is also supported.                                |
| `KINOCUT_BIN`           | The pinned `kino` / `kino.exe` executable.                                                        |

The Windows bundle configures its bundled Chrome, Kinocut, and FFmpeg tools automatically. External generation and speech services have their own provider setup; local editing and rendering use the local runtime.

## 5. Check your first connection

1. Enable the server in the client and confirm that its MCP tools are available.
2. With an MCP Apps-capable client, open the workbench resource `ui://motion/workbench` using the client's supported UI.
3. Ask the AI to inspect the available recipes, make a short title or code-explanation scene, and render a preview.
4. Adjust the scene, review the preview, then export.

The [workflow guide](./handbook/workflow.md) explains the author → preview → inspect → revise → export sequence. The [tool reference](./handbook/README.md) lists the nine MCP tools and their parameter pages.

## 6. Common setup issues

| Symptom                                         | What to check                                                                                                     |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| First launch times out                          | Extract the Windows bundle and run `start.cmd --prepare` once before reconnecting the client.                     |
| `ERR_MODULE_NOT_FOUND` for a local `.js` import | For source mode, keep both the absolute resolver path and `--import` argument.                                    |
| SQLite version error                            | Check the SQLite bundled with the exact Node executable used by the client; update Node to satisfy the minimum.   |
| Chrome is not found                             | Set `MOTION_CHROME_BIN` to the actual executable. The native renderer's automatic fallback paths are Linux paths. |
| Blender is not found                            | Install Blender and set `MOTION_BLENDER_BIN`. It is separate from the Windows MCPB bundle.                        |
| `KINOCUT_BUILD_UNSUPPORTED`                     | Install the pinned source build and point `KINOCUT_BIN` to that environment's executable.                         |
| Tools work but no visual workbench appears      | Check that the client supports MCP Apps, in addition to ordinary MCP.                                             |
| Server seems silent when launched in a terminal | A stdio server waits for MCP input. Use `pnpm run mcp:smoke` for an automated connection check.                   |
