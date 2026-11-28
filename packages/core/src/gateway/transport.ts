// FP47-external-model-gateway-core — bounded HTTP transport (I-4).
//
// The default transport is a real Node `http`/`https` client with three
// enforced limits: a wall-clock timeout, a response byte ceiling (the response
// is abandoned the instant the ceiling is crossed, so an oversized body is never
// fully buffered or stored), and a request byte ceiling checked by the caller.
// Redirects are never followed (SSRF hardening, I-6): a 3xx is returned as a
// status and the gateway turns it into a refusal, so the host can never change
// under the allowlist. The transport holds no credential of its own; the gateway
// injects the auth header per call.
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import type { ClientRequest, IncomingHttpHeaders } from "node:http";

import { GatewayError } from "./errors.js";

/** One outbound request the transport must perform. */
export interface GatewayTransportRequest {
  readonly url: string;
  readonly method: "POST" | "GET";
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
  readonly timeoutMs: number;
  readonly maxResponseBytes: number;
}

/** The transport's response. */
export interface GatewayTransportResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
}

/** The injectable transport port. */
export interface GatewayTransport {
  send(request: GatewayTransportRequest): Promise<GatewayTransportResponse>;
}

function normalizeHeaders(headers: IncomingHttpHeaders): Record<string, string> {
  const normalized: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) {
      continue;
    }
    normalized[key.toLowerCase()] = Array.isArray(value) ? value.join(", ") : value;
  }
  return normalized;
}

/** The real Node HTTP(S) transport with the I-4 timeout and byte ceilings. */
export function createNodeHttpTransport(): GatewayTransport {
  return {
    send(request: GatewayTransportRequest): Promise<GatewayTransportResponse> {
      return new Promise<GatewayTransportResponse>((resolve, reject) => {
        let settled = false;
        const succeed = (value: GatewayTransportResponse): void => {
          if (settled) return;
          settled = true;
          resolve(value);
        };
        const fail = (error: Error): void => {
          if (settled) return;
          settled = true;
          reject(error);
        };

        let url: URL;
        try {
          url = new URL(request.url);
        } catch (error) {
          fail(new GatewayError("transport_network", `invalid request URL: ${String(error)}`));
          return;
        }
        const isHttps = url.protocol === "https:";
        if (!isHttps && url.protocol !== "http:") {
          fail(new GatewayError("transport_network", `unsupported protocol ${url.protocol}.`));
          return;
        }
        const send = isHttps ? httpsRequest : httpRequest;

        let timedOut = false;
        const timeoutError = (): GatewayError =>
          new GatewayError("transport_timeout", `request timed out after ${request.timeoutMs} ms.`);

        const clientRequest: ClientRequest = send(
          request.url,
          { method: request.method, headers: { ...request.headers }, timeout: request.timeoutMs },
          (response) => {
            const chunks: Buffer[] = [];
            let total = 0;
            let tooLarge = false;
            response.on("data", (chunk: Buffer) => {
              total += chunk.length;
              if (total > request.maxResponseBytes) {
                tooLarge = true;
                fail(
                  new GatewayError(
                    "response_too_large",
                    "response exceeded the configured byte ceiling.",
                  ),
                );
                response.destroy();
                return;
              }
              chunks.push(chunk);
            });
            response.on("end", () => {
              if (tooLarge) {
                fail(
                  new GatewayError(
                    "response_too_large",
                    `response exceeded the ${request.maxResponseBytes} byte ceiling for this provider class.`,
                  ),
                );
                return;
              }
              if (timedOut) {
                fail(timeoutError());
                return;
              }
              succeed({
                status: response.statusCode ?? 0,
                headers: normalizeHeaders(response.headers),
                body: Buffer.concat(chunks),
              });
            });
            response.on("error", (error: Error) => {
              if (tooLarge) {
                fail(
                  new GatewayError(
                    "response_too_large",
                    `response exceeded the ${request.maxResponseBytes} byte ceiling for this provider class.`,
                  ),
                );
                return;
              }
              fail(
                timedOut
                  ? timeoutError()
                  : new GatewayError(
                      "transport_network",
                      `response stream error: ${error.message}`,
                    ),
              );
            });
          },
        );

        const deadline = setTimeout(() => {
          timedOut = true;
          clientRequest.destroy(new Error("total request deadline exceeded"));
        }, request.timeoutMs);
        clientRequest.once("close", () => clearTimeout(deadline));
        clientRequest.on("timeout", () => {
          timedOut = true;
          clientRequest.destroy(new Error("timeout"));
        });
        clientRequest.on("error", (error: Error) => {
          fail(
            timedOut
              ? timeoutError()
              : new GatewayError("transport_network", `request error: ${error.message}`),
          );
        });
        clientRequest.end(Buffer.from(request.body));
      });
    },
  };
}
