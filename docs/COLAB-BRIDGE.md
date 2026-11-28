# Video Master → 付费 Google Colab GPU 接入

通过 Google 官方 `google-colab-cli==0.8.0` 创建独立 GPU 会话，上传本地已提交源码，执行任务，下载结果和日志，最后释放会话。完成一次 OAuth 授权后，每次任务无需打开云盘或手动点击 Notebook。

这是 `scripts/cloud/` 的显式云端任务入口，不会向现有 FP22 farm scheduler 注册远程节点，也不会改变冻结的 Windows `PINNED_GL_BACKEND = "d3d11"` 常量；Linux GPU 主机通过 `defaultHardwareGlBackend("linux") === "vulkan"`（配合 `colab-gpu-verify.sh` 自动注册 `/usr/lib64-nvidia` 的 GLVND EGL 与 Vulkan ICD）在同一套受限 Chromium（无外网 `I-7`）启动器下驱动完整硬件 WebGL 2.0、Remotion Three.js（`FP11`）与 Kinocut 端到端视频导出。

## 安装与一次性授权

```bash
uv tool install google-colab-cli==0.8.0
python3 scripts/cloud/colab-bridge.py login
python3 scripts/cloud/colab-bridge.py usage
```

登录使用浏览器 OAuth：在 Google 官方页面确认权限，把返回的授权码输入终端。终端不需要 Google 密码。浏览器登录状态不等于命令行已授权。官方 CLI 通过系统密钥环保存凭据；如密钥环锁定或写入失败，必须先解决，否则后台调用会因无法读取凭据而失败。凭据不写入仓库。

`usage` 只查询当前授权账户的算力点数，不分配 GPU。套餐价格不能代替账户余额和 GPU 可用性的实际验证。工具不自动充值或切换其他付费服务。

## 自动提交任务

从仓库根目录执行，结果目录必须尚不存在，建议放在仓库外：

```bash
# 默认：初始化完整 VM 工具链并强校验 NVIDIA 硬件 WebGL。
python3 scripts/cloud/colab-bridge.py run \
  --gpu T4 --timeout 1800 --job-dir /tmp/vm-colab-webgl-001

# 自定义任务：参数以数组传递，不进行本地 shell 展开。
python3 scripts/cloud/colab-bridge.py run \
  --gpu T4 --timeout 300 --no-bootstrap --job-dir /tmp/vm-colab-smoke-001 \
  -- python3 -c 'import os,pathlib; pathlib.Path(os.environ["SVGVIDEO_COLAB_OUTPUT_DIR"],"proof.txt").write_text("hello from Colab")'

# 使用 Colab 自带 PyTorch 执行真实 CUDA 运算，并返回 GPU 验证回执。
python3 scripts/cloud/colab-bridge.py run \
  --gpu T4 --timeout 300 --no-bootstrap --job-dir /tmp/vm-colab-cuda-001 \
  --source-path scripts/cloud \
  -- python3 scripts/cloud/colab-smoke.py

# 不连接 Google、不分配 GPU，仅准备任务规格和已提交源码快照。
python3 scripts/cloud/colab-bridge.py run \
  --dry-run --job-dir /tmp/vm-colab-plan-001
```

只上传 `git archive HEAD` 的内容：先提交需要远端执行的代码和输入，未提交修改、未跟踪素材、`.git`、本机依赖和本机环境变量不会自动同步。Git 已跟踪的文件会被发送至用户授权的 Google Colab，因此不要将密钥提交到 Git。

可重复指定 `--source-path` 仅同步所需目录；未指定时默认包含除 `docs/research` 外的已提交仓库文件（约 3.9 MiB，保留 `e2e/`、`specs/` 等严格自检所需路径）。源码快照以压缩包传输，并通过官方 CLI 的 Contents 客户端分块上传，避免将大文件整体编码到单个请求。

远端工作目录是该源码快照。命令通过 `SVGVIDEO_COLAB_OUTPUT_DIR` 获得独立产物目录；只有写入该目录的普通文件会打包回传，标准输出和错误输出保存在 `execution.log`。默认产物总量上限为 512 MiB，可用 `--max-output-bytes` 显式调整。每个任务生成唯一会话名，并使用独立 CLI 会话状态文件，不会复用或停止用户的其他 Notebook。

## 结果与失败处理

本地任务目录包含：

