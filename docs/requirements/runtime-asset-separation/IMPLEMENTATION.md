# 施工清单、契约与迁移顺序

需求入口：[README.md](README.md)。验收：[ACCEPTANCE.md](ACCEPTANCE.md)。本文件中的新模块/字段/表名是实现设计，**不是当前仓库已经存在的 API**；施工时保持行为与依赖边界，名称可按现有规范细化。

## 1. 先跑通一个完整样板

首条竖切选择一个内置风格和一个外置完整配方，两者走同一协议；配方含两个相同 capability 的实例、标题/背景、真实字体/图片和音频/字幕。先完成精确 pin → 物化 → 原子应用 → 真实生产 → 完整归档，再接自动候选和第二项目真实消费。

这条样板为数据、执行和持久事实定下共同边界。其余15套内置风格属于同一适配器上的迁移回归，不能每套写一个旁路。P1/P2 上游扩容复用这条流水线。

## 2. 文件级改动地图

| 工作 | 优先复用/修改的现有位置 | 拟新增或需要补齐的职责 |
| --- | --- | --- |
| 组件共同描述 | `packages/core/src/frame-component/{contract,content-components,vcg-components,index}.ts` | 描述查询、参数/资源/兼容事实源；复用 render/readiness |
| 调用实例身份 | `packages/protocol/schema/capability-invocation.schema.json`；`packages/core/src/commands/types.ts`；`packages/capability-runtime/src/resolution/contract.ts` | 单一 instanceId 与版本化 seedPolicy，旧数据兼容 |
| effect 到 host | `packages/core/src/capability-effect/{contract,resolve}.ts`；`packages/renderer-remotion/resources/{effect-transform,host-source}.ts` | 稳定身份、资源视图、现有时间/层次合成；不重建合成器 |
| 声明与能力激活 | `packages/core/src/pack-manifest/{contract,validation,host}.ts`；`toolhost/registry.ts` | 接共同描述、保持已有原子 staging 与仅已注册代码限制 |
| V2 数据与计划 | `packages/core/src/library/{contract,store,index}.ts` | 拆出 validation、compatibility、materialize；V1 reader 与按类型 V2 decoder |
| 默认数据适配 | `packages/core/src/style-pack/{catalog,contract,template}.ts` | BundledSource/V2 adapter，保留16套及 starter/intro/outro |
| 原子应用 | `packages/core/src/commands/update-shot.ts`；`serialize-lock.ts`；`agent-facade/facade.ts` | 复用 executeUpdateShotBody 和单一事务，新增 applyLibraryPlanIfHead 服务 |
| 版本化来源绑定 | `packages/protocol/schema/shot.schema.json`；Core 读写模型；`packages/project-store/src/revisions.ts`、shot存储及迁移 | libraryBindingRef、全部group清单、锁进入 revision 身份，正常编辑继承 |
| 模型应用入口 | `apps/mcp-server/src/tools/schemas/update-shot.ts`；`gateway/translate/{contract,translators,invoke}.ts`；`packages/core/src/agent-facade/{contract,facade}.ts` | 命令级 libraryItem、applicationToken、共同 resolver；同步协议说明/测试 |
| 真实资产检索 | `packages/capability-runtime/src/recipes/{contract,registry}.ts`；`composition/root.ts` | pin/正文/参数/状态索引、scope-aware 查询，不固定r1或hash描述 |
| UI 同一服务 | `apps/mcp-server/src/composition/workbench/{contract,operations,projection-source}.ts`；`apps/mcp-app/src/workbench/asset-library.ts` | apply/save/install/sync 调共同 Core；状态/来源/锁投影 |
| 持久安装与发布 | `packages/project-store/src/migrations/`；现有 CAS/store；Core library service | 安装、发布、应用幂等结果、候选、proof、outbox 等持久记录 |
| 生产冻结计划 | `packages/core/src/production-lifecycle/index.ts`；`agent-facade/facade.ts`；`export-orchestration/`、`sequence/` | prepare 输出完整 frozen plan；execute 真正消费它 |
| 归档及恢复 | `packages/project-store/src/production/store.ts`；`cas/holder-classification.ts`；`cas/reachability-gc.ts`；`evidence/store.ts` | 全闭包、attempt fencing、prepared恢复、完整保留及独立状态 |
| 独立素材生产 | `apps/mcp-server/src/generation/jobs.ts` 及相关生产接线 | generation_job 与 run/attempt/stage 关联，恢复未知远端结果 |
| 自动候选 | Core `library/extraction/`（建议新增）；持久 outbox | 冻结事实提取、任务检查点、参数化、版本分配、验证发布 |
| 导入保真 | `packages/core/src/library/vector-importer.ts`；`vector-scene/contract.ts`；`packages/renderer-remotion/src/vector-scene/render-vector-scene.ts`；`scripts/import-vector-asset.mjs` | 特性审计、版本化编译、原件/转换报告、实例引用隔离 |
| 动作和原生算法 | `packages/core/src/character/`、`frame-component/`；`packages/renderer-remotion/src/character-components/`、`vcg-components/` | 保留pilot，新rig/action契约、按需bake和原生适配 |
| 构建和依赖边界 | `packages/renderer-remotion/scripts/build-host-document.mjs`；`.dependency-cruiser.cjs` | 生成host、锁环境、边界检查；新增包仅在有实际需要时 |
| 素材仓 | `Beritwu/video-master-assets` 的 `index.json`、`packages/`、`scripts/ingest-*.mjs` | 固定源commit、移除作者机器绝对路径、状态inventory、新版本发布；增加sources/adapters/proofs索引 |

