// FP39-master-handbook (FINAL) — schema-drift check tests (node §10).
//
// Covers the node §10 drift requirements:
//   1. the drift check passes against the current schemas (tools, content
//      components and error vocabularies);
//   2. deleting a documented parameter from a schema (a test copy) makes it fail;
//   3. a documented tool name absent from the tool list fails;
//   4. a documented content-component parameter that disagrees fails;
//   5. a documented review-image cap that disagrees with REVIEW_IMAGE_LIMITS fails;
//   6. the FINAL handbook contains zero PENDING markers;
//   7. every real tool-returnable error code (including FP15/FP37) is documented;
//   8. the literal error-code groups are source-referenced (an edit that drops a
//      code from its owning source is caught).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  CONTENT_COMPONENT_IDS,
  CONTENT_COMPONENT_ISSUE_CODES,
  CONTENT_COMPONENT_PARAMETERS,
} from "@motion/core";

import { REVIEW_IMAGE_LIMITS } from "../server/review-image.js";
import {
  FACADE_ERROR_CODES,
  GATEWAY_ERROR_CODES,
  COMMAND_ERROR_CODES,
  RENDERER_DOCUMENT_ERROR_CODES,
  REVIEW_IMAGE_TRANSPORT_ERROR_CODES,
  TYPED_ERROR_CODE_SOURCES,
  compareComponents,
  compareTools,
  findPendingMarkers,
  handbookMatchesSchemas,
  parseDocumentedComponents,
  parseDocumentedErrorCodes,
  parseDocumentedTools,
  realErrorCodeVocabularies,
  type DocumentedTool,
} from "./handbook-matches-schemas.js";
import { TOOL_GROUPS, listTools, toolNamesInGroup, type ToolDescriptor } from "../tools/index.js";

function repoRoot(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return join(here, "..", "..", "..", "..");
}

function readSource(relative: string): string {
  const path = join(repoRoot(), relative);
  if (!statSync(path).isDirectory()) {
    return readFileSync(path, "utf8");
  }
  const parts: string[] = [];
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const child = join(path, entry.name);
    if (entry.isDirectory()) {
      parts.push(readSource(join(relative, entry.name)));
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      parts.push(readFileSync(child, "utf8"));
    }
  }
  return parts.join("\n");
}

function groupOf(name: string): string | undefined {
  for (const group of TOOL_GROUPS) {
    if (toolNamesInGroup(group).includes(name)) {
      return group;
    }
  }
  return undefined;
}

function cloneWithoutProperty(
  defs: readonly ToolDescriptor[],
  tool: string,
  property: string,
): ToolDescriptor[] {
  return defs.map((descriptor) => {
    if (descriptor.name !== tool) {
      return descriptor;
    }
    const schema = descriptor.inputSchema;
    const properties = { ...(schema["properties"] as Record<string, unknown>) };
    delete properties[property];
    return { ...descriptor, inputSchema: { ...schema, properties } };
  });
}

