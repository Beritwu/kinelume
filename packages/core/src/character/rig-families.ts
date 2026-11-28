// M5-02 (RA-22) — multi-rig-family skeleton contract.
//
// Three rig families share one evaluator: an adult humanoid, a child humanoid
// (same topology, different proportions) and a quadruped animal. Each rig is a
// pure-data bone tree with an explicit parent, a rest angle relative to the
// parent, a unit length and driven sockets/prop anchors (`hand-right`,
// `head-top`, `collar`). Nothing here executes, reads the clock or touches a
// renderer: forward kinematics lives in `./evaluator.ts`.

/** The closed set of multi-rig families (`vm-humanoid-v1` stays the legacy pilot). */
export const RIG_FAMILIES = ["humanoid-adult", "humanoid-child", "quadruped-animal"] as const;

/** One member of {@link RIG_FAMILIES}. */
export type RigFamily = (typeof RIG_FAMILIES)[number];

/** The closed set of prop sockets every rig exposes. */
export const CHARACTER_SOCKET_IDS = ["hand-right", "hand-left", "head-top", "collar"] as const;

/** One member of {@link CHARACTER_SOCKET_IDS}. */
export type CharacterSocketId = (typeof CHARACTER_SOCKET_IDS)[number];

/** A skeleton bone. Angles are degrees; +x is right and +y is down (SVG space). */
export interface RigBoneDefinition {
  readonly id: string;
  /** Parent bone id, or `null` for the single root bone. */
  readonly parent: string | null;
  /**
   * Attach point relative to the parent origin in the parent's local frame.
   * Defaults to the parent tip `(parent.length, 0)` (root defaults to `(0, 0)`).
   */
  readonly originX?: number;
  readonly originY?: number;
  /** Bone length in rig units. */
  readonly length: number;
  /** Rest angle in degrees, relative to the parent bone (root: world angle). */
  readonly restAngleDeg: number;
  /** Visual thickness in rig units; `0` bones are structural only (e.g. pelvis). */
  readonly width?: number;
  /** Styling role consumed by the native renderer. */
  readonly role?: "torso" | "limb" | "head" | "tail";
}

/** A named prop anchor rigidly attached to one bone. */
export interface RigSocketDefinition {
  readonly id: CharacterSocketId;
  readonly bone: string;
  readonly offsetX?: number;
  readonly offsetY?: number;
}

/** A complete pure-data rig definition. */
export interface RigDefinition {
  readonly family: RigFamily;
  /** Base unit scale (child rigs are authored at the adult topology scale). */
  readonly unitScale: number;
  readonly bones: readonly RigBoneDefinition[];
  readonly sockets: readonly RigSocketDefinition[];
}

function humanoidBones(unitScale: number): readonly RigBoneDefinition[] {
  const u = (value: number): number => Math.round(value * unitScale * 1000) / 1000;
  return [
    { id: "pelvis", parent: null, length: 0, restAngleDeg: 0, width: 0, role: "torso" },
    {
      id: "spine",
      parent: "pelvis",
      originX: 0,
      originY: 0,
      length: u(42),
      restAngleDeg: -90,
      width: u(26),
      role: "torso",
    },
    {
      id: "neck",
      parent: "spine",
      length: u(10),
      restAngleDeg: 0,
      width: u(10),
      role: "torso",
    },
    // Rest angles are relative and accumulate: the spine already rests at
    // -90deg, so neck/head add 0deg to stay upright instead of folding the
    // head down into the torso at -270deg.
    { id: "head", parent: "neck", length: u(24), restAngleDeg: 0, width: u(26), role: "head" },
    // Arms hang beside the torso; rest angles are relative to the spine.
    {
      id: "upper-arm-right",
      parent: "spine",
      originX: u(34),
      originY: 0,
      length: u(26),
      restAngleDeg: 170,
      width: u(12),
      role: "limb",
    },
    {
      id: "forearm-right",
      parent: "upper-arm-right",
      length: u(24),
      restAngleDeg: 12,
      width: u(10),
      role: "limb",
    },
    {
      id: "hand-right",
      parent: "forearm-right",
      length: u(7),
      restAngleDeg: 0,
      width: u(9),
      role: "limb",
    },
    {
      id: "upper-arm-left",
      parent: "spine",
      originX: u(34),
      originY: 0,
      length: u(26),
      restAngleDeg: 190,
      width: u(12),
      role: "limb",
    },
    {
      id: "forearm-left",
      parent: "upper-arm-left",
      length: u(24),
      restAngleDeg: -12,
      width: u(10),
      role: "limb",
    },
    {
      id: "hand-left",
      parent: "forearm-left",
      length: u(7),
      restAngleDeg: 0,
      width: u(9),
      role: "limb",
    },
    // Legs hang from the pelvis.
    {
      id: "thigh-right",
      parent: "pelvis",
      originX: 0,
      originY: 0,
      length: u(30),
      restAngleDeg: 80,
      width: u(13),
      role: "limb",
    },
    {
      id: "shin-right",
      parent: "thigh-right",
      length: u(30),
      restAngleDeg: 10,
      width: u(11),
      role: "limb",
    },
    {
      id: "foot-right",
      parent: "shin-right",
      length: u(9),
      restAngleDeg: -20,
      width: u(9),
      role: "limb",
    },
    {
      id: "thigh-left",
      parent: "pelvis",
      originX: 0,
      originY: 0,
      length: u(30),
      restAngleDeg: 100,
      width: u(13),
      role: "limb",
    },
    {
      id: "shin-left",
      parent: "thigh-left",
      length: u(30),
      restAngleDeg: -10,
      width: u(11),
      role: "limb",
    },
    {
      id: "foot-left",
      parent: "shin-left",
      length: u(9),
      restAngleDeg: 20,
      width: u(9),
      role: "limb",
    },
  ];
}

