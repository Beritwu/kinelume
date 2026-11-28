// FP47-external-model-gateway-core — provider registry + egress allowlist.
//
// Identity (node §6.2): every call names a registered provider id and model id;
// an unknown identity is refused before anything else. Egress (node §6.1 / I-14):
// the allowlist is DEFAULT-DENY — a host is reachable only when it is explicitly
// listed, and a provider registration whose host is not listed is refused with
// zero bytes sent. Registration data (host, path, auth header, credential alias)
// is app-side only and never model-visible.
import {
  PROVIDER_CLASSES,
  PROVIDER_CLASS_LIMITS,
  type ProviderAuthConfig,
  type ProviderClass,
  type ProviderModelRegistration,
  type ProviderRegistration,
  type ProviderRegistryInput,
  type RegisteredProvider,
  type ServedIdentityProbe,
} from "./contract.js";
import { GatewayConfigError } from "./errors.js";

/** The validated provider registry surface. */
export interface ProviderRegistry {
  readonly providers: readonly RegisteredProvider[];
  getProvider(providerId: string): RegisteredProvider | undefined;
  getModel(providerId: string, modelId: string): ProviderModelRegistration | undefined;
  /** Default-deny: true only when `host` (case-insensitive) is explicitly listed. */
  isHostAllowed(host: string): boolean;
}

function requireNonEmptyString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new GatewayConfigError(`${label} must be a non-empty string.`);
  }
  return value;
}

function normalizeHost(value: string, scheme: "http" | "https", label: string): string {
  const host = requireNonEmptyString(value, label).toLowerCase();
  if (host.includes("://") || host.includes("/")) {
    throw new GatewayConfigError(`${label} must be a bare host[:port], got ${JSON.stringify(value)}.`);
  }
  const defaultPort = scheme === "https" ? ":443" : ":80";
  if (host.endsWith(defaultPort)) {
    throw new GatewayConfigError(
      `${label} must omit the ${scheme} default port (${defaultPort}); got ${JSON.stringify(value)}.`,
    );
  }
  return host;
}

function validateServedIdentityProbe(probe: ServedIdentityProbe, label: string): void {
  if (probe.kind !== "header" && probe.kind !== "json_pointer") {
    throw new GatewayConfigError(`${label}.kind must be "header" or "json_pointer".`);
  }
  requireNonEmptyString(probe.name, `${label}.name`);
  if (probe.kind === "json_pointer" && !probe.name.startsWith("/")) {
    throw new GatewayConfigError(`${label}.name must be a JSON pointer beginning with "/".`);
  }
}

function validateModel(model: ProviderModelRegistration, providerId: string, index: number): void {
  const label = `providers[${providerId}].models[${index}]`;
  requireNonEmptyString(model.modelId, `${label}.modelId`);
  if (model.servedIdentity !== undefined) {
    validateServedIdentityProbe(model.servedIdentity, `${label}.servedIdentity`);
  }
}

function normalizeAuth(auth: ProviderAuthConfig | undefined, providerId: string): ProviderAuthConfig {
  if (auth === undefined) {
    return Object.freeze({ header: "authorization", scheme: "Bearer" });
  }
  const header = requireNonEmptyString(auth.header, `providers[${providerId}].auth.header`).toLowerCase();
  return auth.scheme === undefined
    ? Object.freeze({ header })
    : Object.freeze({ header, scheme: requireNonEmptyString(auth.scheme, `providers[${providerId}].auth.scheme`) });
}

