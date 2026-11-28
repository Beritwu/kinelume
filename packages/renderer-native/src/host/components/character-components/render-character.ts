// M5-02 (RA-22) — frame-pure multi-rig character renderer (`vcg.character.rig`).
//
// Two rendering paths share one public function:
//   * the frozen `vm-humanoid-v1` presenter pilot (`presenter-slate`), which
//     still routes through `evaluateCharacterPose` byte-for-byte as before;
//   * the multi-rig path (`humanoid-adult`, `humanoid-child`,
//     `quadruped-animal`) driven by `evaluateMultiRigPose`, with blended FK
//     poses, outfit/hair/ear/tail styling, socket-attached props and an
//     energy-driven mouth.
//
// Zero wall clock, zero `Math.random`, zero mutable state. Internal SVG ids are
// namespaced by the invocation instance key so two characters on one shot
// never collide.

import {
  CHARACTER_RIG_COMPONENT_ID,
  CharacterRigError,
  defaultAppearanceForFamily,
  defaultClipIdForFamily,
  evaluateCharacterPose,
  evaluateMultiRigPose,
  getBuiltinCharacterAppearance,
  getBuiltinMotionClip,
  isRigFamily,
  RIG_FAMILIES,
  type CharacterAppearance,
  type CharacterRigProps,
  type EnergyLipsyncCue,
  type EvaluatedMultiRigPose,
  type EvaluatedPropPlacement,
  type EvaluatedRigBone,
  type MotionClipSlot,
  type PropBinding,
} from "@motion/core/character";
import { type FrameComponent } from "@motion/core/frame-component";
import { createElement, type ReactNode } from "react";

/** One action-timeline slot as accepted by the `vcg.character.rig` params. */
export interface CharacterActionSlotParam {
  readonly clipId: string;
  readonly startFrame: number;
  readonly blendFrames?: number;
}

/** Renderer props: the frozen pilot contract plus additive multi-rig fields. */
export interface CharacterRigRenderProps extends CharacterRigProps {
  readonly appearanceId?: string;
  readonly actionSequence?: readonly CharacterActionSlotParam[];
  readonly blendFrames?: number;
  readonly propBinding?: PropBinding;
  readonly energyLipsync?: EnergyLipsyncCue;
  readonly instanceKey?: string;
}

const LEGACY_RIG_FAMILY = "vm-humanoid-v1";

function isMultiRigProps(props: CharacterRigRenderProps): boolean {
  if (props.appearanceId !== undefined || props.actionSequence !== undefined) return true;
  return isRigFamily(props.rigFamily);
}

function resolveAppearance(props: CharacterRigRenderProps): CharacterAppearance {
  if (props.appearanceId !== undefined) {
    const appearance = getBuiltinCharacterAppearance(props.appearanceId);
    if (appearance === undefined) {
      throw new CharacterRigError(
        "UNKNOWN_APPEARANCE",
        `Unknown character appearance ${JSON.stringify(props.appearanceId)}.`,
      );
    }
    if (isRigFamily(props.rigFamily) && props.rigFamily !== appearance.rigFamily) {
      throw new CharacterRigError(
        "INCOMPATIBLE_RIG_FAMILY",
        `Appearance ${JSON.stringify(appearance.id)} is ${appearance.rigFamily} but rigFamily is ${JSON.stringify(props.rigFamily)}.`,
      );
    }
    return appearance;
  }
  if (isRigFamily(props.rigFamily)) {
    const appearance = defaultAppearanceForFamily(props.rigFamily);
    if (appearance !== undefined) return appearance;
  }
  const firstSlot = props.actionSequence?.[0];
  if (firstSlot !== undefined) {
    const clip = getBuiltinMotionClip(firstSlot.clipId);
    const family = clip?.rigFamilies[0];
    if (family !== undefined) {
      const appearance = defaultAppearanceForFamily(family);
      if (appearance !== undefined) return appearance;
    }
  }
  const fallback = defaultAppearanceForFamily("humanoid-adult");
  if (fallback === undefined) {
    throw new CharacterRigError("UNKNOWN_APPEARANCE", "The built-in character catalog is empty.");
  }
  return fallback;
}

