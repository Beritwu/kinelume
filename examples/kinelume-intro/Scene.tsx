/**
 * A film made with the Kinelume native composition / frame-clock contract.
 * Every motion is an explicit function of the frame. No CSS animation, timers,
 * random browser state, remote assets or second drawing engine are involved.
 */
import React, { type CSSProperties, type ReactNode } from "react";
import {
  FrameClockProvider,
  useCurrentFrame,
  useVideoConfig,
} from "../../packages/renderer-native/src/frame-clock-context";
import { LockedFontLoader } from "../../packages/renderer-native/src/host/locked-fonts";
import MotionSceneHost from "../../packages/renderer-native/src/host-composition";
import {
  renderVcgKineticType,
  renderVcgVectorPathMorph,
} from "../../packages/renderer-native/src/host/components/vcg-components/render-2d";
import before from "./proof/before.json";
import after from "./proof/after.json";

type Project = {
  brand: string;
  tagline: string;
  url: string;
  palette: { background: string; paper: string; accent: string; muted: string };
  chapters: { startFrame: number; endFrame: number; title: string }[];
  subtitles: { startFrame: number; endFrame: number; text: string }[];
};
type Props = { project: Project; variant?: string; workbenchDataUrl?: string | null };
const sans = "'VM Inter', 'Noto Sans CJK SC', sans-serif";
const mono = "'VM JetBrains Mono', monospace";
const ink = "#101211",
  paper = "#eeeee6",
  lime = "#d6ff63",
  muted = "#93978b";
const clamp = (v: number) => Math.max(0, Math.min(1, v));
const ease = (v: number) => 1 - Math.pow(1 - clamp(v), 4);
const smooth = (v: number) => {
  const t = clamp(v);
  return t * t * (3 - 2 * t);
};
const pos = (x: number, y: number, extra: CSSProperties = {}): CSSProperties => ({
  position: "absolute",
  left: x,
  top: y,
  ...extra,
});
const fill: CSSProperties = { position: "absolute", inset: 0 };

function Label({
  children,
  x = 100,
  y = 78,
  color = muted,
  style = {},
}: {
  children: ReactNode;
  x?: number;
  y?: number;
  color?: string;
  style?: CSSProperties;
}) {
  return (
    <div
      style={pos(x, y, {
        color,
        fontFamily: mono,
        fontSize: 20,
        letterSpacing: 2,
        lineHeight: 1.5,
        ...style,
      })}
    >
      {children}
    </div>
  );
}

function Reveal({
  children,
  frame,
  delay = 0,
  x,
  y,
  size = 100,
  color = paper,
  style = {},
}: {
  children: ReactNode;
  frame: number;
  delay?: number;
  x: number;
  y: number;
  size?: number;
  color?: string;
  style?: CSSProperties;
}) {
  const p = ease((frame - delay) / 36);
  return (
    <div style={pos(x, y, { overflow: "hidden", paddingBottom: 20 })}>
      <div
        style={{
          color,
          fontSize: size,
          fontWeight: 700,
          letterSpacing: -size * 0.065,
          lineHeight: 1.02,
          whiteSpace: "pre-line",
          transform: `translateY(${(1 - p) * 115}%)`,
          ...style,
        }}
      >
        {children}
      </div>
    </div>
  );
}