function humanoidSockets(unitScale: number): readonly RigSocketDefinition[] {
  return [
    { id: "hand-right", bone: "hand-right", offsetX: 4 },
    { id: "hand-left", bone: "hand-left", offsetX: 4 },
    // `head-top` lands exactly on the (scale-dependent) head tip.
    { id: "head-top", bone: "head", offsetX: Math.round(24 * unitScale * 1000) / 1000 },
    { id: "collar", bone: "neck", offsetX: 4 },
  ];
}

/** The built-in quadruped (fox/cat mascot) skeleton: body, head, four legs, tail. */
const QUADRUPED_BONES: readonly RigBoneDefinition[] = [
  { id: "body", parent: null, length: 52, restAngleDeg: 0, width: 30, role: "torso" },
  { id: "neck", parent: "body", length: 16, restAngleDeg: -30, width: 14, role: "torso" },
  { id: "head", parent: "neck", length: 18, restAngleDeg: 20, width: 22, role: "head" },
  {
    id: "front-arm-right",
    parent: "body",
    originX: 42,
    originY: 5,
    length: 20,
    restAngleDeg: 88,
    width: 10,
    role: "limb",
  },
  {
    id: "front-paw-right",
    parent: "front-arm-right",
    length: 14,
    restAngleDeg: 2,
    width: 9,
    role: "limb",
  },
  {
    id: "front-arm-left",
    parent: "body",
    originX: 42,
    originY: -5,
    length: 20,
    restAngleDeg: 92,
    width: 10,
    role: "limb",
  },
  {
    id: "front-paw-left",
    parent: "front-arm-left",
    length: 14,
    restAngleDeg: -2,
    width: 9,
    role: "limb",
  },
  {
    id: "back-arm-right",
    parent: "body",
    originX: 10,
    originY: 5,
    length: 20,
    restAngleDeg: 92,
    width: 10,
    role: "limb",
  },
  {
    id: "back-paw-right",
    parent: "back-arm-right",
    length: 14,
    restAngleDeg: -2,
    width: 9,
    role: "limb",
  },
  {
    id: "back-arm-left",
    parent: "body",
    originX: 10,
    originY: -5,
    length: 20,
    restAngleDeg: 88,
    width: 10,
    role: "limb",
  },
  {
    id: "back-paw-left",
    parent: "back-arm-left",
    length: 14,
    restAngleDeg: 2,
    width: 9,
    role: "limb",
  },
  {
    id: "tail",
    parent: "body",
    originX: 2,
    originY: 0,
    length: 30,
    restAngleDeg: -160,
    width: 8,
    role: "tail",
  },
];

const QUADRUPED_SOCKETS: readonly RigSocketDefinition[] = [
  { id: "hand-right", bone: "front-paw-right", offsetX: 6 },
  { id: "hand-left", bone: "front-paw-left", offsetX: 6 },
  { id: "head-top", bone: "head", offsetX: 18 },
  { id: "collar", bone: "neck", offsetX: 8 },
];

/** Every built-in rig definition, keyed by family. */
export const RIG_DEFINITIONS: Readonly<Record<RigFamily, RigDefinition>> = Object.freeze({
  "humanoid-adult": Object.freeze({
    family: "humanoid-adult",
    unitScale: 1,
    bones: Object.freeze(humanoidBones(1)),
    sockets: Object.freeze(humanoidSockets(1)),
  }),
  "humanoid-child": Object.freeze({
    family: "humanoid-child",
    unitScale: 0.82,
    bones: Object.freeze(humanoidBones(0.82)),
    sockets: Object.freeze(humanoidSockets(0.82)),
  }),
  "quadruped-animal": Object.freeze({
    family: "quadruped-animal",
    unitScale: 1,
    bones: Object.freeze([...QUADRUPED_BONES]),
    sockets: Object.freeze([...QUADRUPED_SOCKETS]),
  }),
});

/** Resolve one built-in rig definition, failing closed on an unknown family. */
export function getRigDefinition(family: RigFamily): RigDefinition {
  const rig = RIG_DEFINITIONS[family];
  if (rig === undefined) {
    throw new Error(`Unknown rig family ${JSON.stringify(family)}.`);
  }
  return rig;
}

/** Type guard for a runtime `RigFamily` value. */
export function isRigFamily(value: unknown): value is RigFamily {
  return typeof value === "string" && (RIG_FAMILIES as readonly string[]).includes(value);
}

/** Type guard for a runtime `CharacterSocketId` value. */
export function isCharacterSocketId(value: unknown): value is CharacterSocketId {
  return typeof value === "string" && (CHARACTER_SOCKET_IDS as readonly string[]).includes(value);
}