function resolveTimeline(
  props: CharacterRigRenderProps,
  appearance: CharacterAppearance,
): readonly MotionClipSlot[] {
  if (props.actionSequence !== undefined && props.actionSequence.length > 0) {
    return Object.freeze(
      props.actionSequence.map((slot) => {
        const clip = getBuiltinMotionClip(slot.clipId);
        if (clip === undefined) {
          throw new CharacterRigError(
            "UNKNOWN_CLIP",
            `Unknown motion clip ${JSON.stringify(slot.clipId)}.`,
          );
        }
        return Object.freeze({
          clip,
          startFrame: slot.startFrame,
          ...(slot.blendFrames !== undefined ? { blendFrames: slot.blendFrames } : {}),
        });
      }),
    );
  }
  const preferred = props.action === "wave" ? "wave" : defaultClipIdForFamily(appearance.rigFamily);
  const clip =
    getBuiltinMotionClip(preferred) ??
    getBuiltinMotionClip(defaultClipIdForFamily(appearance.rigFamily));
  if (clip === undefined) {
    throw new CharacterRigError("UNKNOWN_CLIP", "No usable default motion clip.");
  }
  return Object.freeze([Object.freeze({ clip, startFrame: 0 })]);
}

/* --------------------------------------------------------------- svg helpers */

function parseHex(value: string): readonly [number, number, number] | null {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value.trim());
  if (match === null) return null;
  const hex = match[1];
  if (hex === undefined) return null;
  if (hex.length === 3) {
    const r = Number.parseInt(hex[0] as string, 16) * 17;
    const g = Number.parseInt(hex[1] as string, 16) * 17;
    const b = Number.parseInt(hex[2] as string, 16) * 17;
    return [r, g, b];
  }
  return [
    Number.parseInt(hex.slice(0, 2), 16),
    Number.parseInt(hex.slice(2, 4), 16),
    Number.parseInt(hex.slice(4, 6), 16),
  ];
}

/** Mix a canonical hex colour toward white (`factor > 0`) or black (`< 0`). */
function shade(value: string, factor: number): string {
  const rgb = parseHex(value);
  if (rgb === null) return value;
  const target = factor >= 0 ? 255 : 0;
  const amount = Math.min(1, Math.abs(factor));
  const channel = (component: number): string =>
    Math.round(component + (target - component) * amount)
      .toString(16)
      .padStart(2, "0");
  return `#${channel(rgb[0])}${channel(rgb[1])}${channel(rgb[2])}`;
}

function sanitizeId(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return slug.length > 0 ? slug : "rig";
}

function boneColor(bone: EvaluatedRigBone, appearance: CharacterAppearance): string {
  if (bone.role === "head") return appearance.palette.skin;
  if (bone.role === "tail") return appearance.palette.hair;
  if (bone.role === "torso") return appearance.palette.outfitPrimary;
  if (bone.id.includes("hand") || bone.id.includes("paw")) return appearance.palette.skin;
  return appearance.palette.outfitSecondary;
}

function starPoints(outer: number, inner: number): string {
  const points: string[] = [];
  for (let index = 0; index < 10; index += 1) {
    const radius = index % 2 === 0 ? outer : inner;
    const angle = -Math.PI / 2 + (index * Math.PI) / 5;
    points.push(
      `${(Math.cos(angle) * radius).toFixed(2)},${(Math.sin(angle) * radius).toFixed(2)}`,
    );
  }
  return points.join(" ");
}

