// M4-02 static security gate — unit tests.
//
// These tests pin the two properties that matter most for a code-pack gate:
//   1. every forbidden construct fails closed with an exact 1-based location;
//   2. comments, strings, template text and regex literals must NOT produce
//      false positives (the scanner cannot be bypassed by wrapping a forbidden
//      name in a literal, and it cannot reject innocent prose either).

import { describe, expect, it } from "vitest";

import { auditCodeComponentSource } from "./code-component-gate.js";

const CLEAN_CANVAS_COMPONENT = `
// Frame-pure procedural Canvas 2D component. Math.sin/pow are deterministic
// and permitted; only wall-clock/entropy/network APIs are forbidden.
export function render(ctx) {
  const { frame, fps, width, height, seed, rng, params } = ctx;
  const t = frame / fps;
  const horizon = height * 0.62;
  ctx.clearRect(0, 0, width, height);
  const gradient = ctx.createLinearGradient(0, 0, 0, height);
  gradient.addColorStop(0, params.topColor || "#0b1026");
  gradient.addColorStop(1, params.bottomColor || "#1b2b4b");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, width, height);
  for (let index = 0; index < 7; index += 1) {
    const phase = index * 0.9 + t * 1.7 + rng.next() * 0.3;
    const x = width * (0.1 + index * 0.12) + Math.sin(phase) * 18;
    const y = horizon + Math.cos(phase * 0.7) * 22;
    ctx.beginPath();
    ctx.arc(x, y, 3 + Math.abs(Math.sin(phase)) * 4, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(120, 200, 255, 0.75)";
    ctx.fill();
  }
  ctx.fillStyle = "#7dd3fc";
  ctx.font = "14px monospace";
  ctx.fillText(String(frame) + "/" + String(seed), 12, 22);
}
`;

describe("auditCodeComponentSource — clean components", () => {
  it("passes a frame-pure Canvas 2D component", () => {
    const result = auditCodeComponentSource(CLEAN_CANVAS_COMPONENT);
    expect(result.violations).toEqual([]);
    expect(result.passed).toBe(true);
    expect(result.tokenCount).toBeGreaterThan(50);
    expect(result.sourceLength).toBe(CLEAN_CANVAS_COMPONENT.length);
  });

  it("ignores forbidden names that appear only in comments", () => {
    const source = `
      // Math.random() and fetch("https://evil.example") are documented here.
      /* new Date(); localStorage; process.exit() */
      export function render(ctx) { ctx.fillRect(0, 0, 1, 1); }
    `;
    expect(auditCodeComponentSource(source).passed).toBe(true);
  });

  it("ignores forbidden names inside string literals", () => {
    const source = `
      const note = "call fetch('x') and Math.random() and new Date()";
      const other = 'eval("x") / localStorage / process.env';
      export function render(ctx) { ctx.fillRect(0, 0, 1, 1); }
    `;
    expect(auditCodeComponentSource(source).passed).toBe(true);
  });

  it("ignores forbidden names in template text but scans template expressions", () => {
    const textOnly = "const label = `fetch and Math.random are forbidden`;";
    expect(auditCodeComponentSource(textOnly).passed).toBe(true);

    const embedded = 'const label = `value: ${fetch("/api")}`;';
    const result = auditCodeComponentSource(embedded);
    expect(result.passed).toBe(false);
    expect(result.violations.map((violation) => violation.rule)).toContain("network-api");
  });

  it("ignores forbidden names inside regular-expression literals", () => {
    const source = `
      const pattern = /fetch|Math\\.random|eval/i;
      const division = 10 / 2;
      export function render(ctx) { ctx.fillRect(0, 0, 1, 1); }
    `;
    expect(auditCodeComponentSource(source).passed).toBe(true);
  });

  it("allows an object-literal property key named like a forbidden API", () => {
    const source = `const labels = { fetch: "remote", process: "local", eval: "score" };`;
    expect(auditCodeComponentSource(source).passed).toBe(true);
  });

  it("allows deterministic Math helpers and a bare Date type annotation", () => {
    const source = `
      const value: Date | null = null;
      export function render(ctx) {
        const x = Math.sin(1) + Math.cos(2) + Math.pow(3, 4);
        ctx.fillRect(x, 0, 1, 1);
      }
    `;
    expect(auditCodeComponentSource(source).passed).toBe(true);
  });
});

describe("auditCodeComponentSource — non-deterministic APIs", () => {
  const cases: readonly [string, string][] = [
    ["Math.random()", "non-deterministic-api"],
    ["Date.now()", "non-deterministic-api"],
    ["new Date()", "non-deterministic-api"],
    ["performance.now()", "non-deterministic-api"],
    ["requestAnimationFrame(cb)", "non-deterministic-api"],
    ["cancelAnimationFrame(id)", "non-deterministic-api"],
    ["setTimeout(cb, 16)", "non-deterministic-api"],
    ["setInterval(cb, 16)", "non-deterministic-api"],
    ["crypto.getRandomValues(new Uint8Array(4))", "non-deterministic-api"],
    ["crypto.randomUUID()", "non-deterministic-api"],
  ];

  for (const [snippet, rule] of cases) {
    it(`rejects ${snippet}`, () => {
      const result = auditCodeComponentSource(`export function render(ctx) { ${snippet}; }`);
      expect(result.passed).toBe(false);
      expect(result.violations.length).toBeGreaterThan(0);
      expect(result.violations.map((violation) => violation.rule)).toContain(rule);
    });
  }
});

