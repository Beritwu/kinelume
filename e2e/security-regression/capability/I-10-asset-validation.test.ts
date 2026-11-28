// I-10 (CAPABILITY-CONDITIONAL) — 资产/下载校验.
//
// ARCHITECTURE.md §3 I-10, verbatim: "资产/下载校验：外部资源限大小 + 流式 + 文件头/
// MIME 校验（非仅扩展名）；.blend 等按不受信处理；CAS 哈希不视为安全背书".
//
// Observable surface at the process boundary: the model-visible tool surface
// exposes NO raw asset/download input (no asset path/bytes/URL/blob/hash field), so
// a malicious asset cannot be admitted through a tool call. Asset admission itself
// (byte ceiling + magic-byte/MIME sniffing, hash not a security endorsement) is
// enforced inside `packages/project-store` and is unit-verified by N09-09 §10 Test 4
// (`packages/project-store/src/cas/asset-admission.test.ts`).
//
// INTERFACE_QUESTION (recorded in COVERAGE.md): there is no production CAS writer
// reachable from the MCP tool surface, so the admission boundary has no positive
// runtime observable to exercise here.
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { startSecurityHarness, type SecurityHarness } from "../harness/harness.js";
import { listToolsPayload } from "../harness/rpc-client.js";

/** Names that would accept a raw asset/download payload from the model. */
const ASSET_PARAMETER_PATTERN =
  /^(asset|assets|assetpath|assetid|blob|bytes|base64|download|downloadurl|remoteurl|mime|contenthash|hash|url)$/i;

let harness: SecurityHarness;

beforeEach(async () => {
  harness = await startSecurityHarness();
});

afterEach(async () => {
  await harness.close();
});

describe("I-10 — no raw asset/download entry point on the model surface", () => {
  it("no tool exposes an asset path/bytes/URL/hash parameter", async () => {
    const tools = listToolsPayload(await harness.client.request("tools/list", {}));
    for (const tool of tools) {
      for (const key of Object.keys(tool.inputSchema.properties ?? {})) {
        expect(ASSET_PARAMETER_PATTERN.test(key), `${tool.name}.${key}`).toBe(false);
      }
    }
  });
});