function renderProp(prop: EvaluatedPropPlacement, accent: string): ReactNode {
  const transform = `translate(${prop.x.toFixed(2)}, ${prop.y.toFixed(2)}) rotate(${prop.angleDeg.toFixed(2)}) scale(${prop.scale.toFixed(3)})`;
  switch (prop.propKind) {
    case "star-badge":
      return createElement(
        "g",
        { key: `prop-${prop.socket}`, transform },
        createElement("circle", { cx: 0, cy: 0, r: 8.5, fill: shade(accent, -0.2) }),
        createElement("polygon", {
          points: starPoints(7, 3),
          fill: accent,
          stroke: "#0b1220",
          strokeWidth: 0.8,
        }),
      );
    case "pointer-wand":
      return createElement(
        "g",
        { key: `prop-${prop.socket}`, transform },
        createElement("line", {
          x1: 0,
          y1: 0,
          x2: 0,
          y2: -20,
          stroke: "#e2e8f0",
          strokeWidth: 2.5,
          strokeLinecap: "round",
        }),
        createElement("circle", { cx: 0, cy: -22, r: 4, fill: accent }),
      );
    case "book":
      return createElement(
        "g",
        { key: `prop-${prop.socket}`, transform },
        createElement("rect", { x: -9, y: -7, width: 18, height: 14, rx: 2, fill: accent }),
        createElement("line", {
          x1: 0,
          y1: -7,
          x2: 0,
          y2: 7,
          stroke: shade(accent, -0.45),
          strokeWidth: 1.6,
        }),
      );
    case "megaphone":
      return createElement(
        "g",
        { key: `prop-${prop.socket}`, transform },
        createElement("polygon", {
          points: "0,-5 16,-11 16,11 0,5",
          fill: accent,
          stroke: shade(accent, -0.4),
          strokeWidth: 1,
        }),
        createElement("rect", {
          x: -4,
          y: -5,
          width: 5,
          height: 10,
          rx: 1.5,
          fill: shade(accent, -0.25),
        }),
      );
    default:
      return null;
  }
}

