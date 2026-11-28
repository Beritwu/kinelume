// ACR-SCENE-STUDIO-001: Small JSON helpers shared by the logic.
// Ids may legally be `__proto__` or `constructor` (FP52's id pattern allows them), so
// nothing here indexes a plain object with an id: ids go through Map, and own
// properties are written with defineProperty.

export type Json = unknown;

export const EPS = 1e-9;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

export function getOwn(obj: Record<string, unknown>, key: string): unknown {
  return hasOwn(obj, key) ? obj[key] : undefined;
}

export function setOwn(obj: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(obj, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

export function deleteOwn(obj: Record<string, unknown>, key: string): void {
  if (hasOwn(obj, key)) {
    delete obj[key];
  }
}

/** Deep clone of plain JSON that preserves an own `__proto__` key. */
export function clone<T>(value: T): T {
  return structuredClone(value);
}

/** Deep equality for plain JSON with a numeric epsilon (vectors compare as a whole). */
export function deepEqual(a: unknown, b: unknown, eps = EPS): boolean {
  if (typeof a === "number" && typeof b === "number") {
    return a === b || Math.abs(a - b) <= eps;
  }
  if (a === b) {
    return true;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqual(a[i], b[i], eps)) {
        return false;
      }
    }
    return true;
  }
  if (isRecord(a) && isRecord(b)) {
    const ka = Object.keys(a).filter((k) => a[k] !== undefined);
    const kb = Object.keys(b).filter((k) => b[k] !== undefined);
    if (ka.length !== kb.length) {
      return false;
    }
    for (const k of ka) {
      if (!hasOwn(b, k) || !deepEqual(a[k], b[k], eps)) {
        return false;
      }
    }
    return true;
  }
  return false;
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && !Object.is(value, -0);
}

/** True iff the value (recursively) holds only finite numbers (excluding `-0`) where numbers occur. */
export function allFinite(value: unknown): boolean {
  if (typeof value === "number") {
    return Number.isFinite(value) && !Object.is(value, -0);
  }
  if (Array.isArray(value)) {
    return value.every(allFinite);
  }
  if (isRecord(value)) {
    return Object.values(value).every(allFinite);
  }
  return true;
}
