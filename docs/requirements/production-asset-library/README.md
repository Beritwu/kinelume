# 生产沉淀与组件资产库集成需求

> **2026-11-28 后续架构需求：** [执行引擎、资产库与生产沉淀架构分离](../runtime-asset-separation/README.md) 已按主仓 `ca619be` 与现有 `Beritwu/video-master-assets` 重新核对，补充 V2 完整配方、统一原子应用、真实模型消费及自动候选回流。本页保留原登记与历史依据；当前已有实现/缺口以新目录的 [源码核对](../runtime-asset-separation/CODE-AUDIT.md) 为准，原 AC-01～16 的质量要求继续适用。

| 项目         | 内容                                                                                       |
| ------------ | ------------------------------------------------------------------------------------------ |
| 需求编号     | `VM-REQ-PRODUCTION-ASSETS-001`                                                             |
| 登记日期     | 2026-11-27（Asia/Kuala_Lumpur）                                                            |
| 状态         | **需求已登记，待施工、待产品验收**                                                         |
| 所属主仓     | `Beritwu/Beritwu-video-master-src`                                                         |
| 调查基线     | `0efbadbc7f6e412b35571b8bb74e7ede7ecc3ada`                                                 |
| 登记核对主线 | `9d99db75b12dbd7d5e40eaeb428ba56091cc6542`                                                 |
| 验收文件     | [ACCEPTANCE.md](ACCEPTANCE.md)，AC-01 至 AC-16                                             |
| 调查依据     | [RESEARCH-2026-11-27.md](RESEARCH-2026-11-27.md)，含固定源码、外部来源、局部复现和设计推导 |

本需求把三部分接成可施工的产品闭环：**吸收可用的角色、动作与场景能力；每次正式生产自动保留完整事实；将合格沉淀发布为下一次可以实际使用的版本化内容。**

本文和验收文件定义待实现行为，调查报告保存历史依据。登记核对时，主线已新增转场、跨镜头运动、相机景深、程序化音效和导演／视觉评审技能；施工须沿用这些已有入口，在现有宿主中接入角色与资产。本文中的新增模块、表、接口名是施工契约草案，登记文档不代表功能已实现或验收已通过。

> **2026-11-27 施工修订（5 项对齐）**：
>
> 1. 角色执行适配器挂在开放视觉算子命名空间 **`vcg.character.rig`**（不触碰 6 个冻结 `CONTENT_COMPONENT_IDS`）。
> 2. 候选包准入与回流验证（AC-11 / AC-15）接入主线已落地的 **`Visual QA` 探针**（空封面、单帧跳闪、死水静止段、文字裁切/遮挡）；程序化音效 `cues` 计入 `resolvedSnapshot`、合成 WAV 归类为可重建缓存；内置锁定字体随 `host-composition.ts` digest 锁定，仅额外品牌字体独立入 CAS。
> 3. `R02` 的 `requestToken` 仅在内部 `InvocationContext`（Workbench App-only / MCP `_meta`）透传，**不改动 9 个模型可见冻结工具的入参 schema**；已安装资产同步注入现有 `find_recipe` 检索。
> 4. 第一批资产仓优先落地**本地不可变目录版**（严格遵循 `id@version@digest` 封套与 lock，MCP App 新增「资源库」面板对接），远端 Git 协同同步归入 P6 扩展；R15 第一批采用**自动提取候选草案 + 用户一键确认「保存为可复用配方」**后触发验证入库。
> 5. 远端分支 `codex/openmotion-visual-library`（`13f810e`）暂保留不动，主线从 `51b64b4` 连续推进。

## 1. 目标、边界与第一批交付

### 1.1 三部分对应的产品目标

| 部分         | 用户应获得的能力                                             | 必须交付的落点                                                        |
| ------------ | ------------------------------------------------------------ | --------------------------------------------------------------------- |
| 开源组件吸收 | 选择角色、动作、静态美术或场景配方，得到可编辑、可复现的镜头 | 主仓的确定性适配器；内容包的真实源件、动作数据、来源和验证样例        |
| 每次生产沉淀 | 无需另发保存指令，成功、失败、取消与中断都有可追踪记录       | 持久 run 记录、完整回执、快照、交付物、关键证据、依赖保留根           |
| 资产仓与复用 | 找到沉淀、安装确切版本、应用到具体镜头，继续预览和导出       | 独立内容仓、持久对象、按范围过滤的目录、安装器、材料化服务和项目 lock |

