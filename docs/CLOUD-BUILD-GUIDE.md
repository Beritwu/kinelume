# 云端构建迁移指南（Linux CPU 主力机 + Google Colab GPU 协同）

本文档记录 `svgvideo`（Video Master）搬迁至 **Ubuntu 22.04 / 24.04 云主机（日常构建与重型单测/E2E 主力机）** 并搭配 **Google Colab GPU（硬件 WebGL / Three.js / VCG 着色器校验）** 的一键初始化流程与跨平台能力边界。

---

## 1. 推荐云主机规格（Ubuntu CPU 主力机）

| 维度       | 最低可用规格            | 推荐高性价比规格            | 说明                                                                                     |
| ---------- | ----------------------- | --------------------------- | ---------------------------------------------------------------------------------------- |
| 操作系统   | Ubuntu 22.04 LTS x86_64 | **Ubuntu 24.04 LTS x86_64** | 原生兼容 Headless Chrome `154.0.8037.57`、`uv` 与 `pnpm`                                 |
| CPU / 内存 | 4 vCPU / 16 GB RAM      | **8 vCPU / 32 GB RAM**      | 并行 Vitest + Remotion Webpack + Headless Chrome + MeloTTS（峰值 ~3.1 GB）完全无交换抖动 |
| 磁盘       | 50 GB SSD               | **80–100 GB NVMe**          | `node_modules` + 双浏览器缓存 + MeloTTS 离线包（~4.5 GB）+ Worktree 施工空间             |

---

## 2. Ubuntu 云主机 3 行一键开箱

登录全新 Ubuntu 云主机后执行：

```bash
git clone https://github.com/Beritwu/video-master.git ~/svgvideo
cd ~/svgvideo

# 基础全栈环境（Node 22 + pnpm@11.5.3 + uv Python 3.12/3.11.15 + FFmpeg + Kinocut 5fd7ce5 + 锁定版 Chrome + Remotion 浏览器，约 2~4 分钟）
bash scripts/cloud/bootstrap-linux.sh

# 如需同时在云端构建并校验离线 MeloTTS 语音包（自动对齐全部 32 个 SHA-256 并执行离线合成冒烟，免本机上传 2 GB 文件）：
bash scripts/cloud/bootstrap-linux.sh --with-melotts-smoke
```

> **国内云主机镜像加速提示**：若云主机位于中国大陆且直连 Hugging Face 较慢，可直接前缀 `HF_ENDPOINT`（脚本仍强制逐字节校验原始官方 `SHA-256`，绝不降级完整性）：
>
> ```bash
> HF_ENDPOINT=https://hf-mirror.com bash scripts/cloud/bootstrap-linux.sh --with-melotts-smoke
> ```

初始化完成后加载环境变量并运行全量校验：

```bash
source ~/.svgvideo.env
pnpm run dev:doctor --strict
pnpm run verify
pnpm run test:e2e:happy && pnpm run test:e2e:security && pnpm run test:e2e:repair

# 真实 Kinocut 帧精确合成与探针门禁
KINOCUT_E2E=1 pnpm --filter @motion/export-kinocut test
KINOCUT_E2E=1 pnpm --filter @motion/assembly test

# 真实 Remotion 渲染门禁（Canvas / SVG / p5 / GSAP / 字幕烧录 / 软光栅姿态）
REMOTION_E2E=1 pnpm --filter @motion/renderer-remotion exec vitest run \
  src/remotion-engine.integration.test.ts \
  src/remotion-document.integration.test.ts \
  src/frame-component.integration.test.ts \
  src/fp10-components.integration.test.ts \
  src/fp25-caption-burnin.integration.test.ts \
  src/fp37-content-components.integration.test.ts \
  src/fp51-launched-posture.integration.test.ts
```

---

## 3. Google Colab GPU 硬件 WebGL 协同（T4 / L4 / A100）

需要从本机直接提交任务、下载结果并释放 GPU，而不是手动执行 Notebook 时，使用 [付费 Colab 自动任务接入](COLAB-BRIDGE.md)。以下步骤是交互式 Notebook 环境准备，并不构成自动任务连接。

当需要验证 **Three.js 3D 组件包（`FP11`）** 或 **主线 B / Style Pack 视觉计算着色器（`VCG-01～09`）** 的真实 NVIDIA 硬件 WebGL 确定性表现时，在 Google Colab 切换运行时为 **T4 GPU / L4 GPU**，新建 Notebook 粘贴以下两个单元格即可：

### 单元格 1：（可选推荐）挂载 Google Drive 持久化缓存

挂载后，锁定版 Chrome `154.0.8037.57` 与 Kinocut 会自动缓存在 `/content/drive/MyDrive/svgvideo-cache`，后续重连 Colab 冷启动可缩短至 **60 秒内**：

```python
from google.colab import drive
drive.mount('/content/drive')
```

### 单元格 2：拉取仓库并一键点亮 NVIDIA 硬件 WebGL

```bash
!git clone https://github.com/Beritwu/video-master.git /content/svgvideo || git -C /content/svgvideo pull --ff-only
%cd /content/svgvideo
!bash scripts/cloud/colab-gpu-verify.sh
```

