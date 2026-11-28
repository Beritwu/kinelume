# N08-06 — Test Coverage / Assertion Map (internal)

> Internal test-infrastructure document (not a `docs/construction/` node doc).
> It maps every clause of `docs/construction/N08-mcp-app-gateway/README.md`
> "Completion Condition" to the automated test case that evidences it, so the
> N08-06 proof can cite it directly (`PROOF_PROTOCOL.md` §3/§4; node §6.3/AC5).

## Completion Condition → test mapping

| # | README Completion Condition clause | Evidence test | File |
|---|---|---|---|
| 1 | 全部 6 个详细节点 `DONE` | Manual/doc check — node status table in `docs/construction/INDEX.md`/`STATUS.md` + `N08-mcp-app-gateway/README.md`. Not automatable (depends on the two-commit proof protocol being complete for N08-01..05). | `docs/construction/proof/N08-01..05.md` |
| 2 | `tools/list` 返回 ≤16 个工具且无一含 Renderer 名 | `N08 Completion Condition — tools/list freeze (AC1)` (3 cases: count ≤16 & exactly 9 & no Renderer name; clean freeze report; enforced model-visible surface) | `test/integration/n08-gateway.integration.test.ts` |
| 3 | 一次真实工具调用可转译为 Core Command 并返回结果 | `N08 Completion Condition — real tool invocation end-to-end (AC2)` (2 cases: `create_shot` → real revision; `render` → real export receipt) | `test/integration/n08-gateway.integration.test.ts` |
| 4 | UI 状态变更（如 zoom/选中）有测试断言不产生 Project revision | `N08 Completion Condition — UI state zero-revision (AC3)` (all 14 U-layer kinds + S/H/M, with a P positive control) | `test/integration/n08-gateway.integration.test.ts` |
| 5 | escape hatch（若存在）有测试断言不在模型主表中可见 | `N08 Completion Condition — escape hatch invisible to the model (AC4)` | `test/integration/n08-gateway.integration.test.ts` |
| — | Repair path deferred (N07 not DONE) | `it.skip("undo/redo gateway translation — awaiting N07-repair implementation")` | `test/integration/n08-gateway.integration.test.ts` |

## Shared "know-good" fixture self-check (node §10.5)

| Fixture fact | Evidence test | File |
|---|---|---|
| Frozen 9 tool names | `fixture tool-name list equals the live frozen registry` | `test/fixtures/n08-shared/n08-shared.test.ts` |
| U-layer action set classifies U | `every fixture U-layer kind is classified U` | `test/fixtures/n08-shared/n08-shared.test.ts` |
| R1–R7 representative cases | `every fixture R1–R7 representative case matches the live classifier` | `test/fixtures/n08-shared/n08-shared.test.ts` |
| Fixture anti-drift guard | `assertN08FixtureInSync() passes … / detects a drifted fixture` | `test/fixtures/n08-shared/n08-shared.test.ts` |

## Shared fixture location (node §6.2)

`apps/mcp-server/test/fixtures/n08-shared/index.ts` — exports
`N08_FROZEN_TOOL_NAMES`, `N08_U_LAYER_ACTION_KINDS`,
`N08_CLASSIFICATION_CASES` (R1–R7 representatives),
`assertN08ToolSurfaceFrozen()`, `assertN08ModelVisibility()`,
`assertN08FixtureInSync()`, plus the frozen vocabularies. Intended for reuse by
N09 (security audit) and N10 (integration closure).