“导演”负责叙事、镜头、画风、动作意图和接受标准；“编译与准备”负责将意图转为确切数据与执行计划；“拍摄”按照固定输入生成画面；“档案与复用”负责保存事实并使成果再次可用。执行结果必须能说明本次实际用了哪些输入，不能由成功后的当前编辑状态反推。

### 1.2 第一批范围

1. 单 shot 导出与整片导出统一生产生命周期，覆盖准备阶段及全部终态。
2. 一个讲解人物、一种外观、挥手／指向／讲解三个动作，使用一个明确的 rig family。
3. 一个来源明确的静态素材包，验证源件、派生图、安装、应用与恢复。
4. 第一项目接受修改并生产后，自动形成一个新候选；第二项目真正使用该候选发布的新版本。
5. 目录、应用、归档详情和恢复入口接入现有 Director／Workbench。

后续扩展多人接触、更多骨骼类型、近似口型和程序化背景时，继续使用本需求的版本、帧确定性、来源、保留与验收契约。自动新增骨骼编辑器、运行任意远端 JavaScript、为每个素材新增 MCP 工具不属于第一批交付。

## 2. 架构决定与保存位置

### 2.1 仓库、对象和运行事实的分工

| 位置                               | 保存内容                                                               | 身份与约束                                                                          |
| ---------------------------------- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| 本主仓                             | 执行适配器、编译器、业务契约、安装与应用流程、迁移和测试               | 应用构建与接口版本；执行代码随受控构建发布                                          |
| 拟建 `video-master-library` 内容仓 | 角色／动作定义、recipe／style 正文、小型源件、来源许可、样例、发布清单 | `packageId + version + digest`；主线加短贡献分支，版本不可原地改写                  |
| 应用持久数据库                     | run、attempt、事件、引用归属、安装记录、scope、提炼与发布任务          | 当前存储配置的 `dataDir/motion-mcp.sqlite`；后续迁移沿用现有管理方式                |
| 持久 CAS／对象存储                 | 快照、真实附件、生成音频、字幕、成片、关键帧、构建环境与完整回执       | 当前本地 CAS 为 `dataDir/cas`；大对象可使用配置的持久字节后端，必须可读取并校验     |
| Git 中的验收证据目录               | 测试结论、运行配置、对象 inventory、来源链接                           | `docs/evidence/production-asset-library/<implementation-commit>/AC-xx/`，施工时新增 |

内容仓是独立仓库的设计要求。本次登记将需求放入现有主仓；独立内容仓及其发布配置由 P3 施工建立。生产运行事实保存在数据库和持久对象中，内容仓保存可发布复用的定义与版本。Git 分支表示贡献工作线，`candidate / validated / published / deprecated` 由记录和目录表达。

大文件只留下 Git pointer、外部下载链接或 hash 字符串，不算实际保留。已交付视频、外部生成素材、接受过的编辑和关键证据必须保留真实 bytes；可重建缓存须同时有输入、算法版本和重建规则。

### 2.2 生产与回流

```mermaid
flowchart TD
    A["导演意图与接受条件"] --> B["创建 run 并保存请求"]
    B --> C["准备资源并锁定执行输入"]
    C --> D["确定性执行与结果记录"]
    D --> E["持久归档与保留引用"]
    E --> F["提炼候选并验证"]
    F --> G["版本化内容发布"]
    G --> H["按范围检索并安装"]
    H --> I["材料化到具体镜头"]
    I --> B
```

归档属于生产完成条件。候选提炼与远端发布在可靠归档后异步执行，允许一次生产没有新增候选。被接受的预览和修改进入正式 run 的保留清单，普通临时预览仍可按缓存策略处理。

## 3. 具体需求

以下编号与 [ACCEPTANCE.md](ACCEPTANCE.md) 中同序号用例对应。所有需求均为待施工项。

### R01｜统一入口与终态（AC-01）

