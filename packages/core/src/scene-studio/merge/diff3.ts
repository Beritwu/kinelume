// ACR-SCENE-STUDIO-001: ST-05 list merge: an LCS-based diff3 over id
// lists, written from the algorithm (hunks of each side against the base, cluster
// overlapping hunks, apply non-overlapping ones, three-way compare overlapping ones).
// No third-party diff3 code was read or copied.

interface Hunk {
  /** Replaces base[start, end) with `lines`. */
  readonly start: number;
  readonly end: number;
  readonly lines: readonly string[];
}

/** Matched index pairs of a longest common subsequence of `a` and `b`. */
function lcsPairs(a: readonly string[], b: readonly string[]): [number, number][] {
  const n = a.length;
  const m = b.length;
  const table = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      table[i]![j] =
        a[i] === b[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
    }
  }
  const pairs: [number, number][] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      pairs.push([i, j]);
      i += 1;
      j += 1;
    } else if (table[i + 1]![j]! >= table[i]![j + 1]!) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return pairs;
}

function hunksOf(base: readonly string[], other: readonly string[]): Hunk[] {
  const pairs = lcsPairs(base, other);
  const hunks: Hunk[] = [];
  let bi = 0;
  let oi = 0;
  for (const [pb, po] of [...pairs, [base.length, other.length] as [number, number]]) {
    if (pb > bi || po > oi) {
      hunks.push({ start: bi, end: pb, lines: other.slice(oi, po) });
    }
    bi = pb + 1;
    oi = po + 1;
  }
  return hunks;
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

/** Rebuild one side's content over base[lo, hi) from that side's hunks inside it. */
function sideOver(
  base: readonly string[],
  hunks: readonly Hunk[],
  lo: number,
  hi: number,
): string[] {
  const out: string[] = [];
  let pos = lo;
  for (const h of hunks) {
    if (h.start < lo || h.end > hi) {
      continue;
    }
    out.push(...base.slice(pos, h.start), ...h.lines);
    pos = h.end;
  }
  out.push(...base.slice(pos, hi));
  return out;
}

export interface Diff3Result {
  readonly merged: string[];
  /** Hunks both sides changed differently: theirs kept. */
  readonly hardConflicts: number;
  /** Touching hunks (one ends where the other starts): both applied, flagged. */
  readonly softConflicts: number;
}

/**
 * Three-way merge of id lists. `theirs` wins an unresolvable overlap. The result can
 * contain moved ids twice or miss ids; callers run the presence/dedupe post-pass.
 */
export function diff3Merge(
  base: readonly string[],
  theirs: readonly string[],
  mine: readonly string[],
): Diff3Result {
  const ht = hunksOf(base, theirs);
  const hm = hunksOf(base, mine);
  const all = [
    ...ht.map((h) => ({ h, side: "t" as const })),
    ...hm.map((h) => ({ h, side: "m" as const })),
  ].sort((x, y) => x.h.start - y.h.start || x.h.end - y.h.end || (x.side < y.side ? -1 : 1));
  const merged: string[] = [];
  let hard = 0;
  let soft = 0;
  let pos = 0;
  let i = 0;
  while (i < all.length) {
    const first = all[i]!;
    // Cluster: transitive overlap. A later hunk joins when it starts inside the cluster,
    // or when it is an insertion at the same point as an insertion already in it.
    let hi = first.h.end;
    let j = i + 1;
    let hasT = first.side === "t";
    let hasM = first.side === "m";
    const insertionAt = (point: number, upTo: number): boolean =>
      all.slice(i, upTo).some((c) => c.h.start === c.h.end && c.h.start === point);
    while (j < all.length) {
      const next = all[j]!;
      const overlaps =
        next.h.start < hi ||
        (next.h.start === hi && next.h.end === next.h.start && insertionAt(hi, j));
      if (!overlaps) {
        break;
      }
      hi = Math.max(hi, next.h.end);
      hasT = hasT || next.side === "t";
      hasM = hasM || next.side === "m";
      j += 1;
    }
    const lo = first.h.start;
    merged.push(...base.slice(pos, lo));
    const cluster = all.slice(i, j);
    const tPart = sideOver(
      base,
      cluster.filter((c) => c.side === "t").map((c) => c.h),
      lo,
      hi,
    );
    const mPart = sideOver(
      base,
      cluster.filter((c) => c.side === "m").map((c) => c.h),
      lo,
      hi,
    );
    const bPart = base.slice(lo, hi);
    if (hasT && !hasM) {
      merged.push(...tPart);
    } else if (hasM && !hasT) {
      merged.push(...mPart);
    } else if (sameList(tPart, mPart)) {
      merged.push(...tPart);
    } else if (sameList(tPart, bPart)) {
      merged.push(...mPart);
    } else if (sameList(mPart, bPart)) {
      merged.push(...tPart);
    } else {
      hard += 1;
      merged.push(...tPart);
    }
    // A hunk of one side that starts exactly where a non-empty hunk of the other side
    // ended is "adjacent": both apply and the pair is flagged as a soft conflict.
    const nextHunk = all[j];
    if (
      nextHunk !== undefined &&
      nextHunk.h.start === hi &&
      hi > lo &&
      nextHunk.side !== cluster[cluster.length - 1]!.side
    ) {
      soft += 1;
    }
    pos = hi;
    i = j;
  }
  merged.push(...base.slice(pos));
  return { merged, hardConflicts: hard, softConflicts: soft };
}
