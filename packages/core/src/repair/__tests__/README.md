# N07-05 — Repair Test Harness（覆盖摘要）

> 本目录是 `N07-repair` major 节点的端到端测试基础设施（`N07-05-repair-test-harness` §6/§7/§9/§10）。
> 它不新增任何 Repair 业务逻辑；只提供可复用的「已知 Verifier 失败案例」固定样例与端到端组合断言，覆盖 `N07-01`~`N07-04` 的接口组合视角。

## 目录内容

| 文件                         | 作用                                                                                                                                                                                               |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `known-verifier-failures.ts` | 可导入复用的固定样例（`knownDeterministicFailureFixture` / `knownMotionSuspectFixture` / `knownPerceptualSuspectFixture` / `nonConvergingVerifierSequenceFixture`），供 `N10-03` 引用（节点 §9）。 |
| `repair-harness.test.ts`     | 端到端测试套件（4 组、6 个用例）。                                                                                                                                                                 |
| `README.md`                  | 本覆盖摘要。                                                                                                                                                                                       |

## 测试运行命令（单一命令）

```
pnpm exec vitest run packages/core/src/repair/
```

等价便捷命令（节点 §6.6 追加的 `packages/core` 脚本，非替换既有 `test`）：

```
pnpm --filter @motion/core test:repair
```

## 覆盖映射：`N07 README.md` Completion Condition

| Completion Condition 语句                                            | 端到端测试          | 断言要点                                                                                                                                                                                                                                                                                                                                                                                      | 依赖节点接口                                                                                                                                       |
| -------------------------------------------------------------------- | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| 「对一个已知 Verifier 失败案例可生成符合六条不变量的 proposal」      | `§11 AC1`（2 用例） | Deterministic 失败样例 → `generateRepairProposal`：六条不变量字段全部存在、`validateRepairInvariantContract` 通过且 `violated === null`、`base_revision` 已填充、`predicted_diff` 非空、`rollback_point` 固化为 base、`bounded` 限定单 shot/单 family、`shot_scope === "single-shot"`、`eligible_for_fast_lane` 按信号层级正确标注；Motion/Perceptual suspect 为合法非快车道 default proposal | `N07-01`（六字段/校验器/层级常量）、`N07-02`（生成逻辑/分级规则/`VerifierCheckResult`）                                                            |
| 「loop bounding 有测试断言超过 `max_iterations` 时停止并不自动执行」 | `§11 AC2`（1 用例） | 非收敛复验序列（每轮失败、diff 不重叠、严重度递减）→ `runBoundedRepairLoop`：`terminated === true`、`termination_reason === "max-iterations-reached"`、`iterations_executed === 2`、publish（等价 `executeRepair` 执行）计数恰为 2（`<= max_iterations`，第 3 轮未被执行）、`reverify` 计数为 2、`last_proposal` 为被拒绝执行的 bound+1 轮 proposal                                           | `N07-04`（`runBoundedRepairLoop`/`shouldContinueLoop`/`MaxIterationsPolicy`）、`N07-03`（`executeRepair` 为唯一执行点）、`N07-02`（每轮 proposal） |
| 「rollback 可把已执行的修复还原到 base revision」                    | `§11 AC3`（2 用例） | 执行一次修复 → `rollback(rollback_point, { expectedHeadRevisionId: new_revision })`：head 回到 `base_revision`（≠ `new_revision`），被修复修订仍在 append-only 链中；head 已被并发推进时 → `stale-revision` 且不覆盖新 head                                                                                                                                                                   | `N07-03`（`executeRepair`/`rollback`）、`ACR-001`/`N02-EXT-01`（CAS `commitRevisionIfHead`/`setProjectHeadIfHead`）、`N02`（revision 查询）        |

## 覆盖映射：`N07-01`~`N07-04` 接口

| 上游节点                            | 被本套件端到端覆盖的接口/行为                                                                                                                                                                                               |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `N07-01-repair-invariant-contract`  | 六不变量字段（`base_revision` / `predicted_diff` / `rollback_point` / `bounded` / `iteration_policy` / `shot_scope`）、`validateRepairInvariantContract`、`REPAIR_INVARIANT_KEYS`；`bounded` 越界作为反例（§10 supplement） |
| `N07-02-repair-proposal-generation` | `generateRepairProposal`、`VerifierCheckResult` 样例形状、`evaluateFastLaneEligibility` 的候选层级（deterministic true；motion/perceptual false）                                                                           |
| `N07-03-repair-execution-rollback`  | `executeRepair`（成功执行 + `bounded-violation` 硬拒绝）、`rollback`（CAS 成功 + `stale-revision` 拒绝）、`isStaleRevisionError`                                                                                            |
| `N07-04-repair-loop-bounding`       | `runBoundedRepairLoop` 的 `max_iterations` 强制上限、`max-iterations-reached` 终止、bound+1 轮不执行                                                                                                                        |

## §10 补充用例

- 「bounded 白名单越界被拒绝」端到端用例（`§10 — bounded whitelist end to end`）：由 `N07-02` 生成、越界的 proposal，即使带 `acceptance: "accept"` 仍被 `N07-03` 以 `bounded-violation` 拒绝，rev 不变（综合 `N07-02` 构造 + `N07-03` 拒绝）。

## §12 偏差记录（N06-06 样例复用性）

`N06-06` 的样例集（`packages/verifier/test/n06-verifier-harness/samples.ts`）声明的是 Verifier **期望分类**（`{ checkId, gate, confidence }`），并非 N07 的 `VerifierCheckResult`；后者额外需要 `N07-02` §12 记录的定位 `repair_target`。因此本套件按 `N06-01` AI-14 字段自行构造最小样例，并在 `known-verifier-failures.ts` 头部注明该偏差，未修改 `N06` 任何文件。

## 原始测试计数

```
pnpm exec vitest run packages/core/src/repair/
  Test Files  5 passed (5)   Tests  94 passed (94)   0 failed   0 skipped
  （N07-01 23 + N07-02 24 + N07-03 25 + N07-04 16 + N07-05 6）

pnpm exec vitest run packages/core/src/repair/__tests__/repair-harness.test.ts
  Test Files  1 passed (1)   Tests  6 passed (6)    0 failed   0 skipped
```