生产生命周期由 Core 定义，并由应用组合根必配；单镜头与整片导出共用它。run 必须在语音合成、素材生成和渲染之前持久创建。若持久记录无法建立，应返回明确准备失败，不继续启动没有运行记录的正式生产。

每个 run 记录成功、准备失败、执行失败、用户取消或进程中断，以及已完成子任务和已产生对象。失败归档允许没有视频，必须明确没有产生的原因。不能把保留实现为调用方可遗漏的可选 `onSuccess` 回调。

### R02｜运行身份与请求幂等（AC-02）

独立生产使用独立 `runId`，一次重试执行使用独立 `attemptId`，内容 hash 只用于对象身份与去重。相同视频 bytes 可以对应多个 run。

宿主新增内部 `InvocationContext`，以显式 `requestToken` 支持调用重试；幂等键包含 `callerScope / projectId / operation / requestToken`，并保存明确请求参数的指纹。带 token 重试先查原 run，再决定返回或恢复；不得先读取新 head 重解释原请求。同 token 不同请求明确冲突；无 token 的新调用创建新 run。

### R03｜阶段快照与实际执行身份（AC-03）

依次记录 `requestedSnapshot`、准备后冻结的 `resolvedSnapshot`、renderer 实际执行身份和 `resultManifest`。新生成的音频、字幕、动作 bake 等进入 resolved 阶段。准备失败时仅记录真实存在的阶段和对象。

冻结对象不可覆写。同一原始请求的准备重试重新生成派生输入或重新编译时，需要新 attempt 和新的 resolved 引用；原始请求变更则创建新 run。实际执行记录包含文档、依赖、seed、时间配置与工具链 build，用于核对计划输入。执行期间用户的新编辑形成新 revision，不改变旧 attempt 的解释。

### R04｜同一实际依赖集贯穿生产（AC-04）

素材许可检查、渲染、证据、receipt 与归档必须消费同一份有效依赖快照。既要排除被替换的历史素材，也要包含沿用自旧修订的有效素材；不能仅按“绑定 revision 等于当前 revision”筛选。

整片保存逐 shot 实际输入及组装配置。成功回调使用本次已冻结的执行事实，不重新查询当前镜头作解释。现有 publication 的修订比较与更新保护继续生效。

### R05｜显式保留操作与一致读取（AC-05）

新增显式 `retainEvidence` 或等价契约，记录持有者、用途、对象身份和保留状态。对已过期但 bytes 尚存的证据，先验证实际可恢复内容，再升级保留；操作须幂等。

resolver 与 GC 使用一致的保留语义。正式归档持有的证据不因原预览 TTL 到期而不可读或被回收。重复 `put` 不替代保留升级；缺失内容不能靠修改 `pinned` 标记变成完整归档。

### R06｜持久提交、恢复与可靠任务（AC-06）

必要对象先写入配置的持久位置并核验实际 bytes；跨对象存储和数据库的阶段使用 prepared／journal 表达。归档 manifest 引用、完整回执引用、持有关系、状态与 outbox 在一次数据库事务内提交。

启动恢复覆盖对象写完但元数据未提交、提交完成但调用方未收到响应、worker 执行完成但 ack 未提交。恢复根据原始记录与对象校验继续；不得将未知结果直接记为成功，也不得盲目重发可能已完成的付费生成。发布与候选任务具有稳定去重身份。

### R07｜依赖闭包与回收边界（AC-07）

归档保存显式对象依赖闭包及 retention roots，覆盖角色、动作、纹理、字体、音频、渲染环境等实际必需对象。二进制包和超过 JSON 自动扫描边界的清单必须有显式引用。

新增持有 hash／对象引用的表列须登记现有 holder-classification；未知持有字段不能静默忽略。归档必要原件与可重建缓存分别分类。缺失必需依赖时不得标记完整归档；GC 后仍可读取每个保留对象。

### R08｜完整回执和单向内容引用（AC-08）

新增按 `runId` 持久读取完整回执的路径，保留输出引用、bytes、MIME、原交付位置、实际执行参数、逐 shot 依赖、工具链和接受结果。原按内容血缘查询继续保持其语义，不能作为唯一运行查询。

