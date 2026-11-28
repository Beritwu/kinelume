# 当前源码核对：已有能力、缺口与设计依据

日期：2026-11-28（Asia/Shanghai）。主需求：[README.md](README.md)。

## 1. 基线与核对方法

| 仓库 | 固定 commit | 递归 tree |
| --- | --- | --- |
| `Beritwu/Beritwu-video-master-src` | `ca619be40e2d16c34279cdba89ffc844a09c9ea1` | `7bd1ded6fa4a1d076e0d74a040fa3eafa84de3de`，1333项，未截断 |
| `Beritwu/video-master-assets` | `2c3da8dc86c866a48e8e83eb85f8244f599fe901` | `c7f77437e2f302697e6f01cf62d73068ba0e869d`，143项，未截断 |

核读了组件/宿主、Library、StylePack、矢量导入与求值、角色pilot、Workbench和模型工具、项目命令/修订、生产生命周期/CAS/恢复、已有相关测试及证据清单。下文源码链接全部固定到这些commit。提议的新行为与当前实现分开写，不以注释、提交标题或布尔proof作为产品已完成证明。

本次实际执行了一个固定输入blob的向量求值探针，并校验原始Git blob身份；结果见第6节。该探针不是Remotion视频渲染或全系统测试。本次交付是需求与源码调查，RA产品验收待施工版本执行。

## 2. 已有基础：本轮应复用

| 事项 | 当前事实及源码 | 对本轮的影响 |
| --- | --- | --- |
| 帧执行契约 | [FrameComponent][component] 已有 id/version/render/readiness；context有time/frame/fps/seed/rng/props | 不新建平行ABI框架；扩展共同描述、资源与兼容即可 |
| 纯度约束 | [validate.ts][purity] 有源码检查与运行时readiness/purity guard | 保留并接入新增原生组件；不能把传入字符串检查等同完整构建依赖审查 |
| 图层合成 | [host-source][host] 处理time、局部帧、seed、布局、zIndex、opacity、blend，支持MotionScene层 | 完整recipe应物化到现有执行路径 |
| 生产组件族 | [content index][content-index] 6个、[VCG index][vcg-index] 14个静态条目 | 已有明确执行能力；此外还有其他底层FrameComponent，不将20当全仓总数 |
| 参数/版本校验 | [facade][facade] 的validateContentCapabilityPatch检查已安装组件、当前版本、参数、时间和大小 | 不能写成“当前无版本/参数检查”；需使所有资产入口共享它 |
| 原子能力注册 | [PackHost][pack-host] 预检并克隆registry，最后一次替换；producer版本也检查 | 旧半安装缺口已经修复，作为回归基础保留 |
| 多组件默认风格 | [StylePack契约][style-contract] 的starterCapabilities[]、palette、typography、controls | 16个默认风格是数据，V2不能降成一个组件 |
| 有效媒体绑定 | [export orchestration][orchestrate] 已解析有效绑定并有publication head保护 | 不重复把历史“只筛当前revision”问题描述为现状 |
| 保留证据 | [evidence store][evidence] 的retainEvidence读取/核hash/尺寸，pinned及TTL读取语义已对齐 | 本轮补本次run归属与完整闭包，沿用已有修复 |
| 生产事实 | [migration022][migration]、[ProductionStore][production]、[lifecycle][lifecycle] 已有run/attempt/event/retention、三轴、回执读取和中断标记 | 不是从零建设归档系统；需补实际入口、冻结输入与恢复 |
| 依赖边界 | [dependency-cruiser][boundaries] 已限制Core/renderer/apps之间方向 | 优先目录/契约分离，不因名称再拆一批包 |

## 3. 架构和复用的实际缺口

### C01｜PackHost不是外置源码编译器

[manifest契约][pack-contract] 描述的是声明。其[校验器][pack-validation]要求hostBinding已注册；[host][pack-host]只启用已有producer/组件。实际[Remotion host][host]按capabilityId查静态表，没有任意React源码加载、沙箱编译或同ID多版本实现选择。

设计推导：模式A完全符合当前源码。新算法受控适配进入构建，外置内容引用已有能力；本轮预留版本/资源/build身份即可，不需要先实现模式B。

### C02｜调用身份不能区分同类多个实例