function validateAndFreeze(registration: ProviderRegistration): RegisteredProvider {
  const providerId = requireNonEmptyString(registration.providerId, "providerId");
  if (typeof registration.enabled !== "boolean") {
    throw new GatewayConfigError(`providers[${providerId}].enabled must be a boolean.`);
  }
  if (registration.scheme !== "http" && registration.scheme !== "https") {
    throw new GatewayConfigError(`providers[${providerId}].scheme must be "http" or "https".`);
  }
  const host = normalizeHost(registration.host, registration.scheme, `providers[${providerId}].host`);
  const path = requireNonEmptyString(registration.path, `providers[${providerId}].path`);
  if (!path.startsWith("/")) {
    throw new GatewayConfigError(`providers[${providerId}].path must begin with "/".`);
  }
  if (!(PROVIDER_CLASSES as readonly string[]).includes(registration.providerClass)) {
    throw new GatewayConfigError(
      `providers[${providerId}].providerClass must be one of ${PROVIDER_CLASSES.join("/")}.`,
    );
  }
  if (registration.billing !== "paid" && registration.billing !== "free") {
    throw new GatewayConfigError(`providers[${providerId}].billing must be "paid" or "free".`);
  }
  const credentialAlias = requireNonEmptyString(
    registration.credentialAlias,
    `providers[${providerId}].credentialAlias`,
  );
  const terms = requireNonEmptyString(registration.terms, `providers[${providerId}].terms`);
  const auth = normalizeAuth(registration.auth, providerId);
  const limit = PROVIDER_CLASS_LIMITS[registration.providerClass as ProviderClass];
  let timeoutMs = limit.timeoutMs;
  if (registration.timeoutMs !== undefined) {
    if (
      typeof registration.timeoutMs !== "number" ||
      !Number.isInteger(registration.timeoutMs) ||
      registration.timeoutMs <= 0
    ) {
      throw new GatewayConfigError(`providers[${providerId}].timeoutMs must be a positive integer.`);
    }
    if (registration.timeoutMs > limit.timeoutMs) {
      throw new GatewayConfigError(
        `providers[${providerId}].timeoutMs may only tighten the ${registration.providerClass} class ` +
          `limit (${limit.timeoutMs} ms), never lengthen it (got ${registration.timeoutMs}).`,
      );
    }
    timeoutMs = registration.timeoutMs;
  }
  if (!Array.isArray(registration.models) || registration.models.length === 0) {
    throw new GatewayConfigError(`providers[${providerId}].models must be a non-empty array.`);
  }
  const seen = new Set<string>();
  registration.models.forEach((model, index) => {
    validateModel(model, providerId, index);
    if (seen.has(model.modelId)) {
      throw new GatewayConfigError(`providers[${providerId}].models has duplicate modelId ${JSON.stringify(model.modelId)}.`);
    }
    seen.add(model.modelId);
  });
  const models = Object.freeze(
    registration.models.map((model) =>
      model.servedIdentity === undefined
        ? Object.freeze({ modelId: model.modelId })
        : Object.freeze({ modelId: model.modelId, servedIdentity: Object.freeze({ ...model.servedIdentity }) }),
    ),
  );

  return Object.freeze({
    providerId,
    enabled: registration.enabled,
    scheme: registration.scheme,
    host,
    path,
    providerClass: registration.providerClass as ProviderClass,
    billing: registration.billing,
    credentialAlias,
    terms,
    auth,
    models,
    limit,
    timeoutMs,
  });
}

/**
 * Validates the registry input and returns a frozen provider registry with a
 * default-deny allowlist. Throws {@link GatewayConfigError} on any malformed
 * registration; an empty allowlist denies every host.
 */
export function createProviderRegistry(input: ProviderRegistryInput): ProviderRegistry {
  if (!Array.isArray(input.providers)) {
    throw new GatewayConfigError("registry.providers must be an array.");
  }
  if (!Array.isArray(input.egressAllowlist)) {
    throw new GatewayConfigError("registry.egressAllowlist must be an array.");
  }
  const providers = input.providers.map(validateAndFreeze);
  const byId = new Map<string, RegisteredProvider>();
  for (const provider of providers) {
    if (byId.has(provider.providerId)) {
      throw new GatewayConfigError(`duplicate providerId ${JSON.stringify(provider.providerId)}.`);
    }
    byId.set(provider.providerId, provider);
  }
  const allowed = new Set(
    input.egressAllowlist.map((entry) => requireNonEmptyString(entry, "egressAllowlist entry").toLowerCase()),
  );

  return {
    providers: Object.freeze(providers),
    getProvider(providerId: string): RegisteredProvider | undefined {
      return byId.get(providerId);
    },
    getModel(providerId: string, modelId: string): ProviderModelRegistration | undefined {
      return byId.get(providerId)?.models.find((model) => model.modelId === modelId);
    },
    isHostAllowed(host: string): boolean {
      return typeof host === "string" && allowed.has(host.toLowerCase());
    },
  };
}