`colab-gpu-verify.sh` 会自动安装 Linux `libegl1` / `libvulkan1`，启动锁定版 Headless Chrome `154.0.8037.57` 并调用 `scripts/cloud/probe-webgl-gpu.mjs --require-hardware` 读取 `WEBGL_debug_renderer_info`：

- 确认 `UNMASKED_RENDERER_WEBGL` 返回真实 **`NVIDIA Tesla T4` / `NVIDIA L4`**（`hardwareAccelerated: true`）；
- 一旦静默回退到 `SwiftShader` / `llvmpipe`，探针立即以非零退出码阻断（Fail-Closed）。

---

## 4. 跨平台能力矩阵与已知宿主机边界（施工必读）

搬迁至 **Linux CPU 云主机 + Google Colab GPU** 后，各模块的运行覆盖与两处历史 Windows 钉死常量说明如下：

| 门禁 / 工作负载                                         |    Ubuntu CPU 云主机     |     Google Colab (Linux GPU)      | 原 Windows 主机 | 备注与源码锚点                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------- | :----------------------: | :-------------------------------: | :-------------: | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lint` / `typecheck:all` / `check:boundaries` / 单测    |         ✅ 100%          |              ✅ 100%              |       ✅        | 日常主力在 Ubuntu CPU 机秒级完成                                                                                                                                                                                                                                                                                                  |
| `e2e:happy` / `security` / `repair` / `mcp:smoke`       |         ✅ 100%          |              ✅ 100%              |       ✅        | 零外部重依赖                                                                                                                                                                                                                                                                                                                      |
| **MCP App 界面 / Studio Web / Style Pack 研发**         |         ✅ 100%          |              ✅ 100%              |       ✅        | 纯 TypeScript / React / Vite / MCP App Bridge                                                                                                                                                                                                                                                                                     |
| `KINOCUT_E2E=1`（帧精确装配与 `info --exact`）          |         ✅ 100%          |              ✅ 100%              |       ✅        | 由 `bootstrap-linux.sh` 自动编译 `5fd7ce5`                                                                                                                                                                                                                                                                                        |
| `REMOTION_E2E=1`（2D / Canvas / SVG / 字幕 / 农场配额） |         ✅ 100%          |              ✅ 100%              |       ✅        | `restricted-process.ts` 已内置 `--no-sandbox` 与断网守卫                                                                                                                                                                                                                                                                          |
| **硬件 WebGL / VCG 着色器 GPU 渲染校验**                | ⚠️ 无独显（SwiftShader） | ✅ **NVIDIA EGL (`gl`/`vulkan`)** |  ✅ (`d3d11`)   | **注意边界 1**：`packages/renderer-remotion/src/components/gl-launch-config.ts` 中 `PINNED_GL_BACKEND` 常量当前写死 Windows 专属 `"d3d11"`，但 `ANGLE_BACKENDS` 已放行 `"gl"` 与 `"vulkan"`（`buildGlChromiumArgs("gl")` 可直接在 Colab NVIDIA GPU 上跑通）                                                                       |
| **MeloTTS 离线权重与合成器（`fp34_melo_launcher.py`）** |   ✅ 离线独立合成全通    |        ✅ 离线独立合成全通        |       ✅        | `setup-melotts.py --smoke` 直接在 Linux 合成 WAV 并验签 `PINS.json`                                                                                                                                                                                                                                                               |
| **`ISOLATION_E2E=1`（Windows AppContainer 沙盒）**      |     ❌ 仅限 Windows      |          ❌ 仅限 Windows          |       ✅        | **注意边界 2**：`packages/isolation/native/SandboxHelper.cs` 强依赖 Windows 内核 `Job Object` + `AppContainer` + `icacls.exe`，且 `packages/core/src/tts/runtime-config.ts` 默认常量指向 `C:/Users/admin/Tools/melotts`（Linux 上跑完整 `ISOLATION_E2E=1` 不适用；涉及沙盒本体的改动保留在 Windows 验真或后续提请跨平台沙盒 ACR） |

---

## 5. 环境配置精确参数表（手工排障 / 容器化参考）

若你使用自定义 Dockerfile、已有云主机或非默认目录，请严格对齐以下钉死版本与路径契约：

### 5.1 核心运行时与锁定版本

| 组件                          | 锁定版本 / 约束                                                                       | 用途与源码依据                                                                                                                                   |
| ----------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Node.js**                   | **`>=22.12.0 <25.0.0`**（推荐 `22.x` 最新 LTS 或 `24.x`）                             | `package.json` `engines` 约束 `<25.0.0`，且 `@motion/mcp-server` 与 `test:e2e:repair` 直接使用 `--experimental-transform-types`（需 `>=22.7.0`） |
| **pnpm**                      | **`11.5.3`**（Corepack 精确激活）                                                     | `package.json` `packageManager: "pnpm@11.5.3"` 冻结契约，严禁修改 `pnpm-lock.yaml`                                                               |
| **Python / uv**               | **Python `3.12`**（工作流门禁）+ **CPython `3.11.15`**（MeloTTS）                     | `scripts/commander.py` 与 `MeloTTS` 虚拟环境分别依赖                                                                                             |
| **FFmpeg / ffprobe**          | 系统 `PATH` 可执行（Ubuntu `apt install ffmpeg`）                                     | 仅供 Kinocut 内部调用（架构不变量 `I-13`）                                                                                                       |
| **Chrome for Testing**        | **`154.0.8037.57`**                                                                   | `@motion/renderer-canvas` 强锁版本（`LOCKED_CHROME_VERSION`，版本漂移直接启动报错）                                                              |
| **Remotion Headless Shell**   | `@remotion/renderer@4.0.533` 内置 `ensureBrowser()`                                   | `@motion/renderer-remotion` 断网受限启动器使用                                                                                                   |
| **Kinocut（定制精确帧分支）** | `https://github.com/Beritwu/kinocut.git` @ `5fd7ce56b993b3ebe1ba4e6658450f8a6a75bc97` | 提供 `kino info --exact` 与整数帧率 `create-from-images --list`                                                                                  |
| **MeloTTS（离线语音包）**     | `myshell-ai/MeloTTS` @ `209145371cff8fc3bd60d7be902ea69cbdb7965a`                     | 配合 `scripts/cloud/melotts-pins.manifest.json` 共 **32 个文件 SHA-256** 强校验                                                                  |