[protocol schema][invocation-schema]及[Core类型][command-types]只有capabilityId/version/target/params/time/seed；schema拒绝未知字段。[runtime契约][resolution]的ResolutionResult.invocationId由capabilityId@version派生，不是项目实例ID；[effect形状][effect]也没有贯穿实例身份。

设计推导：新增一个统一instanceId，保留target原有文档目标语义；让group/来源/锁随revision保存，并明确旧种子兼容，不能仅在UI数组上加临时索引。

### C03｜内置数据表达力高于外置V1

[StylePack][style-contract]可以存多项starterCapabilities；[Library契约][library-contract]五种kind标签却共用单个capabilityId/defaultParams。MaterializedLibraryPlan也是单组件patch，依赖角色与兼容字段较少。

[StylePack模板][style-template]的普通应用与intro/outro不同：bookend是共用的path-morph/kinetic title逻辑，不能把16个风格称作16套独立片头算法。统一格式要保留两条已有行为。

### C04｜安装与可用事实没有完整持久化

[Library store][library-store]持久写包文件与catalog，但installed是内存Map；构造器没有恢复安装事实。包文件和catalog分别rename，不是跨文件原子提交；materialize只浅合并参数。requires.minAdapterBuild已声明但安装逻辑只检查adapter/rig集合，没有执行build比较。

同id/version同digest幂等、不同digest拒绝，以及scope检查是已有基础。scope现按种类比较，未表达“项目属于某workspace”的关系；新方案需要从宿主取得该关系，不能直接扩大为无范围全局检索。

### C05｜应用丢掉锁、按能力覆盖，且分成两个事务

[Workbench operations][operations]的applyLibraryItem先调用物化，随后只使用validatedPatch；按capabilityId过滤所有旧调用并追加一个，dependencyLock/sourceBinding未在此路径持久化。

同一方法先updateShot，再commitRevisionIfHead。后者的CAS失败不能撤销先前live tables写入。[update-shot内部body][update-shot]已有manageTransaction:false与expectedHead能力，[facade][facade]的Scene写入也已有单锁/事务做法，可复用构建统一原子应用，而非另造数据库写框架。

### C06｜保存按钮不是完整的自动生产沉淀

[saveLibraryRecipe][operations]只取shot.capability[0]，dependencies为空，版本固定1.0.0；读取当前shot，sourceRunId可选；直接构造passed:true。它没有自动提取worker，也未用新候选真实渲染验证。

设计推导：保存与自动提取共用完整候选服务；从本次冻结归档取事实，自动任务、版本分配和proof均有持久身份。

### C07｜模型能搜到，但还没有精确pin的应用入口

[root注册][root]将包名转成recipeId、revision固定r1，遇到已注册就返回，contentRef是`hash("library:" + pin)`；不是实际包正文的CAS对象。[findRecipe][facade]查询全局metadata index，没有按session范围过滤，也没有注入Library resolver。

[update_shot schema][tool-schema]没有libraryItem字段；[九个translator][translators]只转发已有操作。当前AssetGapTicket指向vcg.vector.scene，并提示ui_sync_remote_library/ui_install_library_item，但这些在root中是app-only，未成为模型可调用工具。

设计推导：保留工具名，正式版本化扩展update_shot；在Core完成pin→物化→原子应用；find_recipe返回真实、可读取、按范围过滤的内容身份。不能由模型从summary猜参数来代替资产复用。

### C08｜远端同步覆盖了关键声明

[syncRemoteLibrary][operations]约996行起：索引pin用于跳过已安装项，下载后仅比较包内payload与包内pin.digest，没有核对索引期待的完整身份。它重新构造envelope，scope变成global、requires变成remotion/固定rig、来源proof丢弃后新建passed:true。

设计推导：P0同步器必须忠实保留封套和兼容/范围声明，校验固定索引快照与真实对象，独立记录本地验证状态。下载、schema有效与视觉可生产不能合为一个结论。

## 4. 生产归档的实际缺口

### C09｜正常配置会建run，但归档仍可被配置旁路

[facade][facade]在约2558及2841行通过motionScene或narration的casRoot决定是否启用managed production；缺失时走未纳入统一生命周期的导出路径。[root][root]默认dataDir是tmpdir下motion-mcp-server。正式“必保留”因此需要生产专用的必需存储注入及持久目录。