function renderHead(
  pose: EvaluatedMultiRigPose,
  appearance: CharacterAppearance,
  isQuadruped: boolean,
): ReactNode {
  const palette = appearance.palette;
  const radius = (isQuadruped ? 14 : 16) * (appearance.proportions.headScale ?? 1);
  const r = radius;
  const children: ReactNode[] = [];

  // Ears sit behind the head.
  if (appearance.earStyle === "human") {
    children.push(
      createElement("ellipse", {
        key: "ear-left",
        cx: -r * 0.78,
        cy: -r * 0.18,
        rx: r * 0.2,
        ry: r * 0.3,
        fill: palette.skin,
      }),
      createElement("ellipse", {
        key: "ear-right",
        cx: r * 0.78,
        cy: -r * 0.18,
        rx: r * 0.2,
        ry: r * 0.3,
        fill: palette.skin,
      }),
    );
  } else if (appearance.earStyle === "animal-pointed") {
    children.push(
      createElement("polygon", {
        key: "ear-left",
        points: `${-r * 0.85},${-r * 0.25} ${-r * 0.4},${-r * 1.45} ${-r * 0.05},${-r * 0.55}`,
        fill: palette.hair,
      }),
      createElement("polygon", {
        key: "ear-right",
        points: `${r * 0.85},${-r * 0.25} ${r * 0.4},${-r * 1.45} ${r * 0.05},${-r * 0.55}`,
        fill: palette.hair,
      }),
      createElement("polygon", {
        key: "ear-inner-left",
        points: `${-r * 0.7},${-r * 0.35} ${-r * 0.42},${-r * 1.15} ${-r * 0.22},${-r * 0.5}`,
        fill: shade(palette.accent, 0.25),
      }),
      createElement("polygon", {
        key: "ear-inner-right",
        points: `${r * 0.7},${-r * 0.35} ${r * 0.42},${-r * 1.15} ${r * 0.22},${-r * 0.5}`,
        fill: shade(palette.accent, 0.25),
      }),
    );
  } else if (appearance.earStyle === "animal-round") {
    children.push(
      createElement("circle", {
        key: "ear-left",
        cx: -r * 0.72,
        cy: -r * 0.68,
        r: r * 0.34,
        fill: palette.hair,
      }),
      createElement("circle", {
        key: "ear-right",
        cx: r * 0.72,
        cy: -r * 0.68,
        r: r * 0.34,
        fill: palette.hair,
      }),
    );
  }

  children.push(createElement("circle", { key: "head", cx: 0, cy: 0, r, fill: palette.skin }));
  children.push(
    createElement("circle", {
      key: "head-shade",
      cx: r * 0.22,
      cy: r * 0.18,
      r: r * 0.95,
      fill: shade(palette.skin, -0.1),
    }),
  );

  // Hair / tuft.
  switch (appearance.hairStyle) {
    case "short":
      children.push(
        createElement("path", {
          key: "hair",
          d: `M ${-r},${-r * 0.12} A ${r},${r} 0 0 1 ${r},${-r * 0.12} Q 0,${-r * 1.15} ${-r},${-r * 0.12} Z`,
          fill: palette.hair,
        }),
      );
      break;
    case "bob":
      children.push(
        createElement("path", {
          key: "hair",
          d: `M ${-r * 1.02},${-r * 0.1} A ${r * 1.05},${r * 1.05} 0 0 1 ${r * 1.02},${-r * 0.1} L ${r * 0.98},${r * 0.5} Q 0,${-r * 1.2} ${-r * 0.98},${r * 0.5} Z`,
          fill: palette.hair,
        }),
      );
      break;
    case "ponytail":
      children.push(
        createElement("ellipse", {
          key: "ponytail",
          cx: r * 1.02,
          cy: r * 0.12,
          rx: r * 0.4,
          ry: r * 0.78,
          fill: palette.hair,
        }),
        createElement("path", {
          key: "hair",
          d: `M ${-r},${-r * 0.12} A ${r},${r} 0 0 1 ${r},${-r * 0.12} Q 0,${-r * 1.15} ${-r},${-r * 0.12} Z`,
          fill: palette.hair,
        }),
      );
      break;
    case "tuft":
      children.push(
        createElement("polygon", {
          key: "tuft",
          points: `${-r * 0.5},${-r * 0.8} ${0},${-r * 1.5} ${r * 0.55},${-r * 0.75} ${r * 0.1},${-r * 0.95}`,
          fill: palette.hair,
        }),
      );
      break;
    case "none":
      break;
  }

  // Quadruped snout + nose (faces +x).
  if (isQuadruped) {
    children.push(
      createElement("polygon", {
        key: "snout",
        points: `${r * 0.4},${-r * 0.15} ${r * 1.65},${r * 0.1} ${r * 0.4},${r * 0.5}`,
        fill: shade(palette.skin, 0.12),
      }),
      createElement("circle", {
        key: "nose",
        cx: r * 1.5,
        cy: r * 0.12,
        r: r * 0.13,
        fill: "#1c1917",
      }),
    );
  }

  const eyeY = isQuadruped ? -r * 0.18 : -r * 0.08;
  const eyeX = isQuadruped ? r * 0.32 : r * 0.36;
  if (pose.blinkClosed) {
    children.push(
      createElement("line", {
        key: "eye-left-blink",
        x1: -eyeX - r * 0.13,
        y1: eyeY,
        x2: -eyeX + r * 0.13,
        y2: eyeY,
        stroke: palette.eye,
        strokeWidth: 2.4,
        strokeLinecap: "round",
      }),
      createElement("line", {
        key: "eye-right-blink",
        x1: eyeX - r * 0.13,
        y1: eyeY,
        x2: eyeX + r * 0.13,
        y2: eyeY,
        stroke: palette.eye,
        strokeWidth: 2.4,
        strokeLinecap: "round",
      }),
    );
  } else {
    children.push(
      createElement("circle", {
        key: "eye-left",
        cx: -eyeX,
        cy: eyeY,
        r: r * 0.13,
        fill: palette.eye,
      }),
      createElement("circle", {
        key: "eye-right",
        cx: eyeX,
        cy: eyeY,
        r: r * 0.13,
        fill: appearance.expression === "wink" ? "transparent" : palette.eye,
      }),
      createElement("circle", {
        key: "eye-left-shine",
        cx: -eyeX + r * 0.04,
        cy: eyeY - r * 0.05,
        r: r * 0.045,
        fill: "#ffffff",
      }),
    );
    if (appearance.expression === "wink") {
      children.push(
        createElement("line", {
          key: "eye-right-wink",
          x1: eyeX - r * 0.13,
          y1: eyeY,
          x2: eyeX + r * 0.13,
          y2: eyeY,
          stroke: palette.eye,
          strokeWidth: 2.2,
          strokeLinecap: "round",
        }),
      );
    }
  }

  // Brows add expression without ever depending on the clock.
  if (appearance.expression === "grin" || appearance.expression === "neutral") {
    children.push(
      createElement("line", {
        key: "brow-left",
        x1: -eyeX - r * 0.14,
        y1: eyeY - r * 0.28,
        x2: -eyeX + r * 0.14,
        y2: eyeY - r * 0.24,
        stroke: palette.hair,
        strokeWidth: 1.6,
        strokeLinecap: "round",
      }),
      createElement("line", {
        key: "brow-right",
        x1: eyeX - r * 0.14,
        y1: eyeY - r * 0.24,
        x2: eyeX + r * 0.14,
        y2: eyeY - r * 0.28,
        stroke: palette.hair,
        strokeWidth: 1.6,
        strokeLinecap: "round",
      }),
    );
  }

  const mouthX = isQuadruped ? r * 0.85 : 0;
  const mouthRx = appearance.expression === "grin" ? r * 0.36 : r * 0.24;
  const mouthRy = Math.max(1.6, 1.6 + pose.mouthOpen * 7.5);
  children.push(
    createElement("ellipse", {
      key: "mouth",
      cx: mouthX,
      cy: r * (isQuadruped ? 0.5 : 0.42),
      rx: mouthRx,
      ry: mouthRy,
      fill: palette.mouth,
    }),
  );
  if (appearance.expression === "grin") {
    children.push(
      createElement("circle", {
        key: "cheek-left",
        cx: -r * 0.62,
        cy: r * 0.22,
        r: r * 0.12,
        fill: shade(palette.accent, 0.35),
      }),
      createElement("circle", {
        key: "cheek-right",
        cx: r * 0.62,
        cy: r * 0.22,
        r: r * 0.12,
        fill: shade(palette.accent, 0.35),
      }),
    );
  }

  return createElement(
    "g",
    {
      key: "head-group",
      transform: `translate(${pose.headX.toFixed(2)}, ${pose.headY.toFixed(2)})`,
    },
    ...children,
  );
}

