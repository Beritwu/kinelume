// N02-07 Project State test harness — fixture self-tests.
//
// Implements node document §10: the fixtures must themselves be proven valid so
// they cannot silently rot. Two things are checked:
//   * `buildMinimalProjectInput()` / `buildMinimalShotInput()` validate against
//     the N02-01 `ProjectSchema` / `ShotSchema` (node §11.3);
//   * the N02-01 schema handles are still valid JSON Schema 2020-12 documents
//     (regression linkage required by node §6.3), reusing the exported handles
//     rather than re-implementing N02-01's self-check.
import { existsSync } from "node:fs";

import { Ajv2020 } from "ajv/dist/2020.js";
import type { ValidateFunction } from "ajv";
import { afterEach, describe, expect, it } from "vitest";

import {
  AcceptanceRefSchema,
  AssetSchema,
  CapabilityInvocationSchema,
  EasingSchema,
  EscapeHatchSchema,
  ProjectSchema,
  RendererBindingSchema,
  ShotSchema,
} from "@motion/protocol";
import { CAS_HASH_PATTERN, LATEST_SCHEMA_VERSION } from "@motion/project-store";

import {
  FIXTURE_ASSET_HASH,
  buildMinimalProjectInput,
  buildMinimalShotInput,
  createTestDbConnection,
  disposeTestDbConnection,
} from "./index.js";
import type { ProjectStoreConnection } from "@motion/project-store";

const N02_01_SCHEMAS: readonly Record<string, unknown>[] = [
  ProjectSchema,
  AssetSchema,
  ShotSchema,
  RendererBindingSchema,
  CapabilityInvocationSchema,
  EasingSchema,
  AcceptanceRefSchema,
  EscapeHatchSchema,
];

const ajv = new Ajv2020({ allErrors: true, strict: false });
for (const schema of N02_01_SCHEMAS) {
  ajv.addSchema(schema);
}

function validatorFor(id: string): ValidateFunction {
  const validate = ajv.getSchema(id);
  if (!validate) {
    throw new Error(`no validator registered for ${id}`);
  }
  return validate;
}

const validateProject = validatorFor(
  "https://motion.local/protocol/schema/project.schema.json",
);
const validateShot = validatorFor("https://motion.local/protocol/schema/shot.schema.json");

let connection: ProjectStoreConnection | undefined;

afterEach(() => {
  if (connection !== undefined) {
    disposeTestDbConnection(connection);
    connection = undefined;
  }
});

describe("N02-07 fixtures: schema validity (§11.3)", () => {
  it("buildMinimalProjectInput() passes ProjectSchema", () => {
    const project = buildMinimalProjectInput();
    expect(validateProject(project), JSON.stringify(validateProject.errors)).toBe(true);
    expect(project.assets[0]?.id).toBe(FIXTURE_ASSET_HASH);
  });

  it("buildMinimalShotInput() passes ShotSchema", () => {
    const shot = buildMinimalShotInput("some-project");
    expect(validateShot(shot), JSON.stringify(validateShot.errors)).toBe(true);
    expect(shot.renderer.document.ref).toBe(FIXTURE_ASSET_HASH);
    expect(shot.acceptance.length).toBeGreaterThanOrEqual(1);
  });

  it("the fixture asset hash is a well-formed CAS handle", () => {
    expect(CAS_HASH_PATTERN.test(FIXTURE_ASSET_HASH)).toBe(true);
  });
});

describe("N02-07 fixtures: N02-01 schema self-check linkage (§6.3)", () => {
  it("every exported N02-01 schema handle is a valid JSON Schema 2020-12 document", () => {
    for (const schema of N02_01_SCHEMAS) {
      expect(ajv.validateSchema(schema), JSON.stringify(ajv.errors)).toBe(true);
    }
  });
});

describe("N02-07 fixtures: migrated test database (§6.1)", () => {
  it("createTestDbConnection() applies every N02-02 migration", () => {
    connection = createTestDbConnection();
    const row = connection.db
      .prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_meta")
      .get() as unknown as { version: number };
    expect(row.version).toBe(LATEST_SCHEMA_VERSION);

    const dbPath = connection.dbPath;
    const dir = dbPath.slice(0, Math.max(dbPath.lastIndexOf("\\"), dbPath.lastIndexOf("/")));
    disposeTestDbConnection(connection);
    connection = undefined;
    expect(existsSync(dir)).toBe(false);
  });
});