独立媒体生成已有[generation_jobs][generation]，并记录remote_id等恢复信息，但没有完整生产run/attempt关联；素材可能在export之前产生，不能只在export入口补run就宣称已覆盖所有正式生成。

### C10｜已存快照，但执行输入与依赖仍未完整冻结

[facade][facade]的实际resolvedSnapshot主要是shotId/fps/duration/hasAudio/audioDocumentRef等摘要，多shot也是shotCount等摘要；execute没有使用传入的resolvedSnapshot作为完整执行计划。关键组件、参数、字体、媒体、动作、build锁等没有在该快照完整表达。

依赖采集主要检查音频，并使用statObject存在才加入；成片路径不存在时也可能不加入retention。[completeRun][production]检查本次extraRetention，不代表校验整个应有闭包。代码虽真实读CAS，不能据此证明所有必要对象都已包含。

### C11｜归档失败会落入执行失败处理

[runManagedProduction][lifecycle]把execute与completeRun放同一个try/catch。completeRun归档异常会进入execute-failed分支。若不拆分已执行事实和归档恢复，可能失去正确的交付/恢复状态。

设计推导：三轴要由真实控制流驱动；预先定义应有闭包，缺对象不能从清单删除；归档失败保留已渲染成功事实并重试归档，而不是伪造空durable记录。

### C12｜attempt及恢复基础不等于可靠worker体系

[ProductionStore][production]有startRetryAttempt，但正式facade尚未完整透传token/retry，stage/complete缺active attempt fencing。recoverInterruptedRuns主要改run状态并加事件，未完成prepared恢复、attempt归档和候选outbox重放。

root导出后附review images时重新读取当前shot，retain错误被捕获；这些证据尚未作为本次冻结依赖与归档原子关联。[已有证据保留函数][evidence]本身已修复，不应再归因于旧TTL实现。

设计推导：贯穿请求幂等、attempt所有权和终态幂等；归档与候选任务同事务提交；使用冻结计划产生/关联证据。

## 5. 外置包数量、矢量导入和美术算法

### C13｜本次固定快照为130个包

[index.json][asset-index]的totalCount=130、items.length=130，Git tree实际packages JSON也是130。目录统计如下，目录名仅为仓库标签，不独立证明生成模型归属。

| 目录 | 数量 |
| --- | ---: |
| ai-animated-scenes | 71 |
| style-packs | 39 |
| opus-5-5 | 18 |
| astra-6 | 1 |
| fable-5-2 | 1 |
| 合计 | 130 |

索引kind统计为79 recipe、39 style-pack、12 character。不能从kind标签推断存在对应通用执行器，更不能用数量证明画面质量。

### C14｜vector不是仅支持sin，但导入器没有保存全部动画语义

[VectorScene契约][vector]已有number/keyframes/sin-cos轨道、若干easing，以及animate下的位移/缩放/旋转/透明度；当前上限包括256节点、8层深度和32关键帧。它不表达任意SVG/CSS；通用静态矩阵、defs/use、继承、滤镜遮罩等存在缺口。

[vector-importer][importer]删除style/use/image，regex只提取部分图形，动画来自显式animationsById，并非自动转换原CSS。不能把删除视觉特性当作保真转换。需要先检测语义、支持则转换、不支持则转正确适配路线。

### C15｜旧脚本写waves，运行时读animate

[ingest-vibe-scenes][ingest-vibe]和[ingest-animation-styles][ingest-styles]写入waves；[evaluateNodeTransform][vector]只读取animate，而节点验证未拒绝未知waves。[renderer][vector-render]调用该求值器，没有另一个waves播放分支。第6节探针确认了一个真实包的影响。

[最新frontier脚本][ingest-frontier]已经写正确的animate，因此不能把这个问题扩大成“所有130包都完全不动”。它仍然是给解析后的层生成通用波动，没有证明保存原版CSS时序；需分别审核。

### C16｜39个style条目未移植39个原生算法

[ingest-animation-styles][ingest-styles]提取上游hex配色，并生成统一几何展示布局，不编译/执行对应TSX绘制算法。现有脚本还含作者机器绝对路径、从main取源和自行生成proof，不构成固定来源的可复现保真编译。