归档 manifest 可引用 receipt；receipt 记录 runId 和输入身份，不反向包含该 manifest 的 digest。候选正文、验证 proof 与发布封套同样采用可计算的单向引用。异步提炼追加关联记录，不改写已经冻结的归档内容。

### R09｜执行、归档、复用状态独立（AC-09）

分别保存三条状态轴：`execution` 表达 preparing／running／succeeded／failed／cancelled／interrupted；`archive` 表达 pending／prepared／durable／failed；`reuse` 表达 queued／extracting／candidate／validated／published／rejected／no-change。

只有该终态要求的对象全部可读且持有元数据已提交，才显示“已完整保留”。远端 Git 不可达只影响发布进度；已持久归档的结果仍可交付。失败运行留档，候选按实际验证状态显示；完全复用且无新增内容是合法结果。

### R10｜多版本内容与执行能力分工（AC-10）

V1 采用一个固定应用构建承载少量稳定执行适配器，多版本纯数据按 `id@version@digest` 并存。不同人物和动作不重复注册同一个 `vcg.character.rig` 执行能力（避免破坏 6 个冻结 `CONTENT_COMPONENT_IDS`）。

沿用 `CapabilityPackManifest` 的合法声明；纯数据包可使 components／producers 为空，由新增 publication 封套的 `requires` 与专用兼容校验器表达执行要求。校验 schema、接口、implementation build、rig family、channel、blend 和编译格式。历史 pin 不静默换成最新版；需要旧环境时必须有可恢复构建和依赖 bytes。

### R11｜真实内容校验与原子激活（AC-11）

发布顺序为实际对象完备 → 闭包及候选验证 → 不可变发布清单 → catalog。安装顺序为取得精确版本 → 全量检查 → 临时视图构建 → 一次激活。失败前后 registry、installed list 和 ready 目录必须一致。

检查实际附件的 read／rehash／decode、声明尺寸和类型、producer 具体版本、host binding 及依赖。格式正确的 hash、测试路径字符串的 hash 不构成测试证明。相同版本同 digest 重复安装幂等；相同版本不同 digest 拒绝。

### R12｜真实材料化与项目修订（AC-12）

新增内部 `materializeLibraryItem`，必须指定项目、目标 shot、内容 pin、参数与 expected head；返回经过校验的 patch、依赖锁、来源绑定和预览输入。该步骤生成计划，不自行提交项目修订。

应用操作 `applyLibraryItem` 复用现有 `applyStylePack → instantiate → facade.updateShot` 模式。材料化参数、精确来源 pin 和 lock 同次修订提交，返回真实新 revision；预览结果单独返回。正文必须实际存在于 CAS；当前元数据目录或描述串 hash 不视为已有可执行配方。

### R13｜来源、许可与使用范围（AC-13）

每个候选与包保留来源 URL、固定上游 commit／版本、许可与 attribution、导入／转换器 build、依赖和适用 scope。来源及共享范围检查覆盖整个依赖闭包。

检索按 session／project／workspace scope 返回可用投影，私有内容不注入全局无范围 Map。相同 hash 不授予另一个项目的访问资格。含私有 logo、声音或原片的通用配方，未满足全部依赖范围条件时保留在原范围；元数据检索结果不能绕过安装和应用准入。

### R14｜角色契约与帧确定性（AC-14）

角色、动作、多人交互、口型 cue 和镜头配方分别建模，固定 rig family、rest pose、sockets、通道 schema、mask、override／additive、优先级和混合语义。不同 rig 的动作映射有独立适配版本。

明确 global frame、shot local frame、clip local time、fps、采样率、半开区间、变速、离散状态保持和插值。准备阶段可顺序 bake；执行阶段从固定数据求任意帧，不依赖墙钟、网络或前一帧可变状态。按 actor／clip 隔离随机源；接触行为编译为共同计划。

顺序、倒序、乱序、新实例直接取帧、分段并行的同帧结果须一致。先声明可验证输入域和比较方法；同工具链严格比较，跨环境容差有依据。实际资源尚未准备好时不得产出空白成功帧。第一批单人能力通过后，多人和口型扩展重复相关用例。

