// N05-04 §10 tests — path policy (I-3 defense layer).
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ExportError } from "./errors.js";
import {
  __SENSITIVE_ROOTS,
  assertNoSelfOverwrite,
  assertProducedArtifact,
  createPathPolicy,
  validateInputPath,
  validateOutputPath,
} from "./paths.js";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "n05-04-paths-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function expectPathRejected(fn: () => unknown): void {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(ExportError);
  expect((caught as ExportError).code).toBe("PATH_REJECTED");
}

describe("createPathPolicy", () => {
  it("rejects an empty root list and non-existent roots", () => {
    expectPathRejected(() => createPathPolicy([]));
    expectPathRejected(() => createPathPolicy([join(root, "missing")]));
  });

  it("rejects relative roots", () => {
    expectPathRejected(() => createPathPolicy(["relative/dir"]));
  });
});

describe("validateInputPath", () => {
  it("rejects a literal .. segment", () => {
    const policy = createPathPolicy([root]);
    expectPathRejected(() => validateInputPath(policy, `${root}${sep}..${sep}x.mp4`));
  });

  it("rejects a relative path", () => {
    const policy = createPathPolicy([root]);
    expectPathRejected(() => validateInputPath(policy, "in.mp4"));
  });

  it("rejects a missing file", () => {
    const policy = createPathPolicy([root]);
    expectPathRejected(() => validateInputPath(policy, join(root, "nope.mp4")));
  });

  it("rejects a path outside every allowed root", () => {
    const policy = createPathPolicy([root]);
    expectPathRejected(() => validateInputPath(policy, join(tmpdir(), "n05-04-outside.mp4")));
  });

  it("accepts and canonicalizes an in-root file", () => {
    const file = join(root, "in.mp4");
    writeFileSync(file, "x");
    const policy = createPathPolicy([root]);
    const real = validateInputPath(policy, file);
    expect(existsSync(real)).toBe(true);
    expect(real).toContain("in.mp4");
  });

  it.skipIf(process.platform !== "win32" && !existsSync("/etc/hostname"))(
    "rejects a path inside a sensitive directory",
    () => {
      const sensitive = __SENSITIVE_ROOTS[0];
      const candidate = process.platform === "win32" ? "C:\\Windows\\notepad.exe" : "/etc/hostname";
      if (!sensitive || !existsSync(candidate)) return;
      const policy = createPathPolicy([sensitive]);
      expectPathRejected(() => validateInputPath(policy, candidate));
    },
  );

  it("rejects a symlinked input when symlinks are available", () => {
    const target = join(root, "target.mp4");
    writeFileSync(target, "x");
    const link = join(root, "link.mp4");
    try {
      symlinkSync(target, link);
    } catch {
      return; // symlink creation not permitted in this environment
    }
    const policy = createPathPolicy([root]);
    expectPathRejected(() => validateInputPath(policy, link));
  });
});

describe("validateOutputPath", () => {
  it("rejects a literal .. segment", () => {
    const policy = createPathPolicy([root]);
    expectPathRejected(() => validateOutputPath(policy, `${root}${sep}..${sep}out.mp4`));
  });

  it("rejects a missing parent directory", () => {
    const policy = createPathPolicy([root]);
    expectPathRejected(() => validateOutputPath(policy, join(root, "missing", "out.mp4")));
  });

  it("accepts a not-yet-existing output under an allowed root", () => {
    const policy = createPathPolicy([root], ["mp4"]);
    const real = validateOutputPath(policy, join(root, "out.mp4"));
    expect(real).toContain("out.mp4");
  });

  it("rejects an output type absent from the explicit whitelist (default deny)", () => {
    const policy = createPathPolicy([root], ["mp4"]);
    expectPathRejected(() => validateOutputPath(policy, join(root, "out.exe")));
  });

  it("rejects every output type when no whitelist is declared", () => {
    const policy = createPathPolicy([root]);
    expectPathRejected(() => validateOutputPath(policy, join(root, "out.mp4")));
  });
});

describe("assertNoSelfOverwrite", () => {
  it("rejects an output equal to one of its inputs", () => {
    const file = join(root, "in.mp4");
    writeFileSync(file, "x");
    expectPathRejected(() => assertNoSelfOverwrite(file, [file]));
  });

  it("accepts distinct paths", () => {
    expect(() =>
      assertNoSelfOverwrite(join(root, "out.mp4"), [join(root, "in.mp4")]),
    ).not.toThrow();
  });
});

// FP30-FIX-02 §6 item 9 / §10 item 4 — a DANGLING link must be rejected. Pre-fix
// `assertNotSymlink` returned early on `!existsSync`, which a dangling link passes.
describe("FP30-FIX-02 dangling-link rejection", () => {
  it("rejects a dangling directory junction at an output path (no privilege needed)", () => {
    if (process.platform !== "win32") return;
    const link = join(root, "dangling-junction");
    try {
      execFileSync("cmd", ["/c", "mklink", "/J", link, join(root, "does-not-exist-target")], {
        stdio: "ignore",
      });
    } catch {
      return; // junctions unavailable in this environment
    }
    expect(existsSync(link)).toBe(false); // dangling: the target does not exist
    const policy = createPathPolicy([root], ["mp4"]);
    expectPathRejected(() => validateOutputPath(policy, join(link, "out.mp4")));
  });

  it("rejects a dangling file symlink at an output path when symlinks are allowed", () => {
    const link = join(root, "dangling-link.mp4");
    try {
      symlinkSync(join(root, "missing-target.mp4"), link);
    } catch {
      return; // symlink creation not permitted in this environment
    }
    expect(existsSync(link)).toBe(false);
    const policy = createPathPolicy([root], ["mp4"]);
    expectPathRejected(() => validateOutputPath(policy, link));
  });
});

// FP30-FIX-02 §6 item 9(b) — the post-write check removes a link planted at the
// produced path and accepts a real regular file.
describe("assertProducedArtifact", () => {
  it("accepts a real regular file under an allowed root", () => {
    const produced = join(root, "out.mp4");
    writeFileSync(produced, "bytes");
    const policy = createPathPolicy([root], ["mp4"]);
    expect(() => assertProducedArtifact(policy, produced)).not.toThrow();
  });

  it("removes and rejects a symlink planted at the produced path", () => {
    const target = join(root, "target.mp4");
    writeFileSync(target, "bytes");
    const produced = join(root, "out.mp4");
    try {
      symlinkSync(target, produced);
    } catch {
      return; // symlink creation not permitted in this environment
    }
    const policy = createPathPolicy([root], ["mp4"]);
    expectPathRejected(() => assertProducedArtifact(policy, produced));
    expect(existsSync(produced)).toBe(false);
  });

  it("rejects a missing produced file", () => {
    const policy = createPathPolicy([root], ["mp4"]);
    expectPathRejected(() => assertProducedArtifact(policy, join(root, "never-written.mp4")));
  });
});