- `job.json`：提交版本、命令、GPU、状态、释放状态。
- `source.tar.gz`：已提交源码压缩快照。
- `result.json`：远端状态、命令退出码、GPU 信息、产物校验值。
- `execution.log`：初始化及任务执行日志。
- `artifacts.tar.gz`：经 SHA-256 校验的产物；不会自动解压覆盖本地文件。
- `sessions.json`：官方 CLI 运行时会话凭据，属于本地私密状态，禁止提交或分享。

命令非零退出、校验不匹配、网络失败、超时或正常取消均会尝试释放本任务会话。释放失败不能当作成功，需显式重试：

```bash
python3 scripts/cloud/colab-bridge.py stop --job-dir /tmp/vm-colab-webgl-001

# 仅当远端会话仍存在且已产生结果时，可以重试下载；不会重新执行任务。
python3 scripts/cloud/colab-bridge.py recover --job-dir /tmp/vm-colab-webgl-001
```

任务的 `--timeout` 限制分配和执行阶段；上传、下载和最终清理另有各调用超时，因此整个进程可能超过该数值。进程被强杀、主机断电或网络隔离时不能保证远程释放；保留任务目录以便重新调用 `stop`。Colab 本身仍有动态资源和运行时寿命限制。这里没有自动重复执行失败任务，以免重复消耗点数；也未提供精确点数扣费上限。

## 验证范围

```bash
python3 -m unittest discover -s scripts/cloud -p test_colab_bridge.py -v
```

本地测试覆盖传输失败清理、校验值篡改、后台禁止交互登录、真实子进程执行与产物打包、非零退出、超时终止和源码路径穿越。它们不消耗 Google 算力，也不能替代真实账户端到端验收。

端到端验收应记录：账户授权可用、余额查询成功、申请到 NVIDIA GPU、执行实际任务、下载并核验产物、确认运行时已释放。尚未具备这些证据时，不应声称生产 GPU 渲染已接通。