### R15｜生产后的真正回流（AC-15）

可靠归档后由 outbox 驱动 extractor，识别 reused／new／variant／failure case／no-change。保留已接受修改及相关 journal 范围；撤回的编辑不能当作最终偏好。经验有适用条件、证据、假设／验证状态与 scope，单次修改不直接变成全局规则。

候选按结构与内容去重，proof 绑定确切 candidate digest。参数化、去除项目内容、改默认值或替换依赖后必须验证新候选。第一项目生成并发布的新版本，须由第二项目实际应用和生产，回执可追溯到产生它的 run；重复使用预制包不等于完成沉淀回流。

### R16｜静态素材与恢复能力（AC-16）

静态 SVG 可保留源件，并在编译阶段生成现有 image gate 支持的图像。源件、派生物、转换配置和来源分别有实际引用。要原生渲染 SVG 时另扩受限适配器与支持范围，不假定现有 content.image 已支持。

验收须从真实数据库备份和对象集合恢复到干净环境，读取 run、快照、完整回执、成片、关键证据和执行必需依赖。保存交付物原始 bytes 与未来重新渲染是两个目标；后者还需要固定字体、浏览器、renderer、encoder 及构建环境。

## 4. 最小契约和数据落点

### 4.1 核心记录

| 记录                           | 最小内容                                                                    | 保存性质                     |
| ------------------------------ | --------------------------------------------------------------------------- | ---------------------------- |
| ProductionRun                  | runId、projectId、operation、request identity、起始修订、三轴状态、归档引用 | 数据库持久身份与状态投影     |
| ProductionAttempt              | attemptId、runId、阶段、checkpoint、四阶段对象引用、真实执行 build          | 每次执行独立，旧输入不覆写   |
| ProductionEvent                | eventId、runId、attemptId、阶段变化、原因、关联子任务                       | 追加事件，用于诊断和恢复     |
| RunManifest／Receipt           | 请求、实际输入、结果、完整交付信息与必需对象清单                            | CAS 中不可变内容             |
| RetentionRef／ObjectDependency | owner、对象、依赖、保留原因、原件／缓存类别                                 | 显式闭包与 GC 持有关系       |
| OutboxTask                     | taskId、runId／candidateId、kind、dedupe key、状态、attempts、checkpoint    | 与事实同事务入队，可恢复     |
| ContentInstallation／Catalog   | id、version、digest、scope、状态、实际正文及 publication 引用               | 安装事实与可重建检索投影分开 |
| ProjectLock／SourceBinding     | 目标 shot、包 pin、能力 build、完整依赖、材料化参数                         | 跟随项目 revision 原子提交   |

表名与迁移编号在施工时按现有规范确定，使用下一可用迁移号。对象清单与保留关系应可核验，不依赖全文搜索发现必需引用。

### 4.2 材料化输入输出草案

```ts
materializeLibraryItem({
  projectId,
  target: { kind: "shot", shotId },
  itemPin: { id, version, digest },
  parameters,
  expectedHeadRevisionId,
}) => {
  validatedPatch,
  dependencyLock,
  sourceBinding,
  previewInputs,
}
```

以上为内部契约草案。宿主负责下载、校验及项目资产 admission；Core 负责业务校验和计划；应用操作负责通过 Core 提交，再请求预览。渲染器只消费准备完毕、固定身份的只读资源。

### 4.3 内容仓约定

拟建内容仓使用 `catalog/`、`packs/<pack-id>/manifest.json`、`publication.json`、`characters/`、`motions/`、`recipes/`、`styles/`、`assets/`、`examples/`、`licenses/`、`provenance/`、`schemas/` 和 `validation/`。布局及 schema 在 P3 固定。

弃用记录保留原因和替代项，新推荐避开已弃用包，历史 lock 继续可解析。内容更新生成新版本；候选正文不包含自己的最终 digest，proof 引用正文 digest，publication 再引用正文和 proof，避免循环计算。

## 5. 开源来源吸收决定

下表是首批路线选择。固定上游提交、具体源码路径和许可证据见 [调查报告第 4 节与附录 A](RESEARCH-2026-11-27.md)。导入时按实际使用文件及完整依赖重新登记来源。

