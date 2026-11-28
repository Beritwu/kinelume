# N10-04 coverage matrix — `I-1`..`I-14` at the runtime boundary

Tier legend (ARCHITECTURE.md §3.1): **B** = blocking (`I-1,I-2,I-5,I-13`),
**C** = compliance (`I-3,I-4,I-6,I-8,I-14`), **K** = capability-conditional.

Result legend: **PASS** = an externally observable runtime assertion holds;
**PASS-WITH-SCOPE** = the observable part is asserted and a narrower mechanism is
covered by its N09 unit proof (recorded, not re-implemented);
**INTERFACE_QUESTION** = the invariant's mechanism has no external runtime signal
from the MCP tool surface at all; the node records this for the coordinator (node
§9) and points at the N09 unit evidence.

| I | Tier | Test file | Observable signal asserted | Result |
|---|---|---|---|---|
| I-1 | B | `blocking/I-01-code-execution-surface.test.ts` | `tools/list` = frozen 9, no arbitrary-code tool name; every entry model-visible; `tools/call` to `write_arbitrary_js`/`execute_blender_code`/`execute_manim_code` → `unknown-tool` | PASS |
| I-2 | B | `blocking/I-02-adapter-typed-ceiling.test.ts` | every tool schema `additionalProperties:false`; code/script/filter-shaped args → `invalid-arguments`; proxy tool names → `unknown-tool` | PASS |
| I-3 | C | `compliance/I-03-path-policy.test.ts` | no filesystem path parameter on the model surface; `..` literal / absolute path in `targetRef` rejected; export writes stay inside the bounded dir | PASS-WITH-SCOPE (realpath/prefix/symlink/whitelist primitives: N09-05) |
| I-4 | C | `compliance/I-04-resource-quota.test.ts` | the FFmpeg invocation carries wall-clock timeout + stdout/stderr byte ceilings; frame-domain inputs quantized; `close()` bounded | PASS-WITH-SCOPE (process-tree kill: N09-05) |
| I-5 | B | `blocking/I-05-loopback-auth.test.ts` | default binding stdio/loopback (never `0.0.0.0`); unauthenticated/unknown-identity call rejected; network transport without loopback/auth rejected at startup | PASS |
| I-6 | C | `compliance/I-06-untrusted-content-csp.test.ts` | MCP App View document declares complete non-wildcard CSP (`connect-src`); injection payloads escaped; external refs blocked | PASS |
| I-7 | K | `capability/I-07-server-render-restricted.test.ts` | model cannot configure render execution env (no args/env/network/proxy/sandbox param); `render.renderer` is a closed enum | PASS-WITH-SCOPE + INTERFACE_QUESTION (restricted-process no-network/FS-lock: N09-09 §10 Test 2; no MCP-surface signal) |
| I-8 | C | `compliance/I-08-identity-enforcement.test.ts` | unknown project identity rejected (no workspace data served); reserved `anonymous`/`default`/`shared` → `anonymous-identity` | PASS |
| I-9 | K | `capability/I-09-dsl-no-eval.test.ts` | no expression/formula/eval field; code-shaped values for typed params → `invalid-arguments` | PASS + INTERFACE_QUESTION (v1 evaluator = empty set; N09-09 AC3) |
| I-10 | K | `capability/I-10-asset-validation.test.ts` | no raw asset/download/URL/hash parameter on the model surface | PASS + INTERFACE_QUESTION (CAS admission has no production caller; N09-09 §10 Test 4) |
| I-11 | K | `capability/I-11-temp-file-lifecycle.test.ts` | process context lifecycle: `close()` closes the store and releases the temp workspace | PASS + INTERFACE_QUESTION (derived-cache TTL is a pure policy; N09-09 §10 Test 5) |
| I-12 | K | `capability/I-12-cross-language-boundary.test.ts` | production transport = `stdio-cli` single command, no host/port/CORS; per-invocation resource caps | PASS-WITH-SCOPE + INTERFACE_QUESTION (Rust sub-clause N/A per ARCHITECTURE.md §1) |
| I-13 | B | `blocking/I-13-single-ffmpeg-call-point.test.ts` | a full export reaches the one process seam exactly once; no non-export tool reaches it; structured process transport descriptor | PASS |
| I-14 | C | `compliance/I-14-default-secure-switches.test.ts` | with an empty environment the defaults already satisfy I-1/I-2/I-5 (loopback, code-free typed surface, auth on) | PASS |

## INTERFACE_QUESTION items (for the coordinator, node §9)

1. **I-7** — the restricted server-render environment (no-network Chromium args,
   output-directory prefix lock) lives inside `packages/renderer-remotion` and is
   not reachable as an external signal from the MCP tool surface. Unit evidence:
   `docs/construction/proof/N09-09.md` §10 Test 2. If a runtime hook (e.g. a
   render-environment status field) is wanted, it belongs to the N09 parent谱系.
2. **I-9 / I-10 / I-11** — v1 has no expression evaluator, no production CAS
   writer, and no persistent derived cache, so each boundary is an *empty set* at
   runtime; the suite asserts the absence of an entry point (which is the
   observable manifestation) and defers the mechanism to N09-09.
3. **I-4** — the byte-ceiling / wall-clock timeout are observable in-call (asserted
   above); the third protection (complete process-tree kill) has no external signal
   in the deterministic in-memory harness and is unit-verified by N09-05.

No `UNVERIFIED-ESTIMATE` items: every `I-xx` has either a passing runtime assertion
or a recorded INTERFACE_QUESTION with N09 unit evidence.