主仓现有迁移已到 `023-generation-jobs-audio`。实际施工先刷新 main，再选下一个编号；不能覆盖旧迁移或假定本需求登记后主线没有前进。

## 3. 契约的最低字段和语义

### 3.1 组件、包和应用身份

| 身份 | 最低内容 | 规则 |
| --- | --- | --- |
| 组件描述 | capabilityId、componentVersion、参数 schema、renderer/effect、资源角色、确定性与特性 | 不携带可执行源码；与真实注册/校验对齐 |
| 资产 pin | namespace/逻辑ID、version、payload digest | 不可变；旧 ID 固定 alias；不浮到 latest |
| 依赖锁 | 包pin、对象hash/角色/字节信息、精确组件与schema、host/runtime build | 范围解析结束后锁精确身份；运行阶段不重新挑版本 |
| 调用实例 | instanceId、capabilityId/version、params、time、seed/seedPolicy | instanceId 不复用 target 的原有含义 |
| 配方应用组 | groupId、源pin、实例映射、覆盖参数和有效锁 | append保留旧组；replace-group只替换指定组 |
| 应用任务 | caller/project、applicationToken、请求指纹、结果revision/group | 独立于生产token，先查幂等再验新head |
| 生产 | runId、attemptId、请求/各阶段引用、三条状态轴 | 内容hash不代替运行身份 |
| 提取任务 | runId、attemptId、extractorBuild、policyVersion | 生成候选前就固定；候选digest只标输出 |

V2 的 payload 建议保留现有字段名而升级语义：`schemaVersion`、`kind`、`requires`、`dependencies`、`parameters`、类型化 `content`、来源与声明范围。最终 `pin.digest` 覆盖完整不可变正文；proof和可变发布/安装状态另存并引用正文。封套保留兼容展示字段时，必须验证与正文一致，不能形成两个可冲突事实源。

参数不是自由代码字符串。单组件预设可表示为一实例 recipe/effect，不为其新建执行器；场景可复用现有 MotionScene/VectorScene。角色、动作和 Skill 在对应校验/物化实现到位后才进入 ready。

### 3.2 模型工具兼容扩展示意

以下为目标形状示意，digest 字符串仅表示位置，不是可执行样本：

```json
{
  "shotId": "shot-01",
  "op": "patch",
  "patch": {
    "libraryItem": {
      "pin": { "id": "workspace.demo-explainer", "version": "1.1.0", "digest": "sha256:<actual-payload-digest>" },
      "parameters": { "headline": "本次项目标题", "accentColor": "#5566CC" },
      "mode": "append"
    }
  }
}
```

