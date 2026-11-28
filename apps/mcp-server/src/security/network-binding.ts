// N09-03-ipc-network-loopback-auth — gateway transport binding guard (I-5).
//
// Authority: ARCHITECTURE.md §3 I-5 ("IPC/网络默认回环 + 强制认证：禁 0.0.0.0、
// 禁 CORS *、禁零认证明文 socket") and N09-03 §6.1-§6.3 / §12.
//
// Audit result (see docs/construction/proof/N09-03.md): the V1 gateway has NO
// network listener. `apps/mcp-server` is a library reached over the MCP stdio
// transport (the owning process holds the pipe), and every child process it
// orchestrates (kinocut via `@motion/export-ffmpeg`, Chrome via
// `@motion/renderer-native`) is local. The I-5 network surface is therefore
// absent by construction: no host, no port, no CORS, no anonymous socket.
//
// This module is the fail-closed seam for the one thing that could reintroduce
// that surface: a future network transport binding. It mirrors the guard already
// shipped for the kinocut transport in `@motion/export-ffmpeg`
// (`packages/export-ffmpeg/src/network-binding.ts`) so the I-5 rule has a single
// shape on both sides of the export channel.
import { GatewayToolError } from "../gateway/errors.js";

/** How the gateway is reachable. `stdio` owns no network socket at all. */
export type GatewayTransport = "stdio" | "network";

/** A proposed gateway transport binding. */
export interface GatewayBinding {
  readonly transport: GatewayTransport;
  /** Loopback host; present only for a network transport (I-5). */
  readonly host?: string;
  /** Mandatory authentication credential for a network transport; never empty. */
  readonly authToken?: string;
  /** CORS origin allow-list; the wildcard `*` is rejected. */
  readonly cors?: string | readonly string[];
}

/** Hosts that count as loopback (node §6.1). */
export const LOOPBACK_HOSTS = ["127.0.0.1", "::1", "localhost"] as const;

/** Hosts that bind every interface and are always rejected (AC#1). */
export const BIND_ALL_HOSTS = ["0.0.0.0", "::", "*"] as const;

/** Environment variable that would request a non-default transport kind. */
export const GATEWAY_TRANSPORT_ENV = "MOTION_MCP_GATEWAY_TRANSPORT";
/** Environment variable for the network host (only meaningful with `network`). */
export const GATEWAY_HOST_ENV = "MOTION_MCP_GATEWAY_HOST";
/** Environment variable for the network auth token (only meaningful with `network`). */
export const GATEWAY_AUTH_TOKEN_ENV = "MOTION_MCP_GATEWAY_AUTH_TOKEN";
/** Environment variable for a comma-separated CORS allow-list. */
export const GATEWAY_CORS_ENV = "MOTION_MCP_GATEWAY_CORS";

/**
 * The V1 default gateway binding: MCP over stdio. The declared host is the
 * loopback sentinel `127.0.0.1` (there is no port and no listener), so the
 * default never binds `0.0.0.0` regardless of the environment (AC#1/AC#2).
 */
export const DEFAULT_GATEWAY_BINDING: GatewayBinding = Object.freeze({
  transport: "stdio",
  host: "127.0.0.1",
  cors: [],
});

/**
 * Resolve the gateway binding for the current environment.
 *
 * With no relevant environment variable the result is {@link DEFAULT_GATEWAY_BINDING}
 * (stdio + loopback). An environment override can only ever *select* a network
 * transport; it never widens a safe default, and a network selection missing a
 * loopback host or auth token is left un-secure so {@link assertSecureGatewayBinding}
 * rejects it (fail-closed) rather than silently binding all interfaces.
 */
export function resolveGatewayBinding(
  env: Readonly<Record<string, string | undefined>> = process.env,
): GatewayBinding {
  const requested = env[GATEWAY_TRANSPORT_ENV]?.trim().toLowerCase();
  if (requested !== "network") {
    return DEFAULT_GATEWAY_BINDING;
  }
  const host = env[GATEWAY_HOST_ENV]?.trim();
  const authToken = env[GATEWAY_AUTH_TOKEN_ENV];
  const corsRaw = env[GATEWAY_CORS_ENV]?.trim();
  const cors =
    corsRaw === undefined || corsRaw.length === 0
      ? undefined
      : corsRaw
          .split(",")
          .map((entry) => entry.trim())
          .filter((entry) => entry.length > 0);
  return {
    transport: "network",
    ...(host !== undefined && host.length > 0 ? { host } : {}),
    ...(authToken !== undefined ? { authToken } : {}),
    ...(cors !== undefined ? { cors } : {}),
  };
}

function insecure(message: string): GatewayToolError {
  return new GatewayToolError("insecure-network-binding", message);
}

/**
 * Assert a gateway binding satisfies I-5, throwing otherwise.
 *
 * Always rejects a bind-all host (`0.0.0.0`/`::`/`*`). A `stdio` transport has
 * no network surface (node §6.4: stdio is loopback-equivalent) and is otherwise
 * accepted. A `network` transport must be loopback-only, carry a non-empty auth
 * token, and must not use the CORS wildcard (AC#1/AC#3/AC#4).
 */
export function assertSecureGatewayBinding(binding: GatewayBinding): void {
  const host = binding.host?.trim();
  if (host !== undefined && (BIND_ALL_HOSTS as readonly string[]).includes(host)) {
    throw insecure(`gateway binding must not bind all interfaces (I-5): ${host}`);
  }
  if (binding.transport === "stdio") {
    return;
  }
  if (host === undefined || host.length === 0) {
    throw insecure("network gateway binding requires a loopback host (I-5)");
  }
  if (!(LOOPBACK_HOSTS as readonly string[]).includes(host)) {
    throw insecure(`network gateway binding must be loopback-only (I-5): ${host}`);
  }
  if (typeof binding.authToken !== "string" || binding.authToken.length === 0) {
    throw insecure("network gateway binding requires a non-empty auth token (I-5)");
  }
  const corsList =
    typeof binding.cors === "string"
      ? [binding.cors]
      : Array.isArray(binding.cors)
        ? binding.cors
        : [];
  if (corsList.includes("*")) {
    throw insecure("network gateway binding must not use CORS wildcard (I-5)");
  }
}

/**
 * Assert a tool call carries an authenticated session identity (I-5 connection
 * layer). The gateway has no anonymous/shared default: an empty `projectId` or
 * `headRevisionId` credential is rejected before any facade call. Identity
 * *isolation* on an already-authenticated connection is N09-07's concern; this
 * checks only that the connection is not credential-less (node §6.3).
 */
export function assertAuthenticatedGatewayCall(ctx: {
  readonly projectId?: string;
  readonly headRevisionId?: string;
}): void {
  const projectId = typeof ctx.projectId === "string" ? ctx.projectId.trim() : "";
  const headRevisionId = typeof ctx.headRevisionId === "string" ? ctx.headRevisionId.trim() : "";
  if (projectId.length === 0 || headRevisionId.length === 0) {
    throw new GatewayToolError(
      "unauthenticated",
      "gateway call requires an authenticated session (projectId + headRevisionId) (I-5)",
    );
  }
}
