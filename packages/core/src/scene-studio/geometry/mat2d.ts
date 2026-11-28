// ACR-SCENE-STUDIO-001: ST-02 mat2d.
// Matrix = [a, b, c, d, e, f] meaning x' = a*x + c*y + e, y' = b*x + d*y + f
// (the same layout as FP52's SceneMatrix).

export type Mat2d = readonly [number, number, number, number, number, number];
export type Vec2 = readonly [number, number];

export const identity: Mat2d = [1, 0, 0, 1, 0, 0];

/** `multiply(m, n)` applies n first, then m (m * n). */
export function multiply(m: Mat2d, n: Mat2d): Mat2d {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

export function det(m: Mat2d): number {
  return m[0] * m[3] - m[1] * m[2];
}

/** Returns null for a singular (or non-finite) matrix. */
export function inverse(m: Mat2d, eps = 1e-12): Mat2d | null {
  const d = det(m);
  if (!Number.isFinite(d) || Math.abs(d) <= eps) {
    return null;
  }
  const a = m[3] / d;
  const b = -m[1] / d;
  const c = -m[2] / d;
  const dd = m[0] / d;
  return [a, b, c, dd, -(a * m[4] + c * m[5]), -(b * m[4] + dd * m[5])];
}

export function apply(m: Mat2d, p: Vec2): Vec2 {
  return [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]];
}

/** Linear part only (no translation): for displacements. */
export function applyVec(m: Mat2d, v: Vec2): Vec2 {
  return [m[0] * v[0] + m[2] * v[1], m[1] * v[0] + m[3] * v[1]];
}

export function translate(tx: number, ty: number): Mat2d {
  return [1, 0, 0, 1, tx, ty];
}

export function rotate(radians: number): Mat2d {
  const c = Math.cos(radians);
  const s = Math.sin(radians);
  return [c, s, -s, c, 0, 0];
}

export function scale(sx: number, sy: number): Mat2d {
  return [sx, 0, 0, sy, 0, 0];
}

/** T(position) * R(rotation) * S(scale) * T(-anchor): the usual layer matrix. */
export function fromTRS(
  position: Vec2,
  rotationRadians: number,
  scaleXY: Vec2,
  anchor: Vec2 = [0, 0],
): Mat2d {
  return multiply(
    multiply(translate(position[0], position[1]), rotate(rotationRadians)),
    multiply(scale(scaleXY[0], scaleXY[1]), translate(-anchor[0], -anchor[1])),
  );
}

export interface Decomposed {
  readonly translation: Vec2;
  readonly rotation: number;
  readonly scale: Vec2;
}

/**
 * Decompose a TRS matrix (no skew). Rotation uses `atan2`, never `acos`, so it is
 * exact for tiny angles. A negative determinant is reported as a negative scale y.
 */
export function decompose(m: Mat2d): Decomposed {
  const sx = Math.hypot(m[0], m[1]);
  const rotation = Math.atan2(m[1], m[0]);
  const sy = det(m) < 0 ? -Math.hypot(m[2], m[3]) : Math.hypot(m[2], m[3]);
  return { translation: [m[4], m[5]], rotation, scale: [sx, sy] };
}
