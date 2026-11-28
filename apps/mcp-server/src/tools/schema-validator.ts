// N08-01-tool-surface-schema-freeze — dependency-free JSON Schema (draft
// 2020-12 subset) validator and structural self-check.
//
// The monorepo intentionally ships no JSON-Schema library (adding one would mean
// editing `package.json`/`pnpm-lock.yaml`, which node §7 forbids). This module
// implements exactly the keyword subset used by the 16 frozen tool schemas, so
// N08-06 and the N08-01 tests can execute real schema invocations and record
// request/response results (PROOF_PROTOCOL.md §3 "schema + invocation + result")
// without a new dependency.
//
// Supported keywords: boolean schemas, type, enum, const, properties, required,
// additionalProperties (boolean or schema), minProperties, items, minItems,
// maxItems, minLength, maxLength, minimum, maximum, allOf, anyOf, oneOf, not,
// if/then/else. Unknown annotation keywords (`description`, `title`, `$schema`,
// `$id`, `$comment`, `default`) are ignored.

/** One located validation problem. */
export interface SchemaValidationIssue {
  /** JSON-pointer-ish location, e.g. `patch` or `allOf[1].then`. */
  readonly path: string;
  readonly message: string;
}

/** Result of validating a value against a JSON Schema subset. */
export interface SchemaValidationResult {
  readonly valid: boolean;
  readonly errors: readonly SchemaValidationIssue[];
}

const JSON_TYPES = ["object", "array", "string", "integer", "number", "boolean", "null"] as const;

type JsonType = (typeof JSON_TYPES)[number];

const ANNOTATION_KEYWORDS = [
  "$schema",
  "$id",
  "$comment",
  "title",
  "description",
  "default",
  "examples",
] as const;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSchema(value: unknown): value is boolean | Record<string, unknown> {
  return typeof value === "boolean" || isPlainObject(value);
}

function matchesType(type: JsonType, value: unknown): boolean {
  switch (type) {
    case "object":
      return isPlainObject(value);
    case "array":
      return Array.isArray(value);
    case "string":
      return typeof value === "string";
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "boolean":
      return typeof value === "boolean";
    case "null":
      return value === null;
    default:
      return false;
  }
}

function push(errors: SchemaValidationIssue[], path: string, message: string): void {
  errors.push({ path, message });
}

/**
 * Validate `value` against `schema`. Errors are accumulated (not fail-fast) so a
 * caller sees every violated clause in one pass.
 */
export function validateSchema(schema: unknown, value: unknown): SchemaValidationResult {
  const errors: SchemaValidationIssue[] = [];
  validateInto(schema, value, "", errors);
  return { valid: errors.length === 0, errors };
}

/** Boolean helper: does `value` satisfy `schema`? */
export function schemaAccepts(schema: unknown, value: unknown): boolean {
  const errors: SchemaValidationIssue[] = [];
  validateInto(schema, value, "", errors);
  return errors.length === 0;
}

function validateInto(
  schema: unknown,
  value: unknown,
  path: string,
  errors: SchemaValidationIssue[],
): void {
  if (schema === true || schema === undefined) {
    return;
  }
  if (schema === false) {
    push(errors, path, "schema is `false`; no value is allowed here");
    return;
  }
  if (!isPlainObject(schema)) {
    push(errors, path, "malformed schema: expected boolean or object");
    return;
  }

  if (Array.isArray(schema.enum) && !schema.enum.some((member) => member === value)) {
    push(errors, path, `value ${JSON.stringify(value)} is not one of the allowed enum values`);
  }

  if ("const" in schema && value !== schema.const) {
    push(
      errors,
      path,
      `value ${JSON.stringify(value)} does not equal const ${JSON.stringify(schema.const)}`,
    );
  }

  if (typeof schema.type === "string" && JSON_TYPES.includes(schema.type as JsonType)) {
    if (!matchesType(schema.type as JsonType, value)) {
      push(errors, path, `expected type ${schema.type}, received ${describe(value)}`);
      return;
    }
  }

  if (isPlainObject(value)) {
    validateObjectKeywords(schema, value, path, errors);
  }
  if (Array.isArray(value)) {
    validateArrayKeywords(schema, value, path, errors);
  }
  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && value.length < schema.minLength) {
      push(errors, path, `string shorter than minLength ${schema.minLength}`);
    }
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength) {
      push(errors, path, `string longer than maxLength ${schema.maxLength}`);
    }
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    if (typeof schema.minimum === "number" && value < schema.minimum) {
      push(errors, path, `number below minimum ${schema.minimum}`);
    }
    if (typeof schema.maximum === "number" && value > schema.maximum) {
      push(errors, path, `number above maximum ${schema.maximum}`);
    }
  }

  validateCombinators(schema, value, path, errors);
}

