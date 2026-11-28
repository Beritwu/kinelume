// ACR-SCENE-STUDIO-001: ST-02 mat2d tests (spec Given/When/Then).
import { describe, expect, it } from "vitest";
import {
  apply,
  applyVec,
  decompose,
  det,
  fromTRS,
  identity,
  inverse,
  multiply,
  rotate,
  scale,
  translate,
} from "./mat2d.js";
import type { Mat2d } from "./mat2d.js";

const close = (a: readonly number[], b: readonly number[], eps = 1e-9): void => {
  expect(a.length).toBe(b.length);
  a.forEach((x, i) => expect(Math.abs(x - b[i]!)).toBeLessThanOrEqual(eps));
};

describe("ST-02 mat2d", () => {
  it("composes translate and rotate in the documented order (n first, then m)", () => {
    const m = multiply(translate(10, 0), rotate(Math.PI / 2));
    close(apply(m, [1, 0]), [10, 1]);
  });

  it("maps local to world through a parent T(100,50)·R90·S(2,2) and world displacement back to local", () => {
    const parent = multiply(multiply(translate(100, 50), rotate(Math.PI / 2)), scale(2, 2));
    close(apply(parent, [10, 0]), [100, 70]);
    const inv = inverse(parent);
    expect(inv).not.toBeNull();
    close(applyVec(inv as Mat2d, [0, 20]), [10, 0]);
  });

  it("a mirrored parent S(-1,1) flips dx and has a negative determinant", () => {
    const parent = scale(-1, 1);
    expect(det(parent)).toBeLessThan(0);
    close(applyVec(inverse(parent) as Mat2d, [5, 0]), [-5, 0]);
  });

  it("multiply(M, inverse(M)) is the identity; a singular matrix has no inverse", () => {
    const m = fromTRS([12, -7], 0.7, [2, 3], [4, 5]);
    close(multiply(m, inverse(m) as Mat2d), identity);
    expect(inverse([1, 2, 2, 4, 0, 0])).toBeNull();
    expect(inverse([0, 0, 0, 0, 5, 5])).toBeNull();
    expect(inverse([Number.NaN, 0, 0, 1, 0, 0])).toBeNull();
  });

  it("decompose(fromTRS) round-trips, including tiny and near-pi rotations (atan2, not acos)", () => {
    for (const rot of [0, 1e-9, Math.PI / 2, Math.PI - 1e-9, -Math.PI / 2]) {
      const m = fromTRS([3, 4], rot, [2, 3], [0, 0]);
      const d = decompose(m);
      expect(Math.abs(d.rotation - rot)).toBeLessThan(1e-12);
      close(d.scale, [2, 3], 1e-12);
      close(d.translation, [3, 4]);
    }
  });

  it("a mirrored TRS reports a negative scale y and still reproduces the matrix", () => {
    const m = fromTRS([0, 0], 0.4, [2, -3]);
    const d = decompose(m);
    expect(d.scale[1]).toBeLessThan(0);
    close(fromTRS(d.translation, d.rotation, d.scale), m, 1e-12);
  });

  it("multiplication is associative", () => {
    const a = fromTRS([1, 2], 0.3, [1.5, 2]);
    const b = fromTRS([-3, 8], 1.1, [0.5, 0.75]);
    const c = fromTRS([7, -1], -0.4, [3, 1]);
    close(multiply(multiply(a, b), c), multiply(a, multiply(b, c)), 1e-9);
  });
});
