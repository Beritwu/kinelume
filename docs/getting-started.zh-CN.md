# Kinelume 上手指南

[English](./getting-started.md) · **简体中文** · [项目首页](../README.zh-CN.md)

Kinelume 在本地运行，通过 MCP 连接 AI 客户端。使用 Windows 安装包可以直接使用打包好的运行环境；从源码运行则适合开发和自行配置工具链。

## 1. Windows 安装包

### 使用条件

- Windows 10 1803 或更新版本，或 Windows 11，x64 架构。
- 可写的本地 NTFS 用户目录，用于保存运行环境与项目数据。
- 支持 MCPB 安装的桌面客户端，或支持启动本地 stdio MCP 服务的客户端。
- 显示交互工作台需要客户端支持 MCP Apps。普通 stdio MCP 支持提供工具调用，但不自动包含工作台界面。

[v1.0.0 发布页](https://github.com/Beritwu/kinelume/releases/tag/v1.0.0)提供 `kinelume-1.0.0-windows-x64.mcpb`（405,482,479 字节）和 `SHA256SUMS.txt`。包内包含 Node.js、JavaScript 依赖、Chrome、Kinocut 和 FFmpeg/FFprobe。使用 Blender 场景时需要另行安装 Blender，当前安装包未包含它。

### 使用支持 MCPB 的客户端安装

1. 从发布页下载安装包与校验文件。
2. 在 PowerShell 中检查下载文件，将结果与 `SHA256SUMS.txt` 对照：

   ```powershell
   Get-FileHash .\kinelume-1.0.0-windows-x64.mcpb -Algorithm SHA256
   ```

3. 通过客户端的扩展安装功能打开或导入 MCPB 文件。
4. 在客户端启用 Kinelume；使用视觉工作台时，打开该客户端的 MCP Apps 界面。

### 支持 stdio 的客户端：手动安装

把 MCPB 按 ZIP 文件解压到固定目录，例如 `C:\Kinelume`。在该目录执行一次运行环境准备：

```powershell
.\start.cmd --prepare
```

然后在客户端配置实际的绝对路径：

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

启动器会自行设置工作目录。直接运行不带参数的 `start.cmd` 也会启动同一个 stdio 服务，它会等待 MCP 客户端连接，不会弹出独立桌面窗口。

默认数据目录为 `%LOCALAPPDATA%\VideoMaster\data`，包含项目数据库、资产、预览和导出文件，升级时应保留。`VideoMaster` 目录名为兼容已有数据而沿用。需要换位置时，在客户端的服务环境变量中设置 `MOTION_MCP_DATA_DIR`，指向另一个**本地持久目录**。

使用 Blender 场景时，安装 Blender 4.2 LTS，并在客户端的服务环境变量中把 `MOTION_BLENDER_BIN` 指向其可执行文件。参见[运行配置](#4-运行配置)。

## 2. 从源码运行

### 准备环境

| 组件              | 要求                                                                                                                 |
| ----------------- | -------------------------------------------------------------------------------------------------------------------- |
| Node.js           | 建议使用当前的 Node.js 24.x。仓库允许 Node 22–24，同时项目数据库要求 Node 内置的 SQLite 版本达到 **3.51.3 或更高**。 |
| pnpm              | **11.5.3**，由根目录 `package.json` 固定。                                                                           |
| Git               | 用于克隆仓库和安装固定提交的 Kinocut 源码。                                                                          |
| Python            | 开发诊断与维护脚本使用 Python 3；Kinocut 配置采用 Python 3.12。                                                      |
| Chrome / Chromium | 原生视频渲染所需。将 `MOTION_CHROME_BIN` 指向已安装的可执行文件，Windows 与 macOS 尤其需要显式设置。                 |
| FFmpeg / FFprobe  | 媒体导出与探测所需，应在 `PATH` 中可用。                                                                             |
| Kinocut           | 安装下文指定的版本，并设置 `KINOCUT_BIN`。                                                                           |
| Blender           | Blender 场景使用 Blender 4.2 LTS，将 `MOTION_BLENDER_BIN` 指向其可执行文件。                                         |

检查准备交给 MCP 客户端使用的 Node：

```bash
node --version
node -p "process.versions.sqlite"
```

若 SQLite 低于 3.51.3，应在受支持版本范围内更新 Node。单独安装 `sqlite3` 命令不会改变 Node 内置的 SQLite 版本。

### 安装工程依赖

在终端执行：

```bash
git clone https://github.com/Beritwu/kinelume.git
cd kinelume
corepack enable
corepack prepare pnpm@11.5.3 --activate
pnpm install --frozen-lockfile
pnpm run dev:doctor
pnpm run mcp:smoke
```

如果没有 Corepack，可以通过当前 Node 的包管理器安装 `pnpm@11.5.3`，然后继续执行 `pnpm install --frozen-lockfile`。

`dev:doctor` 会报告本地工具与缺失的环境条件。`dev:doctor --strict` 检查完整工具链，包括 Chrome 和 Blender。`mcp:smoke` 使用临时工作区完成 stdio 握手、检查九个工具后退出；它验证连接，实际视频渲染需要随后单独检查。

在终端执行 `pnpm run mcp:start` 等命令时，应位于仓库根目录。下文的客户端配置使用绝对路径，不依赖客户端的启动目录；若客户端还提供工作目录选项，将其设为仓库根目录即可。

### 安装固定版本的 Kinocut

图片序列导出会同时检查版本和补丁实现。当前指定 **Kinocut 1.16.1**，源码提交为 [`5fd7ce56b993b3ebe1ba4e6658450f8a6a75bc97`](https://github.com/Beritwu/kinocut/commit/5fd7ce56b993b3ebe1ba4e6658450f8a6a75bc97)。仅安装一个版本号相同的任意发行包并不足够。

在 Python 3.12 虚拟环境中安装该提交：

```bash
python -m pip install "git+https://github.com/Beritwu/kinocut.git@5fd7ce56b993b3ebe1ba4e6658450f8a6a75bc97"
```

这里的 `python` 应是所选虚拟环境中的可执行文件。将 `KINOCUT_BIN` 指向该环境的 `bin/kino`（Linux/macOS）或 `Scripts/kino.exe`（Windows）。用 `kino --version` 和 `kino info --help` 检查，其中后者应包含 `--exact`。导出流程还会在实际渲染时进一步核验补丁实现。

旧的 `scripts/cloud/bootstrap-linux.sh` 仍引用已经移除的 Remotion 包，当前源码请使用上面的显式安装步骤。

## 3. 将源码工程接入客户端

在客户端配置 stdio MCP 服务，把所有示例路径替换为本机的绝对路径：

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

Windows 路径需要按 JSON 规则转义，例如 `C:\\Program Files\\nodejs\\node.exe`。使用 Blender 场景时，在 `env` 中增加 `MOTION_BLENDER_BIN`。JSON 中填写的是实际路径，请先展开 `%LOCALAPPDATA%`、`$HOME` 等变量再粘贴。

保留 `--experimental-transform-types` 与 `--import` 后的解析器路径：源码入口运行 TypeScript，并通过解析器将工程中的 `.js` 导入定位到 `.ts` 文件。

源码模式默认把数据放在操作系统临时目录下。像示例一样设置 `MOTION_MCP_DATA_DIR`，才能让项目保存在明确的持久位置。应使用支持 SQLite WAL 的本地文件系统，不适合把运行中的数据库放到网络共享盘。

## 4. 运行配置

这些变量应设置在 MCP 客户端的服务环境中，仅在另一终端设置不会自动传给客户端：

| 变量                    | 用途                                                                       |
| ----------------------- | -------------------------------------------------------------------------- |
| `MOTION_MCP_DATA_DIR`   | 本地持久的项目数据库、资产、预览和导出目录。                               |
| `MOTION_MCP_PROJECT_ID` | 工作区标识，默认 `mcp-workspace`。                                         |
| `MOTION_CHROME_BIN`     | 原生渲染器使用的 Chrome/Chromium 可执行文件绝对路径，也支持 `CHROME_BIN`。 |
| `MOTION_BLENDER_BIN`    | Blender 可执行文件绝对路径，也支持 `BLENDER_BIN`。                         |
| `KINOCUT_BIN`           | 固定版本的 `kino` / `kino.exe` 可执行文件。                                |

Windows 安装包会自动配置包内的 Chrome、Kinocut 和 FFmpeg。外部生成、语音服务有各自的服务商配置；本地编辑与渲染使用本地运行环境。

## 5. 检查第一次连接

1. 在客户端启用服务，确认可以看到 MCP 工具。
2. 使用支持 MCP Apps 的客户端，通过其界面打开 `ui://motion/workbench` 工作台资源。
3. 请 AI 查看可用配方，制作一个简短标题或代码讲解场景，并渲染预览。
4. 修改场景、检查预览，再执行导出。

[工作流指南](./handbook/workflow.md)介绍创作 → 预览 → 检查 → 修改 → 导出的过程。[工具参考](./handbook/README.md)列出了九个 MCP 工具及其参数文档。

## 6. 常见安装问题

| 现象                                       | 检查方法                                                                           |
| ------------------------------------------ | ---------------------------------------------------------------------------------- |
| 第一次连接超时                             | 解压 Windows 包，先运行一次 `start.cmd --prepare`，再重新连接客户端。              |
| 本地 `.js` 导入出现 `ERR_MODULE_NOT_FOUND` | 源码模式需保留解析器的绝对路径以及 `--import` 参数。                               |
| SQLite 版本报错                            | 检查客户端实际调用的 Node 所内置的 SQLite，更新 Node 以满足最低要求。              |
| 找不到 Chrome                              | 将 `MOTION_CHROME_BIN` 指向实际可执行文件，原生渲染器的自动候选路径为 Linux 路径。 |
| 找不到 Blender                             | 安装 Blender 并设置 `MOTION_BLENDER_BIN`，它独立于 Windows MCPB 安装包。           |
| `KINOCUT_BUILD_UNSUPPORTED`                | 安装指定提交的 Kinocut，并让 `KINOCUT_BIN` 指向该环境中的可执行文件。              |
| 工具可调用，但没有视觉工作台               | 检查客户端是否同时支持 MCP Apps。                                                  |
| 从终端启动服务后没有动静                   | stdio 服务会等待 MCP 输入，可用 `pnpm run mcp:smoke` 自动检查连接。                |
