# COMMS PROTOCOL V1

Status: ACTIVE  
Adapted for: `svgvideo` (`motion-construction-runtime` / Video Master)  
Origin: Five-role construction protocol migrated from `LOGO` (`CHANGE_REQUEST 2395` / `2414` / `2422`)

## Authority and channel

Repository files are the sole valid communications channel. The five protocol roles are `USER`, `COMMANDER`, `NodeActor`, `Worker` (preserving read-only compatibility with historical `OPENCODE` records), and `AUDITOR`:

- `USER` is the final authority for specification, scope, acceptance standards, waivers, and product decisions.
- `COMMANDER` (Gemini in Antigravity) handles node planning, work-item split design, architectural alignment checks against `docs/construction/ARCHITECTURE.md` / approved ACRs, and deterministic post-`FIX` repair decisions; it never writes product source code.
- `NodeActor` (`grok-account/grok-4.7` via local LiteLLM, `.claude/agents/node-actor.md`) mechanically schedules construction over fixed splits, tracks execution attempts and workspace/scope isolation, checks deliveries, hands off to `AUDITOR`, and triages `AUDIT_VERDICT`: on `PASS` it completes mechanical node close-out; on `FIX`/`FAIL` it returns the verdict and evidence to `COMMANDER` without inventing a repair.
- `Worker` (`opencode-go/deepseek-v4.1-flash` primary with automatic failover to `commandcode/deepseek-v4.1-flash` via local LiteLLM, `.claude/agents/worker-executor.md`) is the sole code executor inside Writable Scope.
- `AUDITOR` independently establishes facts without editing repository source files: default `chatgpt/gpt-6.1-sol`, escalating to `chatgpt/gpt-6-astra` on rework (`FIX`) or `>= 2` prior audit oversights (same `chatgpt/` link; when `chatgpt/` quota is exhausted, tiered native Antigravity Claude serves as temporary cross-vendor fallback — `Claude Sonnet 5.5` for routine `gpt-6.1-sol` audits and `Claude Opus 5.5` for escalated rework / `>= 2` oversight `gpt-6-astra` audits; halting for `USER` when both `chatgpt/` and the corresponding native Claude tier are exhausted).

Subagents are invoked through `scripts/dispatch_subagent.py` against `.claude/agents/` definitions (`node-actor`, `worker-executor`, `project-auditor`, `second-auditor`; plus the read-only non-role planning definition `workflow-planner`).

### Non-authoritative planning responsibility

`Planner` (`.claude/agents/workflow-planner.md`) is a read-only planning aid, not a sixth protocol role. It has no file authority, message type, lifecycle state, verdict, task-signing power, or execution authority of its own. Its repository-grounded proposal becomes authoritative only after an explicit `USER` decision (where new standards/scope are involved) and the `COMMANDER` issuance flow.

Planner's sole factual inputs are repository records: `USER` decisions, ledger entries (`specs/comms/LEDGER.md`), frozen `NODE_RULING` records, `specs/PROJECT_INDEX.md`, `docs/construction/**`, approved ACRs, and explicit evidence artifacts. Session memory, model summaries, transcripts, and caches are non-authoritative and must never supply missing facts. Conflicting records must be reported as an unresolved repository inconsistency rather than resolved by inference.

The Planner proposal JSON takes four fixed inputs (`scope`, `approved_requirements` citing existing non-withdrawn ledger IDs, `forbidden_paths`, and `pending_user_questions`) and emits work items carrying five required fields (`requirement_ids`, `preconditions`, `observable_result`, `failure_example`, and `evidence`). Any numeric threshold written with digits and a unit that is not approved in the cited requirement records must carry an explicit postfix `PENDING_USER` marker (e.g. `15 seconds [PENDING_USER]`) and a matching `PENDING_USER` entry in `pending_user_questions`. Validate every proposal with `python -B scripts/commander.py check-plan <plan.json>`.

## File authority