describe("FP39 handbook drift check", () => {
  it("passes against the current frozen tool schemas, content components and error vocabularies", () => {
    const report = handbookMatchesSchemas();
    expect(report.mismatches, JSON.stringify(report.mismatches, null, 2)).toEqual([]);
    expect(report.ok).toBe(true);
    expect([...report.documentedTools].sort()).toEqual([...report.actualTools].sort());
    expect(report.documentedTools).toHaveLength(9);
    expect([...report.documentedComponents].sort()).toEqual([...report.actualComponents].sort());
    expect(report.documentedComponents).toHaveLength(6);
  });

  it("documents every real tool-returnable error code", () => {
    const report = handbookMatchesSchemas();
    expect(report.missingErrorCodes).toEqual([]);
    const documented = new Set(report.documentedErrorCodes);
    for (const vocabulary of realErrorCodeVocabularies()) {
      for (const code of vocabulary.codes) {
        expect(documented.has(code), `${code} (${vocabulary.source})`).toBe(true);
      }
    }
  });

  it("fail: a documented parameter deleted from a schema copy", () => {
    const defs = cloneWithoutProperty(listTools(), "create_shot", "durationFrames");
    const report = handbookMatchesSchemas({ defs });
    expect(report.ok).toBe(false);
    expect(report.mismatches.join("\n")).toContain("create_shot.durationFrames");
  });

  it("fail: a documented tool name absent from the tool list", () => {
    const defs = listTools().filter((descriptor) => descriptor.name !== "create_shot");
    const report = handbookMatchesSchemas({ defs });
    expect(report.ok).toBe(false);
    expect(report.mismatches.join("\n")).toContain("create_shot");
  });

  it("fail: a documented tool and parameter pair kept when the schema drops the parameter from the comparison directly", () => {
    const text = readSource("docs/handbook/tools/create_shot.md");
    const documented: readonly DocumentedTool[] = parseDocumentedTools(text);
    const defs = cloneWithoutProperty(listTools(), "create_shot", "durationFrames");
    const mismatches = compareTools(documented, defs, groupOf);
    expect(mismatches).not.toHaveLength(0);
  });

  it("fail: a documented content-component parameter deleted from a schema copy", () => {
    const clone: Record<string, readonly unknown[]> = { ...CONTENT_COMPONENT_PARAMETERS };
    clone["content.code"] = CONTENT_COMPONENT_PARAMETERS["content.code"].filter(
      (param) => param.name !== "width",
    );
    const documented = parseDocumentedComponents(readSource("docs/handbook/content-components.md"));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const mismatches = compareComponents(documented, clone as any);
    expect(mismatches.join("\n")).toContain("content.code.width");
  });

  it("fail: a documented review-image cap that disagrees with REVIEW_IMAGE_LIMITS", () => {
    const report = handbookMatchesSchemas({
      reviewImageLimits: { ...REVIEW_IMAGE_LIMITS, maxImagesPerCall: REVIEW_IMAGE_LIMITS.maxImagesPerCall + 1 },
    });
    expect(report.ok).toBe(false);
    expect(report.mismatches.join("\n")).toContain("review-image maxImagesPerCall");
  });

  it("the FINAL handbook contains zero PENDING markers", () => {
    const report = handbookMatchesSchemas();
    expect(report.pendingMarkers).toEqual([]);
    expect(handbookMatchesSchemas({ requireNoPending: true }).ok).toBe(true);
  });

  it("rejects a PENDING marker that names a non-dependency node (detector still works)", () => {
    const text = readSource("docs/handbook/README.md") + "\n" + "PENDING(FP99)\n";
    expect(findPendingMarkers(text)).toContain("FP99");
  });

  it("parses the error-code block into the documented set, including the FP13/FP15/FP37 codes", () => {
    const codes = parseDocumentedErrorCodes(readSource("docs/handbook/errors.md"));
    expect(codes).toContain("unknown-tool");
    expect(codes).toContain("EXPORT_KINOCUT_FAILED");
    expect(codes).toContain("PROBE_UNAVAILABLE");
    expect(codes).toContain("EVIDENCE_OUTPUT_LIMIT");
    expect(codes).toContain("TRANSPORT_HASH_MISMATCH");
    expect(codes).toContain("CONTENT_PARAM_SCRIPT");
  });

  it("every error-code group is source-referenced (its codes appear in the owning source)", () => {
    const cases: ReadonlyArray<readonly [string, readonly string[]]> = [
      [TYPED_ERROR_CODE_SOURCES.gateway, GATEWAY_ERROR_CODES],
      [TYPED_ERROR_CODE_SOURCES.facade, FACADE_ERROR_CODES],
      [TYPED_ERROR_CODE_SOURCES.command, COMMAND_ERROR_CODES],
      [TYPED_ERROR_CODE_SOURCES.rendererDocument, RENDERER_DOCUMENT_ERROR_CODES],
      [TYPED_ERROR_CODE_SOURCES.reviewImage, REVIEW_IMAGE_TRANSPORT_ERROR_CODES],
      [TYPED_ERROR_CODE_SOURCES.contentComponents, CONTENT_COMPONENT_ISSUE_CODES],
    ];
    for (const [source, codes] of cases) {
      const text = readSource(source);
      for (const code of codes) {
        expect(text.includes(code), `${code} must appear in ${source}`).toBe(true);
      }
    }
  });

  it("documents set_time as an ADVISORY cursor (FP50 B4c)", () => {
    const page = readSource("docs/handbook/tools/set_time.md");
    expect(page.toLowerCase()).toContain("advisory");
    expect(page.toLowerCase()).toContain("lost on restart");
  });

  it("documents exactly the six registered content-component ids", () => {
    expect([...CONTENT_COMPONENT_IDS]).toHaveLength(6);
    const report = handbookMatchesSchemas();
    expect([...report.documentedComponents].sort()).toEqual([...CONTENT_COMPONENT_IDS].sort());
  });
});
