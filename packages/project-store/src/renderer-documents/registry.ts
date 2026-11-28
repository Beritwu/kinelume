// FP02-document-cas-resolver-registry — the single resolver/materializer
// registry (ACR-FACTORY-FP02-001 §6.5; node document §6 item 4).
//
// One registry, keyed by rendererId plus document kind and version. It is the
// only dereference path: resolution looks the admission's (rendererId, kind,
// version) up here and refuses anything that is not registered, so unknown
// executable document kinds are never materialized. There is no renderer-local
// SQL and no second resolver.
//
// This module fixes only the keying (ACR §6.5). Which concrete kinds are
// registered is a host decision: the host-component document kinds arrive with
// ACR-FACTORY-C-HOST-001 (FP09), so no built-in kinds are registered here.
//
// Every registration carries a REQUIRED kind-specific `validate(bytes, ctx)`
// hook (ACR §6.8): bytes must pass it before a renderer-document membership is
// created, so a generic blob can never be promoted to an executable document
// just because its kind/version is registered. A registration without a
// validator is refused.
//
// Registration is fail-closed and non-idempotent: a duplicate (rendererId, kind)
// registration is an error rather than a silent overwrite, matching the other
// Core registries.

/** A flat identity token: no separators, no traversal, not empty. */
const FLAT_TOKEN_PATTERN = /^[a-z0-9][a-z0-9._:-]{0,199}$/i;

function assertFlatToken(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string" || !FLAT_TOKEN_PATTERN.test(value)) {
    throw new TypeError(
      `${label} must be a flat token matching ${FLAT_TOKEN_PATTERN} (no "/", ".." or whitespace), ` +
        `got ${JSON.stringify(value)}.`,
    );
  }
}

/** Context handed to a kind validator: the document version being admitted. */
export interface RendererDocumentValidationContext {
  readonly version: string;
}

/**
 * Kind-specific byte validator (ACR-FACTORY-FP02-001 §6.8). It MUST throw to
 * reject bytes that are not a valid instance of the registered
 * `(rendererId, kind, version)`. Admission runs it before creating any
 * membership, so invalid bytes never become an executable renderer document;
 * it is host-supplied (never model-supplied) and pure.
 */
export type RendererDocumentValidator = (
  bytes: Uint8Array,
  context: RendererDocumentValidationContext,
) => void;

/** One registered executable document kind of one renderer. */
export interface RendererDocumentKindRegistration {
  readonly rendererId: string;
  readonly kind: string;
  /** Every document version this build can materialize, as flat version tokens. */
  readonly versions: readonly string[];
  /**
   * Required kind-specific validator; bytes are admitted only after it accepts
   * (ACR §6.8). A registration without a validator is refused at `register`.
   */
  readonly validate: RendererDocumentValidator;
}

/** The resolver/materializer registry: the only path that may declare a kind executable. */
export interface RendererDocumentRegistry {
  /**
   * Registers one (rendererId, kind), its supported versions and its required
   * kind-specific validator. Throws on a duplicate key, a malformed token, or a
   * missing validator; callers register once at assembly time.
   */
  register(registration: RendererDocumentKindRegistration): void;
  /** The registration for (rendererId, kind), or `undefined` when unregistered. */
  lookup(rendererId: string, kind: string): RendererDocumentKindRegistration | undefined;
  /** True when (rendererId, kind, version) is registered and the version is supported. */
  supportsVersion(rendererId: string, kind: string, version: string): boolean;
  /** Every registration, for diagnostics. */
  list(): readonly RendererDocumentKindRegistration[];
}

function registryKey(rendererId: string, kind: string): string {
  return JSON.stringify([rendererId, kind]);
}

export function createRendererDocumentRegistry(): RendererDocumentRegistry {
  const entries = new Map<string, RendererDocumentKindRegistration>();

  return {
    register(registration) {
      assertFlatToken(registration.rendererId, "rendererId");
      assertFlatToken(registration.kind, "kind");
      if (typeof registration.validate !== "function") {
        throw new TypeError(
          `registration for ${JSON.stringify(registration.rendererId)}/` +
            `${JSON.stringify(registration.kind)} requires a validate(bytes, context) function ` +
            "(ACR-FACTORY-FP02-001 §6.8); bytes cannot become an executable document without it.",
        );
      }
      if (!Array.isArray(registration.versions) || registration.versions.length === 0) {
        throw new TypeError(
          `registration for ${JSON.stringify(registration.rendererId)}/${JSON.stringify(registration.kind)} ` +
            "requires a non-empty versions array.",
        );
      }
      for (const version of registration.versions) {
        assertFlatToken(version, "version");
      }
      const key = registryKey(registration.rendererId, registration.kind);
      if (entries.has(key)) {
        throw new Error(
          `renderer document kind ${JSON.stringify(registration.rendererId)}/` +
            `${JSON.stringify(registration.kind)} is already registered; ` +
            "registration is fail-closed and non-idempotent.",
        );
      }
      entries.set(key, {
        rendererId: registration.rendererId,
        kind: registration.kind,
        versions: Object.freeze([...registration.versions]),
        validate: registration.validate,
      });
    },

    lookup(rendererId, kind) {
      return entries.get(registryKey(rendererId, kind));
    },

    supportsVersion(rendererId, kind, version) {
      const registration = entries.get(registryKey(rendererId, kind));
      return registration !== undefined && registration.versions.includes(version);
    },

    list() {
      return [...entries.values()];
    },
  };
}