`libraryItem` 只属于 update_shot 命令边界。Core 解析完后形成受现有组件/Scene校验的真实 Shot patch；project snapshot 保存组件与 libraryBindingRef，不保存命令对象。P0 不混用 libraryItem 与其他 patch 字段。

applicationToken 在内部 InvocationContext/MCP `_meta`/Workbench 操作上下文透传，由宿主按一次逻辑操作稳定保存，网络重传复用；用户明确再应用是新的操作。不能从“参数一样”推断重复请求，也不能因新head阻止读取已成功的原应用结果。调用者身份与scope仍先验证。

find_recipe 的响应提供精确 pin、可读取的正文ref、参数schema/默认值、ready/缺口状态、所需build和正式调用方式。不要求模型抄录整个底层场景，也不在九个模型工具之外偷偷调用 ui_*。

### 3.3 原子应用顺序

1. 验证调用者范围；有 applicationToken 时先读取持久结果，核验请求指纹。
2. 精确取得包与依赖，完成解码/兼容/参数检查；必要安装走同一安装服务。
3. 产生计划和稳定组/实例ID；准备需要的 CAS 正文、来源清单与锁。
4. 进入既有 serialize lock，预检head/目标与实际依赖状态；沿用 Scene prepare/Studio合并，计算最终有效内容与绑定。
5. CAS-first：最终内容对象已写且校验后，开启一次 `BEGIN IMMEDIATE`；在任何项目写入前，事务内权威复核 expectedHead、目标状态、applicationToken/请求指纹。通过后同事务执行真实Shot更新、绑定/锁、revision/head、application结果。预检不能替代这次事务内检查。
6. 提交后返回真实revision/group；预览另行执行，不把预览失败回滚成“项目没有应用”。事务失败无部分项目修改，未引用的staging对象按明确规则恢复/回收。

不能在事务内重新进入会启动独立事务/重复加锁的公开 command API。复用已经存在的内部 body 与一次 writer lock。来源清单变化必须影响canonical snapshot及revision identity。

### 3.4 持久状态分工

沿用现有 production_runs/attempts/events/retention_refs；新增安装、应用、候选、proof、publication/outbox等记录时，不要求每项概念必建一张表，但必须有稳定主键、范围、状态、重放语义和CAS持有归属。

安装事实与不可变包文件分离，catalog 可重建为投影。状态改变不覆写资产正文；废弃/替代、最近验证和本地可用性使用独立记录。重启时按当前build/依赖确认ready，不无条件恢复历史内存状态。

正式生产、归档、候选的失败互不改写已发生事实。每个attempt有自己的阶段引用和active fencing；run可指向当前attempt，历史不能被retry清空。CAS-first不等于跨DB/文件已自动原子：prepared journal、事务引用和恢复任务必须明确。

## 4. 建议施工包与依赖

| 施工包 | 交付内容 | 前置 | 主要验收 |
| --- | --- | --- | --- |
| S0 基线与迁移设计 | 固定fixture、当前帧、源码/包inventory、现有错误回归、schema变更记录 | 无 | CODE-AUDIT 可追溯；不将旧pass迁移成真实QA |
| S1 共同描述与V2 | 组件描述、typed payload、参数/资源/兼容、V1 reader | S0 | RA-01/03 |
| S2 实例与物化 | instanceId、旧seed策略、完整多组件计划、group/lock | S1 | RA-04/05 |
| S3 持久安装及忠实同步 | 单一installer、精确索引pin、scope/require/proof保留、对象闭包、持久activation | S1；与S2可并行 | RA-09/10/11/12 |
| S4 原子应用与模型入口 | bindingRef入revision、Core事务、applicationToken、UI/MCP同路、scope-aware检索 | S2/S3 | RA-06/07/08 |
| S5 生产冻结与必保留 | 完整frozen plan、generation关联、三轴/attempt、闭包/journal/恢复 | S2；接S4验证 | RA-13～17 |
| S6 自动候选及验证发布 | 稳定outbox任务、检查点、完整提取、真实proof、版本分配、第二项目 | S3/S4/S5 | RA-18/26 |
| S7 默认包迁移与恢复交付 | 一个样板先通后覆盖16套、旧项目兼容、备份/离线、UI状态 | S4；P0退出需S5/S6 | RA-02/19/23/24/25 |
| S8 保真编译与旧库重审 | 原件固定、支持子集、三个动画fixture、130项逐包状态 | P0主路径可用 | RA-20 + 受影响回归 |
| S9 原生算法/角色扩展 | 三种美术算法、数据变体、人物/动物family、跨shot配方、Skill | S8所需转换与P0基础 | RA-21/22 + 受影响回归 |

