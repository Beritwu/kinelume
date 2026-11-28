// FP07-capability-effect-seam — the honest implementation-status declaration
// (ACR-FACTORY-FP07-001 §6 item 3).
//
// The v1 built-in registration surface (N03-02 primitives / N03-03 patterns /
// N03-05 recipes) declares every family as a CONTRACT SELF-CHECK SAMPLE. Before
// FP07 the manifest could not distinguish a sample from a family whose
// invocation is actually consumed by the render path, so a production assembly
// could not refuse a sample (ACR-MF002-16). This module is the single source of
// the default status a family carries into every assembled manifest.
//
// `wired` is claimed ONLY for the families FP07 wires through a render-time
// effect module (the effect seam; see `@motion/core/capability-effect`). The
// claim is proven by the FP07 real-Chrome/Remotion run: the same document and
// seed with different invocations of a wired family yields different frame
// hashes. Every other family stays `sample`.
import type { CapabilityImplementationStatus } from "./contract.js";

/**
 * The capability families FP07 wires through the effect seam.
 *
 * `camera.move` and `transition` are the two built-in test primitives the N08
 * motion tools (`camera_move`, `transition`) persist; FP07's Remotion effect
 * module consumes them, so their invocation changes the rendered output. Every
 * other built-in family remains a self-check sample.
 */
export const WIRED_CAPABILITY_IDS: readonly string[] = ["camera.move", "transition"];

/**
 * The default implementation status of a capability family, derived from the
 * single FP07 declaration above. A family named in {@link WIRED_CAPABILITY_IDS}
 * is `wired`; any other family is a `sample` until a later node wires it.
 */
export function defaultImplementationStatus(
  capabilityId: string,
): CapabilityImplementationStatus {
  return WIRED_CAPABILITY_IDS.includes(capabilityId) ? "wired" : "sample";
}
