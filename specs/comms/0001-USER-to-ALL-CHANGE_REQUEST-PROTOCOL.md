---
msg_id: "0001"
type: CHANGE_REQUEST
from: USER
to: ALL
node: PROTOCOL
in_reply_to: "-"
created_at: "2026-11-14T23:10:00+08:00"
requires_response: false
---

# CHANGE_REQUEST 0001 — Initialize Five-Role Construction Workflow

## Summary

Migrates and adapts the five-role construction workflow (`USER`, `COMMANDER`, `NodeActor`, `Worker`, `AUDITOR`) from `C:\Users\admin\Pictures\LOGO` into `svgvideo` (`motion-construction-runtime` / Video Master):

1. **Protocol & Checklist**: `specs/protocol/COMMS-PROTOCOL-V1.md` and `specs/protocol/COMMANDER-CHECKLIST.md`.
2. **Mechanical Governance & Dispatch Tooling**:
   - `scripts/commander.py` (`msg`, `preflight`, `verify-delivery`, `lint`, `state`, `attempt`, `check-plan`, `affected`, `watch`, `pi-alive`), adapted for the `@motion/*` pnpm/TypeScript monorepo and `docs/construction/` governance paths.
   - `scripts/dispatch_subagent.py` (LiteLLM multi-vendor routing + tiered native Claude fallback, logging to `D:/svgvideo-work/subagent-logs`).
   - `scripts/run_quiet.py` (byte-exact out-of-repo raw log & SHA-256 manifest runner under `D:/svgvideo-work/run-logs`).
3. **Subagent Definitions, Guard Hook & Skills**:
   - `.claude/agents/{node-actor,worker-executor,project-auditor,second-auditor,workflow-planner}.md`
   - `.claude/hooks/second_auditor_guard.py` + `.claude/settings.json`
   - `.agents/skills/{commander-workflow,discussion-sandbox}/SKILL.md`
