// FP29-derivative-license-binding — license delivery gate unit tests
// (ACR-FACTORY-FP29-001 §6 item 4; node document §10).
import { describe, expect, it } from "vitest";

import { createCheckRegistry } from "../../registry/index.js";
import {
  boundAssetSetRef,
  evaluateAndRegisterLicenseGate,
  evaluateLicenseDelivery,
  isUnknownLicense,
  type BoundAssetLicenseView,
} from "./index.js";

const REF_A = `sha256:${"a".repeat(64)}`;
const REF_B = `sha256:${"b".repeat(64)}`;

function asset(overrides: Partial<BoundAssetLicenseView> = {}): BoundAssetLicenseView {
  return { assetRef: REF_A, license: "cc-by-4.0", attribution: "Example, 2026", ...overrides };
}

describe("delivery.license (fail-closed)", () => {
  it("passes when every bound asset declares a usable license", () => {
    const run = evaluateLicenseDelivery({ boundAssets: [asset(), asset({ assetRef: REF_B })] });
    expect(run.verdict).toBe("pass");
    expect(run.blockedBy).toEqual([]);
    const license = run.results.find((result) => result.checkId === "delivery.license");
    expect(license?.confidence).toBe("clean");
    expect(license?.entry.gate).toBe("fail-closed");
    expect(license?.entry.id).toBe("delivery.license");
    expect(license?.entry["layer-tag"]).toBe("delivery-container");
    expect(license?.entry.measurement).toBe("program");
  });

  it("fails closed when a bound asset has no license record", () => {
    const run = evaluateLicenseDelivery({
      boundAssets: [asset({ assetRef: REF_B, license: null })],
    });
    expect(run.verdict).toBe("fail");
    expect(run.blockedBy).toEqual(["delivery.license"]);
    const license = run.results.find((result) => result.checkId === "delivery.license");
    expect(license?.verdict).toBe("fail");
    expect(license?.confidence).toBe("suspect");
    expect(license?.diagnostic.code).toBe("LICENSE_MISSING");
    expect(license?.diagnostic.message).toContain(REF_B);
  });

  it("fails closed on the closed unknown-sentinel set (case/space insensitive)", () => {
    for (const sentinel of ["unknown", "Unknown", " NONE ", "n/a", "  ", ""]) {
      const run = evaluateLicenseDelivery({ boundAssets: [asset({ license: sentinel })] });
      expect(run.verdict).toBe("fail");
      expect(run.blockedBy).toEqual(["delivery.license"]);
    }
  });

  it("is vacuously clean when nothing is bound (never bypasses a real binding)", () => {
    const run = evaluateLicenseDelivery({ boundAssets: [] });
    expect(run.verdict).toBe("pass");
    const use = run.results.find((result) => result.checkId === "delivery.license.use");
    expect(use?.verdict).toBe("not-applicable");
    expect(use?.confidence).toBe("n/a");
  });
});

describe("delivery.license.use (advisory)", () => {
  it("never blocks and flags suitability + missing attribution", () => {
    const run = evaluateLicenseDelivery({
      boundAssets: [asset({ license: "proprietary" }), asset({ assetRef: REF_B, attribution: "" })],
    });
    expect(run.verdict).toBe("pass");
    const use = run.results.find((result) => result.checkId === "delivery.license.use");
    expect(use?.entry.gate).toBe("advisory");
    expect(use?.verdict).toBe("pass");
    expect(use?.confidence).toBe("check");
    expect(use?.diagnostic.code).toBe("LICENSE_USE_REVIEW");
    expect(use?.diagnostic.message).toContain(REF_B);
  });

  it("reports n/a (not a pass) when no asset is bound", () => {
    const run = evaluateLicenseDelivery({ boundAssets: [] });
    const empty = run.results.find((result) => result.checkId === "delivery.license.use");
    expect(empty?.diagnostic.code).toBe("LICENSE_USE_NA");
    expect(empty?.verdict).toBe("not-applicable");
  });
});

describe("isUnknownLicense / boundAssetSetRef", () => {
  it("classifies unknown declarations", () => {
    expect(isUnknownLicense(null)).toBe(true);
    expect(isUnknownLicense("  ")).toBe(true);
    expect(isUnknownLicense("N/A")).toBe(true);
    expect(isUnknownLicense("cc0-1.0")).toBe(false);
    expect(isUnknownLicense("own-work")).toBe(false);
  });

  it("derives an order-independent sha256 handle over the bound set", () => {
    const a = boundAssetSetRef([asset(), asset({ assetRef: REF_B })]);
    const b = boundAssetSetRef([asset({ assetRef: REF_B }), asset()]);
    expect(a).toBe(b);
    expect(a).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(boundAssetSetRef([])).toMatch(/^sha256:[0-9a-f]{64}$/);
  });
});

describe("registration", () => {
  it("registers both entries through the fail-closed registry API", () => {
    const registry = createCheckRegistry();
    const { run, registration } = evaluateAndRegisterLicenseGate(
      { boundAssets: [asset()] },
      registry,
    );
    expect(registration.valid).toBe(true);
    expect(registry.has("delivery.license")).toBe(true);
    expect(registry.has("delivery.license.use")).toBe(true);
    expect(run.entries).toHaveLength(2);
  });
});
