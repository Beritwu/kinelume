// N10-04-e2e-security-invariant-regression — JSON-RPC stdio client.
//
// Authority: docs/construction/N10-integration-closure/
//   N10-04-e2e-security-invariant-regression.md §9/§10 — every assertion is made
//   from the assembled process's *external observable* JSON-RPC behavior; the
//   suite never imports an N09 security module directly.
//
// The framing is the MCP stdio framing the N10-01 process entry
// (`serveStdioJsonRpc`) implements: one JSON object per newline-terminated line.
import { PassThrough } from "node:stream";

/** A JSON-RPC 2.0 error object. */
export interface RpcError {
  readonly code: number;
  readonly message: string;
  readonly data?: unknown;
}

/** A JSON-RPC 2.0 response (only the fields this suite reads). */
export interface RpcResponse {
  readonly jsonrpc: "2.0";
  readonly id: string | number | null;
  readonly result?: unknown;
  readonly error?: RpcError;
}

/** A minimal newline-framed JSON-RPC client over a `PassThrough` pair. */
export interface RpcClient {
  readonly input: PassThrough;
  readonly output: PassThrough;
  request(method: string, params?: unknown): Promise<RpcResponse>;
  notify(method: string, params?: unknown): void;
}

export function createRpcClient(): RpcClient {
  const input = new PassThrough();
  const output = new PassThrough();
  let buffer = "";
  let nextId = 1;
  const pending = new Map<number, (response: RpcResponse) => void>();

  output.on("data", (chunk: Buffer | string) => {
    buffer += chunk.toString("utf8");
    let index = buffer.indexOf("\n");
    while (index !== -1) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      index = buffer.indexOf("\n");
      if (line.trim().length === 0) {
        continue;
      }
      const message = JSON.parse(line) as RpcResponse;
      if (typeof message.id === "number") {
        const resolve = pending.get(message.id);
        if (resolve !== undefined) {
          pending.delete(message.id);
          resolve(message);
        }
      }
    }
  });

  return {
    input,
    output,
    request(method, params) {
      const id = nextId;
      nextId += 1;
      const promise = new Promise<RpcResponse>((resolve) => {
        pending.set(id, resolve);
      });
      input.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      return promise;
    },
    notify(method, params) {
      input.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
    },
  };
}

/** Unwrap a JSON-RPC `result`, throwing on a protocol-level error. */
export function resultOf<T>(response: RpcResponse): T {
  if (response.error !== undefined) {
    throw new Error(`JSON-RPC error ${response.error.code}: ${response.error.message}`);
  }
  return response.result as T;
}

/** The decoded MCP `tools/call` result envelope. */
export interface ToolCallOutcome {
  readonly isError: boolean;
  readonly text: string;
  readonly parsed: unknown;
}

/**
 * Decode one `tools/call` response into the frozen N08 outcome envelope. The
 * outcome is serialized verbatim into a single text content block by the N10-01
 * dispatcher, so `parsed` is the exact `ToolCallOutcome` the gateway produced.
 */
export function toolCallOutcome(response: RpcResponse): ToolCallOutcome {
  const result = resultOf<{ content: readonly { type: string; text: string }[]; isError?: boolean }>(
    response,
  );
  const block = result.content[0];
  const text = block?.text ?? "";
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = text;
  }
  return { isError: result.isError === true, text, parsed };
}

/** The machine `code` of a failed tool-call outcome, or `undefined`. */
export function outcomeCode(outcome: ToolCallOutcome): string | undefined {
  if (
    typeof outcome.parsed === "object" &&
    outcome.parsed !== null &&
    "code" in outcome.parsed &&
    typeof (outcome.parsed as { code: unknown }).code === "string"
  ) {
    return (outcome.parsed as { code: string }).code;
  }
  return undefined;
}

/** One model-visible tool descriptor as serialized in `tools/list` (partial). */
export interface ToolListing {
  readonly name: string;
  readonly description?: string;
  readonly inputSchema: {
    readonly type?: unknown;
    readonly additionalProperties?: unknown;
    readonly properties?: Readonly<Record<string, unknown>>;
    readonly required?: readonly string[];
  };
  readonly _meta?: { readonly ui?: { readonly visibility?: readonly string[] } };
}

/** Decode the frozen `tools/list` payload. */
export function listToolsPayload(response: RpcResponse): readonly ToolListing[] {
  const result = resultOf<{ tools?: readonly ToolListing[] }>(response);
  return result.tools ?? [];
}