### 5.2 环境变量与目录约定（`~/.svgvideo.env`）

| 环境变量 / 配置项           | Linux 云主机标准值                                                                                    | 说明                                                                    |
| --------------------------- | ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `git config core.hooksPath` | `.githooks`                                                                                           | 启用提交前门禁钩子                                                      |
| `KINOCUT_BIN`               | `$HOME/Tools/kinocut-vm-exact-5fd7ce5/bin/kino`                                                       | `KINOCUT_E2E=1` 门禁读取的二进制绝对路径                                |
| `MELOTTS_ROOT`              | `$HOME/Tools/melotts`                                                                                 | 离线权重、`hf-cache`、`nltk_data` 与 `PINS.json` 根目录                 |
| `MELOTTS_PYTHON`            | `$HOME/Tools/melotts/venv/bin/python`                                                                 | MeloTTS 独立 Python 3.11.15 解释器                                      |
| `PUPPETEER_CACHE_DIR`       | 默认 `$HOME/.cache/puppeteer`（Colab 挂载网盘时为 `/content/drive/MyDrive/svgvideo-cache/puppeteer`） | 存放锁定版 `chrome@154.0.8037.57`                                       |
| `SVGVIDEO_RUN_LOG_DIR`      | `$HOME/svgvideo-work/run-logs`                                                                        | `scripts/run_quiet.py` 运行日志与 SHA-256 证据落盘目录                  |
| `NODE_OPTIONS`              | `--max-old-space-size=8192`                                                                           | 防止大型 Webpack / TypeScript / Vitest 并发任务触发 V8 默认 4 GB 堆上限 |
| `HF_ENDPOINT`（可选）       | `https://hf-mirror.com`                                                                               | 仅在大陆云主机拉取 MeloTTS 权重时临时加速使用，不影响 SHA-256 强验签    |

---

## 6. 远端仓库分支备份地图（`Beritwu/video-master.git`）

本机历史工作已 100% 同步上云，各分支职责如下：

- `main` / `construction/integration`：**当前主干与施工集成基线**（含全部 `FP01～FP51` 代码、主线 A 视觉计算与 MCP App 蓝图 `09～11`、开发工具链与本云端引导套件）
- `audit/vm-factory-001`：独立审计账本及 `docs/construction/audit/focus/FP*.md` 全部焦点笔记
- `research/player-web-s0`：Web 播放器原型分支
- `archive/local-research-and-si001`：本机 Stash 完整归档（含 `VALIDATION-SI-001` 评测全套场景/渲染产物、`notebook-v1-investigation` 6 篇调研报告及 VIL 计划稿）
- `codex/audit-ledger` / `archive/local-N04-05-FIX-01`：早期审计与验证历史归档

---

## 7. 脚本清单速查

- `scripts/cloud/bootstrap-linux.sh`：Ubuntu 22.04/24.04 云主机一键初始化脚本（幂等可重入）
- `scripts/cloud/colab-gpu-verify.sh`：Google Colab GPU 运行时一键初始化 + NVIDIA 硬件 WebGL 强校验
- `scripts/cloud/probe-webgl-gpu.mjs`：锁定版 Headless Chrome `154.0.8037.57` 的 `WEBGL_debug_renderer_info` 硬件加速探针
- `scripts/cloud/setup-melotts.py`：跨平台 MeloTTS 离线包拉取、`PINS.json` 生成、32 文件 SHA-256 强校验与离线合成冒烟工具
- `scripts/cloud/melotts-pins.manifest.json` / `scripts/cloud/melotts-requirements.lock.txt`：纳入版本控制的 MeloTTS 权威哈希清单与跨平台依赖锁
