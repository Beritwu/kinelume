<div align="center">

<a href="https://kinelume.dev/">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/hero-banner-dark.jpg" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/hero-banner-light.jpg" />
    <img alt="kinelume · 映律 — 代码造境，逐帧可改。" src="./docs/assets/hero-banner-dark.jpg" width="100%" />
  </picture>
</a>

# kinelume · 映律

**Motion, by design. — 代码造境，逐帧可改。**

[English](./README.md) · 简体中文

[官网](https://kinelume.dev/) · [样片与引擎](https://kinelume.dev/#engines) · [多轨工作台](https://kinelume.dev/#workbench) · [下载](https://github.com/Beritwu/kinelume/releases/latest) · [快速开始](./docs/getting-started.zh-CN.md) · [素材库](https://github.com/Beritwu/kinelume-assets) · [参与贡献](./CONTRIBUTING.md)

[![开源许可：Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-18181b?style=flat-square)](./LICENSE)
[![桌面安装包：Windows x64](https://img.shields.io/badge/Desktop_bundle-Windows_x64-3f3f46?style=flat-square)](https://github.com/Beritwu/kinelume/releases/latest)
[![协议：MCP + MCP Apps](https://img.shields.io/badge/Interface-MCP_%2B_MCP_Apps-52525b?style=flat-square)](./docs/handbook/README.md)
[![交付：100% 零水印](https://img.shields.io/badge/Exports-100%25_Watermark--Free-18181b?style=flat-square)](https://kinelume.dev/#pricing)

</div>

**Kinelume（映律）** 是面向 AI 协作的开源确定性视频创作引擎。以确定性代码和版本化视觉资产构建画面，通过 MCP 与 AI 编排分镜与字级配音，在多轨工作台上自由微调，并用自己的设备实现 **100% 零水印**商业交付。

| **四核渲染**                             | **≥ 3× 降本**                      | **三路无损合并**                    | **100% 零水印**                      |
| :--------------------------------------- | :--------------------------------- | :---------------------------------- | :----------------------------------- |
| 二维排版 · 光学着色 · 实时 3D · 物理光追 | 母版一次沉淀，轻量模型填槽批量出片 | AI 改词改配音，手动构图坐标原封保留 | 免费开源与商业版全通道无水印无损导出 |

## 四大艺术主题样片

以下为与官网 **[kinelume.dev](https://kinelume.dev/)** 同步的 21:9 确定性电影级成片（点击任意画面可直达官网对应交互场景，或直接播放 12.0 秒原片 MP4）：

| 01 · 星环穹殿（Celestial Vault）— HDR 3D 天体穹殿                                                                                                                                       | 02 · 晴海手绘（Gouache Story）— 水粉海岬小镇                                                                                                                                                     |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [![星环穹殿：天体穹顶殿堂、玫瑰花窗穹眼与多层铭文黄铜浑天仪样片](./docs/assets/theme-01-celestial-vault.jpg)](https://kinelume.dev/?scene=0)                                            | [![晴海手绘：水粉海岬小镇、展翅海鸥群与白昼黄昏星夜光影流转样片](./docs/assets/theme-02-gouache-coast.jpg)](https://kinelume.dev/?scene=1)                                                       |
| 哥特天体穹顶、彩色玫瑰花窗穹眼与 10 层铭文黄铜浑天仪 · [官网交互播放](https://kinelume.dev/?scene=0) · [查看 MP4 原片](https://kinelume.dev/media/theme-01-celestial-vault.mp4)         | 手绘海岬村落、精制展翅海鸥群与白昼 → 黄金黄昏 → 满月星夜单镜无缝流转 · [官网交互播放](https://kinelume.dev/?scene=1) · [查看 MP4 原片](https://kinelume.dev/media/theme-02-gouache-coast.mp4)    |
| **03 · 千峰流金（Thousand Peaks）— 翠檐游龙**                                                                                                                                           | **04 · 晴窗光影（Sunlit Atelier）— 建筑物理光影**                                                                                                                                                |
| [![千峰流金：翠瓦飞檐观景台、赤金游龙、红枫峭峰与暮色孔明灯样片](./docs/assets/theme-03-thousand-peaks.jpg)](https://kinelume.dev/?scene=2)                                             | [![晴窗光影：清水混凝土海景书房、胡桃木镜面海景倒影与水晶玻璃焦散样片](./docs/assets/theme-04-sunlit-atelier.jpg)](https://kinelume.dev/?scene=3)                                                |
| 翠瓦飞檐与红枫前景、2,800+ 透明叶片、雕琢赤金游龙与暮色孔明灯 · [官网交互播放](https://kinelume.dev/?scene=2) · [查看 MP4 原片](https://kinelume.dev/media/theme-03-thousand-peaks.mp4) | 清水混凝土海景书房、640 册藏书、暖光壁灯、胡桃木镜面海景倒影与水晶焦散 · [官网交互播放](https://kinelume.dev/?scene=3) · [查看 MP4 原片](https://kinelume.dev/media/theme-04-sunlit-atelier.mp4) |

### 光线流转与仓库内可复现工程

|                                            晴海手绘 · 黄金黄昏                                            |                                              晴海手绘 · 星夜灯塔与萤火                                               |                                            千峰流金 · 暮色孔明灯                                            |
| :-------------------------------------------------------------------------------------------------------: | :------------------------------------------------------------------------------------------------------------------: | :---------------------------------------------------------------------------------------------------------: |
| [![晴海手绘黄金黄昏晚霞光影过渡](./docs/assets/theme-02-gouache-dusk.jpg)](https://kinelume.dev/?scene=1) | [![晴海手绘满月星夜、扫海灯塔光束与萤火虫](./docs/assets/theme-02-gouache-night.jpg)](https://kinelume.dev/?scene=1) | [![千峰流金暮色孔明灯与体积流光](./docs/assets/theme-03-peaks-twilight.jpg)](https://kinelume.dev/?scene=2) |

- **仓库内完整可复现 120 秒原生作品：** 查看 [`examples/kinelume-intro`](./examples/kinelume-intro/README.md)，包含可编辑场景源码、真实工作台三路合并编辑存证、程序化原创配乐及完整渲染流程。
- **浏览全部样片与在线体验多轨工作台：** [kinelume.dev/#engines](https://kinelume.dev/#engines) · [kinelume.dev/#workbench](https://kinelume.dev/#workbench)。

## 四核渲染架构与人机共创闭环

基本创作闭环为 **创建 → 预览 → 检查 → 调整 → 导出**。兼容的 MCP 客户端负责 AI 对话，Kinelume 提供确定性场景文档、可视化多轨工作台与本地渲染导出管线。

- **01 · 二维排版与数据图谱** — 中英混排自动收敛、弹簧节拍编舞、代码状态演进与零基线锁定图表，由 Chrome / Chromium CDP 逐帧精确渲染。
- **02 · 光学材质与实时三维** — 程序化手绘与磨砂玻璃着色器、HDR 体积辉光、镜面平面反射与 `.glb` 空间运镜。
- **03 · 物理光追（Blender 4.2）** — 物理布光、景深变焦与透明 RGBA 叠层合成，支持自有显卡本地渲染或云端算力加速。
- **04 · 字级配音与三路无损合并** — 毫秒级词时间戳驱动画面卡点并自动执行配乐闪避；在支持 MCP Apps 的客户端中打开 **Scene Studio**，支持布局拖拽、关键帧与**字段级三路合并**，AI 改词改配音时你锁定的构图坐标与配色原封保留。

## 快速开始

### Windows 桌面安装包

1. 从 [Releases](https://github.com/Beritwu/kinelume/releases/latest) 下载 Windows x64 的 `.mcpb` 安装包与 `SHA256SUMS.txt`。
2. 核对校验和后，导入支持 MCPB 的桌面客户端；支持自定义 stdio MCP 连接的客户端也可直接使用解压目录。
3. 按照 [Windows 安装指南](./docs/getting-started.zh-CN.md#1-windows-安装包) 连接工具并设置持久化工程目录。

安装包内置 Node.js、Chrome Headless、FFmpeg / FFprobe 和 Kinocut。使用 Blender 物理光追场景时需另行安装 Blender 4.2 LTS。可视化工作台需要宿主客户端支持 **MCP Apps**。

### 从源码运行

使用 **Node.js 24.x**、**pnpm 11.5.3** 与本地数据目录。工程存储要求 Node 内置 **SQLite 3.51.3 或更新版本**，安装前请先确认运行时版本：

```bash
node -p "JSON.stringify({node: process.versions.node, sqlite: process.versions.sqlite})"

git clone https://github.com/Beritwu/kinelume.git
cd kinelume
corepack enable
pnpm install --frozen-lockfile
```

根据 [源码安装指南](./docs/getting-started.zh-CN.md#2-从源码运行) 配置渲染依赖，再校验本地环境与 MCP 连通性：

```bash
pnpm run dev:doctor
pnpm run mcp:smoke
```

源码运行时请显式配置 `MOTION_MCP_DATA_DIR`，将工程数据库、预览与导出产物保存在指定的持久化目录中。

## 工具与工作台

| 任务             | MCP 工具                                   |
| ---------------- | ------------------------------------------ |
| 创建和管理镜头   | `create_shot`、`list_shots`、`update_shot` |
| 调整时序与运镜   | `set_time`、`camera_move`、`transition`    |
| 查找可复用编排   | `find_recipe`                              |
| 检查、预览与导出 | `validate`、`render`                       |

完整参数定义与示例见 [MCP 使用手册](./docs/handbook/README.md)，结合预览图与检查图迭代的流程见 [创作流程指南](./docs/handbook/workflow.md)。

MCP 工具连接与 MCP Apps 界面属于宿主客户端的两项独立能力：不支持工作台 UI 的客户端依然可以完整调用全部 9 个工具，详见 [客户端配置](./docs/getting-started.zh-CN.md#3-将源码工程接入客户端)。

## 母版、素材生态与云端服务

- **公开 V2 素材库：** 维护于 **[Beritwu/kinelume-assets](https://github.com/Beritwu/kinelume-assets)**（涵盖 `styles`、`environments`、`skills`、`recipes` 与多层矢量场景），通过 `id@version#sha256` 内容寻址，并在 [`catalog/v2-index.json`](https://github.com/Beritwu/kinelume-assets/blob/main/catalog/v2-index.json) 中明确标注许可证与渲染验证状态。
- **商业母版与云端算力：** 开源本地底座永久免费，支持自带密钥（BYOK）并坚持 **100% 零水印**商业导出；Pro 商业母版库、免配密钥多语种配音及云端 GPU 算力包详见 **[kinelume.dev/#pricing](https://kinelume.dev/#pricing)**（[母版与生态介绍](https://kinelume.dev/#packs)）。

## 从哪里读代码

| 路径                                                     | 职责                                      |
| -------------------------------------------------------- | ----------------------------------------- |
| [apps/mcp-server](./apps/mcp-server)                     | MCP 工具、工程会话与生产装配              |
| [apps/mcp-app](./apps/mcp-app)                           | Scene Studio 可视化多轨工作台（MCP Apps） |
| [apps/render-api](./apps/render-api)                     | HTTP 渲染任务与工作进程调度               |
| [packages/core](./packages/core)                         | 场景文档、三路合并、资产选型与编排        |
| [packages/project-store](./packages/project-store)       | SQLite 工程状态与内容寻址存储             |
| [packages/renderer-native](./packages/renderer-native)   | Chrome / Chromium CDP 逐帧渲染            |
| [packages/renderer-blender](./packages/renderer-blender) | Blender 4.2 物理光追场景渲染              |
| [packages/export-ffmpeg](./packages/export-ffmpeg)       | 通过 FFmpeg / Kinocut 导出音视频          |
| [examples/kinelume-intro](./examples/kinelume-intro)     | 可编辑 120 秒原生渲染宣传片工程与编辑存证 |

深入集成可从 [Motion Scene](./docs/handbook/motion-scene.md)、[内容组件](./docs/handbook/content-components.md) 或 [ShotMacro DSL 源码与测试](./packages/core/src/shorthand-dsl) 入手。

## 文档与参与贡献

- [安装与客户端配置](./docs/getting-started.zh-CN.md)
- [MCP 工具与创作流程](./docs/handbook/README.md)
- [错误码参考](./docs/handbook/errors.md)
- [贡献指南](./CONTRIBUTING.md)
- [反馈问题与建议](https://github.com/Beritwu/kinelume/issues)

欢迎贡献示例工程、文档、视觉素材、客户端集成与内核改进。提交渲染问题时，请附上工程输入、工具版本以及预期与实际画面，便于快速复现。

## 开源许可

本仓库代码采用 **[Apache License 2.0](./LICENSE)**。项目声明与外部运行时说明见 [NOTICE](./NOTICE)。

第三方运行工具、字体、媒体、素材包与模型服务保留各自的许可证和使用条款，具体以所用组件的声明与包元数据为准。