| 来源                      | 吸收内容                                         | 接入决定                                                                |
| ------------------------- | ------------------------------------------------ | ----------------------------------------------------------------------- |
| character-skill-build     | 程序人物／宠物、锚点、动作排程、顺序 bake 后查询 | 先做单 rig、小角色包；可变 DOM／GSAP 输出通过适配和固定数据进入纯帧组件 |
| Humaaans／Open Peeps      | 可组合静态美术，官方 CC0 来源                    | 用作第一批静态源件和派生素材；静态姿态与骨骼动画分别建模                |
| procedural-bot-animations | 时间轨道、动作 schema、编译思路                  | 选择纯时间求值部分；有历史状态的 spring／ticker 另编译或替换            |
| OpenBone                  | 关键帧、IK、约束 bake、骨骼与近似口型            | 后续接入必要 runtime subset；口型能力按真实精度记录                     |
| Shan Shui                 | 分层程序化背景                                   | 固定随机源、种子和来源，准备阶段生成一次并缓存                          |
| animeStudio               | 新 pose 求值、混合和物理预烘焙架构               | 当前调查快照未见明确项目许可，先作架构研究依据                          |

现有 `mini-gsap` 是自有简化求值器，不能视为已兼容上游 GSAP timeline。上层项目许可与附带依赖许可分别登记。任何新来源都必须通过相同安装、确定性、保留和来源验收。

## 6. 主仓施工位置

“修改”项对应登记前主线实际文件；“新增”项是待建位置。精确源码依据见调查报告的 S 系列固定链接。

| 位置                                                                              | 类型 | 施工内容                                              |
| --------------------------------------------------------------------------------- | ---- | ----------------------------------------------------- |
| `packages/core/src/production-lifecycle/`                                         | 新增 | run／attempt 生命周期、快照、完成判定和归档契约       |
| `packages/project-store/src/production/`                                          | 新增 | 运行、事件、保留引用和 outbox 持久实现                |
| `packages/project-store/src/migrations/`                                          | 修改 | 下一可用迁移、索引和事务支持                          |
| `packages/core/src/agent-facade/facade.ts`                                        | 修改 | 准备前 begin、InvocationContext、两类生产入口         |
| `packages/core/src/export-orchestration/orchestrate.ts`                           | 修改 | 单 shot 消费冻结输入并返回实际执行事实                |
| `packages/core/src/sequence/assemble.ts`                                          | 修改 | 整片生命周期、逐 shot 依赖和组装事实                  |
| `packages/core/src/export-orchestration/receipt.ts`                               | 修改 | 完整 run receipt 保存与读取                           |
| `packages/project-store/src/evidence/store.ts`、`lifecycle.ts`                    | 修改 | 显式保留升级、读取与 GC 语义统一                      |
| `packages/project-store/src/cas/holder-classification.ts`                         | 修改 | 新引用字段及依赖闭包登记                              |
| `packages/core/src/pack-manifest/host.ts`                                         | 修改 | 全包预检、producer 版本核对、原子激活                 |
| `packages/core/src/library/`                                                      | 新增 | 内容 pin、兼容、锁定与材料化业务契约                  |
| `apps/mcp-server/src/composition/library.ts`                                      | 新增 | 字节安装、后端、范围目录和 worker 装配                |
| `packages/core/src/character/`                                                    | 新增 | 角色／动作／交互契约与编译                            |
| `packages/renderer-remotion/src/character-components/`                            | 新增 | 确定性角色 FrameComponent                             |
| `packages/renderer-remotion/resources/host-source.ts`                             | 修改 | 复用 contentLayers 时钟和合成；保留现有转场、相机能力 |
| `apps/mcp-server/src/composition/root.ts`                                         | 修改 | 必配归档、固定适配器、冻结输入及后台任务装配          |
| `apps/mcp-server/src/composition/workbench/operations.ts`                         | 修改 | 使用内容、来源 pin 和真实 revision 返回               |
| `apps/mcp-server/src/composition/workbench/projection-source.ts`、`apps/mcp-app/` | 修改 | 可用内容、生产详情、三轴状态与恢复交互                |

