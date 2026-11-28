// ACR-SCENE-STUDIO-001: Tests for ST-10..ST-13 pure stage geometry, hit-testing,
// inverse-parent drag/rotate/resize draft solving, smart snapping, and easing/spring diagnostics.
import { describe, expect, it } from "vitest";
import { bezierSegment1D, evaluateTrack } from "../fp52.js";
import { applyOps } from "../ops/apply.js";
import { makeScene, rectLayer, textLayer } from "../test-support/fixtures.js";
import {
  analyzeSpringSegment,
  bezierHandlesToUnitControls,
  computeHandles,
  computeWorldBox,
  hitTestHandles,
  hitTestRenderTree,
  nodeLocalBox,
  solveRotateDraft,
  solveScaleDraft,
  solveSmartSnap,
  solveTranslateDraft,
  unitControlsToBezierHandles,
} from "./interaction.js";
import { evaluate } from "../fp52.js";

describe("ST-10..ST-13 stage interaction & easing", () => {
  it("hit-tests rotated and nested layers in top-down z-order with zoom-invariant screen tolerance", () => {
    const parent = rectLayer("P", 100, 100, {
      source: { shape: "rect", w: 80, h: 80, fill: "#333333" },
      transform: {
        position: { kind: "static", value: [100, 50] },
        rotation: { kind: "static", value: 90 },
        scale: { kind: "static", value: [2, 2] },
      },
    });
    const child = rectLayer("C", 10, 0, {
      parent: "P",
      source: { shape: "rect", w: 20, h: 20, fill: "#ff0000" },
    });
    const scene = makeScene([parent, child], 2);
    const tree = evaluate(scene, "main", 0);

    // Child local (0..20, 0..20) at pos (10, 0) under P=T(100,50)*R(90)*S(2,2):
    // P([10,0]) = [100, 70], P([30, 20]) = [60, 110]. Center is [80, 90].
    expect(hitTestRenderTree(tree, [80, 90], { zoom: 1 })).toBe("C");
    expect(hitTestRenderTree(tree, [80, 90], { zoom: 0.1 })).toBe("C");
    expect(hitTestRenderTree(tree, [80, 90], { zoom: 10 })).toBe("C");

    // Locking or hiding C falls through to P underneath.
    expect(hitTestRenderTree(tree, [80, 90], { lockedLayerIds: new Set(["C"]) })).toBe("P");
    expect(hitTestRenderTree(tree, [80, 90], { hiddenLayerIds: new Set(["C"]) })).toBe("P");
  });

  it("maps world drag displacement through P⁻¹ for rotated + scaled + mirrored parents", () => {
    const parent = rectLayer("P", 100, 50, {
      transform: {
        position: { kind: "static", value: [100, 50] },
        rotation: { kind: "static", value: 90 },
        scale: { kind: "static", value: [2, 2] },
      },
    });
    const child = rectLayer("C", 10, 0, { parent: "P" });
    const scene = makeScene([parent, child], 2);

    // World displacement (0, +20) under R90*S(2,2) corresponds to local (+10, 0) -> next pos [20, 0].
    const draft = solveTranslateDraft(scene, "main", "C", 0, [0, 20]);
    expect(draft.ok).toBe(true);
    if (draft.ok) {
      const updated = applyOps(scene, draft.ops).scene;
      const tree = evaluate(updated, "main", 0);
      const cNode = tree.layers.find((n) => n.layerId === "C")!;
      expect(cNode.matrix[4]).toBeCloseTo(100, 6);
      expect(cNode.matrix[5]).toBeCloseTo(90, 6);
    }

    // Mirrored parent S(-1, 1): world dx +40 -> local dx -40.
    const mirrorParent = rectLayer("MP", 200, 100, {
      transform: {
        position: { kind: "static", value: [200, 100] },
        scale: { kind: "static", value: [-1, 1] },
      },
    });
    const mirrorChild = rectLayer("MC", 10, 20, { parent: "MP" });
    const mirrorScene = makeScene([mirrorParent, mirrorChild], 2);
    const mirrorDraft = solveTranslateDraft(mirrorScene, "main", "MC", 0, [40, 0]);
    expect(mirrorDraft.ok).toBe(true);
    if (mirrorDraft.ok) {
      const updated = applyOps(mirrorScene, mirrorDraft.ops).scene;
      const mc = updated.compositions.main!.layers.find((l) => l.layerId === "MC")!;
      expect(mc.transform.position).toEqual({ kind: "static", value: [-30, 20] });
    }
  });

  it("snaps to stage center and non-selected layer edges within 8px/zoom while excluding selected layer", () => {
    const a = rectLayer("A", 100, 100, {
      source: { shape: "rect", w: 50, h: 50, fill: "#ffffff" },
    });
    const b = rectLayer("B", 300, 100, {
      source: { shape: "rect", w: 50, h: 50, fill: "#00ff00" },
    });
    const scene = makeScene([a, b], 2);
    const tree = evaluate(scene, "main", 0);
    const boxA = computeWorldBox(nodeLocalBox(tree.layers[0]!), tree.layers[0]!.matrix);

    // Move A by +196 in X -> right edge is 150 + 196 = 346 (within 4px of B's right edge 350, and minX 296 is within 4px of B's minX 300!).
    const snapped = solveSmartSnap(tree, boxA, [196, 0], new Set(["A"]), 1, 8);
    expect(snapped.deltaWorld[0]).toBe(200);
    expect(snapped.guides.some((g) => g.axis === "x" && g.kind === "layer-edge")).toBe(true);
  });

  it("computes handles and solves rotate (with Shift 15deg snap) and resize drafts", () => {
    const scene = makeScene(
      [
        rectLayer("R", 100, 100, { source: { shape: "rect", w: 100, h: 50, fill: "#ffffff" } }),
        textLayer("T", "Title"),
      ],
      2,
    );
    const tree = evaluate(scene, "main", 0);
    const node = tree.layers[0]!;
    const handles = computeHandles(nodeLocalBox(node), node.matrix, 1);
    expect(handles).toHaveLength(9);
    const se = handles.find((h) => h.id === "se")!;
    expect(hitTestHandles(handles, se.world, 1)).toBe("se");

    const scaled = solveScaleDraft(scene, "main", "R", 0, "se", [200, 150], [300, 200]);
    expect(scaled.ok).toBe(true);
    if (scaled.ok) {
      const updated = applyOps(scene, scaled.ops).scene;
      expect(updated.compositions.main!.layers[0]!.transform.scale).toEqual({
        kind: "static",
        value: [2, 2],
      });
    }

    const rotated = solveRotateDraft(scene, "main", "R", 0, [200, 100], [186, 150], {
      snap15Deg: true,
    });
    expect(rotated.ok).toBe(true);
    if (rotated.ok) {
      const updated = applyOps(scene, rotated.ops).scene;
      expect(updated.compositions.main!.layers[0]!.transform.rotation).toEqual({
        kind: "static",
        value: 30,
      });
    }
  });

  it("round-trips Bezier speed/influence <-> unit controls (<1e-9 error), handles flat spans without NaN, and detects spring discontinuity", () => {
    const origOut = { outInfluence: 42, outSpeed: 180 };
    const origIn = { inInfluence: 65, inSpeed: 40 };
    const ctrl = bezierHandlesToUnitControls(origOut, origIn, 2, 100, 300);
    expect(ctrl.flatSpan).toBe(false);
    const roundTrip = unitControlsToBezierHandles(ctrl, 2, 100, 300);
    expect(Math.abs((roundTrip.out.outInfluence ?? 0) - 42)).toBeLessThan(1e-6);
    expect(Math.abs((roundTrip.out.outSpeed as number) - 180)).toBeLessThan(1e-9);
    expect(Math.abs((roundTrip.incoming.inInfluence ?? 0) - 65)).toBeLessThan(1e-6);
    expect(Math.abs((roundTrip.incoming.inSpeed as number) - 40)).toBeLessThan(1e-9);

    // Cross-validate against FP52 bezierSegment1D at midpoint t = 1.0s
    const midOrig = bezierSegment1D(1, 0, 2, 100, 300, 180, 42, 40, 65);
    const midRound = bezierSegment1D(
      1,
      0,
      2,
      100,
      300,
      roundTrip.out.outSpeed as number,
      roundTrip.out.outInfluence!,
      roundTrip.incoming.inSpeed as number,
      roundTrip.incoming.inInfluence!,
    );
    expect(Math.abs(midOrig - midRound)).toBeLessThan(1e-7);

    // Flat span (start === end): zero division never occurs
    const flatCtrl = bezierHandlesToUnitControls(
      { outInfluence: 35, outSpeed: 50 },
      { inInfluence: 35, inSpeed: -50 },
      1,
      100,
      100,
    );
    expect(flatCtrl.flatSpan).toBe(true);
    expect(Number.isFinite(flatCtrl.y1)).toBe(true);
    const flatBack = unitControlsToBezierHandles(flatCtrl, 1, 100, 100);
    expect(Math.abs((flatBack.out.outSpeed as number) - 50)).toBeLessThan(1e-9);

    // Spring discontinuity: short 8-frame segment on underdamped spring triggers warning and matches evaluateTrack
    const bouncy = { stiffness: 120, damping: 4, mass: 1 };
    const shortDiag = analyzeSpringSegment(bouncy, 8, 30);
    expect(shortDiag.hasDiscontinuityWarning).toBe(true);
    const probeVal = evaluateTrack(
      {
        kind: "keyframes",
        keys: [
          { keyId: "k1", frame: 0, value: 0, interp: "spring", spring: bouncy },
          { keyId: "k2", frame: 100, value: 1, interp: "linear" },
        ],
      },
      8,
      30,
    ) as number;
    expect(Math.abs(shortDiag.endProgress - probeVal)).toBeLessThan(1e-12);

    const settledDiag = analyzeSpringSegment({ stiffness: 280, damping: 32, mass: 1 }, 90, 30);
    expect(settledDiag.hasDiscontinuityWarning).toBe(false);
  });
});