/** A deterministic ribbon sculpture: translucent intersecting elliptical contours. */
function Sculpture({
  frame,
  x,
  y,
  size,
  color = lime,
  faint = false,
}: {
  frame: number;
  x: number;
  y: number;
  size: number;
  color?: string;
  faint?: boolean;
}) {
  const phase = (frame / 450) * Math.PI * 2;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 800 800"
      style={pos(x, y, { overflow: "visible", opacity: faint ? 0.22 : 1 })}
    >
      <defs>
        <radialGradient id={`orb-${x}-${y}`}>
          <stop offset="0" stopColor={color} stopOpacity=".10" />
          <stop offset=".7" stopColor={color} stopOpacity="0" />
        </radialGradient>
      </defs>
      <circle cx="400" cy="400" r="390" fill={`url(#orb-${x}-${y})`} />
      <g transform={`translate(400 400) rotate(${-22 + Math.sin(phase) * 8})`}>
        {Array.from({ length: 48 }, (_, i) => {
          const a = (i / 48) * Math.PI * 2 + phase;
          const rx = 90 + 175 * Math.abs(Math.sin(a));
          const offset = Math.cos(a) * 87;
          return (
            <ellipse
              key={i}
              cx={offset}
              cy={Math.sin(a) * 34}
              rx={rx}
              ry={302}
              transform={`rotate(${Math.sin(a) * 28})`}
              fill="none"
              stroke={color}
              strokeWidth={i % 6 === 0 ? 2.2 : 0.85}
              opacity={0.22 + (0.56 * (Math.sin(a) + 1)) / 2}
            />
          );
        })}
      </g>
    </svg>
  );
}

function FrameRules({ color = "#393d34" }: { color?: string }) {
  return (
    <>
      <div style={pos(100, 134, { width: 1720, height: 1, background: color })} />
      <div style={pos(100, 942, { width: 1720, height: 1, background: color })} />
    </>
  );
}

/** Real MotionSceneHost, reading the exact before / after merge documents. */
function EditScene({
  state,
  width = 1280,
  frame = 150,
}: {
  state: "before" | "after";
  width?: number;
  frame?: number;
}) {
  return (
    <div style={{ position: "relative", width, height: (width * 9) / 16, overflow: "hidden" }}>
      <div
        style={{
          width: 1280,
          height: 720,
          position: "absolute",
          transform: `scale(${width / 1280})`,
          transformOrigin: "0 0",
        }}
      >
        <FrameClockProvider
          config={{ width: 1280, height: 720, fps: 30, durationInFrames: 300 }}
          frame={frame % 300}
          seed={8101}
        >
          <MotionSceneHost
            width={1280}
            height={720}
            fps={30}
            durationInFrames={300}
            motionScene={{ id: "main", scene: state === "before" ? before : after }}
          />
        </FrameClockProvider>
      </div>
    </div>
  );
}

/** One responsive source; portrait explicitly reflows typography and sculpture. */
function Poster({
  width,
  height,
  frame,
  theme = "lime",
  project,
}: {
  width: number;
  height: number;
  frame: number;
  theme?: string;
  project: Project;
}) {
  const portrait = height > width;
  const s = width / (portrait ? 1080 : 1920);
  const bg = theme === "slate" ? "#dfe3e7" : project.palette.background;
  const fg = theme === "slate" ? "#19212c" : project.palette.paper;
  const accent = theme === "slate" ? "#596a8a" : project.palette.accent;
  const W = portrait ? 1080 : 1920,
    H = portrait ? 1920 : 1080;
  return (
    <div style={{ position: "relative", width, height, overflow: "hidden", background: bg }}>
      <div
        style={{
          width: W,
          height: H,
          transform: `scale(${s})`,
          transformOrigin: "0 0",
          position: "absolute",
        }}
      >
        <Label x={portrait ? 76 : 100} y={70} color={fg}>
          {project.brand.toUpperCase()} / MOTION IS YOURS
        </Label>
        <div
          style={pos(portrait ? 76 : 100, 136, {
            width: portrait ? 928 : 1720,
            height: 1,
            background: fg,
            opacity: 0.25,
          })}
        />
        <Sculpture
          frame={frame}
          x={portrait ? 115 : 1000}
          y={portrait ? 780 : 120}
          size={portrait ? 850 : 830}
          color={accent}
        />
        <div
          style={pos(portrait ? 70 : 88, portrait ? 260 : 300, {
            fontSize: portrait ? 190 : 194,
            fontWeight: 700,
            lineHeight: 0.95,
            letterSpacing: -13,
            color: fg,
          })}
        >
          MAKE IT
          <br />
          <span style={{ color: accent }}>YOURS.</span>
        </div>
        <Label
          x={portrait ? 76 : 100}
          y={portrait ? 1680 : 880}
          color={fg}
          style={{ fontFamily: sans, fontSize: portrait ? 32 : 28, letterSpacing: -0.6 }}
        >
          Create with AI. Keep your video editable.
        </Label>
        <Label x={portrait ? 76 : 100} y={H - 106} color={fg}>
          {project.url}
        </Label>
        <Label x={portrait ? 800 : 1575} y={H - 106} color={fg}>
          {portrait ? "09 / 16" : "16 / 09"}
        </Label>
      </div>
    </div>
  );
}

