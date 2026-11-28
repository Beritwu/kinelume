#!/usr/bin/env bash
# CLOSURE-S3 — the single shared local/CI verification entry point.
#
# Runs exactly the merge-blocking gates, in order, and stops at the first
# failure. `pnpm run test` is the whole-workspace Vitest run and therefore
# includes the real-Chrome + real-Blender `e2e/m8-four-films` acceptance suite
# and the `e2e/closure-s1` V2-asset integration suite.
#
# Usage:
#   bash scripts/ci/verify-workspace.sh
#   pnpm run ci:verify
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$REPO_ROOT"

STEPS=(
  "dev:doctor"
  "format:changed"
  "lint"
  "typecheck:all"
  "check:boundaries"
  "test"
  "test:e2e:happy"
  "test:e2e:security"
  "test:e2e:repair"
  "mcp:smoke"
)

for step in "${STEPS[@]}"; do
  printf '\n==> pnpm run %s\n' "$step"
  pnpm run "$step"
done

printf '\n==> all workspace verification gates passed\n'
