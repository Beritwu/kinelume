![kinelume · 映律 — 把想法做成可编辑的视频](./docs/assets/hero-banner.svg)

<div align="center">

# kinelume · 映律

**把想法做成可编辑的视频。**

[English](./README.md) · 简体中文

[官网](https://kinelume.dev/) · [下载](https://github.com/Beritwu/kinelume/releases/latest) · [快速开始](./docs/getting-started.zh-CN.md) · [素材库](https://github.com/Beritwu/kinelume-assets) · [参与贡献](./CONTRIBUTING.md)

[![开源许可：Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-18181b?style=flat-square)](./LICENSE)
[![桌面安装包：Windows x64](https://img.shields.io/badge/Desktop_bundle-Windows_x64-52525b?style=flat-square)](https://github.com/Beritwu/kinelume/releases/latest)
[![接口：MCP](https://img.shields.io/badge/Interface-MCP-71717a?style=flat-square)](./docs/handbook/README.md)

</div>

Kinelume 是面向 AI 协作的开源视频创作引擎。用可复用的视觉素材构建镜头，在工程中调整文案、布局和节奏，再用自己的设备渲染导出。它面向产品演示、教学教程、知识讲解和绘本叙事等视频创作场景。

## 从想法到可继续修改的工程

- **与 AI 协作创作。** 通过 MCP 连接客户端，创建镜头、调整时序、控制运镜、预览并导出。
- **把细节调到位。** 在支持 MCP Apps 的客户端中打开可视化工作台。Scene Studio 提供布局编辑、关键帧和字段级合并，让 AI 修改与人工调整在同一个工程中协作。
- **复用已有成果。** 将风格、场景环境、组件和技能组织成有版本的资产，用于后续项目。
- **在自己的设备上渲染。** Chrome / Chromium 渲染浏览器图形，Blender 渲染三维场景，FFmpeg / Kinocut 负责音视频导出。

基本流程是：**创建 → 预览 → 检查 → 调整 → 导出**。兼容的 MCP 客户端提供 AI 对话入口，Kinelume 提供工程、编辑和渲染工具。

## 看看实际效果

以下画面来自现有示例渲染：

| 代码焦点                                                        | 代码状态过渡                                                   |
| --------------------------------------------------------------- | -------------------------------------------------------------- |
| ![代码讲解中的局部焦点画面](./docs/assets/still-code-focus.png) | ![代码状态之间的动画过渡](./docs/assets/still-magic-diff.png)  |
| **终端回放**                                                    | **品牌片头**                                                   |
| ![经过画面编排的终端输出](./docs/assets/still-terminal-cli.png) | ![品牌片头中的文字与布局](./docs/assets/still-brand-intro.png) |

观看短片功能演示：

- [代码讲解与镜头推进 — 20 秒](https://kinelume.dev/media/showcase-code-walkthrough.mp4)
- [代码变化与终端回放 — 8.67 秒](https://kinelume.dev/media/showcase-deepseek-blind.mp4)
- [在官网浏览样片](https://kinelume.dev/#reels)

## 快速开始

### Windows 桌面安装包

1. 从 [Releases](https://github.com/Beritwu/kinelume/releases/latest) 下载 Windows x64 的 `.mcpb` 安装包和 `SHA256SUMS.txt`。
2. 核对下载文件后，导入支持 MCPB 的桌面客户端。支持配置 stdio MCP 连接的客户端，也可以使用解压后的安装包。
3. 按照 [Windows 安装指南](./docs/getting-started.zh-CN.md#1-windows-安装包) 连接工具并设置持久化工程目录。

安装包包含 Node.js、Chrome Headless、FFmpeg / FFprobe 和 Kinocut。使用 Blender 渲染器时，需另行安装 Blender。可视化工作台还需要客户端支持 **MCP Apps**。

### 从源码运行

使用 **Node.js 24.x**、**pnpm 11.5.3**，并准备本地数据目录。工程存储要求 Node 内置的 **SQLite 为 3.51.3 或更新版本**，安装前先检查实际运行时：

```bash
node -p "JSON.stringify({node: process.versions.node, sqlite: process.versions.sqlite})"

git clone https://github.com/Beritwu/kinelume.git
cd kinelume
corepack enable
pnpm install --frozen-lockfile
```

根据 [源码安装指南](./docs/getting-started.zh-CN.md#2-从源码运行) 配置渲染工具，再检查环境与 MCP 连接：

```bash
pnpm run dev:doctor
pnpm run mcp:smoke
```

指南提供 MCP 配置、可执行文件路径、媒体依赖和持久化设置。源码运行时请显式设置 `MOTION_MCP_DATA_DIR`，把工程保存在自己选定的本地目录中。

## 工具与工作台

| 任务             | MCP 工具                                   |
| ---------------- | ------------------------------------------ |
| 创建和管理镜头   | `create_shot`、`list_shots`、`update_shot` |
| 调整时序与运动   | `set_time`、`camera_move`、`transition`    |
| 查找可复用编排   | `find_recipe`                              |
| 检查、预览与导出 | `validate`、`render`                       |

工具名称、参数和示例见 [MCP 使用手册](./docs/handbook/README.md)。[创作流程指南](./docs/handbook/workflow.md) 说明了如何结合预览和检查图完成修改。

MCP 工具连接与 MCP Apps 界面是客户端的两项独立能力。客户端可以调用工具，但不一定能显示工作台，具体接入方式见 [客户端配置](./docs/getting-started.zh-CN.md#3-将源码工程接入客户端)。

## 素材与复用

公开素材库位于 **[Beritwu/kinelume-assets](https://github.com/Beritwu/kinelume-assets)**。每个目录条目包含包 ID、版本、许可证和验证状态。选用素材时以这些字段为准；目录分别记录包的编译状态和渲染验证状态。

引擎支持风格包、场景环境、编排配方、组件、角色资产、技能和媒体等类型。当前实际提供的内容见 [公开素材目录](https://github.com/Beritwu/kinelume-assets/blob/main/catalog/v2-index.json)。

专业素材与托管服务的开放信息见 [官网服务说明](https://kinelume.dev/#pricing)。

## 从哪里读代码

| 路径                                                     | 内容                           |
| -------------------------------------------------------- | ------------------------------ |
| [apps/mcp-server](./apps/mcp-server)                     | MCP 工具、工程会话与生产装配   |
| [apps/mcp-app](./apps/mcp-app)                           | 可视化工作台                   |
| [apps/render-api](./apps/render-api)                     | HTTP 渲染任务与工作进程调度    |
| [packages/core](./packages/core)                         | 场景文档、编辑、资产选型与编排 |
| [packages/project-store](./packages/project-store)       | SQLite 工程状态与内容寻址存储  |
| [packages/renderer-native](./packages/renderer-native)   | Chrome / Chromium 逐帧渲染     |
| [packages/renderer-blender](./packages/renderer-blender) | Blender 场景渲染               |
| [packages/export-ffmpeg](./packages/export-ffmpeg)       | 通过 Kinocut 导出音视频        |

深入集成时，可从 [Motion Scene](./docs/handbook/motion-scene.md)、[内容组件](./docs/handbook/content-components.md) 或 [ShotMacro 源码与测试](./packages/core/src/shorthand-dsl) 入手，了解实际接受的数据结构和操作。

## 文档与参与贡献

- [安装与客户端配置](./docs/getting-started.zh-CN.md)
- [MCP 工具与创作流程](./docs/handbook/README.md)
- [错误码参考](./docs/handbook/errors.md)
- [贡献指南](./CONTRIBUTING.md)
- [反馈问题与建议](https://github.com/Beritwu/kinelume/issues)

欢迎贡献示例、文档、素材、集成和引擎改进。反馈渲染问题时，请附上工程输入、工具版本，以及预期和实际画面，方便复现。

## 开源许可

本仓库代码采用 **[Apache License 2.0](./LICENSE)**。项目声明和外部运行工具说明见 [NOTICE](./NOTICE)。

第三方运行工具、字体、媒体、素材包与模型服务保留各自的许可证和使用条款，具体以所用组件的声明与包元数据为准。