function Opening({ f, project }: { f: number; project: Project }) {
  const opening = ease(f / 40),
    pulse = 0.5 + 0.5 * Math.sin((f * Math.PI * 2) / 225);
  return (
    <>
      <FrameRules />
      <Label color={paper}>{project.brand.toUpperCase()} / A FILM MADE WITH ITSELF</Label>
      <Label x={1630} color={lime}>
        FILM / 001
      </Label>
      <div style={{ ...fill, opacity: opening }}>
        <Sculpture frame={f} x={1000} y={120} size={830} />
      </div>
      <Reveal x={88} y={252} size={194} frame={f} delay={2}>
        MAKE IT
      </Reveal>
      <Reveal x={88} y={450} size={194} color={lime} frame={f} delay={15}>
        YOURS.
      </Reveal>
      <div style={pos(100, 725, { fontSize: 33, color: paper, opacity: ease((f - 48) / 30) })}>
        Create with AI.
        <br />
        <span style={{ color: muted }}>Keep your video editable.</span>
      </div>
      <Label x={100} y={887} color={paper}>
        OPEN SOURCE / APACHE 2.0
      </Label>
      <div
        style={pos(1796, 879, {
          width: 12,
          height: 12,
          borderRadius: "50%",
          background: lime,
          opacity: 0.4 + pulse * 0.6,
        })}
      />
    </>
  );
}

function Brief({ f }: { f: number }) {
  const text = "给 Kinelume 做一支介绍片。\n让作品自己说明：\n它能做什么，又能怎样继续修改。";
  const count = Math.floor(ease((f - 45) / 180) * text.length);
  return (
    <>
      <div style={{ ...fill, background: paper }} />
      <FrameRules color="#bfc4b5" />
      <Label color="#626759">01 / THE BRIEF</Label>
      <Reveal frame={f} x={95} y={188} size={110} color={ink}>
        A sentence.
      </Reveal>
      <Reveal frame={f} delay={15} x={95} y={305} size={110} color={ink}>
        A direction.
      </Reveal>
      <div
        style={pos(104, 540, {
          width: 1410,
          fontSize: 46,
          lineHeight: 1.65,
          color: ink,
          whiteSpace: "pre-line",
          letterSpacing: -0.7,
        })}
      >
        {text.slice(0, count)}
        <span style={{ color: "#788947", opacity: f % 30 < 18 ? 1 : 0 }}>▎</span>
      </div>
      <div
        style={pos(1580, 570, {
          fontSize: 150,
          color: "#8e9a76",
          transform: `rotate(${-45 + ease(f / 100) * 45}deg)`,
        })}
      >
        ↗
      </div>
      <Label y={881} color="#626759">
        THIS PROJECT'S CREATIVE BRIEF · 本片创作简报
      </Label>
    </>
  );
}

