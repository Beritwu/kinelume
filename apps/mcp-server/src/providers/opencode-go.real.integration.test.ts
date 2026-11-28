// FP15 (real-model step) — REAL_MODEL-gated live tests.
//
// The default suite never runs these: without `REAL_MODEL=1` every test here is
// SKIPPED (and counted as skipped), so `pnpm test` stays green with no key and no
// network. With `REAL_MODEL=1` (and a configured opencode-go credential) the
// suite makes real calls through the FP47 gateway and:
//   (a) delivers a stored review image to deepseek-v4-flash and asserts the
//       description is non-empty and the receipt / 0-micros cost event /
//       provenance are all recorded;
//   (b) binary-searches the model's real image count / byte / dimension / format
//       limits and writes the raw evidence to
//       docs/construction/VM-FACTORY-001/FP15-image-limits.measured.json;
//   (c) measures the MCP stdio frame round-trip ceiling of the host transport.
//
// The heavy real stack (project store, gateway, helpers) is loaded with a DYNAMIC
// import inside each test body, so a skipped run loads almost nothing and does not
// starve the parallel test pool. NO credential value is ever printed, written or
// asserted: the recording transport records only the provider HTTP status and
// response body text.
import { describe, expect, it } from "vitest";

const REAL_MODEL = process.env["REAL_MODEL"] === "1";

describe.skipIf(!REAL_MODEL)("FP15 real-model step (opencode-go deepseek-v4-flash)", () => {
  it(
    "§11: a stored review image is delivered through FP15 and described by the real model through FP47",
    { timeout: 120_000 },
    async () => {
      const { writeFileSync } = await import("node:fs");
      const { OpenCodeGoImageDelivery } = await import("./opencode-go.real.helpers.js");
      const delivery = await OpenCodeGoImageDelivery.create();
      try {
        const result = await delivery.describeReviewImage();
        expect(result.deliveredImage.sha256).toMatch(/^sha256:[0-9a-f]{64}$/);
        expect(result.deliveredImage.sha256).toBe(result.evidenceRef);
        expect(result.assistantText.trim().length).toBeGreaterThan(0);
        expect(result.gateway.status).toBe("SUCCEEDED");
        expect(result.gateway.receiptRef).toMatch(/^sha256:/);
        expect(result.gateway.provenanceRef).toMatch(/^sha256:/);
        expect(result.gateway.outputRef).toMatch(/^sha256:/);
        expect(result.gateway.servedModelIdentity).toBe("deepseek-v4-flash");
        expect(result.costEventMicros).toBe(0);
        expect(result.ledgerEntryId).toMatch(/^ledger_/);
        expect(result.rawProviderStatus).toBe(200);
        writeFileSync(
          delivery.evidencePath("FP15-round-trip.json"),
          JSON.stringify(
            {
              node: "FP15-multimodal-review-image-transport",
              step: "real-model round trip (deliver a stored review image and describe it)",
              executedAt: new Date().toISOString(),
              model: "deepseek-v4-flash",
              httpStatus: result.rawProviderStatus,
              gatewayStatus: result.gateway.status,
              servedModelIdentity: result.gateway.servedModelIdentity,
              receiptRef: result.gateway.receiptRef,
              provenanceRef: result.gateway.provenanceRef,
              outputRef: result.gateway.outputRef,
              ledgerEntryId: result.ledgerEntryId,
              costEventMicros: result.costEventMicros,
              evidenceRef: result.evidenceRef,
              assistantText: result.assistantText,
            },
            null,
            2,
          ),
          "utf8",
        );
      } finally {
        delivery.close();
      }
    },
  );

  it(
    "measures the real image count / byte / dimension / format limits and writes the evidence",
    { timeout: 900_000 },
    async () => {
      const { writeFileSync } = await import("node:fs");
      const { OpenCodeGoImageDelivery } = await import("./opencode-go.real.helpers.js");
      const delivery = await OpenCodeGoImageDelivery.create();
      try {
        const evidence = await delivery.measureImageLimits();
        writeFileSync(delivery.evidencePath("FP15-image-limits.measured.json"), JSON.stringify(evidence, null, 2), "utf8");
        expect(evidence.count.largestAccepted).toBeGreaterThanOrEqual(1);
        expect(evidence.perImageBytes.largestAccepted).toBeGreaterThanOrEqual(1024);
        expect(evidence.dimension.largestAccepted).toBeGreaterThanOrEqual(64);
        expect(evidence.formats.some((format) => format.mime === "image/png" && format.accepted)).toBe(true);
      } finally {
        delivery.close();
      }
    },
  );

  it("measures the MCP stdio frame round-trip ceiling", { timeout: 300_000 }, async () => {
    const { writeFileSync } = await import("node:fs");
    const { OpenCodeGoImageDelivery, measureStdioFrameCeiling } = await import("./opencode-go.real.helpers.js");
    const evidence = await measureStdioFrameCeiling();
    const delivery = await OpenCodeGoImageDelivery.create();
    try {
      writeFileSync(delivery.evidencePath("FP15-stdio-frame.measured.json"), JSON.stringify(evidence, null, 2), "utf8");
    } finally {
      delivery.close();
    }
    expect(evidence.largestAccepted).not.toBeNull();
  });
});