function renderMultiRigCharacter(
  props: CharacterRigRenderProps,
  frame: number,
  appearance: CharacterAppearance,
  timeline: readonly MotionClipSlot[],
): ReactNode {
  const speed = Math.max(0.25, Math.min(3, props.speed ?? 1));
  const evalFrame = frame * speed;
  const pose = evaluateMultiRigPose({
    appearance,
    clips: timeline,
    frame: evalFrame,
    ...(props.blendFrames !== undefined ? { blendFrames: props.blendFrames } : {}),
    ...(props.energyLipsync !== undefined ? { energyLipsync: props.energyLipsync } : {}),
    ...(props.propBinding !== undefined ? { propBindings: [props.propBinding] } : {}),
    seed: props.seed ?? 0,
  });

  const palette = appearance.palette;
  const accent = props.accentColor ?? palette.accent;
  const bg = props.background ?? "#0b1220";
  const isQuadruped = appearance.rigFamily === "quadruped-animal";
  const ns = sanitizeId(props.instanceKey ?? `rig-${appearance.id}`);
  const baseScale = isQuadruped
    ? Math.min(props.width / 420, props.height / 260)
    : Math.min(props.width / 480, props.height / 300);
  const bodyScale = baseScale * (appearance.proportions.heightScale ?? 1);
  const rootX = props.width * (isQuadruped ? 0.4 : 0.5);
  const rootY = props.height * (isQuadruped ? 0.54 : 0.58);
  const limbScale = appearance.proportions.limbScale ?? 1;
  const torsoScale = appearance.proportions.torsoScale ?? 1;

  // Paint order is fixed (tail -> limbs -> torso -> head block) so the opaque
  // torso covers limb caps at the pelvis/shoulders instead of leaving a
  // contrast-heavy overlap edge in the raster.
  const rolePaintOrder = (bone: EvaluatedRigBone): number => {
    switch (bone.role) {
      case "tail":
        return 0;
      case "limb":
        return 1;
      case "torso":
        return 2;
      case "head":
        return 3;
    }
  };
  const boneNodes: ReactNode[] = pose.bones
    .filter((bone) => bone.length > 0 && bone.width > 0)
    .sort((left, right) => rolePaintOrder(left) - rolePaintOrder(right))
    .map((bone) => {
      const roleScale = bone.role === "limb" ? limbScale : bone.role === "torso" ? torsoScale : 1;
      const width = Math.max(1.5, bone.width * roleScale);
      const color = boneColor(bone, appearance);
      return createElement(
        "g",
        { key: `bone-${bone.id}` },
        createElement("line", {
          x1: bone.originX,
          y1: bone.originY,
          x2: bone.tipX,
          y2: bone.tipY,
          stroke: color,
          strokeWidth: width,
          strokeLinecap: "round",
        }),
      );
    });

  // Torso accent stripe + badge make the outfit readable at small sizes.
  const torso = pose.bones.find((bone) => bone.role === "torso" && bone.length > 0);
  const outfitNodes: ReactNode[] = [];
  if (torso !== undefined) {
    const midX = (torso.originX + torso.tipX) / 2;
    const midY = (torso.originY + torso.tipY) / 2;
    outfitNodes.push(
      createElement("line", {
        key: "outfit-stripe",
        x1: torso.originX,
        y1: torso.originY,
        x2: torso.tipX,
        y2: torso.tipY,
        stroke: accent,
        strokeWidth: Math.max(1.5, torso.width * 0.22),
        strokeLinecap: "round",
      }),
      createElement("circle", {
        key: "outfit-badge",
        cx: midX,
        cy: midY,
        r: Math.max(2.5, torso.width * 0.16),
        fill: accent,
        stroke: shade(accent, -0.45),
        strokeWidth: 0.8,
      }),
    );
  }

  return createElement(
    "svg",
    {
      id: `${ns}-rig`,
      width: props.width,
      height: props.height,
      viewBox: `0 0 ${props.width} ${props.height}`,
      style: { display: "block", background: bg },
    },
    createElement("rect", {
      x: 0,
      y: 0,
      width: props.width,
      height: props.height,
      fill: bg,
    }),
    createElement("circle", {
      cx: rootX,
      cy: rootY - (isQuadruped ? 20 : 40) * bodyScale,
      r: (isQuadruped ? 150 : 130) * bodyScale,
      fill: shade(bg, 0.12),
    }),
    createElement(
      "g",
      {
        transform: `translate(${rootX.toFixed(2)}, ${rootY.toFixed(2)}) scale(${bodyScale.toFixed(3)})`,
      },
      ...boneNodes,
      ...outfitNodes,
      renderHead(pose, appearance, isQuadruped),
      ...pose.props.map((prop) => renderProp(prop, accent)),
    ),
    props.caption
      ? createElement(
          "text",
          {
            x: props.width * 0.5,
            y: props.height - 20,
            textAnchor: "middle",
            fill: "#e2e8f0",
            fontSize: Math.max(13, Math.round(18 * baseScale)),
            fontFamily: '"VM Inter", sans-serif',
            fontWeight: 600,
          },
          props.caption,
        )
      : null,
  );
}

