# N10-04 — E2E Security Invariant Regression (`I-1`..`I-14`)

Authority: `docs/construction/N10-integration-closure/N10-04-e2e-security-invariant-regression.md`.
Assertion baseline: `docs/construction/ARCHITECTURE.md` §3 `I-1`..`I-14` (verbatim) and
§3.1 priority tiers. Consumed proof: `docs/construction/proof/N09-01.md`..`N09-09.md`.

This suite is a **runtime** regression over the assembled `apps/mcp-server` process
(N10-01). Every assertion is made from *external observable behavior* — a JSON-RPC
response or the public runtime status. The suite never imports an
`apps/mcp-server/src/security/**` module.

## How to run

```
pnpm run test:e2e:security
```

which runs `node e2e/security-regression/run.mjs` and executes the dedicated
Vitest project (`e2e/security-regression/vitest.config.ts`) once per priority
tier, printing a tier summary:

- `blocking/` — `I-1, I-2, I-5, I-13`. **Must be 100% green** for the node to be
  `DONE` (node §11.5 / §12). A blocking failure sets the runner's exit code.
- `compliance/` — `I-3, I-4, I-6, I-8, I-14`.
- `capability/` — `I-7, I-9, I-10, I-11, I-12`.

To run one tier directly:

```
pnpm exec vitest run --config e2e/security-regression/vitest.config.ts e2e/security-regression/blocking
```

Typecheck and lint the suite:

```
pnpm exec tsc --noEmit -p e2e/security-regression/tsconfig.json
pnpm exec eslint e2e
```

## Design

- `harness/harness.ts` starts the **real** N10-01 composition root
  (`createMcpServerRuntime`) and its single JSON-RPC stdio entry
  (`serveStdioJsonRpc`) over an in-memory stream pair. Only the heavy external
  processes (Chrome / Remotion / kinocut) are substituted by the approved N05-07
  seams (`@motion/test-support/n05-e2e`), so every N02–N09 production code path —
  including the N09-01..09 security guards — is exercised, deterministically and
  environment-independently. This is the same process assembly N10-01 validates.
- `harness/rpc-client.ts` is the only observation surface: newline-framed JSON-RPC
  requests and decoded `tools/list` / `tools/call` results.
- The one FFmpeg call-point seam is injected as `createHarnessExportInvoker(...)`,
  whose transport exposes its invocation log; I-13/I-12 assert the single seam.
- `I-6` observes the other app in the integration boundary, the MCP App View: the
  produced document + CSP headers are rendered from a projection carrying
  injection payloads (`apps/mcp-app` public API).

## Scope / known limitations

See `COVERAGE.md` for the per-invariant observability matrix and the
`INTERFACE_QUESTION` items (invariants whose mechanism is enforced below the MCP
tool surface and has no external runtime signal; each is unit-verified in its N09
proof and reused here as evidence, never re-implemented).