设计推导：保留源件和固定commit；先逐个还原代表算法，再参数化与抽共性。不能把原生美术算法统一降格成色板后，用标题与数量宣称完成。

### C17｜角色是固定pilot

[character/rig.ts][rig]固定vm-humanoid-v1、presenter-slate和wave/point/explain，按纯时间求值，未知rig/action拒绝。这是已有确定性基础；多RigFamily、自由动作轨道、IK/retarget、宠物或音素口型需要分别实现和验收。

## 6. 本次实际执行的窄探针

样本：[scene.claude-code-breakdance-windmill@1.0.0][windmill]。脚本：[vector-waves-probe.mjs](evidence/vector-waves-probe.mjs)；完整结果：[vector-waves-probe-result.json](evidence/vector-waves-probe-result.json)。

| 项目 | 实测结果 |
| --- | --- |
| Runtime | Node v24.22.3 |
| vector contract Git blob | `e36d89a4dd8ee16912a50ce07721173875c1e0e1`，校验一致 |
| 样本 Git blob | `fc416087be6887cdda22c34fc6906373472e4cea`，校验一致 |
| scene节点 | 9 |
| 带waves节点 | 4 |
| 带animate节点 | 0 |
| validateVectorSceneData | valid=true，issues=[] |
| 取帧 | 0、18、36、72、144 |
| 所有节点求值变换 | 五次完全一致 |
| 进程退出码 | 0，确认历史问题可复现 |

脚本直接导入上述blob的真实求值器，不用模拟求值函数；对两份输入做Git blob SHA-1身份校验。包内已有SHA-256内容身份仍按包协议处理，Git blob校验仅用于锁定此历史实验的源码。

复现时使用两个固定commit的工作区，执行：

```bash
node docs/requirements/runtime-asset-separation/evidence/vector-waves-probe.mjs /path/to/main-repo /path/to/assets-repo
```

结论限定为：**该包的waves没有被当前节点变换求值路径执行，尽管场景校验通过。** 没有运行renderer/视频导出/视觉QA，不能把此结果当作全部资产画面质量的验证，也不能作为未来修复版本的通过门禁。

## 7. 现有测试能说明什么

| 已有测试/证据 | 有效证明范围 | 仍需补的范围 |
| --- | --- | --- |
| [M2 lifecycle单测][m2] | 存储身份、token、基础失败/GC/重启状态 | 测试视频是字符串，不是正式入口的全媒体闭包 |
| [M3 library单测][m3] | pin不变性、scope基础、计划结构 | proof由测试构造；无真实视觉/安装恢复证明 |
| [M4 promotion单测][m4] | 两项目血缘和DB/CAS恢复骨架 | 候选手工造，MP4为字符串；无自动提取→正常模型应用→真实第二视频 |
| [16 style渲染测试][style-test] | 显式REMOTION_E2E=1时做实际基础图像检查；品牌字体/logo有用例 | 每套主要检查f16的320×180非空与hash不同，不证明完整动画保真与V2回流 |
| [20秒代码片证据清单][film-proof] | 仓库记录了真实视频生产及部分run/promotion/search结果 | 本次未重跑该视频；清单没有新候选由第二项目真实消费的完整链 |

因此主需求保留这些基础，并以RA-01～26细化缺口。不能把“当前全没实现”或“现有commit都已验收完成”作为施工起点。

## 8. 由证据得出的施工优先级

1. A01～A07：先统一表达和真实调用路径，否则更丰富的数据仍然存不完整、应用不完整。
2. A12～A15：补生产冻结、原子保留和自动回流；这决定用户每次生产是否真正留下可用成果。
3. A08/A09：同步与导入分开；下载完整性在P0修正，原版动画保真与旧库重审在P1推进。
4. A10/A11：在已有闭环上接入原生美术和多rig动作，不把大规模算法泛化当作分离第一步。

这些是设计推导。具体实现仍须在施工commit上执行[验收](ACCEPTANCE.md)，并按[施工清单](IMPLEMENTATION.md)保存新证据。

