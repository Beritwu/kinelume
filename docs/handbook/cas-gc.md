# Host Operator Guide: CAS Reachability & Conservative Scene GC (`FP53`)

> **Host-only operator command.** Neither dry-run nor collection is exposed via MCP tools, `AgentFacade`, or Workbench actions (`AI-04`).

## Overview

`FP52` (`motion.scene`) writes canonical `MotionScene` v1 UTF-8 JSON documents into the global `cas_objects` store before committing Shot revision bindings, and `removeShot` removes `shot_scene_bindings` rows when a Shot is deleted. Over time, aborted writes or removed Shots with no snapshot retention can leave unreferenced Scene objects on disk.

`FP53` provides two conservative, fail-closed host operations:

1. **Read-Only Dry Run (`runCasDryRun`)**: Scans every reference holder across the entire SQLite database (`CAS_HOLDER_CLASSIFICATION`), scans every `TEXT` column for `sha256:<64hex>` or bare `<64hex>` tokens, follows nested refs transitively inside reachable UTF-8 JSON CAS objects, and emits a JSON disposition report without touching a single byte or row.
2. **Conservative Collect (`collectUnreachableCas`)**: Under the single-writer lock and `BEGIN IMMEDIATE`, deletes **only** CAS objects that simultaneously satisfy all four conditions:
   - **Unreachable** from every direct column, category registry, `TEXT` column token scan, and transitive JSON CAS object across all projects;
   - **Positively recognised** as canonical `MotionScene` v1 bytes (closed keys, all L0 validator invariants, and exact canonical UTF-8 byte equality). Assets, renderer documents, audio documents, caption tracks, evidence frames, gateway receipts, review bundles, toolhost records, and non-canonical JSON are **never** deleted;
   - **Older than the grace period** (`cas_objects.created_at` older than **7 days** = `604,800,000 ms` minimum; operators may lengthen `--grace-days`, never shorten below 7);
   - **Zero unclassified schema columns**: if a future migration adds any table or column not listed in `CAS_HOLDER_CLASSIFICATION`, collection fails closed with `cas-gc-unclassified-holder` and deletes nothing.

## CLI Usage

### 1. Dry-Run Report (Read-Only)

```bash
node --experimental-transform-types --import ./e2e/repair-path/register-ts-loader.mjs scripts/cas-gc.mjs \
  --db /path/to/store.sqlite \
  --cas-root /path/to/cas
```

### 2. Collect Orphan MotionScene Objects (>= 7 Days Old)

```bash
node --experimental-transform-types --import ./e2e/repair-path/register-ts-loader.mjs scripts/cas-gc.mjs \
  --db /path/to/store.sqlite \
  --cas-root /path/to/cas \
  --collect \
  --grace-days 7 \
  --out cas-gc-report.json
```

## Report Dispositions

| Disposition                          | Meaning                                                                                                                 | Action on `--collect`                                                                   |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `reachable`                          | Referenced by at least one schema column, token scan, or transitive JSON CAS object (`firstHolder` recorded)            | Retained                                                                                |
| `unreachable-unrecognised`           | Unreferenced by schema columns, but not canonical `MotionScene` v1 bytes (e.g., gateway/review/toolhost/asset/evidence) | Retained                                                                                |
| `unreachable-younger-than-grace`     | Unreferenced canonical `MotionScene` v1 object younger than the 7-day grace window                                      | Retained                                                                                |
| `unreachable-recognised-collectable` | Unreferenced canonical `MotionScene` v1 object older than the grace window                                              | `cas_objects` row deleted inside `BEGIN IMMEDIATE`, then canonical file safely unlinked |
