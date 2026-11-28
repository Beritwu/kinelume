// N02-04 CAS-lite content addressing — project revision reference.
//
// Node §6.1: the "项目修订引用" CAS-lite object gets no new table here; it reuses
// N02-03's `project_revisions.revision_id`, which is already content-addressed.
// This node therefore only *declares* the reference relation and delegates the
// computation to N02-03 — it must not reimplement canonicalization (node §9).
import { computeSnapshotHash } from "../canonical-serialize.js";

/**
 * Content address of a Project + Shots snapshot, i.e. the `revision_id` that a
 * CAS-addressed revision reference points at. Delegates verbatim to N02-03's
 * `computeSnapshotHash`; there is no parallel serialization code path.
 */
export function computeProjectRevisionRef(snapshot: unknown): string {
  return computeSnapshotHash(snapshot);
}
