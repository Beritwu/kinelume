![kinelume 映律 — Motion, by design.](./docs/assets/hero-banner.svg)

<div align="center">

### **kinelume · 映律** — _Motion, by design._

[English](./README.md) · **简体中文** · [官方网站 (`kinelume.dev`)](https://kinelume.dev) · [外置 V2 资产目录](https://github.com/Beritwu/kinelume-assets) · [下载一体桌面包 (`.mcpb`)](https://github.com/Beritwu/kinelume/releases/latest)

[![Website](https://img.shields.io/badge/官网-kinelume.dev-18181b?style=flat-square)](https://kinelume.dev)
[![License](https://img.shields.io/badge/开源协议-Apache--2.0-3f3f46?style=flat-square)](./LICENSE)
[![MCP Surface](https://img.shields.io/badge/MCP-冻结_9_工具_%2B_可视化工作台-52525b?style=flat-square)](#mcp-客户端接入)
[![Renderers](https://img.shields.io/badge/双渲染底座-自研_Chrome_CDP_%2B_Blender_4.2_LTS-71717a?style=flat-square)](#系统架构)
[![Clean Core](<https://img.shields.io/badge/商业传染依赖-零第三方抽成_(100%25_纯自研)-18181b?style=flat-square>)](#为什么选择-kinelume-映律)

- **Kine** — 源于运动：代表动画、离散帧时钟、动力与影像时间轴。
- **Lume** — 代表光：象征光学着色器、PBR 三维舞台、艺术与视觉质感。
- **映律** — **映是光影，律是秩序与节奏。** 前沿模型离线沉淀 V2 视觉积木，高性价比模型在线确定性编导。

</div>

---

## 实机直出画面（零抽卡 · 帧纯函数 `f(scene, frame, fps, seed)`）

|           语义焦点自动推镜（Code Focus）            |         LCS 行级平滑演进对比（Magic Diff）          |
| :-------------------------------------------------: | :-------------------------------------------------: |
| ![代码焦点推镜](./docs/assets/still-code-focus.png) | ![代码演进对比](./docs/assets/still-magic-diff.png) |
|          **确定性终端回放（CLI Replay）**           |        **程序化品牌片头（Brand Identity）**         |
|  ![终端回放](./docs/assets/still-terminal-cli.png)  |  ![品牌片头](./docs/assets/still-brand-intro.png)   |

---

## 为什么选择 kinelume（映律）？

当下的 AI 视频生产长期困在两个极端之间：**生成式视频大模型**（实拍感强，但抽卡不可控、汉字乱码、图表失真、改一个字整段重抽）与 **大模型裸写前端/三维代码**（顶级贵模型单次耗时数分钟且昂贵；高性价比模型算不准像素坐标、频繁爆框，且下一轮对话就会抹掉人工微调的排版）。

**kinelume（映律）** 开创了**内核与资产解耦的模块化 V2 视觉积木架构**，将程序化动效与 3D 舞台视频生产原生构建于 **MCP（Model Context Protocol）** 之上：

| 核心维度           | 生成式视频模型 (Sora / Veo / Kling) | 大模型裸写代码 (LLM → TSX / HTML)       | **kinelume · 映律 (`kinelume.dev`)**                                       |
| :----------------- | :---------------------------------- | :-------------------------------------- | :------------------------------------------------------------------------- |
| **画面确定性**     | 每次抽卡随机漂移，无法跨片复现      | 脆弱易崩，多轮对话极易破坏结构          | **位级帧纯函数 `f(scene, frame, fps, seed)`**                              |
| **单片算力成本**   | 按秒消耗昂贵视频生成算力            | 每条视频都强依赖昂贵前沿模型            | **前沿模型造一次 V2 包永久复利，日常由高性价比模型组装**                   |
| **中文排版与图表** | 汉字鬼画符、数据比例失真            | 手算坐标极易重叠、裁切、断词丑陋        | **`@motion/core/text-layout`（中文避头尾 + 自动缩字防爆框 + 零基线图表）** |
| **人机协同精修**   | 只能改提示词重抽                    | AI 下一轮重写直接抹掉人工拖拽结果       | **双向 `Scene Studio` 画布 + 字段级三方合并（3-Way Merge）**               |
| **企业商业合规**   | 闭源黑盒 API 绑定                   | 常受限于 4 人以上团队收费的商业传染协议 | **100% Apache-2.0 纯净内核 · 零第三方按次渲染抽成**                        |

---

## 五大核心能力

### 1. 100% 纯自研双渲染引擎（零商业授权传染）

- **`@motion/renderer-native`**：毫秒级 `esbuild` 宿主编译 + React `FrameClockContext` + 断网沙箱 Chrome CDP 多窗口并发截帧池，原生支持 2D / SVG / Canvas / WebGL2 着色器 / Three.js 硬件加速与三大原生程序化艺术算法（赛博赛璐珞 `cel-anime`、装饰艺术 `art-deco`、浮世绘版画 `ukiyo-e`）。
- **`@motion/renderer-blender`**：确定性 **Blender 4.2 LTS Cycles** 三维舞台桥接，内置 `CinematicCameraRig`（移轴浅景深 Rack Focus、PBR 棚拍材质、RGBA 透明通道与 2D 图层无缝叠合）。
- **`@motion/export-ffmpeg`（`Kinocut`）**：单一受控媒体编码边界，支持精确有理数帧率、`-12 dB` BGM 智能人声闪避（Auto-Ducking）、词级时间戳对齐、烧录字幕 + SRT 外挂双交付。

### 2. 模块化内容寻址 V2 视觉包生态

- **不可变包（`id@version@sha256`）**：统一 `Library V2` 信封，覆盖 `style-pack`（风格包）、`environment`（Blender 3D 舞台）、`recipe`（多图层排版配方）、`component`（经 AST 静态审查与乱序跳帧哈希验真的纯函数代码节点）、`character` + `action`（成人/儿童/动物多骨骼解耦与道具挂点）、`skill`（导演技能）与 `media`。
- **零配置 `SelectorPort` 三级选型路由**：**无需任何外部账号开箱即用**——Stage 1 硬约束过滤（画幅、帧预算、文案槽容量、开源许可证）→ Stage 2 中英多维语义与反例惩罚召回 → Stage 3 可插拔重排器（**默认内置本地确定性打分器**，支持按需挂载 **Jev** 或本地 Reranker 高阶校准插件）。未命中长尾需求时自动签发 `AssetGapTicket` 标准造包工单。
- **生产沉淀跨工程复用**：验收通过的镜头可自动提取并附带真实渲染帧哈希证明晋升至本地或团队资产库，下游工程字节级零损耗复用。

### 3. 高性价比模型放大器（`Shorthand Macro DSL` + 六大导演 Skills）

- **紧凑简写宏（`ShotMacro`）**：将深层嵌套时间轴压缩 **65%–80%**（内置 `spring.snappy` 物理曲线别名、错峰入场宏、`@word:` 语音先导触发器、`16:9` ↔ `9:16` 响应式语义区域），大幅降低高性价比模型的 Token 开销与坐标计算错误。
- **6 大全局导演 Skills**：内置前 3 秒黄金视觉钩子、单屏 22 汉字密度红线、软件界面局部证明区 `>= 55%` 构图法则、多语种语速帧预算，以及基于渲染拼板（Contact Sheet）的视觉自检闭环。

### 4. 内嵌式可视化工作台（`ui://motion/workbench`）

- **Style & Shot Director（风格与镜头导演台）**：在 Claude Desktop、Cursor、VS Code 或 Antigravity 侧栏直接浏览风格橱窗、刮擦帧时间尺、拖动类型化参数滑块（60fps 实时草稿预览 + CAS 乐观锁提交）。
- **Bidirectional Scene Studio（双向场景精修室）**：支持画布直接拖拽/缩放/旋转吸附、多轨关键帧摄影表与曲线检查器；服务端内置 **AI × 人类字段级三方合并**与守卫式撤销重做，人工调好的构图绝不被下一轮 AI 改词覆盖。

### 5. 无头批处理队列（`apps/render-api`）与企业级合规底座

- **生产级无头 HTTP 渲染队列（端口 `7331`）**：支持一次提交 `["16:9", "9:16"]` 自动裂变多画幅批处理任务，内置 `Idempotency-Key` 幂等锁、Worker 并发池、崩溃自动续跑与 HMAC 签名 Webhook。
- **全链路可审计**：内置全资产许可证与署名校验、外部算力预算硬封顶，以及帧率/时长/黑帧/响度/光敏安全自动交付质检。

---

## 系统架构

```mermaid
flowchart LR
  subgraph Clients["MCP 宿主与自动化入口"]
    Chat["AI 对话流 (冻结 9 工具)"]
    UI["MCP App 工作台 (Director & Studio)"]
    API["无头批处理网关 (:7331)"]
  end

  subgraph Core["kinelume 内核 (@motion/core · SQLite + CAS)"]
    Skills["全局导演 Skills"]
    Router["SelectorPort (内置打分 + 可选 Jev)"]
    DSL["ShotMacro 宏编译 + CJK 排版"]
    Merge["三方场景合并 & 操作日志"]
  end

  subgraph Lib["外置 V2 资产与生成生态"]
    Assets["V2 资产库 (风格 · 3D舞台 · 角色 · 代码节点)"]
    Gen["可选 AIGC 媒体桥 (Google Flow · fal.ai)"]
  end

  subgraph Plant["确定性渲染与质检工厂"]
    Chrome["@motion/renderer-native (Chrome CDP + WebGL2)"]
    Blender["@motion/renderer-blender (Cycles 4.2 LTS)"]
    Kino["Kinocut 混流 (-12dB 闪避 + 字幕)"]
    QA["自动化帧率/音频/光敏质检"]
  end

  Chat & UI & API --> Core
  Assets & Gen --> Core
  Skills & Router & DSL & Merge --> Chrome & Blender
  Chrome & Blender --> Kino --> QA
```

---

## 快速开始

### 路径一（推荐创作者）：开箱即用一体桌面包（`.mcpb`）

无需手工安装浏览器或音视频命令行依赖（已内置校验好的 Node.js、Chrome、FFmpeg 与 Kinocut）：

1. 前往 [Releases](https://github.com/Beritwu/kinelume/releases/latest) 下载最新 `kinelume-<version>-windows-x64.mcpb` 桌面包并核对 `SHA256SUMS.txt`。
2. 使用支持 `.mcpb` 的桌面宿主一键导入，或解压为 ZIP 后按包内 `INSTALL.md` 指向 `runtime\node.exe`。

### 路径二（面向开发者与 Linux 云主机）：源码构建

> [!NOTE]
> 源码运行需具备 **Node.js `>= 22.12`**、**pnpm `11.5.3`**、**Chrome / Chromium**、**FFmpeg + Kinocut**，以及 _（可选，用于 3D PBR 舞台）_ **Blender 4.2 LTS**。在 Ubuntu 22.04/24.04 上可直接执行 `bash scripts/cloud/bootstrap-linux.sh` 一键配齐全部媒体环境。

```bash
git clone https://github.com/Beritwu/kinelume.git kinelume
cd kinelume

# Ubuntu 22.04/24.04 可选：一键初始化全套渲染与音视频依赖
# bash scripts/cloud/bootstrap-linux.sh

corepack enable
pnpm install --frozen-lockfile

pnpm run dev:doctor
pnpm run mcp:smoke
```

### MCP 客户端接入

```json
{
  "mcpServers": {
    "kinelume": {
      "command": "node",
      "args": [
        "--experimental-transform-types",
        "--import",
        "/绝对路径/kinelume/e2e/repair-path/register-ts-loader.mjs",
        "/绝对路径/kinelume/apps/mcp-server/src/main.ts"
      ]
    }
  }
}
```

---

## `ShotMacro` 紧凑宏编排示例（100% 闭环校验）

模型只需输出语义区域、弹簧曲线别名与词级触发器，无需手算像素坐标：

```json
{
  "aspect": "16:9",
  "stylePack": "art-deco.emerald-metropolis",
  "narration": {
    "text": "部署耗时从三小时缩短到四十秒，全链路零人工干预。",
    "locale": "zh-CN",
    "paddingFrames": [6, 12]
  },
  "enter": { "preset": "rise-fade", "staggerFrames": 4, "durationFrames": 18 },
  "layers": [
    {
      "id": "stage-bg",
      "use": "library:blender.frosted-glass-showcase",
      "region": "full-stage",
      "slots": { "cameraPreset": "orbit", "transparentBackground": true }
    },
    {
      "id": "headline",
      "use": "library:recipe.kinetic-headline",
      "region": "left-45",
      "enter": "spring.snappy@word:部署",
      "slots": { "kicker": "KINELUME ENGINE", "title": "构建提速 270×" }
    },
    {
      "id": "metrics",
      "use": "vcg.chart.animated",
      "region": "right-55",
      "enter": "rise-fade@word:缩短",
      "slots": { "labels": ["Legacy", "kinelume"], "values": [180, 0.67], "unit": "min" }
    }
  ]
}
```

---

## 无头批量渲染 API（默认端口 `7331`）

```bash
pnpm run render-api:start

curl -X POST http://127.0.0.1:7331/v1/jobs \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: launch-promo-001" \
  -d '{
    "aspects": ["16:9", "9:16"],
    "fps": 30,
    "durationInFrames": 120,
    "backend": "blender",
    "blender": {
      "packId": "blender.frosted-glass-showcase",
      "slots": { "transparentBackground": true }
    },
    "outputMode": "mp4"
  }'
```

---

## 开源协议与品牌声明

- **核心引擎**：采用 **Apache License 2.0** 协议开源——个人、商业团队与任意规模企业均可免费使用与私有化部署，零席位费、零按次抽成。
- **品牌标识**：**kinelume** / **映律**（_Motion, by design._）· 官方网站 [https://kinelume.dev](https://kinelume.dev)