function validateObjectKeywords(
  schema: Record<string, unknown>,
  value: Record<string, unknown>,
  path: string,
  errors: SchemaValidationIssue[],
): void {
  if (Array.isArray(schema.required)) {
    for (const key of schema.required) {
      if (typeof key === "string" && !(key in value)) {
        push(errors, path, `required property "${key}" is missing`);
      }
    }
  }

  const properties = isPlainObject(schema.properties) ? schema.properties : undefined;
  if (properties !== undefined) {
    for (const [key, subSchema] of Object.entries(properties)) {
      if (key in value) {
        validateInto(subSchema, value[key], path === "" ? key : `${path}.${key}`, errors);
      }
    }
  }

  if (schema.additionalProperties === false && properties !== undefined) {
    for (const key of Object.keys(value)) {
      if (!(key in properties)) {
        push(errors, path, `unknown property "${key}" is not allowed`);
      }
    }
  } else if (isSchema(schema.additionalProperties)) {
    const declared =
      properties !== undefined ? new Set(Object.keys(properties)) : new Set<string>();
    for (const [key, subValue] of Object.entries(value)) {
      if (!declared.has(key)) {
        validateInto(
          schema.additionalProperties,
          subValue,
          path === "" ? key : `${path}.${key}`,
          errors,
        );
      }
    }
  }

  if (
    typeof schema.minProperties === "number" &&
    Object.keys(value).length < schema.minProperties
  ) {
    push(errors, path, `object has fewer than minProperties ${schema.minProperties}`);
  }
}

function validateArrayKeywords(
  schema: Record<string, unknown>,
  value: readonly unknown[],
  path: string,
  errors: SchemaValidationIssue[],
): void {
  if (typeof schema.minItems === "number" && value.length < schema.minItems) {
    push(errors, path, `array shorter than minItems ${schema.minItems}`);
  }
  if (typeof schema.maxItems === "number" && value.length > schema.maxItems) {
    push(errors, path, `array longer than maxItems ${schema.maxItems}`);
  }
  if (isSchema(schema.items)) {
    value.forEach((item, index) => {
      validateInto(schema.items, item, `${path}[${index}]`, errors);
    });
  }
}

function validateCombinators(
  schema: Record<string, unknown>,
  value: unknown,
  path: string,
  errors: SchemaValidationIssue[],
): void {
  if (Array.isArray(schema.allOf)) {
    schema.allOf.forEach((subSchema, index) => {
      validateInto(subSchema, value, `${path}.allOf[${index}]`, errors);
    });
  }

  if (
    Array.isArray(schema.anyOf) &&
    !schema.anyOf.some((subSchema) => schemaAccepts(subSchema, value))
  ) {
    push(errors, path, "value satisfies none of the anyOf branches");
  }

  if (Array.isArray(schema.oneOf)) {
    const matched = schema.oneOf.filter((subSchema) => schemaAccepts(subSchema, value)).length;
    if (matched !== 1) {
      push(errors, path, `value must satisfy exactly one oneOf branch, matched ${matched}`);
    }
  }

  if (isSchema(schema.not) && schemaAccepts(schema.not, value)) {
    push(errors, path, "value satisfies a `not` branch it must not satisfy");
  }

  if (isSchema(schema.if)) {
    if (schemaAccepts(schema.if, value)) {
      if (isSchema(schema.then)) {
        validateInto(schema.then, value, `${path}.then`, errors);
      }
    } else if (isSchema(schema.else)) {
      validateInto(schema.else, value, `${path}.else`, errors);
    }
  }
}

