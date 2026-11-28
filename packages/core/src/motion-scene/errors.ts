// FP52 §9: the typed delivery/write refusals of the Scene path.

export type MotionSceneDeliveryErrorCode =
  | "motion-scene-host-unavailable"
  | "motion-scene-no-head-revision"
  | "motion-scene-binding-missing"
  | "motion-scene-binding-mismatch"
  | "motion-scene-bytes-unavailable"
  | "motion-scene-audio-delivery-failed";

export class MotionSceneDeliveryError extends Error {
  public readonly code: MotionSceneDeliveryErrorCode;
  public readonly shotId: string | null;

  public constructor(
    code: MotionSceneDeliveryErrorCode,
    message: string,
    shotId: string | null = null,
  ) {
    super(`${code}: ${message}`);
    this.name = "MotionSceneDeliveryError";
    this.code = code;
    this.shotId = shotId;
  }
}
