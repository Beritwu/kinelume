// N09-03-ipc-network-loopback-auth §10 tests — I-5 gateway binding + auth (fails closed).
import { describe, expect, it } from "vitest";

import type { AgentFacade } from "@motion/core/agent-facade";

import { callTool } from "../gateway/translate/invoke.js";
import {
  assertAuthenticatedGatewayCall,
  assertSecureGatewayBinding,
  DEFAULT_GATEWAY_BINDING,
  resolveGatewayBinding,
} from "./network-binding.js";

describe("§10.1 — apps/mcp-server default listening config is loopback (AC#2)", () => {
  it("defaults to stdio with a loopback host and never 0.0.0.0", () => {
    const binding = resolveGatewayBinding({});
    expect(binding).toEqual(DEFAULT_GATEWAY_BINDING);
    expect(binding.transport).toBe("stdio");
    expect(binding.host).toBe("127.0.0.1");
    expect(binding.host).not.toBe("0.0.0.0");
    expect(() => assertSecureGatewayBinding(binding)).not.toThrow();
  });

  it("never widens a safe default when only an unrelated env var is set", () => {
    const binding = resolveGatewayBinding({ SOME_UNRELATED_VAR: "1" });
    expect(binding.host).toBe("127.0.0.1");
    expect(() => assertSecureGatewayBinding(binding)).not.toThrow();
  });
});

describe("§10.2 — a bind-all / non-loopback network config is rejected (AC#1)", () => {
  it("rejects a 0.0.0.0 host", () => {
    expect(() =>
      assertSecureGatewayBinding({ transport: "network", host: "0.0.0.0", authToken: "s" }),
    ).toThrow(/I-5/);
  });

  it("rejects every bind-all host", () => {
    for (const host of ["0.0.0.0", "::", "*"]) {
      expect(() =>
        assertSecureGatewayBinding({ transport: "network", host, authToken: "s" }),
      ).toThrow(/I-5/);
    }
  });

  it("rejects a non-loopback network host", () => {
    expect(() =>
      assertSecureGatewayBinding({ transport: "network", host: "10.0.0.5", authToken: "s" }),
    ).toThrow(/loopback/);
  });
});

describe("§10.2 — CORS wildcard is rejected (AC#3)", () => {
  it("rejects an Access-Control-Allow-Origin wildcard", () => {
    expect(() =>
      assertSecureGatewayBinding({
        transport: "network",
        host: "127.0.0.1",
        authToken: "s",
        cors: "*",
      }),
    ).toThrow(/CORS/);
  });

  it("accepts an explicit CORS allow-list", () => {
    expect(() =>
      assertSecureGatewayBinding({
        transport: "network",
        host: "127.0.0.1",
        authToken: "s",
        cors: ["https://host.example"],
      }),
    ).not.toThrow();
  });
});

describe("§10.3 — a credential-less connection is rejected (AC#4)", () => {
  it("rejects a network binding without an auth token", () => {
    expect(() =>
      assertSecureGatewayBinding({ transport: "network", host: "127.0.0.1" }),
    ).toThrow(/auth/);
    expect(() =>
      assertSecureGatewayBinding({ transport: "network", host: "127.0.0.1", authToken: "" }),
    ).toThrow(/auth/);
  });

  it("rejects an unauthenticated session context", () => {
    expect(() => assertAuthenticatedGatewayCall({})).toThrow(/authenticated/);
    expect(() =>
      assertAuthenticatedGatewayCall({ projectId: "p1", headRevisionId: "" }),
    ).toThrow(/authenticated/);
    expect(() =>
      assertAuthenticatedGatewayCall({ projectId: "p1", headRevisionId: "r1" }),
    ).not.toThrow();
  });

  it("callTool refuses an unauthenticated call before dispatching any operation", async () => {
    // Updated by FP01 (ACR-FACTORY-FP01-001 §6.1) with recorded rationale: the
    // pre-dispatch session-binding admission reads stored project truth
    // (`readSessionHead`) before a blank head can be classified, so the
    // guarantee this test locks is "no tool operation is dispatched", not
    // "the facade object is never read". The read-only head probe is allowed;
    // no business operation may be touched.
    const dispatchedOperations: string[] = [];
    const facade = new Proxy(
      {},
      {
        get: (_target, property) => {
          if (property === "readSessionHead") {
            return () => "r1";
          }
          dispatchedOperations.push(String(property));
          return () => undefined;
        },
      },
    ) as unknown as AgentFacade;
    const outcome = await callTool(facade, { projectId: "p1", headRevisionId: "" }, "list_shots", {});
    expect(outcome).toMatchObject({ isError: true, code: "unauthenticated" });
    expect(dispatchedOperations).toEqual([]);
  });

  it("a network transport requested by env without credentials is left fail-closed", () => {
    const binding = resolveGatewayBinding({
      MOTION_MCP_GATEWAY_TRANSPORT: "network",
    });
    expect(binding.transport).toBe("network");
    expect(() => assertSecureGatewayBinding(binding)).toThrow(/I-5/);
  });
});
