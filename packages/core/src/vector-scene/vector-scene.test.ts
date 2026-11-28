import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  createLocalAssetLibrary,
  importVectorAssetToLibrary,
  sanitizeSvgToVectorScene,
} from "../library/index.js";
import {
  evaluateNodeTransform,
  evaluateVectorTrack,
  validateVectorSceneData,
  type VectorSceneData,
} from "./contract.js";

describe("vcg.vector.scene — pure-data vector animation socket & SVG sanitizer", () => {
  it("evaluates keyframes and periodic waves bit-identically under random-seek order", () => {
    const node = {
      id: "fox-tail",
      kind: "path" as const,
      d: "M 0 0 L 20 10 Z",
      animate: {
        tx: [
          { frame: 0, value: 0 },
          { frame: 60, value: 120, ease: "easeInOut" as const },
        ],
        rotateDeg: { wave: "sin" as const, amp: 15, periodFrames: 30, base: 0 },
        pivotX: 10,
        pivotY: 5,
      },
    };
    const a0 = evaluateNodeTransform(node, 0);
    const a45 = evaluateNodeTransform(node, 45);
    const a15 = evaluateNodeTransform(node, 15);
    const a45Again = evaluateNodeTransform(node, 45);
    expect(a45Again).toEqual(a45);
    expect(a0.tx).toBe(0);
    expect(a15.tx).toBeGreaterThan(0);
    expect(a45.tx).toBeGreaterThan(a15.tx);
  });

  it("fails closed on unsafe scripts, external URLs, and disallowed SVG path syntax", () => {
    const badScene: VectorSceneData = {
      viewBoxWidth: 1280,
      viewBoxHeight: 720,
      nodes: [
        {
          id: "evil",
          kind: "path",
          d: "M 0 0; alert(1)",
          fill: "url(https://evil.example/x)",
          text: "<script>alert(1)</script>",
        },
      ],
    };
    const res = validateVectorSceneData(badScene);
    expect(res.valid).toBe(false);
    expect(res.issues.length).toBeGreaterThanOrEqual(3);
  });

  it("sanitizes external Fable/SVG markup, strips scripts/handlers, attaches animations, and installs into LocalAssetLibrary", () => {
    const dirtySvg = `
      <svg viewBox="0 0 800 600" xmlns="http://www.w3.org/2000/svg">
        <script>alert("xss")</script>
        <foreignObject><div>nope</div></foreignObject>
        <g id="hero" onclick="steal()">
          <circle id="sun" cx="650" cy="120" r="55" fill="#fde047" onload="bad()" />
          <path id="hill" d="M 0 450 Q 400 320 800 450 L 800 600 L 0 600 Z" fill="#15803d" />
          <text id="caption" x="400" y="540" fill="#ffffff" font-size="32">Hello Storybook</text>
        </g>
      </svg>
    `;
    const sanitized = sanitizeSvgToVectorScene(dirtySvg, {
      background: "#0f172a",
      animationsById: {
        sun: { scale: { wave: "sin", amp: 0.05, periodFrames: 60, base: 1 } },
      },
    });
    expect(sanitized.strippedTags).toContain("script");
    expect(sanitized.strippedTags).toContain("foreignobject");
    expect(sanitized.scene.viewBoxWidth).toBe(800);
    expect(sanitized.scene.viewBoxHeight).toBe(600);
    expect(sanitized.scene.nodes[0]?.id).toBe("hero");

    const dir = mkdtempSync(join(tmpdir(), "vm-vector-import-"));
    try {
      const lib = createLocalAssetLibrary(dir);
      const imported = importVectorAssetToLibrary(lib, {
        id: "storybook.sunny-hill",
        version: "1.0.0",
        title: "Sunny Hill Storybook",
        description: "Sanitized SVG storybook scene",
        tags: ["storybook", "kids", "imported"],
        scope: { kind: "global" },
        provenance: {
          sourceUrl: "https://example.org/sunny-hill.svg",
          upstreamRef: "sunny-hill@1.0.0",
          license: "CC0-1.0",
          attribution: "Public Domain Test Asset",
        },
        svgMarkup: dirtySvg,
      });
      expect(imported.envelope.payload.capabilityId).toBe("vcg.vector.scene");
      expect(imported.strippedTags).toContain("script");
      expect(lib.listInstalled().length).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("vcg.vector.scene — M4-01 strict closed schema & extended animation semantics", () => {
  const baseScene = { viewBoxWidth: 200, viewBoxHeight: 100, nodes: [] as unknown[] };

  function issuesOf(scene: unknown): readonly string[] {
    return validateVectorSceneData(scene).issues.map((issue) => issue.path);
  }

  it("fails closed on unknown keys at every level with an exact JSON path", () => {
    expect(issuesOf({ ...baseScene, waves: [] })).toContain("scene.waves");
    expect(issuesOf({ ...baseScene, nodes: [{ id: "a", kind: "circle", waves: {} }] })).toContain(
      "scene.nodes[0].waves",
    );
    expect(
      issuesOf({ ...baseScene, nodes: [{ id: "a", kind: "circle", animate: { bobbing: 1 } }] }),
    ).toContain("scene.nodes[0].animate.bobbing");
    expect(
      issuesOf({
        ...baseScene,
        nodes: [{ id: "a", kind: "circle", animate: { tx: [{ frame: 0, value: 0, wobble: 1 }] } }],
      }),
    ).toContain("scene.nodes[0].animate.tx[0].wobble");
    expect(
      issuesOf({
        ...baseScene,
        nodes: [
          {
            id: "a",
            kind: "circle",
            animate: { ty: { wave: "sin", amp: 1, periodFrames: 4, drift: 1 } },
          },
        ],
      }),
    ).toContain("scene.nodes[0].animate.ty.drift");
    expect(
      issuesOf({
        ...baseScene,
        defs: [{ id: "d", kind: "clipPath", children: [], weird: true }],
      }),
    ).toContain("scene.defs[0].weird");
    expect(validateVectorSceneData({ ...baseScene, waves: [] }).valid).toBe(false);
  });

  it("validates defs, use, line, staticTransform, paint & animated strokeDashoffset", () => {
    const scene: VectorSceneData = {
      viewBoxWidth: 200,
      viewBoxHeight: 100,
      defs: [
        {
          id: "sky",
          kind: "linearGradient",
          units: "objectBoundingBox",
          x1: 0,
          y1: 0,
          x2: 0,
          y2: 1,
          stops: [
            { offset: 0, color: "#bae6fd" },
            { offset: 1, color: "#0ea5e9", opacity: 0.9 },
          ],
        },
        {
          id: "clip",
          kind: "clipPath",
          children: [{ id: "clip-rect", kind: "rect", x: 0, y: 0, width: 10, height: 10 }],
        },
        {
          id: "blade",
          kind: "node",
          node: { id: "blade", kind: "path", d: "M 0 0 L 10 0 Z", fill: "#f59e0b" },
        },
      ],
      nodes: [
        {
          id: "ribbon",
          kind: "line",
          x1: 0,
          y1: 0,
          x2: 100,
          y2: 50,
          stroke: "#ffffff",
          strokeDasharray: "4 2",
          strokeLinejoin: "round",
          pathLength: 100,
          staticTransform: "translate(10 20)",
          fillRule: "evenodd",
          clipPath: "url(#clip)",
          mask: "#clip",
        },
        { id: "use-blade", kind: "use", href: "#blade", staticTransform: "rotate(90)" },
        {
          id: "animated",
          kind: "rect",
          x: 0,
          y: 0,
          width: 10,
          height: 10,
          fill: "url(#sky)",
          strokeDashoffset: 12,
          animate: {
            strokeDashoffset: [
              { frame: 0, value: 12 },
              { frame: 10, value: 0, ease: "step-end" },
            ],
            rotateDeg: [
              { frame: 0, value: 0 },
              { frame: 10, value: 90, ease: { cubicBezier: [0.42, 0, 0.58, 1] } },
            ],
            delayFrames: 2,
            loopFrames: 20,
            direction: "alternate",
            pivotX: 5,
            pivotY: 5,
          },
        },
      ],
    };
    const result = validateVectorSceneData(scene);
    expect(result.issues).toEqual([]);
    expect(result.valid).toBe(true);
  });

  it("honors delayFrames, loopFrames and direction exactly", () => {
    const node = {
      id: "loop",
      kind: "rect" as const,
      x: 0,
      y: 0,
      width: 10,
      height: 10,
      animate: {
        tx: [
          { frame: 0, value: 0 },
          { frame: 10, value: 100 },
        ],
        delayFrames: 4,
        loopFrames: 10,
      },
    };
    expect(evaluateNodeTransform(node, 3).tx).toBe(0);
    expect(evaluateNodeTransform(node, 9).tx).toBe(50);
    expect(evaluateNodeTransform(node, 14).tx).toBe(0);
    expect(evaluateNodeTransform(node, 19).tx).toBe(50);

    const reversed = {
      ...node,
      animate: { ...node.animate, delayFrames: 0, direction: "reverse" as const },
    };
    expect(evaluateNodeTransform(reversed, 0).tx).toBe(100);
    expect(evaluateNodeTransform(reversed, 5).tx).toBe(50);
    expect(evaluateNodeTransform(reversed, 10).tx).toBe(100);
  });

  it("evaluates cubic-bezier, discrete steps and animated strokeDashoffset deterministically", () => {
    const bezier = [
      { frame: 0, value: 0 },
      { frame: 10, value: 100, ease: { cubicBezier: [0.42, 0, 0.58, 1] as const } },
    ];
    const mid = evaluateVectorTrack(bezier, 5, 0);
    expect(evaluateVectorTrack(bezier, 5, 0)).toBe(mid);
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(100);

    const stepEnd = [
      { frame: 0, value: 0, ease: "step-end" as const },
      { frame: 10, value: 100 },
    ];
    expect(evaluateVectorTrack(stepEnd, 5, 0)).toBe(0);
    expect(evaluateVectorTrack(stepEnd, 10, 0)).toBe(100);
    const stepStart = [
      { frame: 0, value: 0, ease: "step-start" as const },
      { frame: 10, value: 100 },
    ];
    expect(evaluateVectorTrack(stepStart, 5, 0)).toBe(100);

    const node = {
      id: "dash",
      kind: "path" as const,
      d: "M 0 0 L 10 0",
      strokeDashoffset: 20,
      animate: {
        strokeDashoffset: [
          { frame: 0, value: 20 },
          { frame: 10, value: 0 },
        ],
        loopFrames: 10,
      },
    };
    expect(evaluateNodeTransform(node, 0).strokeDashoffset).toBe(20);
    expect(evaluateNodeTransform(node, 5).strokeDashoffset).toBe(10);
    expect(evaluateNodeTransform(node, 15).strokeDashoffset).toBe(10);
  });

  it("holds the end of a delayed non-looping reverse animation", () => {
    const reverse = {
      id: "reverse",
      kind: "rect" as const,
      width: 10,
      height: 10,
      animate: {
        tx: [
          { frame: 0, value: 0 },
          { frame: 10, value: 100 },
        ],
        delayFrames: 5,
        direction: "reverse" as const,
      },
    };
    // Before and at the delay boundary a non-looping reverse animation already
    // sits on the END of its timeline (matching the looping branch).
    expect(evaluateNodeTransform(reverse, 0).tx).toBe(100);
    expect(evaluateNodeTransform(reverse, 5).tx).toBe(100);
    // After the delay it plays backward from the end.
    expect(evaluateNodeTransform(reverse, 6).tx).toBe(90);
    expect(evaluateNodeTransform(reverse, 15).tx).toBe(0);
  });

  it("holds the correct delayed boundary for alternate directions", () => {
    const base = {
      id: "alternate",
      kind: "rect" as const,
      width: 10,
      height: 10,
      animate: {
        tx: [
          { frame: 0, value: 0 },
          { frame: 10, value: 100 },
        ],
        delayFrames: 4,
      },
    };
    expect(
      evaluateNodeTransform(
        { ...base, animate: { ...base.animate, direction: "alternate" as const } },
        4,
      ).tx,
    ).toBe(0);
    expect(
      evaluateNodeTransform(
        { ...base, animate: { ...base.animate, direction: "alternate-reverse" as const } },
        4,
      ).tx,
    ).toBe(100);
  });

  it("rejects malformed defs and ease objects", () => {
    expect(
      issuesOf({ ...baseScene, defs: [{ id: "g", kind: "linearGradient", stops: [] }] }),
    ).toContain("scene.defs[0].stops");
    expect(
      issuesOf({
        ...baseScene,
        nodes: [
          {
            id: "a",
            kind: "circle",
            animate: { tx: [{ frame: 0, value: 0, ease: { cubicBezier: [0.2, 0.1, 0.9] } }] },
          },
        ],
      }),
    ).toContain("scene.nodes[0].animate.tx[0].ease");
  });
});