/** Render `vcg.character.rig` for one frame (legacy pilot or multi-rig). */
export function renderCharacterRig(
  props: CharacterRigRenderProps,
  frame: number,
  fps: number,
): ReactNode {
  if (!isRigFamily(props.rigFamily) && props.rigFamily !== LEGACY_RIG_FAMILY) {
    // Fail closed instead of silently defaulting an unknown family to an adult.
    throw new CharacterRigError(
      "UNSUPPORTED_RIG_FAMILY",
      `Unsupported rigFamily ${JSON.stringify(props.rigFamily)}; expected ${JSON.stringify(LEGACY_RIG_FAMILY)} or one of ${RIG_FAMILIES.join(", ")}.`,
    );
  }
  if (props.rigFamily === LEGACY_RIG_FAMILY && !isMultiRigProps(props)) {
    // Frozen legacy path: identical output to the M4 presenter pilot.
    return renderLegacyCharacterRig(props, frame, fps);
  }
  const appearance = resolveAppearance(props);
  const timeline = resolveTimeline(props, appearance);
  return renderMultiRigCharacter(props, frame, appearance, timeline);
}

function renderLegacyCharacterRig(
  props: CharacterRigRenderProps,
  frame: number,
  fps: number,
): ReactNode {
  const pose = evaluateCharacterPose(props, frame, fps);
  const accent = props.accentColor ?? "#38bdf8";
  const bg = props.background ?? "#09111f";
  const cx = props.width * 0.5;
  const cy = props.height * 0.56 + pose.torsoBobPx;
  const scale = Math.min(props.width / 640, props.height / 360);

  return createElement(
    "svg",
    {
      width: props.width,
      height: props.height,
      viewBox: `0 0 ${props.width} ${props.height}`,
      style: { display: "block", background: bg },
    },
    // Ambient stage halo
    createElement("circle", {
      cx,
      cy: cy - 30 * scale,
      r: 135 * scale,
      fill: accent,
      opacity: 0.14,
    }),
    // Character root group
    createElement(
      "g",
      { transform: `translate(${cx.toFixed(2)}, ${cy.toFixed(2)}) scale(${scale.toFixed(3)})` },
      // Left arm (upper + forearm)
      createElement(
        "g",
        { transform: `translate(-36, -12) rotate(${pose.leftUpperArmDeg})` },
        createElement("rect", { x: -10, y: 0, width: 20, height: 54, rx: 10, fill: "#1e293b" }),
        createElement(
          "g",
          { transform: `translate(0, 48) rotate(${pose.leftForearmDeg})` },
          createElement("rect", { x: -8, y: 0, width: 16, height: 46, rx: 8, fill: "#334155" }),
          createElement("circle", { cx: 0, cy: 48, r: 9, fill: "#f1c27d" }),
        ),
      ),
      // Right arm (upper + forearm)
      createElement(
        "g",
        { transform: `translate(36, -12) rotate(${pose.rightUpperArmDeg})` },
        createElement("rect", { x: -10, y: 0, width: 20, height: 54, rx: 10, fill: "#1e293b" }),
        createElement(
          "g",
          { transform: `translate(0, 48) rotate(${pose.rightForearmDeg})` },
          createElement("rect", { x: -8, y: 0, width: 16, height: 46, rx: 8, fill: "#334155" }),
          createElement("circle", { cx: 0, cy: 48, r: 9, fill: "#f1c27d" }),
        ),
      ),
      // Torso jacket + accent badge
      createElement("rect", {
        x: -38,
        y: -22,
        width: 76,
        height: 104,
        rx: 22,
        fill: "#1e293b",
        stroke: accent,
        strokeWidth: 2,
      }),
      createElement("polygon", { points: "-12,-22 12,-22 0,14", fill: accent }),
      // Head group
      createElement(
        "g",
        { transform: `translate(0, -64) rotate(${pose.headTiltDeg})` },
        createElement("circle", { cx: 0, cy: 0, r: 34, fill: "#f1c27d" }),
        // Hair cap
        createElement("path", {
          d: "M -34,-4 A 34,34 0 0 1 34,-4 Q 20,-28 -34,-4 Z",
          fill: "#0f172a",
        }),
        // Eyes
        pose.blinkClosed
          ? createElement(
              "g",
              null,
              createElement("line", {
                x1: -16,
                y1: -2,
                x2: -8,
                y2: -2,
                stroke: "#0f172a",
                strokeWidth: 3,
                strokeLinecap: "round",
              }),
              createElement("line", {
                x1: 8,
                y1: -2,
                x2: 16,
                y2: -2,
                stroke: "#0f172a",
                strokeWidth: 3,
                strokeLinecap: "round",
              }),
            )
          : createElement(
              "g",
              null,
              createElement("circle", { cx: -12, cy: -2, r: 4, fill: "#0f172a" }),
              createElement("circle", { cx: 12, cy: -2, r: 4, fill: "#0f172a" }),
            ),
        // Expressive mouth
        createElement("ellipse", {
          cx: 0,
          cy: 14,
          rx: 9,
          ry: Math.max(2, 2 + pose.mouthOpen * 7),
          fill: "#9f1239",
        }),
      ),
    ),
    // Optional presenter caption bar
    props.caption
      ? createElement(
          "text",
          {
            x: cx,
            y: props.height - 26,
            textAnchor: "middle",
            fill: "#e2e8f0",
            fontSize: Math.max(14, Math.round(20 * scale)),
            fontFamily: '"VM Inter", sans-serif',
            fontWeight: 600,
          },
          props.caption,
        )
      : null,
  );
}

/** Frame-pure Character Rig component (`vcg.character.rig`). */
export const CHARACTER_RIG_COMPONENT: FrameComponent<CharacterRigRenderProps> = {
  id: CHARACTER_RIG_COMPONENT_ID,
  version: "1.0.0",
  render(ctx) {
    return renderCharacterRig(ctx.props, ctx.frame, ctx.fps);
  },
  readiness() {
    return { ready: true, pending: [] };
  },
};