describe("auditCodeComponentSource — network, dynamic code, storage and escapes", () => {
  const cases: readonly [string, string][] = [
    ["fetch('/api')", "network-api"],
    ["new XMLHttpRequest()", "network-api"],
    ["new WebSocket('wss://x')", "network-api"],
    ["new EventSource('/events')", "network-api"],
    ["navigator.sendBeacon('/x', 'y')", "network-api"],
    ["eval('1 + 1')", "dynamic-code"],
    ["Function('return 1')", "dynamic-code"],
    ["new Function('return 1')", "dynamic-code"],
    ["importScripts('https://x/y.js')", "dynamic-code"],
    ["import('/chunk.js')", "dynamic-code"],
    ["document.cookie", "storage-api"],
    ["localStorage.getItem('x')", "storage-api"],
    ["sessionStorage.getItem('x')", "storage-api"],
    ["indexedDB.open('db')", "storage-api"],
    ["window.open('/x')", "sandbox-escape"],
    ["process.exit(1)", "sandbox-escape"],
    ["require('fs')", "sandbox-escape"],
    ["child_process.execSync('ls')", "sandbox-escape"],
    ["fs.readFileSync('/etc/passwd')", "sandbox-escape"],
  ];

  for (const [snippet, rule] of cases) {
    it(`rejects ${snippet}`, () => {
      const result = auditCodeComponentSource(`export function render(ctx) { ${snippet}; }`);
      expect(result.passed).toBe(false);
      expect(result.violations.map((violation) => violation.rule)).toContain(rule);
    });
  }
});

describe("auditCodeComponentSource — bracket-obfuscated access", () => {
  const cases: readonly [string, string][] = [
    ['globalThis["eval"]("1+1")', "obfuscated-access"],
    ['window["fetch"]("/api")', "obfuscated-access"],
    ['self["setTimeout"](cb, 1)', "obfuscated-access"],
    ['Math["random"]()', "obfuscated-access"],
    ['crypto["getRandomValues"](buf)', "obfuscated-access"],
    ['document["cookie"]', "obfuscated-access"],
    ['globalThis["ev" + "al"]("1+1")', "obfuscated-access"],
    ['globalThis["Math"]["random"]()', "obfuscated-access"],
  ];

  for (const [snippet, rule] of cases) {
    it(`rejects ${snippet}`, () => {
      const result = auditCodeComponentSource(`export function render(ctx) { ${snippet}; }`);
      expect(result.passed).toBe(false);
      expect(result.violations.map((violation) => violation.rule)).toContain(rule);
    });
  }

  it("does not reject computed access on non-global receivers", () => {
    const source = `
      export function render(ctx) {
        const label = ctx.params["eval"];
        const config = { process: "local" };
        const value = config["process"];
        ctx.fillText(String(label) + String(value), 0, 0);
      }
    `;
    expect(auditCodeComponentSource(source).passed).toBe(true);
  });
});

describe("auditCodeComponentSource — diagnostics", () => {
  it("returns exact 1-based line/column and a snippet", () => {
    const source = ["const ok = 1;", "const x = Math.random();"].join("\n");
    const result = auditCodeComponentSource(source);
    expect(result.passed).toBe(false);
    const violation = result.violations[0];
    expect(violation).toBeDefined();
    if (violation === undefined) return;
    expect(violation.line).toBe(2);
    // `Math` starts at column 11 on the second line.
    expect(violation.column).toBe(11);
    expect(violation.rule).toBe("non-deterministic-api");
    expect(violation.snippet).toBe("const x = Math.random();");
  });

  it("reports multiple independent violations in source order", () => {
    const source = ["const a = fetch('/a');", "const b = Math.random();", "eval('1');"].join("\n");
    const result = auditCodeComponentSource(source);
    expect(result.violations.map((violation) => violation.line)).toEqual([1, 2, 3]);
    expect(result.violations.map((violation) => violation.rule)).toEqual([
      "network-api",
      "non-deterministic-api",
      "dynamic-code",
    ]);
  });

  it("is deterministic across repeated audits", () => {
    const first = auditCodeComponentSource(CLEAN_CANVAS_COMPONENT);
    const second = auditCodeComponentSource(CLEAN_CANVAS_COMPONENT);
    expect(second).toEqual(first);
  });

  it("rejects non-string input", () => {
    expect(() => auditCodeComponentSource(42 as unknown as string)).toThrow(TypeError);
  });
});