P0=S0～S7；P1=S8；P2=S9。S3的同步完整性修复是P0必需，不能延到P1。S8只负责源动画保真与旧包重审。先证明样板，再铺开迁移；每个施工包有明确结果，不以目录移动作为验收。

## 5. 迁移与发布顺序

1. 先引入兼容 reader、schema版本和状态字段，旧应用数据仍可读；生成真实备份及回归基线。
2. 组件描述与V2验证就位，新增安装器只给真实验证过的包ready；旧布尔proof保留原声明但状态为未充分验证。
3. 迁移第一个内置style和外置recipe，完成实例/锁/原子应用；再打开模型libraryItem入口。
4. 生产输入冻结与完整保留接入两种导出及独立生成；接持久outbox和新候选验证。
5. 扩到16套并验收旧starter/intro/outro；保留旧StylePack入口作为同服务兼容层，避免双实现长期分叉。
6. 资产仓输出新版本及固定索引快照，保留旧pin。用户旧项目继续使用旧版本，升级以新revision表达。
7. P1先修编译器/质量报告，再批量重编；每条结果明确ready、candidate、blocked、deprecated及原因。
8. P2新算法先真实适配再抽通用参数；每项至少两个外置变体证明算法与内容分离。

不创建第三个长期分支仓库保存日常生产。主仓存受控代码，已有素材仓存可发布定义；贡献分支短期存在即可。个人生产事实和大对象落持久DB/CAS，素材仓只保存发布清单与必要索引，避免把所有视频直接堆进Git。

## 6. 验证命令与证据口径

基础门禁复用根package scripts：

```bash
pnpm run lint
pnpm run typecheck
pnpm run check:boundaries
node packages/renderer-remotion/scripts/build-host-document.mjs --check
```

组件源码改变时先执行相应构建，随后运行 --check 验证生成文件一致。测试按施工风险选择相关用例，再满足仓库已有合并门禁；不要为文档/简单数据移动额外写镜像实现的测试。

现有可复用测试入口：

- `packages/core/test/m2-production-lifecycle.test.ts`：存储生命周期和基础状态；补真实入口、闭包与故障窗口。
- `packages/core/test/m3-asset-library.test.ts`：不可变身份、scope、纯计划；补真实依赖、兼容和安装重启。
- `packages/core/test/m4-pilot-and-promotion.test.ts`：候选血缘/备份骨架；真实二次生产另建集成用例，不能继续用字符串视频代替。
- `apps/mcp-server/src/composition/workbench/sync-remote-library.test.ts`：补索引与包不符、scope/require/proof忠实性和失败原子性。
- `packages/renderer-remotion/src/style-library-full.integration.test.ts`：扩展到V2 roundtrip、时间域与16套迁移前后比较。

现有真实风格测试必须显式启用：

```bash
REMOTION_E2E=1 pnpm exec vitest run packages/renderer-remotion/src/style-library-full.integration.test.ts
```

其当前版本只做部分基础渲染检查，不能单靠这条命令宣称整个需求通过。新样板E2E必须记录实际tools/list/call、revision、run、candidate、proof、二次receipt和媒体对象；预先手工造候选仅允许单元测试，不允许替代产品闭环证据。

## 7. 工程量与范围控制

现有执行器、合成器、命令事务原语、CAS、生产表和素材仓都可复用，所以不需要重做视频引擎。但完整P0包含协议修订、实例迁移、持久安装、跨模块事务、故障恢复和真实二次消费，不能以“16份JSON搬迁”估算。

排期时单列最小样板、16套回归、归档恢复、导入保真、原生算法和多rig扩展；先按S0～S4做出可测样板，再根据真实构建/渲染/恢复耗时更新后续估计。本文不承诺未经实测的“一天全部完成”，也不把模式B插件宿主列为基础分离的前置工作。
