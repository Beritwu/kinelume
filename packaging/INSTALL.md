# Video Master for Windows x64

Open the `.mcpb` release asset in an MCPB-compatible desktop host. For a manual installation, extract it as a ZIP to a permanent folder. Windows 10 (1803+) or Windows 11 x64 with a writable local NTFS profile is required. The bundle ships Node, the project's JavaScript dependencies, Kinocut, FFmpeg/FFprobe and the browsers used by the two renderers.

On the first start, Video Master expands its workspace into `%LOCALAPPDATA%\VideoMaster\runtime`. If your MCP host has a short startup timeout, run `start.cmd --prepare` once from the extracted folder and then connect your host. It reports the runtime location to stderr when ready.

For a JSON-configured stdio host, replace the sample absolute paths with your installation directory.

```json
{
  "mcpServers": {
    "video-master": {
      "command": "C:\\VideoMaster\\runtime\\node.exe",
      "args": ["--experimental-transform-types", "C:\\VideoMaster\\server\\launch.cjs"]
    }
  }
}
```

The server listens on standard input/output. The interactive Studio opens inside an MCP Apps-capable client as `ui://motion/workbench`. To supply a different project data location, set `MOTION_MCP_DATA_DIR` in the MCP server environment. The default persistent SQLite database, CAS, previews and exports live under `%LOCALAPPDATA%\VideoMaster\data`. Keep this directory across upgrades. Provider-backed external generation uses the provider configuration and credentials specified by your project. Local editing and rendering use the bundled runtime.

After preparing the workspace, you can run its reference-workflow CLI through the same launcher:

```bat
start.cmd reference rebuild C:\clips\reference.mp4 C:\projects\storyboard
start.cmd reference render C:\projects\storyboard
start.cmd generate status "%LOCALAPPDATA%\VideoMaster\data" mcp-workspace my-job
start.cmd cost budget show --db "%LOCALAPPDATA%\VideoMaster\data\motion-mcp.sqlite" --project mcp-workspace
```