官方参考：[Colab CLI](https://github.com/googlecolab/google-colab-cli)、[Colab API](https://developers.google.com/colab/api/reference/rest)、[Colab 使用与资源限制](https://research.google.com/colaboratory/faq.html)。

## 2026-11-15 实测记录

在已授权的 Colab Pro+ 账户完成一次真实端到端任务：

- `usage` 成功，显示余额 1000.00 compute units。
- 申请 Tesla T4（15360 MiB），上传仅含 `scripts/cloud` 的已提交源码快照。
- 在 CUDA 13.0 / PyTorch 2.14.1+cu130 执行 256×256 单位矩阵乘法，并验证结果。
- 成功下载 `gpu-smoke.json`、任务日志与结果清单，产物 SHA-256 核验通过。
- 会话释放成功，随后 `usage` 显示 `Active assignments: 0`、`Usage rate: 0.00/hr`。余额显示精度为两位小数，不能据此推断测试绝对零消耗。
- 本地 11 项测试通过，格式、语法和工作流 lint 通过。

本次使用 `--no-bootstrap`，验证的是账户与 GPU 任务传输执行链路；没有验证完整 Node/WebGL 初始化或生产视频渲染。默认全工具链任务仍须单独实测。

## 2026-11-16 全工具链硬件 WebGL + Remotion Three.js + Kinocut 视频导出实测记录

在提交 `3703998fc9da462317c823dfe1da71fb9165a438`（会话 `vm-2a22e6e7f20c4433a7797b0374b82b36`，GPU `Tesla T4, driver 580.82.07, 15360 MiB`）完成默认全工具链初始化（`bootstrap-linux.sh` + NVIDIA GLVND/Vulkan ICD 注册）与生产栈端到端验真：

- **硬件 WebGL 2.0 探针（`probe-webgl-gpu.mjs --require-hardware`）**：
  - `vulkan`：`ANGLE (NVIDIA, Vulkan 1.4.312 (NVIDIA Tesla T4 (0x00001EB8)), NVIDIA)`（`WebGL 2.0`，`softwareFallback: false`，同时兼容锁定版 `Chrome/154.0.8037.57` 与 Remotion `chrome-headless-shell/149.0.7790.0`）。
  - `gl-egl`：`ANGLE (NVIDIA Corporation, Tesla T4/PCIe/SSE2, OpenGL ES 3.2)`（`WebGL 2.0`，`softwareFallback: false`）。
- **FP11 真实 Chrome + Remotion Three.js 硬件 GPU 集成测试（`REMOTION_E2E=1 vitest run src/fp11-three-components.integration.test.ts`）**：**18/18 全部通过**，硬件帧哈希 `sha256:52e223d51ded68f7d7a994cc0218d5669ea3ee0a4eb50724fa9244c125adead6` 与 SwiftShader 软件帧哈希 `sha256:f294788fca21fd2b6c9e8f3ff7da1650181fa695fc641ea60fe3f4a8f1dc72a0` 像素差异率 `diffRatio = 0.01704`（`< 0.05` 容差门限），软件回退拦截与外网阻断（`I-7`）全部通过。
- **Kinocut 真实 MP4 视频导出与 Verifier 闭环（`KINOCUT_E2E=1 REMOTION_E2E=1 pnpm run test:e2e:happy`）**：**5/5 全部通过**（`D1..D6`、`D8` 全 `pass/clean`，连续两次渲染帧与产物哈希一致）。
- **GPU 会话回收**：任务完成后自动释放，复核 `Active assignments: 0`、`Usage rate: 0.00/hr`。

## 2026-11-16 主线 B（8 项 `vcg.*` 算子 + 3 套 Style Pack）与 MCP App Alpha（`Style & Shot Director`）T4 硬件 GPU 验收记录

在提交 `0ec0cf1b069e82a8e51b59a0fb7e778ff5e24121`（会话 `vm-d82f5b78f72e41c0885193e5077d78f1`，GPU `Tesla T4, driver 580.82.07, 15360 MiB`，回传产物包 `sha256:3c53a0228b1b8f3417eb1f6f0252b14a901d7c78b4923482b0822a2519006f44`）完成主线 B 全栈与 MCP App Alpha 在真实 NVIDIA 硬件 WebGL 2.0 下的端到端验真：

- **硬件 WebGL 2.0 探针（`probe-webgl-gpu.mjs --require-hardware`）**：
  - `ANGLE (NVIDIA, Vulkan 1.4.312 (NVIDIA Tesla T4 (0x00001EB8)), NVIDIA)`（`WebGL 2.0`，`softwareFallback: false`）。
- **渲染器硬件 GPU 三大集成套件（`26/26` 全部通过）**：
  1. `fp11-three-components.integration.test.ts`：**18/18 通过**（Three.js 硬件/软件一致性门限与无外网 `I-7` / fail-closed 护栏全绿）。
  2. `sp02-data-explainer.integration.test.ts`：**4/4 通过**（`ACR-HOST-COMPOSITE-001` 多图层 `zIndex` 合成、编辑局部性、`motionCasAssets` 零外网桥接、`SP-02` 零基线图表与 fail-closed 就绪门禁）。
  3. `sp01-sp03-gpu-packs.integration.test.ts`：**4/4 通过**（4 个 GLSL ES 3.00 算子 `vcg.sdf.field2d` / `vcg.material.glass` / `vcg.material.liquid-sdf` / `vcg.post.cinematic-chain`）：
     - 跳帧顺序无关性（`[0, 15, 35]` 与 `[35, 0, 15]` 位级一致）：`sp01_f0=sha256:b78cb98b29210b247df9fd0a9837605e9995e31810acd40b7ff5ddb6adbbfa73`、`sp01_f15=sha256:5421ba2e9ad93aa794bd4e2fb87bac4b327b9c8893ba3440bc61d749bb5f4b7d`、`sp01_f35=sha256:67b32d300468e67487c4a0d8d7d3cea9c0ca69a5a607eb747c1efcde6b9e3c89`。
     - 光学敏感度与全风格包合成：`sp-01-tech-glass_f16=sha256:1909d2ca322b80645d0323e04c4cc0dd25cf51b476a4f665e2da5ed53ad23d6d`（连续帧亮度 `0.5107, 0.5127, 0.5146, 0.5160`，`M11` 帧间跳变 `< 0.002`），`sp-03-liquid-brand_f16=sha256:6c51c7b8360c69cfa8e415b4ce671abd229e3ea51272a485f54e00b17cb64208`（连续帧亮度 `0.5244, 0.5305, 0.5439, 0.5576`，`M11` 帧间跳变 `< 0.014`）。
- **MCP App Alpha 真实 Chrome + Remotion + Kinocut 验收（`director-mcp-app.real.test.ts`）**：**1/1 通过**（`Style & Shot Director` 面板 `S`-态实时预览与 `P`-态持久化提交隔离、参数修改触发真实帧哈希变化、真实 MP4 导出与 `validate` 闭环）。
- **全链路 Happy-Path E2E（`test:e2e:happy`）**：**5/5 通过**。
- **GPU 会话回收**：`released: true`，复核 `Active assignments: 0`、`Usage rate: 0.00/hr`（剩余额度 `999.75 compute units`）。

## 2026-11-16 全蓝图收官（主线 B 全部 12 项 `vcg.*` 算子 + 5 套 Style Pack + CAS 图片桥接 + `FP52` `motion.scene` + `FP53` CAS GC + 双向 `Scene Studio`）T4 硬件 GPU 终极验收记录

在提交 `a2120b66cc8ed78ba5c97e88194fdaaad50d9aa6`（会话 `vm-59d90d80826349e98b818bd66a7cdeed`，GPU `Tesla T4, driver 580.82.07, 15360 MiB`，回传产物包 `sha256:e8376c20b362f45c72b1dbfaa9d5b937ffb07dab887cbde533f9188f775ee32f`）一次性完成全栈 8 大硬件渲染/真实浏览器套件、`MAINLINE-C-3B` 证据门禁与全链路 MP4 交付验收：

- **硬件 WebGL 2.0 探针（`probe-webgl-gpu.mjs --require-hardware`）**：
  - `vulkan`：`ANGLE (NVIDIA, Vulkan 1.4.312 (NVIDIA Tesla T4 (0x00001EB8)), NVIDIA)`（`WebGL 2.0`，`softwareFallback: false`）。
  - `gl-egl`：`ANGLE (NVIDIA Corporation, Tesla T4/PCIe/SSE2, OpenGL ES 3.2)`（`WebGL 2.0`，`softwareFallback: false`）。
- **8 大硬件 GPU 与真实浏览器集成套件（`8/8 文件`、`41/41 用例`全部通过）**：
  1. `fp11-three-components.integration.test.ts`：**18/18 通过**。
  2. `sp02-data-explainer.integration.test.ts`：**4/4 通过**（`SP-02` 数据叙事包与多图层宿主合成）。
  3. `sp01-sp03-gpu-packs.integration.test.ts`：**4/4 通过**（`SP-01` 科技玻璃包与 `SP-03` 液态品牌包）。
  4. `sp04-sp05-p1-packs.integration.test.ts`：**4/4 通过**（`SP-04` 编辑叙事包、`SP-05` 3D 产品电影级包及 P1 算子 `vcg.scene3d.pbr-stage` / `vcg.fluid.water-surface` / `vcg.paper.illustrated` / `vcg.particle.gpu-field`）。
  5. `cas-image-bridge.real.test.ts`：**1/1 通过**（`FP28`/`FP29` 真实 PNG CAS 入库、`resolveCasImageAsset` 零外网 `data:` 桥接与许可证/尺寸 fail-closed 拦截）。
  6. `scene-host.real.test.ts`：**8/8 通过**（`FP52` 真实宿主合成、预览/导出像素一致性 `worstMeanAbs=0.131`、256 KiB 上限拦截、Tesla T4 硬件 Vulkan vs SwiftShader 像素比对 `differingPixels=242/614400 (0.039%)`、1080p 20 图层导出 `44.97s` 以及 L1 `vcg.paper.illustrated` + `glow` `feFlood` 着色 + `camera.move` 共存）。
  7. `director-mcp-app.real.test.ts`：**1/1 通过**（`Style & Shot Director` 真实 Chrome 工作台预览/提交/导出/验收闭环）。
  8. `scene-studio.real.test.ts`：**1/1 通过**（`ACR-SCENE-STUDIO-001` ST-15 全 9 步真实 Chrome 验收：Escape 零 RPC 中止、0.5x 缩放拖拽 +80 世界坐标 + 撤销、多图层移动单次 RPC、SQLite/CAS 增量核验、进程重启持久化、AI 陈旧场景 3 路合并 `prefer: "mine"`、选择性人类撤销与 `REVISION_CONFLICT`/`field-changed` 阻断横幅、本地与权威 `RenderTree` `EXACT` 一致、Remotion 预览/导出/`validate` `pass`、零 CSP 违规与 `AI-04` 9 工具边界）。
- **证据门禁与全链路 Happy-Path E2E**：
  - `check-required-evidence.mjs MAINLINE-C-3B`：**`MAINLINE-C-3B OK (3 required suite(s), skipped=0)`**。
  - `KINOCUT_E2E=1 REMOTION_E2E=1 pnpm run test:e2e:happy`：**5/5 通过**。
- **GPU 会话回收**：`released: true`，复核 `Active assignments: 0`、`Usage rate: 0.00/hr`（剩余额度 `999.56 compute units`）。
