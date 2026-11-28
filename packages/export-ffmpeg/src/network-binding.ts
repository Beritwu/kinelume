// N05-04 FFmpeg On-Demand Export — IPC/network binding guard (I-5).
//
// The default transport is local stdio (see `kinocut-transport.ts`), so no
// network endpoint exists. This guard exists so that IF a network transport is
// ever configured, it fails closed unless it is loopback-only, authenticated,
// and not CORS-wildcarded — the I-5 invariant "禁 0.0.0.0、禁 CORS *、禁零认证明文".
import { ExportError } from "./errors.js";

/** A proposed network binding for a kinocut transport. */
export interface NetworkBinding {
  readonly host: string;
  /** Mandatory authentication token; empty/absent is rejected. */
  readonly authToken?: string;
  /** CORS origin allow-list; the wildcard `*` is rejected. */
  readonly cors?: string | readonly string[];
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);

function invalid(message: string): ExportError {
  return new ExportError("INVALID_REQUEST", message);
}

/**
 * Assert a network binding satisfies I-5, throwing otherwise.
 *
 * Rejects: wildcard/bind-all hosts (`0.0.0.0`, `::`, `*`), any non-loopback
 * host, a missing/empty auth token, and CORS `*`.
 */
export function assertSecureNetworkBinding(binding: NetworkBinding): void {
  if (typeof binding.host !== "string" || binding.host.trim().length === 0) {
    throw invalid("network binding host is required");
  }
  const host = binding.host.trim();
  if (host === "0.0.0.0" || host === "::" || host === "*") {
    throw invalid(`network binding must not bind all interfaces (I-5): ${host}`);
  }
  if (!LOOPBACK_HOSTS.has(host)) {
    throw invalid(`network binding must be loopback-only (I-5): ${host}`);
  }
  if (typeof binding.authToken !== "string" || binding.authToken.length === 0) {
    throw invalid("network binding must carry a non-empty auth token (I-5)");
  }
  const cors = binding.cors;
  const corsList =
    typeof cors === "string" ? [cors] : Array.isArray(cors) ? cors : [];
  if (corsList.includes("*")) {
    throw invalid("network binding must not use CORS wildcard (I-5)");
  }
}