function Structure({ f }: { f: number }) {
  const reveal = ease(f / 55),
    spread = Math.sin(clamp((f - 90) / 240) * Math.PI);
  return (
    <>
      <FrameRules />
      <Label>02 / THE EDITABLE PROJECT</Label>
      <Reveal frame={f} x={96} y={198} size={113}>
        A film.
      </Reveal>
      <Reveal frame={f} delay={15} x={96} y={320} size={113} color={lime}>
        A project.
      </Reveal>
      <div style={pos(104, 531, { color: muted, fontSize: 29, lineHeight: 1.7 })}>
        Words. Layers. Timing.
        <br />
        Every decision stays within reach.
      </div>
      <div
        style={pos(835, 260, {
          width: 960,
          height: 540,
          perspective: 1800,
          transform: `translateX(${(1 - reveal) * 250}px)`,
          opacity: reveal,
        })}
      >
        {[2, 1].map((i) => (
          <div
            key={i}
            style={{
              ...fill,
              border: "1px solid #565d4c",
              background: "#171c15",
              transform: `translate(${i * 20 * spread}px, ${-i * 36 * spread}px) rotateX(${spread * 6}deg) rotateY(${-spread * 10}deg)`,
              opacity: 0.7,
            }}
          />
        ))}
        <div
          style={{
            transform: `translate(${-spread * 16}px, ${spread * 12}px) rotateY(${-spread * 6}deg)`,
            boxShadow: "0 30px 80px #0009",
            border: "1px solid #58604d",
          }}
        >
          <EditScene state="after" width={960} />
        </div>
        <Label x={40} y={574} color={lime}>
          MotionScene · 15 layers · 30 fps
        </Label>
      </div>
      <Label y={881} color={paper}>
        THE SOURCE IS PART OF THE WORK.
      </Label>
    </>
  );
}

function Workbench({ f, image }: { f: number; image?: string | null }) {
  if (!image)
    throw new Error(
      "Capture the actual workbench with proof/capture-workbench.mjs before rendering this chapter.",
    );
  const p = ease(f / 50),
    zoom = 1 + smooth((f - 160) / 230) * 0.06;
  return (
    <>
      <FrameRules />
      <Label>03 / THE REAL WORKBENCH</Label>
      <Reveal frame={f} x={98} y={179} size={82}>
        Room for your decisions.
      </Reveal>
      <div
        style={pos(250, 306, {
          width: 1420,
          height: 570,
          overflow: "hidden",
          border: "1px solid #616952",
          transform: `translateY(${(1 - p) * 70}px)`,
          opacity: p,
          boxShadow: "0 25px 110px #0008",
        })}
      >
        <img
          src={image}
          alt="Actual Kinelume director workbench, local proof scene"
          style={{
            width: "100%",
            height: "100%",
            objectFit: "cover",
            objectPosition: "top",
            transform: `scale(${zoom})`,
            transformOrigin: "50% 18%",
          }}
        />
      </div>
      <Label x={100} y={887} color={muted}>
        LOCAL PROJECT REPLAY / 真实产品工作台 · 本地证据回放
      </Label>
    </>
  );
}

function Edit({ f }: { f: number }) {
  const wipe = smooth((f - 130) / 130),
    x = 1110 * wipe;
  return (
    <>
      <FrameRules />
      <Label>04 / A REAL EDIT, PRESERVED</Label>
      <Reveal frame={f} x={96} y={194} size={82}>
        New words.
      </Reveal>
      <Reveal frame={f} delay={12} x={96} y={285} size={82} color={lime}>
        Your layout.
      </Reveal>
      <Label x={104} y={446} color={paper} style={{ fontSize: 19, letterSpacing: 0 }}>
        HUMAN → title.position
      </Label>
      <Label x={104} y={484} color={muted} style={{ fontSize: 24, letterSpacing: 0 }}>
        [84, 236] → [84, 196]
      </Label>
      <Label x={104} y={562} color={paper} style={{ fontSize: 19, letterSpacing: 0 }}>
        AI PATCH → title.text
      </Label>
      <div style={pos(104, 604, { color: lime, fontSize: 33, fontWeight: 700, lineHeight: 1.45 })}>
        “Make it move.”
        <br />→ “Make it yours.”
      </div>
      <div
        style={pos(650, 236, {
          width: 1110,
          height: 624.375,
          border: "1px solid #56604a",
          overflow: "hidden",
        })}
      >
        <EditScene state="before" width={1110} />
        <div style={{ ...fill, clipPath: `inset(0 ${100 - wipe * 100}% 0 0)` }}>
          <EditScene state="after" width={1110} />
        </div>
        {wipe > 0 && wipe < 1 && (
          <div
            style={pos(x, 0, {
              width: 3,
              height: 625,
              background: lime,
              boxShadow: "0 0 20px #d6ff6377",
            })}
          />
        )}
      </div>
      <Label x={105} y={881} color={f > 270 ? lime : muted}>
        {f > 270
          ? "2 TEXT FIELDS CHANGED / ALL TRANSFORMS PRESERVED"
          : "ACTUAL applyOps → threeWayMerge OUTPUT"}
      </Label>
    </>
  );
}

