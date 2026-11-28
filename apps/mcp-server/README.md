# @motion/mcp-server

The single-process Motion MCP runtime. It assembles the N02–N09 packages into one
MCP server that answers `tools/list` and `tools/call` over stdio JSON-RPC
(`ARCHITECTURE.md` §2.1 AI-02/AI-03, §9).

The composition root (`src/composition/root.ts`) is the only place that
instantiates domain objects; `src/server/jsonrpc.ts` is the only JSON-RPC entry;
`src/main.ts` is the process entry. There is no second Core/Project Store instance
and no network listener (the V1 transport is stdio, I-5).

## Startup

The runtime is TypeScript with no compiled `dist/`, and its internal imports use
NodeNext `.js` specifiers that resolve to the `.ts` sources. Plain
`node --experimental-strip-types apps/mcp-server/src/main.ts` therefore fails with
`ERR_MODULE_NOT_FOUND ... composition\root.js`. Start it with the repository's
TypeScript resolver loader:

```
node --experimental-transform-types --import ./e2e/repair-path/register-ts-loader.mjs apps/mcp-server/src/main.ts
```

The loader under `e2e/repair-path/` only retries a `.js` specifier as `.ts`; it
performs no transform and no bundling. Whether shipping that repository loader is
an acceptable production start path stays an open owner question; the command
above is the one verified to start the server at this node's head (it answers
`initialize` and `tools/list` with the 9-tool surface).

Or, when running under the repo's Vitest/TS loader, import the public surface:

```ts
import { createMcpServerRuntime, serveStdioJsonRpc } from "@motion/mcp-server";

const runtime = await createMcpServerRuntime();
const server = serveStdioJsonRpc({ dispatcher: runtime.dispatcher });
```

`pnpm --filter @motion/mcp-server build` runs `tsc --noEmit` over the assembly
sources.

## Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `MOTION_MCP_DATA_DIR` | `<os tmp>/motion-mcp-server` | Directory holding the SQLite store, kinocut temp dir and published artifacts. |
| `MOTION_MCP_PROJECT_ID` | `mcp-workspace` | Workspace project auto-created on first start. |
| `MOTION_MCP_GATEWAY_TRANSPORT` | `stdio` | Only `stdio` is implemented; `network` is rejected fail-closed (I-5). |
| `MOTION_MCP_GATEWAY_HOST` | �?| Network host override; irrelevant for stdio (I-5). |
| `MOTION_MCP_GATEWAY_AUTH_TOKEN` | �?| Network auth token; irrelevant for stdio (I-5). |
| `MOTION_MCP_GATEWAY_CORS` | �?| Network CORS allow-list; irrelevant for stdio (I-5). |
| `KINOCUT_BIN` | platform default (`kino`) | kinocut executable used by the N05-04 export seam AND the FP13 review-image frame extraction (I-13). |
| `MOTION_TTS_SANDBOX_HELPER` | (unset) | Path to the FP30 isolation helper; with the staging root below it enables host-only narration (FP49). Unset means narration stays refused (fail closed). |
| `MOTION_TTS_STAGING_ROOT` | (unset) | Host staging root the narration delivery writes/reads under; required together with the sandbox helper. |


## The single JSON-RPC entry

Requests are newline-delimited JSON-RPC 2.0 frames. Supported methods:

- `initialize` → `{ protocolVersion, capabilities, serverInfo }`
- `notifications/initialized` (notification, no response)
- `ping`
- `tools/list` → the frozen 9-tool renderer-neutral surface (N08-01/ACR-002)
- `tools/call` with `{ name, arguments, _meta? }`
- `shutdown`

`params._meta` may carry the explicit session handle
(`projectId`, `headRevisionId`, `currentShotId`); when omitted the runtime derives
the workspace session from the committed project head.

## Composition seams

The N10-01 runtime injects every environment-heavy Core seam. Production defaults:
the real N05-04 kinocut export seam (`exportViaKinocut` over
`createStdioKinocutTransport`), the FP04 document-driven materializing render step
(the shipped Remotion composition host), the FP05 kinocut artifact probe, a fresh
N06-01 check registry, and the validated N04-01 frame clock of the workspace
project. The zero-argument root therefore renders and validates without an
injected harness seam; `render` mode `export` additionally produces the FP13
review images from the published artifact and returns them through the FP15
transport.

An explicit `config.adapters` / `config.renderStep` / `config.artifactProbe`
(the harness and unit seams) disables the default assembly and keeps the previous
behaviour; a test that overrides is not production proof (ACR-MF002-01).