function describe(value: unknown): string {
  if (value === null) {
    return "null";
  }
  if (Array.isArray(value)) {
    return "array";
  }
  return typeof value;
}

/**
 * Structural self-check: is `schema` a well-formed instance of the JSON Schema
 * subset this module understands? This is the node §10.1 "schema self-check".
 */
export function collectSchemaStructureErrors(schema: unknown, path = ""): string[] {
  const errors: string[] = [];
  collectInto(schema, path, errors);
  return errors;
}

function collectInto(schema: unknown, path: string, errors: string[]): void {
  if (typeof schema === "boolean") {
    return;
  }
  if (!isPlainObject(schema)) {
    errors.push(`${path}: schema must be a boolean or an object`);
    return;
  }

  if (
    "type" in schema &&
    (typeof schema.type !== "string" || !JSON_TYPES.includes(schema.type as JsonType))
  ) {
    errors.push(`${path}.type: must be one of ${JSON_TYPES.join(", ")}`);
  }
  if ("enum" in schema && (!Array.isArray(schema.enum) || schema.enum.length === 0)) {
    errors.push(`${path}.enum: must be a non-empty array`);
  }
  if (
    "required" in schema &&
    (!Array.isArray(schema.required) || schema.required.some((k) => typeof k !== "string"))
  ) {
    errors.push(`${path}.required: must be an array of strings`);
  }
  if ("properties" in schema) {
    if (!isPlainObject(schema.properties)) {
      errors.push(`${path}.properties: must be an object`);
    } else {
      for (const [key, subSchema] of Object.entries(schema.properties)) {
        collectInto(subSchema, `${path}.properties.${key}`, errors);
      }
    }
  }
  if ("additionalProperties" in schema && !isSchema(schema.additionalProperties)) {
    errors.push(`${path}.additionalProperties: must be a boolean or an object`);
  }
  if ("items" in schema && !isSchema(schema.items)) {
    errors.push(`${path}.items: must be a schema`);
  }
  if ("not" in schema) {
    collectInto(schema.not, `${path}.not`, errors);
  }
  for (const keyword of ["allOf", "anyOf", "oneOf"] as const) {
    if (keyword in schema) {
      const branches = schema[keyword];
      if (!Array.isArray(branches) || branches.length === 0) {
        errors.push(`${path}.${keyword}: must be a non-empty array of schemas`);
      } else {
        branches.forEach((branch, index) =>
          collectInto(branch, `${path}.${keyword}[${index}]`, errors),
        );
      }
    }
  }
  for (const keyword of ["if", "then", "else"] as const) {
    if (keyword in schema) {
      collectInto(schema[keyword], `${path}.${keyword}`, errors);
    }
  }
  for (const keyword of [
    "minLength",
    "maxLength",
    "minItems",
    "maxItems",
    "minProperties",
  ] as const) {
    if (keyword in schema) {
      const bound = schema[keyword];
      if (typeof bound !== "number" || !Number.isInteger(bound) || bound < 0) {
        errors.push(`${path}.${keyword}: must be a non-negative integer`);
      }
    }
  }
  for (const keyword of ["minimum", "maximum"] as const) {
    if (keyword in schema && typeof schema[keyword] !== "number") {
      errors.push(`${path}.${keyword}: must be a number`);
    }
  }
  for (const key of Object.keys(schema)) {
    if (ANNOTATION_KEYWORDS.includes(key as (typeof ANNOTATION_KEYWORDS)[number])) {
      continue;
    }
    if (
      [
        "type",
        "enum",
        "const",
        "required",
        "properties",
        "additionalProperties",
        "items",
        "not",
        "if",
        "then",
        "else",
        "allOf",
        "anyOf",
        "oneOf",
        "minLength",
        "maxLength",
        "minItems",
        "maxItems",
        "minProperties",
        "minimum",
        "maximum",
      ].includes(key)
    ) {
      continue;
    }
    errors.push(`${path}: unknown keyword "${key}"`);
  }
}