function Formats({ f, project }: { f: number; project: Project }) {
  const p = ease(f / 70),
    theme = f > 255 ? "slate" : "lime";
  return (
    <>
      <FrameRules />
      <Label>05 / ONE SOURCE, MORE POSSIBILITIES</Label>
      <Reveal frame={f} x={96} y={180} size={78}>
        Made to fit.
      </Reveal>
      <div
        style={pos(108, 340, {
          border: "1px solid #505846",
          transform: `translateX(${(1 - p) * -100}px) rotate(${-2 * (1 - p)}deg)`,
          boxShadow: "0 20px 90px #0009",
        })}
      >
        <Poster width={1056} height={594} frame={f} theme={theme} project={project} />
      </div>
      <div
        style={pos(1290, 188, {
          border: "1px solid #7c866a",
          transform: `translateY(${(1 - p) * 150}px)`,
          boxShadow: "0 20px 90px #0009",
        })}
      >
        <Poster width={390} height={693.333} frame={f} theme={theme} project={project} />
      </div>
      <Label x={111} y={299} color={paper}>
        16:9 / HORIZONTAL
      </Label>
      <Label x={1292} y={896} color={paper}>
        9:16 / REFLOWED
      </Label>
      <Label x={112} y={983} color={muted} style={{ fontSize: 17 }}>
        SAME SCENE SOURCE · {theme === "slate" ? "SLATE PALETTE" : "LIME PALETTE"}
      </Label>
    </>
  );
}

function Motion({ f }: { f: number }) {
  const shapes = ["circle", "star", "rounded-rect", "diamond"] as const;
  const index = Math.floor(f / 100) % 4,
    local = f % 100;
  return (
    <>
      <div style={{ ...fill, background: lime }} />
      <FrameRules color="#a5c44f" />
      <Label color="#52662b">06 / THE NATIVE MOTION TOOLKIT</Label>
      <div style={pos(94, 193, { width: 1100 })}>
        {renderVcgKineticType(
          {
            width: 1100,
            height: 620,
            headline: "Give it\na different\nrhythm.",
            splitUnit: "line",
            fontSize: 128,
            fontWeight: 700,
            color: ink,
            accentColor: ink,
            staggerFrames: 12,
            revealFrames: 30,
          },
          f,
        )}
      </div>
      <div style={pos(1110, 230, { transform: `rotate(${f / 20}deg)` })}>
        {renderVcgVectorPathMorph(
          {
            width: 630,
            height: 630,
            fromShape: shapes[index],
            toShape: shapes[(index + 1) % 4],
            fromFill: ink,
            toFill: "#5c7132",
            strokeColor: ink,
            strokeWidth: 2,
            morphFrames: 80,
          },
          local,
        )}
      </div>
      <Label x={106} y={876} color="#52662b">
        vcg.type.kinetic + vcg.vector.path-morph / FRAME BY FRAME
      </Label>
    </>
  );
}