宿主生成文件由构建更新，修改源入口而非仅手改 `resources/generated/host-composition.ts`。Gateway 翻译调用、Core 定义业务、Project Store 持久化、renderer 绘制、组合根注入 IO 的边界继续保持。

## 7. 施工分期与退出条件

| 阶段              | 可交付改动                                                      | 必须完成的验证                                           | 依赖                             |
| ----------------- | --------------------------------------------------------------- | -------------------------------------------------------- | -------------------------------- |
| P0 基础修正       | 证据保留语义、实际依赖集、PackHost 原子安装、实际附件证明       | AC-04、05、11 的回归；包含沿用与替换两类素材             | 现有主线                         |
| P1 生产档案       | 两个入口、run／attempt、四阶段事实、完整回执                    | AC-01、02、03、08；重启可查                              | P0 的相关接口                    |
| P2 可靠保留       | prepared／journal、outbox、显式闭包、GC 与恢复                  | AC-06、07、09、16 的恢复部分                             | P1；完成后方可承诺生产完整保留   |
| P3 内容仓与消费   | 建立独立内容仓、发布封套、安装器、scoped catalog、材料化与 lock | AC-10、11、12、13；干净环境安装→应用→预览→导出→归档      | P1／P2 的归档链；契约工作可并行  |
| P4 角色和静态试点 | 一人物一外观三动作、静态素材包、参数与预览入口                  | AC-14 的单人相关项、AC-16 静态素材部分；保存实际画面证据 | P3 与固定帧组件契约              |
| P5 自动回流       | 提炼、去重、重新验证、版本发布、拒绝与 no-change 记录           | AC-15 全链路及 AC-09 离线恢复；第二项目消费新版本        | P2／P3／P4                       |
| P6 扩展来源       | 多人接触、其他 rig、骨骼 subset、口型和程序背景                 | AC-14 对新增域的相关项及来源全套验收                     | 前述链路稳定，按实际扩展逐项交付 |

P0–P5 是第一批完整闭环；AC-14 中涉及双角色和口型的场景在对应 P6 能力交付时执行，验收报告须明确区分未纳入首批的输入域。不得将未实现域写为 pass。扩展能力全部纳入后，按验收文件判定整项需求的全范围完成。

## 8. 第一条产品验收路线

1. 构建讲解角色与三动作的固定版本，校验来源、实际附件、rig 和帧随机访问。
2. 在干净环境安装，Workbench 选择配方并应用到明确 shot，得到新 revision 和 lock。
3. 第一项目接受一项可参数化修改，完成正式生产，查询完整回执、成片和保留证据；重启再次读取。
4. extractor 从这次修改与归档生成新 candidate digest，针对新候选验证；远端离线时持久排队，恢复后只发布一次。
5. 第二项目检索并使用该新版本，实际导出；沿 receipt → package／candidate → source run 追溯真实来源。
6. 再跑无修改纯复用，确认新增候选为零仍完整保留；更新或弃用目录不改变旧 pin。
7. 执行准备失败、渲染失败、取消、崩溃恢复、GC 和实际备份恢复用例，保存可读取证据。

用户界面至少提供“使用此配方”“查看本次生产”“已完整保留”“待提炼”“已加入资产库”“恢复未完成任务”。详情能回答用了什么、改了什么、输出是什么、证据在哪里、哪些内容可以再次使用。

## 9. 状态登记与完成规则

当前仅完成需求登记与调查依据归档，P0–P6 均未在本文中声明完成。施工 PR 应引用需求 ID、涉及的 R／AC 编号、实际改动、测试范围和证据位置；更新对应状态时关联真实实现提交。

验收记录分别报告单元验证、局部复现、真实渲染、故障恢复和跨项目回流。调查探针只证明当时行为，不作为缺陷已修复的证明。首批交付须满足 P0–P5 全部退出条件及其适用验收用例；后续扩展按明确输入域补齐余项。

后续变更需求或验收条件时同时更新本文和 [ACCEPTANCE.md](ACCEPTANCE.md)，写明产品行为变化与原因。调查报告继续保留原固定基线，使设计决定、实现和验收可以相互追踪。
