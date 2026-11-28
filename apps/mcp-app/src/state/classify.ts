// N08-03-ups-state-model — the executable R1–R7 decision procedure.
//
// Authority: docs/research/motion-mcp-arch-review/16-ui-project-state-boundary.md
//   §1.2 判定标准 (R1–R7), §1.3 逐动作判定表 (ground truth), §5.2 判定流程.
//
// The classification answer for every row of the frozen §1.3 table is the
// acceptance ground truth (`classify.test.ts` asserts all rows). Evaluating the
// rules in the ORDER BELOW reproduces that table exactly; the order is the §5.2
// flow, which is the executable form of §1.2 — §1.2's R1 "否 → U" cannot be
// evaluated before the conversational (R6) and host-display (R5) channel rules,
// or §1.3 rows 6/14/15 would be misclassified. Every §1.3 action is classifiable,
// so this is a documented reading of §1.2, not a §12 trigger.
//
// This module is pure: no state, no I/O, no renderer name.
import {
  type ActionLayer,
  type ActionKind,
  type ActionTraits,
  type UiAction,
  traitsOf,
} from "./actions.js";

/** The decision rules of `16` §1.2. */
export type ClassificationRule = "R1" | "R2" | "R3" | "R4" | "R5" | "R6" | "R7";

/**
 * The evaluation order actually applied (see the module header). R3 (frequency)
 * and R7 (transport) do not change the layer by themselves: R3 is enforced by
 * the runtime router's gesture discipline, R7 annotates the projection.
 */
export const RULE_EVALUATION_ORDER: readonly ClassificationRule[] = [
  "R6",
  "R5",
  "R1",
  "R2",
  "R4",
  "R3",
  "R7",
];

/** The full classification of one action. */
export interface Classification {
  readonly layer: ActionLayer;
  /** The first rule that decided the layer. */
  readonly rule: ClassificationRule;
  /** R7: the result is a large structure carried by structuredContent. */
  readonly projection?: "structuredContent";
}

/**
 * Classify an action's traits to a layer using `16` §1.2/§5.2.
 *
 *  - R6 conversational      -> M   (§1.3 rows 14/15)
 *  - R5 host display mode   -> H   (§1.3 row 6)
 *  - R5 display only        -> U   (§1.3 rows 5/12/13)
 *  - R1 closure unchanged   -> U   (§1.3 rows 1–4, 7's "not yet applied" local part)
 *  - R2 transient (no persist)-> S (optimistic overlay; §1.3 row 7)
 *  - R4 needs validation    -> P   (§1.3 row 8)
 *  - R2 persisted           -> P   (§1.3 rows 9–11, 16)
 */
export function classifyTraits(traits: ActionTraits): Classification {
  let layer: ActionLayer;
  let rule: ClassificationRule;

  if (traits.conversational) {
    layer = "M";
    rule = "R6";
  } else if (traits.displayModeRequest) {
    layer = "H";
    rule = "R5";
  } else if (traits.displayOnly) {
    layer = "U";
    rule = "R5";
  } else if (!traits.changesRenderInputClosure) {
    layer = "U";
    rule = "R1";
  } else if (!traits.requiresPersistence) {
    layer = "S";
    rule = "R2";
  } else if (traits.needsValidation) {
    layer = "P";
    rule = "R4";
  } else {
    layer = "P";
    rule = "R2";
  }

  return traits.largePayload ? { layer, rule, projection: "structuredContent" } : { layer, rule };
}

/** Classify a full action. */
export function classifyActionDetailed(action: UiAction): Classification {
  return classifyTraits(traitsOf(action.kind));
}

/**
 * The frozen output interface (`N08-03` §6.3): map an action to its layer.
 * `classifyActionDetailed` additionally exposes the deciding rule and the R7
 * projection annotation.
 */
export function classifyAction(action: UiAction): ActionLayer {
  return classifyActionDetailed(action).layer;
}

/** Convenience wrapper for classifying by kind alone. */
export function classifyKind(kind: ActionKind): ActionLayer {
  return classifyAction({ kind });
}