function Closing({ f, project }: { f: number; project: Project }) {
  const phase = f < 180;
  return (
    <>
      <FrameRules />
      <Label color={paper}>KINELUME / OPEN SOURCE. OPEN ENDED.</Label>
      <Sculpture frame={f + 100} x={1060} y={150} size={800} faint />
      {phase ? (
        <>
          <Reveal frame={f} x={96} y={230} size={122}>
            This film is
          </Reveal>
          <Reveal frame={f} delay={14} x={96} y={361} size={122} color={lime}>
            a starting point.
          </Reveal>
          <Label
            x={106}
            y={660}
            color={paper}
            style={{ letterSpacing: -0.6, fontFamily: sans, fontSize: 36 }}
          >
            The scene. The score. The edit. All yours.
          </Label>
        </>
      ) : (
        <>
          <Reveal frame={f - 180} x={88} y={245} size={205}>
            {project.brand}.
          </Reveal>
          <Reveal frame={f - 180} delay={12} x={103} y={495} size={75} color={lime}>
            {project.tagline}
          </Reveal>
          <Label x={108} y={690} color={paper} style={{ letterSpacing: -1, fontSize: 45 }}>
            {project.url} ↗
          </Label>
        </>
      )}
      <Label x={106} y={881} color={muted}>
        OPEN THE PROJECT / github.com/Beritwu/kinelume
      </Label>
    </>
  );
}

export default function KinelumeFilm({ project, variant = "default", workbenchDataUrl }: Props) {
  const frame = useCurrentFrame(),
    config = useVideoConfig();
  const chapter = Math.min(7, Math.floor(frame / 450)),
    f = frame % 450;
  let content: ReactNode;
  if (variant === "edit-before" || variant === "edit-after") {
    content = (
      <EditScene
        state={variant === "edit-before" ? "before" : "after"}
        width={config.width}
        frame={frame}
      />
    );
  } else if (["poster", "slate", "lime"].includes(variant) || config.height > config.width) {
    content = (
      <Poster
        width={config.width}
        height={config.height}
        frame={frame}
        theme={variant === "slate" ? "slate" : "lime"}
        project={project}
      />
    );
  } else {
    const scene = [
      <Opening f={f} project={project} />,
      <Brief f={f} />,
      <Structure f={f} />,
      <Workbench f={f} image={workbenchDataUrl} />,
      <Edit f={f} />,
      <Formats f={f} project={project} />,
      <Motion f={f} />,
      <Closing f={f} project={project} />,
    ][chapter];
    const sub = project.subtitles.find((s) => frame >= s.startFrame && frame < s.endFrame);
    const entry = smooth(f / 12);
    content = (
      <div
        style={{
          width: 1920,
          height: 1080,
          position: "absolute",
          transform: `scale(${config.width / 1920})`,
          transformOrigin: "0 0",
        }}
      >
        <div style={{ ...fill, opacity: chapter === 0 ? 1 : entry }}>{scene}</div>
        <div
          style={pos(100, 1013, {
            width: 1720,
            height: 2,
            background: chapter === 1 || chapter === 6 ? "#96a17d" : "#303729",
          })}
        >
          <div
            style={{
              width: `${(frame / 3599) * 100}%`,
              height: 2,
              background: chapter === 1 || chapter === 6 ? ink : lime,
            }}
          />
        </div>
        {sub && (
          <div
            style={pos(480, 960, {
              width: 960,
              color: chapter === 1 || chapter === 6 ? ink : paper,
              textAlign: "center",
              fontSize: 27,
              letterSpacing: 0.3,
              lineHeight: 1.4,
            })}
          >
            {sub.text}
          </div>
        )}
        <Label
          x={1730}
          y={973}
          color={chapter === 1 || chapter === 6 ? "#52662b" : muted}
          style={{ fontSize: 16 }}
        >
          {String(Math.floor(frame / 30 / 60)).padStart(2, "0")}:
          {String(Math.floor(frame / 30) % 60).padStart(2, "0")}
        </Label>
      </div>
    );
  }
  return (
    <div
      style={{
        ...fill,
        width: config.width,
        height: config.height,
        overflow: "hidden",
        background: project.palette.background,
        fontFamily: sans,
        color: project.palette.paper,
      }}
    >
      <LockedFontLoader />
      {content}
    </div>
  );
}
