// FP17-independent-review-channel — independent review context helpers.
//
// Node §6 item 1: "run review in an independent context from the authoring
// context". Independence is an explicit, testable property: the review context
// has `kind: "review"`, a DIFFERENT context id from the authoring context, and
// does not share the authoring transcript/history. A review that fails any of
// these is rejected (the isolated-context negative case, node §10).
import { randomUUID } from "node:crypto";

import type { AuthoringContextRef, ReviewContext } from "./contract.js";
import { ReviewChannelError } from "./errors.js";

/** Reference an authoring (creation) context by its id. */
export function createAuthoringContext(contextId: string): AuthoringContextRef {
  if (typeof contextId !== "string" || contextId.length === 0) {
    throw new ReviewChannelError(
      "review-context-not-independent",
      "an authoring context id must be a non-empty string",
    );
  }
  return Object.freeze({ contextId });
}

/**
 * Mint a fresh, independent review context. The id is unique and the context
 * shares no transcript with any authoring context.
 */
export function createReviewContext(): ReviewContext {
  return Object.freeze({
    contextId: `review:${randomUUID()}`,
    kind: "review" as const,
    sharesTranscriptWithAuthoring: false,
  });
}

/**
 * Fail closed unless `review` is independent of `authoring`. Throws
 * `ReviewChannelError` with code `review-context-not-independent`:
 *   - the review context must be `kind: "review"`;
 *   - its id must differ from the authoring context id;
 *   - it must not share the authoring transcript/history.
 */
export function assertIndependentReviewContext(
  authoring: AuthoringContextRef,
  review: ReviewContext,
): void {
  const reject = (reason: string): never => {
    throw new ReviewChannelError(
      "review-context-not-independent",
      `review context is not independent of the authoring context: ${reason}`,
    );
  };
  if (review === null || typeof review !== "object") {
    reject("the review context is missing");
  }
  if (review.kind !== "review") {
    reject(`expected kind "review", got ${JSON.stringify(review.kind)}`);
  }
  if (typeof review.contextId !== "string" || review.contextId.length === 0) {
    reject("the review context id is empty");
  }
  if (review.contextId === authoring.contextId) {
    reject("the review context reuses the authoring context id");
  }
  if (review.sharesTranscriptWithAuthoring !== false) {
    reject("the review context shares the authoring transcript/history");
  }
}