- `COMMANDER` (and `NodeActor` acting mechanically within `COMMANDER`'s issued splits, never deciding repairs on `FIX`) owns `specs/PROJECT_INDEX.md`, `specs/dev/DAG.md`, `specs/BLOCKERS.md`, `specs/tasks/**`, `specs/audits/**`, `specs/protocol/**`, `specs/baseline/**`, and `specs/dev/<NODE>/attempts/**` (written only through `scripts/commander.py attempt`).
- `Worker` owns the active node's `specs/dev/<NODE>/{INDEX,REQUIREMENTS,REPORT,BLOCKERS,DECISIONS}.md`, its own protocol messages, and product/test/construction files explicitly listed in its issued Writable Scope.
- `AUDITOR` does not edit product or governance files; `COMMANDER` (or `NodeActor` on mechanical handoff) transcribes verbatim `AUDITOR` findings into `specs/dev/<NODE>/VERDICT.md` and the `AUDIT_VERDICT` message (or `AUDITOR` writes only `VERDICT.md` and its own message when explicitly authorized).
- All protocol roles may append to `specs/comms/LEDGER.md` via `scripts/commander.py msg`.

## Ledger and messages

`specs/comms/LEDGER.md` is append-only and allocates the globally increasing four-digit message id. Append the ledger row **first** before creating the message file via `python -B scripts/commander.py msg`:

- `TASK_PACKAGE` files live at `specs/tasks/TASK-PACKAGE-<NODE>.md`.
- All other message types live at `specs/comms/NNNN-<FROM>-to-<TO>-<TYPE>-<NODE>.md`.

Every message begins with YAML frontmatter containing `msg_id`, `type`, `from`, `to`, `node`, `in_reply_to`, `created_at`, and `requires_response`. Messages must never be edited in place; corrections append a `CORRECTION` message.

**`created_at` is drafting-time paperwork, never causal evidence.** Obtain it exclusively from the real system clock via `scripts/commander.py msg` — never type, estimate, or backfill a timestamp.

Allowed message types: `TASK_PACKAGE`, `FIX_PACKAGE`, `ACCEPTANCE_AMENDMENT`, `EXECUTOR_QUERY`, `SCOPE_RULING`, `NODE_REPORT`, `AUDIT_QUERY`, `EVIDENCE_RESPONSE`, `AUDIT_VERDICT`, `INTEGRITY_ALERT`, `NODE_RULING`, `CHANGE_REQUEST`, and `CORRECTION`.

## Node lifecycle

`NOT_STARTED → ISSUED → IN_PROGRESS → READY_FOR_REVIEW → AUDITED → DONE`

- `IN_PROGRESS → BLOCKED` is driven by `EXECUTOR_QUERY` (or an ACR gate); a `SCOPE_RULING` (or approved ACR + `CHANGE_REQUEST`) returns it to `IN_PROGRESS`.
- `NODE_RULING: FAIL` yields `FIX_REQUIRED`, and a `FIX_PACKAGE` returns it to `IN_PROGRESS`.
- Only one development node may be non-terminal in a single active track unless `USER` explicitly authorizes isolated parallel worktrees.
- `READY_FOR_REVIEW` cannot go directly to `DONE`. A `PASS` ruling (`ruling: DONE` / `verdict: PASS`) requires an existing `AUDIT_VERDICT` with `verdict: PASS`; findings cannot be overturned by `COMMANDER`. Reopening `DONE` requires a `USER`-approved `CHANGE_REQUEST`.

## Delivery and audit

Before reporting, `Worker` updates its task records, runs all task-package commands (using `scripts/run_quiet.py` for heavy suites so raw logs and SHA-256 manifests are preserved under `D:/svgvideo-work/run-logs`), and records verbatim outputs in `REPORT.md`. A protocol-exit commit holds only the `NODE_REPORT` message file and its appended `specs/comms/LEDGER.md` row, verified mechanically by `python -B scripts/commander.py verify-delivery`.

### Audit execution authority

When a `NODE_REPORT` is ready for review, every command explicitly listed in that package's “Required verification” or “Regression verification” section is automatically authorized for independent audit. Transient build/test outputs are permitted audit by-products, not source mutations; mutation testing and adversarial probes must run only in isolated scratch copies outside the repository (`D:/svgvideo-work/audit-scratch/`).

### Auditor verdict contract (rules 1–12)

1. **Allowed result.** Formal result values are strictly `PASS`, `FAIL`, or `BLOCKED_ON_EVIDENCE`.
2. **Acceptance mapping.** Every `FAIL` finding must name the exact authoritative acceptance identifier (e.g. `A02`) or exact scope/permission rule violated, state the independently observed behavior, and point to reproducible evidence. Unmapped findings are `OBSERVATION`.
3. **Finding classes.** Classify findings only as `ACCEPTANCE_FAILURE`, `SCOPE_DEVIATION`, `OBSERVATION`, or `EVIDENCE_GAP`. An `OBSERVATION` alone cannot change the verdict.
4. **Evidence uncertainty.** If a required fact cannot be established independently, issue `BLOCKED_ON_EVIDENCE` and request missing proof via `AUDIT_QUERY` — never infer `FAIL` from unverified details.
5. **Outcome-based remediation.** Remediation for `FAIL` must restate the failed acceptance outcome and proof needed, without mandating unrequired internal mechanisms.
6. **No scope authorization.** If a fix needs out-of-scope files, request a `FIX_PACKAGE` or `SCOPE_RULING`; never direct `Worker` to exceed scope.
7. **Required verdict shape.** Include: `AuditBasis`, `Independent verification`, `Acceptance table`, `Scope Audit`, `Requirement Verification`, `Undeclared Changes`, `Architecture Audit`, `Regression Audit`, `Overengineering Audit`, `Findings`, `Formal result`, and `Auditor Statement`, ending with the copy-ready handoff line:
   ```text
   → 发给 <COMMANDER|NodeActor>（照抄即可）：“处理 LEDGER 中消息 <AUDIT_VERDICT 消息号>（<NODE_ID>：<PASS|FAIL|BLOCKED_ON_EVIDENCE>）。”
   ```
8. **Fixed audit basis.** Record `AuditBasis` at start (issued package, effective amendments/scope rulings, acceptance IDs, cited frozen invariants, `baseline..head` commit anchor, required commands). Facts outside `AuditBasis` cannot become failing requirements.
9. **Admissibility of later findings.** During a repair audit, a newly discovered failure is admissible only when reproducible, attributable to the delivery/repair, mapped to an acceptance ID or cited frozen invariant, material in effect, and not an architectural preference; otherwise record as `OBSERVATION`.
10. **Repair-audit convergence.** Recheck original failures, repair impact surface, scope compliance, and required commands. If the same acceptance item fails through **two consecutive repair rounds**, `COMMANDER` must **not** auto-issue a third `FIX_PACKAGE`; escalate via `CHANGE_REQUEST` to `USER`.
11. **Audit-environment evidence gaps.** Required commands blocked by host/sandbox/tool restrictions yield `BLOCKED_ON_EVIDENCE` with `evidence_gap_reason: AUDIT_ENVIRONMENT`, never product `FAIL`.
12. **Proportional clerical correction.** Purely clerical filing/count/anchor anomalies are `OBSERVATION` (resolved by one append-only `CORRECTION` without product re-audit) only when all product acceptance and verification pass, no source/scope boundary is exceeded, nothing is rewritten/forged, and verdict/state facts are unaffected.

## Delivery, acceptance and findings

1. **Delivery vs. acceptance.** Delivery is how an execution attempt ended (`DELIVERED`, `PRODUCT_FAILURE`, `EXECUTION_BLOCKED`, or `UNKNOWN`) in `specs/dev/<NODE>/attempts/`. Acceptance is solely a `NODE_RULING` citing an independent `AUDIT_VERDICT`. Gateway errors, empty replies, unavailable models, and timeouts are `EXECUTION_BLOCKED`, never product `FAIL`.
2. **No dropped findings.** Every unfinished item, discovered issue, and audit `OBSERVATION` receives an explicit disposition in a subsequent record: fixed (with evidence), recorded as a known limit, or escalated to `USER`.

## Pause, retry and escalation (`commander.py attempt`)

| Condition                                                                                                       | Required Action                                                                                                                                     | Enforcement / Authority             |
| --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| `PRODUCT_FAILURE` on a work item (`< 3` consecutive)                                                            | Retry allowed within issued scope after diagnosing failure (`RETRY_ALLOWED`)                                                                        | `commander.py attempt`              |
| `3` consecutive `PRODUCT_FAILURE`s on the same work item (`EXECUTION_BLOCKED` neither counts nor resets streak) | Stop and escalate to `USER` (`ESCALATE_USER`); reopened only by a later `CHANGE_REQUEST` on the node (`--authorised-by <id>`)                       | `commander.py attempt`              |
| `EXECUTION_BLOCKED` (gateway error, empty reply, timeout, model unavailable)                                    | Retry after growing delay: `60 s` on 1st (`WAIT_UNTIL`), `300 s` on 2nd; on `3rd` consecutive blocked attempt, escalate to `USER` (`ESCALATE_USER`) | `commander.py attempt`              |
| `UNKNOWN` attempt end                                                                                           | Pause all new attempts on the item (`RECONCILE_FIRST`); inspect session, process, worktree, and commits, then run `attempt reconcile`               | `commander.py attempt`              |
| New governing record on node or `PROTOCOL` since last attempt started                                           | Pause retry (`RECHECK_STATE`); re-run `commander.py state <NODE>` and pass `--acknowledged-tail <id>`                                               | `commander.py attempt` + `state`    |
| Baseline drift, conflicting records, or unapproved standard                                                     | Re-run `commander.py state <NODE>` (exits 2 on conflict); stop and report to `USER`                                                                 | `COMMANDER` / `NodeActor` + `state` |
| Draft pre-review rounds before issuing a package                                                                | Stop after at most `3` pre-review rounds and either issue or escalate to `USER`                                                                     | `COMMANDER` rule                    |
