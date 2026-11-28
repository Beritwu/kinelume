# Repair Invariants — 类型契约说明（N07-01）

> 本文件把 `packages/core/src/repair/` 声明的六个类型字段逐条映射回
> `docs/research/motion-mcp-arch-review/14-repair-safety.md`（下称 `14`）
> §2.1~§2.7 与 §5 的冻结不变量（R1–R10），供审计可追溯（节点文档
> `docs/construction/N07-repair/N07-01-repair-invariant-contract.md` §6.4/§11-AC5）。
>
> 类型声明见 `./invariants.ts`，JSON Schema 见 `./schema.ts`，运行时校验见
> `./validation.ts`。六个无条件不变量来自 `ARCHITECTURE.md` §2.4 AI-16。
> `14` §2.8 汇总表明确 `human acceptance`（§2.6）为**条件触发**（“否”），因此
> 不属于本节点声明的六条无条件不变量；它只在 `cross-shot` 升级路径中被引用。

## 1. 六条无条件不变量 → `14` 小节映射

| # | 契约字段 | 不变量 | `14` 小节 | 冻结条目 | 强制规则（本节点声明） |
|---|---|---|---|---|---|
| 1 | `base_revision` | base revision | §2.1 | R1 | 必填；`revision_id` 为 N02-03 `RevisionRecord.revisionId` 内容寻址句柄（`sha256:<64 hex>`）；Core 以 CAS 语义校验，过期应拒绝而非静默覆盖。 |
| 2 | `predicted_diff` | predicted diff | §2.2 | R7 | 必填、非空的结构化参数级 diff 数组；每项 `shot_id` / `param_path` / `old_value` / `new_value`，可选 `predicted_verifier_delta`（引用 N06 AI-14 检查登记表 `id`/`confidence`）。 |
| 3 | `rollback_point` | rollback | §2.3 | R3 | 必填；`revision_handle` 为故障/拒绝时项目指针回退到的旧修订句柄；`created_at` 为 ISO-8601。类型注释声明「拒绝/失败时项目指针保持旧修订不变」。 |
| 4 | `bounded` | bounded | §2.4 | R4 | 必填白名单；`shot_ids` / `param_families` / `writable_files`。实际 diff 越界即拒绝或升级 proposal。 |
| 5 | `iteration_policy` | max iterations | §2.5 | R6 | 必填；`max_iterations` 为整数，下界 1、上界 `REPAIR_MAX_ITERATIONS_CEILING`（=2，固定 RULE）；`no_progress_detection` 固定为 `true`。 |
| 6 | `shot_scope` | shot-local | §2.7 | R5 | 必填枚举 `"single-shot" \| "cross-shot"`；默认 `"single-shot"`；`"cross-shot"` 必须携带升级路径 `cross_shot_upgrade`。 |

## 2. `cross_shot_upgrade`（升级路径标识）的来源

`cross_shot_upgrade` **不是第七条不变量**，而是第 6 条 `shot_scope`（shot-local /
R5）在取值为 `"cross-shot"` 时必须携带的升级路径：

- 来源一：`14` §2.7 / R5 —— 跨 shot / 全局参数 / 资产引用变更必须**显式升级**，
  不得静默落地。
- 来源二：`14` §2.6 / R9(a) —— 修复越过 bounded 白名单（跨 shot）时强制
  **human acceptance**，故升级路径携带 `human_acceptance_required: true`。

若 `shot_scope === "cross-shot"` 而缺少升级路径，运行时校验失败并携带可区分标识
`"cross-shot-without-upgrade"`（节点 §11 AC3）。本节点只声明该标识，不实现传播算法
或 human acceptance 流程（节点 §8；分别属 N07-03/N08）。

## 3. 固定 RULE 常量（AI-20）

| 常量 | 值 | 来源 | 说明 |
|---|---|---|---|
| `REPAIR_MAX_ITERATIONS_DEFAULT` | `2` | `14` §2.5 / §5-R6 | 初值标 `UNVERIFIED-ESTIMATE`，待 POC 标定；本节点不得自行上调/下调且不留注释。 |
| `REPAIR_MAX_ITERATIONS_CEILING` | `2` | AI-20 / 节点 §8 | 固定上界；`max_iterations` 不得成为模型/调用方可任意覆盖的运行时旋钮，故上界冻结为默认值，调用方只能取更小值，直到 POC 标定。 |
| `DEFAULT_SHOT_SCOPE` | `"single-shot"` | `14` §2.7 / R5 | 强制默认作用域。 |
| `DEFAULT_REPAIR_ITERATION_POLICY` | `{ max_iterations: 2, no_progress_detection: true }` | `14` §2.5 / R6 | 默认迭代策略；N07-04 必须从此类型取上界，不得硬编码数值。 |

## 4. 错误标识

`RepairInvariantViolationError.violated` 的取值域：

- 六个 `RepairInvariantKey`：`base_revision` / `predicted_diff` / `rollback_point` /
  `bounded` / `iteration_policy` / `shot_scope`（分别对应上表 #1~#6）。
- `"cross-shot-without-upgrade"`：`shot_scope = "cross-shot"` 缺升级路径（R5）。
- `"contract"`：输入本身不是契约对象（无具体不变量可归属）。

## 5. 范围声明

本节点只声明类型、JSON Schema、运行时校验与错误类型；不实现提案生成（N07-02）、
执行/回滚（N07-03）、循环控制（N07-04）。`predicted_diff` 中不含任何 `eval`/`exec`
表达式求值接口（节点 §8，I-9 相邻纪律）。
