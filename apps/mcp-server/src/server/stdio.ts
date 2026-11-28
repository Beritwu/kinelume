// N10-01-e2e-vertical-slice-wiring — MCP stdio transport binding.
//
// Authority:
//   - docs/construction/N10-integration-closure/N10-01-e2e-vertical-slice-wiring.md
//     §6.1/§6.4 (a single stdio JSON-RPC entry with a minimal lifecycle).
//   - docs/construction/ARCHITECTURE.md §3 I-5 (network default loopback) and
//     `apps/mcp-server/src/security/network-binding.ts`: the V1 gateway owns NO
//     network socket — the host process holds the stdio pipe. This module never
//     opens a listener, a port or a CORS surface.
//
// The transport is intentionally trivial: newline-delimited JSON-RPC 2.0 frames
// over a pair of streams (default `process.stdin`/`process.stdout`), which is the
// MCP stdio framing. It performs no dispatch of its own; every frame is handed to
// the N10-01 `JsonRpcDispatcher`.
import type { Readable, Writable } from "node:stream";

import type { JsonRpcDispatcher } from "./jsonrpc.js";

/** Options for {@link serveStdioJsonRpc}. */
export interface StdioServerOptions {
  readonly dispatcher: JsonRpcDispatcher;
  /** Input stream; defaults to `process.stdin`. */
  readonly input?: Readable;
  /** Output stream; defaults to `process.stdout`. */
  readonly output?: Writable;
  /** Called once the input stream ends and the server stops. */
  readonly onClose?: () => void;
}

/** A running stdio server handle. */
export interface StdioServer {
  /** Resolves when the input stream ends (host shutdown) or {@link stop} is called. */
  readonly closed: Promise<void>;
  /** Stop reading and detach listeners. Idempotent. */
  stop(): void;
  /** True after {@link stop} / input end. */
  readonly stopped: boolean;
}

/**
 * Bind the dispatcher to a stdio stream pair.
 *
 * Responses are written as one JSON object per line. A request that produced no
 * response (a notification) writes nothing. Back-pressure is surfaced through
 * the returned `closed` promise used by the process entry (`main.ts`).
 */
export function serveStdioJsonRpc(options: StdioServerOptions): StdioServer {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;

  let stopped = false;
  let resolveClosed: () => void = () => undefined;
  const closed = new Promise<void>((resolve) => {
    resolveClosed = resolve;
  });

  const finish = (): void => {
    if (stopped) {
      return;
    }
    stopped = true;
    input.off("data", onData);
    input.off("end", finish);
    input.off("close", finish);
    options.onClose?.();
    resolveClosed();
  };

  const write = (response: unknown): void => {
    output.write(`${JSON.stringify(response)}\n`);
  };

  const onLine = async (line: string): Promise<void> => {
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      return;
    }
    const response = await options.dispatcher.handleRaw(trimmed);
    if (response !== null) {
      write(response);
    }
  };

  let buffer = "";
  const onData = (chunk: Buffer | string): void => {
    buffer += chunk.toString("utf8");
    let newlineIndex = buffer.indexOf("\n");
    while (newlineIndex !== -1) {
      const line = buffer.slice(0, newlineIndex);
      buffer = buffer.slice(newlineIndex + 1);
      void onLine(line);
      newlineIndex = buffer.indexOf("\n");
    }
  };

  input.on("data", onData);
  input.on("end", finish);
  input.on("close", finish);

  // Allow the host to exit when only the stdio pipes remain.
  input.resume();

  return {
    closed,
    get stopped() {
      return stopped;
    },
    stop: finish,
  };
}
