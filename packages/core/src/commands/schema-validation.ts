// N02-06 Project Command API — N02-01 schema-backed input validation (node §6.3).
//
// Node §6 requires every command to validate its input against the N02-01 schema
// handles BEFORE writing any table. The eight `@motion/protocol` schema objects
// are the single source of truth; this module registers all of them with Ajv
// draft 2020-12 (they cross-reference each other by absolute `$id`) and exposes
// the two validators the command API needs: Project and Shot.
//
// Validation is deliberately separated from writing so a rejected input cannot
// leave partial rows: callers run `*SchemaIssues` first and only open the write
// transaction when it returns an empty list.
import { Ajv2020 } from "ajv/dist/2020.js";
import type { ErrorObject, ValidateFunction } from "ajv";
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

const AJV = new Ajv2020({ allErrors: true, strict: false });

for (const schema of [
  ProjectSchema,
  AssetSchema,
  ShotSchema,
  RendererBindingSchema,
  CapabilityInvocationSchema,
  EasingSchema,
  AcceptanceRefSchema,
  EscapeHatchSchema,
]) {
  AJV.addSchema(schema as Record<string, unknown>);
}

function compile(id: string): ValidateFunction {
  const validate = AJV.getSchema(id);
  if (!validate) {
    throw new Error(`@motion/core: no Ajv validator registered for schema ${id}.`);
  }
  return validate;
}

const PROJECT_SCHEMA_ID = "https://motion.local/protocol/schema/project.schema.json";
const SHOT_SCHEMA_ID = "https://motion.local/protocol/schema/shot.schema.json";

const validateProject = compile(PROJECT_SCHEMA_ID);
const validateShot = compile(SHOT_SCHEMA_ID);

/** One located schema violation, `instancePath: message`. */
export interface SchemaIssue {
  readonly path: string;
  readonly message: string;
}

function toIssues(errors: readonly ErrorObject[] | null | undefined): SchemaIssue[] {
  return (errors ?? []).map((error) => ({
    path: error.instancePath.length > 0 ? error.instancePath : "/",
    message: error.message ?? "is invalid",
  }));
}

/** Returns `[]` when `value` is a valid `project.schema.json` document. */
export function projectSchemaIssues(value: unknown): SchemaIssue[] {
  return validateProject(value) ? [] : toIssues(validateProject.errors);
}

/** Returns `[]` when `value` is a valid `shot.schema.json` document. */
export function shotSchemaIssues(value: unknown): SchemaIssue[] {
  return validateShot(value) ? [] : toIssues(validateShot.errors);
}

/** Formats {@link SchemaIssue}s for a {@link CommandValidationError}. */
export function formatIssues(issues: readonly SchemaIssue[]): string[] {
  return issues.map((issue) => `${issue.path}: ${issue.message}`);
}
