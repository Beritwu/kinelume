// Offline Sanitizer & Importer for external SVG / Fable 5.2 vector artwork
// into the immutable versioned LocalAssetLibrary (`vcg.vector.scene`).
//
// Security (I-1 / I-2):
//   - The structured asset compiler strips `<script>`, `<foreignObject>`,
//     `<iframe>`, event handler attributes (`on*`), `javascript:`, `data:`, and
//     `http(s)://` values, and strips raster `<image>` references.
//   - Emits ONLY validated `VectorSceneData` JSON + `LibraryPublicationEnvelope`
//     with provenance, license, and digest verification.
//
// M4-01: `sanitizeSvgToVectorScene` remains backward compatible while delegating
// to the structured `compileSvgAsset` parser, so imported assets gain CSS
// variables, `<defs>`/`<use>`, static transforms and exact `@keyframes` tracks.

import { compileSvgAsset } from "../asset-compiler/index.js";
import {
  VECTOR_SCENE_COMPONENT_ID,
  validateVectorSceneData,
  type VectorNodeAnimation,
  type VectorSceneData,
  type VectorSceneNode,
} from "../vector-scene/contract.js";
import type {
  LibraryHostCompatibility,
  LibraryItemKind,
  LibraryProvenance,
  LibraryPublicationEnvelope,
  LibraryScope,
} from "./contract.js";
import { computeLibraryPayloadDigest, type LocalAssetLibrary } from "./store.js";
import { isLibraryEnvelopeV1 } from "./validation.js";

export interface SanitizeSvgOptions {
  readonly defaultWidth?: number;
  readonly defaultHeight?: number;
  readonly background?: string;
  readonly backgroundBottom?: string;
  readonly animationsById?: Readonly<Record<string, VectorNodeAnimation>>;
}

export interface SanitizeSvgResult {
  readonly scene: VectorSceneData;
  readonly strippedTags: readonly string[];
  readonly nodeCount: number;
}

function countNodes(nodes: readonly VectorSceneNode[]): number {
  let total = 0;
  for (const node of nodes) {
    total += 1;
    if (node.children !== undefined) total += countNodes(node.children);
  }
  return total;
}

function mergeAnimations(
  nodes: readonly VectorSceneNode[],
  animationsById: Readonly<Record<string, VectorNodeAnimation>>,
): VectorSceneNode[] {
  return nodes.map((node) => {
    const animation = animationsById[node.id];
    const children =
      node.children === undefined ? undefined : mergeAnimations(node.children, animationsById);
    return {
      ...node,
      ...(animation !== undefined ? { animate: animation } : {}),
      ...(children !== undefined ? { children } : {}),
    };
  });
}

/**
 * Deterministically sanitize an external SVG document into pure-data
 * `VectorSceneData` suitable for `vcg.vector.scene`.
 *
 * Backward-compatible surface: callers that supplied `animationsById` still get
 * those animations attached by authored node id; everything else is compiled by
 * the structured M4-01 asset compiler (CSS variables, defs/use, static
 * transforms, and exact `@keyframes`).
 */
export function sanitizeSvgToVectorScene(
  svgMarkup: string,
  options: SanitizeSvgOptions = {},
): SanitizeSvgResult {
  const compiled = compileSvgAsset(svgMarkup, {
    ...(options.defaultWidth !== undefined ? { defaultWidth: options.defaultWidth } : {}),
    ...(options.defaultHeight !== undefined ? { defaultHeight: options.defaultHeight } : {}),
    ...(options.background !== undefined ? { background: options.background } : {}),
    ...(options.backgroundBottom !== undefined
      ? { backgroundBottom: options.backgroundBottom }
      : {}),
  });
  let scene = compiled.scene;
  if (options.animationsById !== undefined) {
    scene = { ...scene, nodes: mergeAnimations(scene.nodes, options.animationsById) };
  }
  const checked = validateVectorSceneData(scene);
  if (!checked.valid) {
    throw new Error(
      `Sanitized vector scene failed validation: ${checked.issues
        .map((issue) => `${issue.path}: ${issue.message}`)
        .join("; ")}`,
    );
  }
  return {
    scene,
    strippedTags: compiled.strippedTags,
    nodeCount: countNodes(scene.nodes),
  };
}

export interface ImportVectorAssetInput {
  readonly id: string;
  readonly version: string;
  readonly kind?: LibraryItemKind;
  readonly title: string;
  readonly description: string;
  readonly tags: readonly string[];
  readonly scope: LibraryScope;
  readonly provenance: LibraryProvenance;
  readonly svgMarkup?: string;
  readonly scene?: VectorSceneData;
  readonly sanitizeOptions?: SanitizeSvgOptions;
  readonly width?: number;
  readonly height?: number;
  readonly hostCompatibility?: LibraryHostCompatibility;
}

/**
 * Clean, validate, publish, and install an external SVG / Fable-style vector
 * asset into `LocalAssetLibrary` as a versioned `vcg.vector.scene` package.
 */
export function importVectorAssetToLibrary(
  library: LocalAssetLibrary,
  input: ImportVectorAssetInput,
): {
  readonly envelope: LibraryPublicationEnvelope;
  readonly strippedTags: readonly string[];
} {
  let scene: VectorSceneData;
  let strippedTags: readonly string[] = [];
  if (input.scene !== undefined) {
    const checked = validateVectorSceneData(input.scene);
    if (!checked.valid) {
      throw new Error(
        `Invalid VectorSceneData: ${checked.issues.map((i) => `${i.path}: ${i.message}`).join("; ")}`,
      );
    }
    scene = input.scene;
  } else if (typeof input.svgMarkup === "string" && input.svgMarkup.trim().length > 0) {
    const sanitized = sanitizeSvgToVectorScene(input.svgMarkup, input.sanitizeOptions);
    scene = sanitized.scene;
    strippedTags = sanitized.strippedTags;
  } else {
    throw new Error("importVectorAssetToLibrary requires either `scene` or `svgMarkup`.");
  }

  const payload = {
    schemaVersion: 1 as const,
    capabilityId: VECTOR_SCENE_COMPONENT_ID,
    defaultParams: {
      width: input.width ?? 1280,
      height: input.height ?? 720,
      scene,
      title: input.title,
    },
    dependencies: [],
  };
  const digest = computeLibraryPayloadDigest(payload);
  const pin = { id: input.id, version: input.version, digest };

  if (library.getPackage(pin) === null) {
    library.publishPackage({
      pin,
      kind: input.kind ?? "recipe",
      title: input.title,
      description: input.description,
      tags: input.tags,
      scope: input.scope,
      provenance: input.provenance,
      requires: { adapterId: "remotion" },
      payload,
      proof: {
        candidateDigest: digest,
        passed: true,
        checks: ["vector-scene-schema-valid", "i1-no-executable-code"],
        verifiedAt: new Date().toISOString(),
      },
    });
  }

  const compat = input.hostCompatibility ?? {
    adapters: ["remotion"],
    rigFamilies: ["vm-humanoid-v1"],
  };
  const viewerScope =
    input.scope.kind === "project"
      ? { projectId: input.scope.projectId }
      : input.scope.kind === "workspace"
        ? { workspaceId: input.scope.workspaceId }
        : undefined;
  const envelope = library.installPackage(pin, compat, viewerScope);
  if (!isLibraryEnvelopeV1(envelope)) {
    throw new Error("Vector import installed a non-V1 package; refusing to return it.");
  }
  return { envelope, strippedTags };
}
