import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  openProjectStore,
  runMigrations,
  readAsset,
  createCasByteStore,
  createProductionStore,
  type ProductionStore,
  type ProjectStoreConnection,
} from "@motion/project-store";
import { createCostGovernanceApi } from "@motion/core/cost";
import { type GatewayTransportRequest, type GatewayTransport } from "@motion/core/gateway";
import { createGenerationService, type GenerationBrief } from "./jobs.js";
import { type FalModel } from "./fal.js";

const license = "Local test fixture",
  key = "test-value",
  project = "generation-test";
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR4nGP4z8DwH4QZYAwAR8oH+WdZbrcAAAAASUVORK5CYII=",
  "base64",
);
const mp4 = readFileSync(
  new URL("../../test/fixtures/generation/queue-output.mp4", import.meta.url),
);
const priceSource = {
  kind: "PROVIDER_QUOTE",
  quantity: 1,
  pricingVersionOrDate: "fixture",
  unitPrice: { currency: "USD", micros: 500 },
  sourceReference: "test quote",
} as const;

describe("fal queue to project CAS", () => {
  let d: string, c: ProjectStoreConnection;
  beforeEach(() => {
    d = mkdtempSync(join(tmpdir(), "fal-test-"));
    c = openProjectStore(join(d, "db"));
    runMigrations(c);
    c.db
      .prepare("INSERT INTO projects (id,schema_version,composition_json,seed) VALUES(?,?,?,?)")
      .run(project, "0.1", "{}", 1);
  });
  afterEach(() => {
    c.close();
    rmSync(d, { recursive: true, force: true });
  });
  function setup(
    model: FalModel,
    kind: "image" | "video",
    options: { ambiguous?: boolean; cdn?: string; productionStore?: ProductionStore } = {},
  ) {
    const calls: GatewayTransportRequest[] = [];
    const mediaUrl = options.cdn ?? "https://v3b.fal.media/files/test-output";
    const json = (x: unknown) => ({
      status: 200,
      headers: {},
      body: Buffer.from(JSON.stringify(x)),
    });
    const transport: GatewayTransport = {
      async send(r) {
        calls.push(r);
        if (r.method === "POST") {
          expect(r.url).toBe("https://queue.fal.run/" + model);
          if (options.ambiguous) throw new Error("lost response");
          return json({ request_id: "req-1" });
        }
        if (r.url.startsWith("https://queue.fal.run/")) {
          expect(r.headers.authorization).toBe("Key " + key);
          const base =
            "https://queue.fal.run/" + model.split("/").slice(0, 2).join("/") + "/requests/req-1";
          if (r.url === base + "/status") return json({ status: "COMPLETED", request_id: "req-1" });
          expect(r.url).toBe(base);
          if (model === "fal-ai/flux/schnell") return json({ images: [{ url: mediaUrl }] });
          return json({ [kind]: { url: mediaUrl } });
        }
        expect(r.url).toBe(mediaUrl);
        expect(Object.keys(r.headers)).toEqual([]);
        return { status: 200, headers: {}, body: kind === "image" ? png : mp4 };
      },
    };
    const service = () =>
      createGenerationService(c, join(d, "cas"), project, key, transport, options.productionStore);
    const brief: GenerationBrief = {
      kind,
      model,
      prompt: "A studio product shot",
      license,
      attribution: "Video Master",
      priceSource,
    };
    async function ready() {
      const j = await service().prepare("job", brief);
      const cost = createCostGovernanceApi({ connection: c });
      await cost.setProjectBudget(project, { currency: "USD", micros: 1000 });
      const a = await cost.approveEstimate(j.estimate_id, {
        operatorConfirmed: true,
        approverRef: "fixture-operator",
        approvedMaxAmount: { currency: "USD", micros: 500 },
      });
      return a.approvalId;
    }
    return { calls, service, ready, brief };
  }
  it.each([
    ["fal-ai/flux/schnell", "image"],
    ["fal-ai/ltx-2.3/text-to-video", "video"],
    ["fal-ai/wan/v2.2-5b/text-to-image", "image"],
    ["fal-ai/wan/v2.2-5b/text-to-video", "video"],
  ] as const)(
    "resumes %s from SQLite and persists licensed media and receipts",
    async (model, kind) => {
      const { calls, service, ready, brief } = setup(model, kind);
      const approval = await ready();
      expect((await service().submit("job", "not-approved")).state).toBe("ready");
      expect(calls.length).toBe(0);
      const queued = await Promise.all([
        service().submit("job", approval),
        service().submit("job", approval),
      ]);
      expect(queued.some((j) => j.state === "queued")).toBe(true);
      c.close();
      c = openProjectStore(join(d, "db"));
      const finished = await service().refresh("job");
      expect(finished.state).toBe("succeeded");
      const output = readAsset(c, project, finished.asset_ref!);
      expect(output?.mediaType).toBe(kind === "image" ? "image/png" : "video/mp4");
      expect(output?.source).toEqual({ type: "generated", ref: finished.result_ref });
      const cas = createCasByteStore(c, join(d, "cas"));
      const receipt = JSON.parse(Buffer.from(cas.readObject(finished.receipt_ref!)).toString());
      expect(receipt.fp31LedgerEntryId).toBeTruthy();
      const provenance = JSON.parse(Buffer.from(cas.readObject(finished.result_ref!)).toString());
      expect(provenance.gatewayReceipt).toBe(finished.receipt_ref);
      expect(provenance.requestId).toBe("req-1");
      expect(Buffer.from(cas.readObject(finished.asset_ref!))).toEqual(
        kind === "image" ? png : mp4,
      );
      expect((await service().submit("job", approval)).state).toBe("succeeded");
      expect((await service().refresh("job")).asset_ref).toBe(finished.asset_ref);
      expect(calls.filter((r) => r.method === "POST")).toHaveLength(1);
      await expect(service().prepare("job", { ...brief, prompt: "different" })).rejects.toThrow(
        "different brief",
      );
    },
  );
  it("retains an ambiguous POST and resumes only with a verified queue ID", async () => {
    const { service, ready, calls } = setup("fal-ai/flux/schnell", "image", { ambiguous: true });
    const approval = await ready();
    expect((await service().submit("job", approval)).state).toBe("unknown");
    expect((await service().submit("job", approval)).state).toBe("unknown");
    expect((await service().recover("job", "req-1")).state).toBe("queued");
    expect((await service().refresh("job")).state).toBe("succeeded");
    expect(calls.filter((r) => r.method === "POST")).toHaveLength(1);
  });
  it("refuses a foreign download host before any CDN call", async () => {
    const { service, ready, calls } = setup("fal-ai/flux/schnell", "image", {
      cdn: "https://queue.fal.run.example.org/private",
    });
    await service().submit("job", await ready());
    await expect(service().refresh("job")).rejects.toThrow("approved CDN");
    expect(calls).toHaveLength(3);
    expect(service().status("job").asset_ref).toBeNull();
  });
  it("links a standalone media generation job to its media_generation production run (RA-13/RA-17)", async () => {
    const productionStore = createProductionStore(c, join(d, "cas"));
    const { service, ready, brief } = setup("fal-ai/flux/schnell", "image", {
      productionStore,
    });
    const approval = await ready();
    const prepared = await service().prepare("job", brief);
    expect(prepared.production_run_id).toBeTruthy();
    expect(prepared.attempt_id).toBeTruthy();
    const runId = prepared.production_run_id!;
    const started = productionStore.getRunById(runId)!;
    expect(started.operation).toBe("media_generation");
    expect(started.executionStatus).toBe("running");
    // requested + resolved are persisted BEFORE the external submission.
    const requestedAttempt = productionStore.getAttemptById(prepared.attempt_id!)!;
    expect(requestedAttempt.requestedRef).toBeTruthy();
    expect(requestedAttempt.resolvedRef).toBeTruthy();
    expect(requestedAttempt.executedRef).toBeNull();

    await service().submit("job", approval);
    const finished = await service().refresh("job");
    expect(finished.state).toBe("succeeded");
    expect(finished.production_run_id).toBe(runId);

    const run = productionStore.getRunById(runId)!;
    expect(run.executionStatus).toBe("succeeded");
    expect(run.archiveStatus).toBe("durable");
    const attempt = productionStore.getAttemptById(finished.attempt_id!)!;
    expect(attempt.requestedRef).toBeTruthy();
    expect(attempt.resolvedRef).toBeTruthy();
    expect(attempt.executedRef).toBeTruthy();
    expect(attempt.resultRef).toBeTruthy();
    expect(attempt.retentionManifestRef).toBeTruthy();
    const retained = productionStore.listRunRetentionRefs(runId).map((entry) => entry.objectRef);
    expect(retained).toContain(finished.asset_ref);
    expect(retained).toContain(finished.result_ref);
  });
});