[component]: https://github.com/Beritwu/Beritwu-video-master-src/blob/ca619be40e2d16c34279cdba89ffc844a09c9ea1/packages/core/src/frame-component/contract.ts
[purity]: https://github.com/Beritwu/Beritwu-video-master-src/blob/ca619be40e2d16c34279cdba89ffc844a09c9ea1/packages/core/src/frame-component/validate.ts
[host]: https://github.com/Beritwu/Beritwu-video-master-src/blob/ca619be40e2d16c34279cdba89ffc844a09c9ea1/packages/renderer-remotion/resources/host-source.ts
[content-index]: https://github.com/Beritwu/Beritwu-video-master-src/blob/ca619be40e2d16c34279cdba89ffc844a09c9ea1/packages/renderer-remotion/src/content-components/index.ts
[vcg-index]: https://github.com/Beritwu/Beritwu-video-master-src/blob/ca619be40e2d16c34279cdba89ffc844a09c9ea1/packages/renderer-remotion/src/vcg-components/index.ts
[facade]: https://github.com/Beritwu/Beritwu-video-master-src/blob/ca619be40e2d16c34279cdba89ffc844a09c9ea1/packages/core/src/agent-facade/facade.ts
[pack-host]: https://github.com/Beritwu/Beritwu-video-master-src/blob/ca619be40e2d16c34279cdba89ffc844a09c9ea1/packages/core/src/pack-manifest/host.ts
[style-contract]: https://github.com/Beritwu/Beritwu-video-master-src/blob/ca619be40e2d16c34279cdba89ffc844a09c9ea1/packages/core/src/style-pack/contract.ts
[orchestrate]: https://github.com/Beritwu/Beritwu-video-master-src/blob/ca619be40e2d16c34279cdba89ffc844a09c9ea1/packages/core/src/export-orchestration/orchestrate.ts
[evidence]: https://github.com/Beritwu/Beritwu-video-master-src/blob/ca619be40e2d16c34279cdba89ffc844a09c9ea1/packages/project-store/src/evidence/store.ts
[migration]: https://github.com/Beritwu/Beritwu-video-master-src/blob/ca619be40e2d16c34279cdba89ffc844a09c9ea1/packages/project-store/src/migrations/022-production-runs.ts
[production]: https://github.com/Beritwu/Beritwu-video-master-src/blob/ca619be40e2d16c34279cdba89ffc844a09c9ea1/packages/project-store/src/production/store.ts
[lifecycle]: https://github.com/Beritwu/Beritwu-video-master-src/blob/ca619be40e2d16c34279cdba89ffc844a09c9ea1/packages/core/src/production-lifecycle/index.ts
[boundaries]: https://github.com/Beritwu/Beritwu-video-master-src/blob/ca619be40e2d16c34279cdba89ffc844a09c9ea1/.dependency-cruiser.cjs
[pack-contract]: https://github.com/Beritwu/Beritwu-video-master-src/blob/ca619be40e2d16c34279cdba89ffc844a09c9ea1/packages/core/src/pack-manifest/contract.ts
[pack-validation]: https://github.com/Beritwu/Beritwu-video-master-src/blob/ca619be40e2d16c34279cdba89ffc844a09c9ea1/packages/core/src/pack-manifest/validation.ts
[invocation-schema]: https://github.com/Beritwu/Beritwu-video-master-src/blob/ca619be40e2d16c34279cdba89ffc844a09c9ea1/packages/protocol/schema/capability-invocation.schema.json
[command-types]: https://github.com/Beritwu/Beritwu-video-master-src/blob/ca619be40e2d16c34279cdba89ffc844a09c9ea1/packages/core/src/commands/types.ts
[resolution]: https://github.com/Beritwu/Beritwu-video-master-src/blob/ca619be40e2d16c34279cdba89ffc844a09c9ea1/packages/capability-runtime/src/resolution/contract.ts
[effect]: https://github.com/Beritwu/Beritwu-video-master-src/blob/ca619be40e2d16c34279cdba89ffc844a09c9ea1/packages/core/src/capability-effect/contract.ts
[library-contract]: https://github.com/Beritwu/Beritwu-video-master-src/blob/ca619be40e2d16c34279cdba89ffc844a09c9ea1/packages/core/src/library/contract.ts
[style-template]: https://github.com/Beritwu/Beritwu-video-master-src/blob/ca619be40e2d16c34279cdba89ffc844a09c9ea1/packages/core/src/style-pack/template.ts
[library-store]: https://github.com/Beritwu/Beritwu-video-master-src/blob/ca619be40e2d16c34279cdba89ffc844a09c9ea1/packages/core/src/library/store.ts
[operations]: https://github.com/Beritwu/Beritwu-video-master-src/blob/ca619be40e2d16c34279cdba89ffc844a09c9ea1/apps/mcp-server/src/composition/workbench/operations.ts
[update-shot]: https://github.com/Beritwu/Beritwu-video-master-src/blob/ca619be40e2d16c34279cdba89ffc844a09c9ea1/packages/core/src/commands/update-shot.ts
[root]: https://github.com/Beritwu/Beritwu-video-master-src/blob/ca619be40e2d16c34279cdba89ffc844a09c9ea1/apps/mcp-server/src/composition/root.ts
[tool-schema]: https://github.com/Beritwu/Beritwu-video-master-src/blob/ca619be40e2d16c34279cdba89ffc844a09c9ea1/apps/mcp-server/src/tools/schemas/update-shot.ts
[translators]: https://github.com/Beritwu/Beritwu-video-master-src/blob/ca619be40e2d16c34279cdba89ffc844a09c9ea1/apps/mcp-server/src/gateway/translate/translators.ts
[generation]: https://github.com/Beritwu/Beritwu-video-master-src/blob/ca619be40e2d16c34279cdba89ffc844a09c9ea1/apps/mcp-server/src/generation/jobs.ts
[asset-index]: https://github.com/Beritwu/video-master-assets/blob/2c3da8dc86c866a48e8e83eb85f8244f599fe901/index.json
[vector]: https://github.com/Beritwu/Beritwu-video-master-src/blob/ca619be40e2d16c34279cdba89ffc844a09c9ea1/packages/core/src/vector-scene/contract.ts
[importer]: https://github.com/Beritwu/Beritwu-video-master-src/blob/ca619be40e2d16c34279cdba89ffc844a09c9ea1/packages/core/src/library/vector-importer.ts
[vector-render]: https://github.com/Beritwu/Beritwu-video-master-src/blob/ca619be40e2d16c34279cdba89ffc844a09c9ea1/packages/renderer-remotion/src/vector-scene/render-vector-scene.ts
[ingest-vibe]: https://github.com/Beritwu/video-master-assets/blob/2c3da8dc86c866a48e8e83eb85f8244f599fe901/scripts/ingest-vibe-scenes.mjs
[ingest-styles]: https://github.com/Beritwu/video-master-assets/blob/2c3da8dc86c866a48e8e83eb85f8244f599fe901/scripts/ingest-animation-styles.mjs
[ingest-frontier]: https://github.com/Beritwu/video-master-assets/blob/2c3da8dc86c866a48e8e83eb85f8244f599fe901/scripts/ingest-frontier-showcases.mjs
[windmill]: https://github.com/Beritwu/video-master-assets/blob/2c3da8dc86c866a48e8e83eb85f8244f599fe901/packages/ai-animated-scenes/scene.claude-code-breakdance-windmill@1.0.0.json
[rig]: https://github.com/Beritwu/Beritwu-video-master-src/blob/ca619be40e2d16c34279cdba89ffc844a09c9ea1/packages/core/src/character/rig.ts
[m2]: https://github.com/Beritwu/Beritwu-video-master-src/blob/ca619be40e2d16c34279cdba89ffc844a09c9ea1/packages/core/test/m2-production-lifecycle.test.ts
[m3]: https://github.com/Beritwu/Beritwu-video-master-src/blob/ca619be40e2d16c34279cdba89ffc844a09c9ea1/packages/core/test/m3-asset-library.test.ts
[m4]: https://github.com/Beritwu/Beritwu-video-master-src/blob/ca619be40e2d16c34279cdba89ffc844a09c9ea1/packages/core/test/m4-pilot-and-promotion.test.ts
[style-test]: https://github.com/Beritwu/Beritwu-video-master-src/blob/ca619be40e2d16c34279cdba89ffc844a09c9ea1/packages/renderer-remotion/src/style-library-full.integration.test.ts
[film-proof]: https://github.com/Beritwu/Beritwu-video-master-src/blob/ca619be40e2d16c34279cdba89ffc844a09c9ea1/docs/evidence/e2e-20s-code-film/proof.json
