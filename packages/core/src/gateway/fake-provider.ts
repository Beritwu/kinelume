// FP47-external-model-gateway-core — local fake provider server (test double).
//
// A real `node:http` server bound to an ephemeral loopback port. It stands in
// for a provider ONLY to drive the gateway's refusal/limit paths (node §10,
// "本地假 provider 服务器仅用于负例路径"): host-not-allowlisted, oversize
// response, timeout, identity mismatch, and — because no real external request
// may be made and no real provider exists — the shaped success/error replies the
// accounting paths need. It records every request and connection count so a test
// can assert "zero bytes sent" for a pre-socket refusal.
import { createServer, type IncomingHttpHeaders } from "node:http";

/** One request the fake provider received. */
export interface FakeProviderRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Buffer;
}

/** The responder a handler calls to finish a request. */
export type FakeProviderResponder = (
  status: number,
  headers?: Readonly<Record<string, string>>,
  body?: string | Uint8Array,
) => void;

/** The fake provider handle. */
export interface FakeProvider {
  /** `host:port`, the value a registration and the allowlist must carry. */
  readonly host: string;
  /** `http://host:port`, the base URL for a registration's scheme/host. */
  readonly url: string;
  readonly requests: readonly FakeProviderRequest[];
  connectionCount(): number;
  close(): Promise<void>;
}

/** The per-request handler; call `respond` (or never call it to simulate a hang). */
export type FakeProviderHandler = (request: FakeProviderRequest, respond: FakeProviderResponder) => void;

function normalizeHeaders(headers: IncomingHttpHeaders): Record<string, string> {
  const normalized: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    normalized[key.toLowerCase()] = Array.isArray(value) ? value.join(", ") : value;
  }
  return normalized;
}

/** Starts a fake provider on a fresh loopback port. */
export function startFakeProvider(handler: FakeProviderHandler): Promise<FakeProvider> {
  const requests: FakeProviderRequest[] = [];
  let connections = 0;
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const record: FakeProviderRequest = {
        method: req.method ?? "",
        url: req.url ?? "",
        headers: normalizeHeaders(req.headers),
        body: Buffer.concat(chunks),
      };
      requests.push(record);
      handler(record, (status, headers = {}, body = "") => {
        res.writeHead(status, { "content-type": "application/json", ...headers });
        res.end(typeof body === "string" ? body : Buffer.from(body));
      });
    });
  });
  server.on("connection", () => {
    connections += 1;
  });

  return new Promise<FakeProvider>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      const host = `127.0.0.1:${port}`;
      resolve({
        host,
        url: `http://${host}`,
        requests,
        connectionCount: () => connections,
        close: () =>
          new Promise<void>((closeResolve, closeReject) => {
            server.closeAllConnections();
            server.close((error) => (error ? closeReject(error) : closeResolve()));
          }),
      });
    });
  });
}
