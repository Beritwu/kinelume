// N05-04 §10 tests — I-5 network binding guard (fails closed).
// N09-03 §10 test 4 — the production kinocut transport is local stdio, so the
// `export-ffmpeg → kinocut` call never traverses an unauthenticated network port.
import { describe, expect, it } from "vitest";

import { createStdioKinocutTransport } from "./kinocut-transport.js";
import { assertSecureNetworkBinding } from "./network-binding.js";

describe("assertSecureNetworkBinding (I-5)", () => {
  it("accepts a loopback binding with an auth token", () => {
    expect(() =>
      assertSecureNetworkBinding({ host: "127.0.0.1", authToken: "secret" }),
    ).not.toThrow();
  });

  it("rejects bind-all hosts", () => {
    for (const host of ["0.0.0.0", "::", "*"]) {
      expect(() =>
        assertSecureNetworkBinding({ host, authToken: "secret" }),
      ).toThrow(/I-5/);
    }
  });

  it("rejects a non-loopback host", () => {
    expect(() =>
      assertSecureNetworkBinding({ host: "10.0.0.5", authToken: "secret" }),
    ).toThrow(/loopback/);
  });

  it("rejects a missing or empty auth token", () => {
    expect(() => assertSecureNetworkBinding({ host: "127.0.0.1" })).toThrow(/auth/);
    expect(() =>
      assertSecureNetworkBinding({ host: "127.0.0.1", authToken: "" }),
    ).toThrow(/auth/);
  });

  it("rejects a CORS wildcard", () => {
    expect(() =>
      assertSecureNetworkBinding({
        host: "127.0.0.1",
        authToken: "secret",
        cors: "*",
      }),
    ).toThrow(/CORS/);
  });
});

describe("kinocut transport default is local stdio (N09-03 §10 test 4)", () => {
  it("describes a stdio-cli transport with no host/port/CORS surface", () => {
    const transport = createStdioKinocutTransport({ command: "kino" });
    const descriptor = transport.describe();
    expect(descriptor).toEqual({ kind: "stdio-cli", command: "kino" });
    expect(descriptor).not.toHaveProperty("host");
    expect(descriptor).not.toHaveProperty("port");
    expect(descriptor).not.toHaveProperty("cors");
  });
});
