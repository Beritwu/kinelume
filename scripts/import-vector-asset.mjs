#!/usr/bin/env node
/**
 * Offline CLI Importer: sanitize an external SVG (e.g. from Fable 5.2 / Lottie /
 * illustrator) into pure-data `vcg.vector.scene` JSON and install it into the
 * local immutable Asset Library (`LocalAssetLibrary`).
 *
 * Usage:
 *   node --experimental-transform-types --import ./e2e/repair-path/register-ts-loader.mjs \
 *     scripts/import-vector-asset.mjs \
 *     --svg ./path/to/art.svg \
 *     --id storybook.moonlit-fox \
 *     --version 1.0.0 \
 *     --title "Moonlit Fox Storybook" \
 *     --license CC0-1.0 \
 *     --library ./data/library
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  createLocalAssetLibrary,
  formatLibraryPinKey,
  importVectorAssetToLibrary,
} from "../packages/core/src/library/index.ts";

function readArg(flag, fallback = undefined) {
  const idx = process.argv.indexOf(flag);
  if (idx === -1 || idx + 1 >= process.argv.length) return fallback;
  return process.argv[idx + 1];
}

const svgPath = readArg("--svg");
const id = readArg("--id");
const version = readArg("--version", "1.0.0");
const title = readArg("--title", id);
const description = readArg("--description", `Imported vector scene asset (${id})`);
const license = readArg("--license", "MIT");
const sourceUrl = readArg("--source", "local://imported-svg");
const libraryDir = resolve(readArg("--library", "./library"));
const tags = (readArg("--tags", "vector-scene,storybook") ?? "")
  .split(",")
  .map((t) => t.trim())
  .filter(Boolean);

if (!svgPath || !id) {
  console.error(
    "Usage: import-vector-asset.mjs --svg <file.svg> --id <asset.id> [--library <dir>]",
  );
  process.exit(1);
}

const svgMarkup = readFileSync(resolve(svgPath), "utf8");
const library = createLocalAssetLibrary(libraryDir);
const { envelope, strippedTags } = importVectorAssetToLibrary(library, {
  id,
  version,
  kind: "recipe",
  title,
  description,
  tags,
  scope: { kind: "global" },
  provenance: {
    sourceUrl,
    upstreamRef: `${id}@${version}`,
    license,
    attribution: `Imported via import-vector-asset CLI (${license})`,
  },
  svgMarkup,
});

console.log(
  JSON.stringify(
    {
      ok: true,
      pin: formatLibraryPinKey(envelope.pin),
      capabilityId: envelope.payload.capabilityId,
      strippedTags,
      libraryDir,
    },
    null,
    2,
  ),
);
