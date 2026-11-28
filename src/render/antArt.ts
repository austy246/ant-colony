/**
 * Ant art: a right-facing fine-pixel model rendered into 16 directions (22.5 degree steps) and 4 walking frames
 * (no canvas rotate(), so the pixels stay crisp).
 *
 * Model coordinates (x, y): +x is the way the ant looks, +y is its right-hand side on screen (down when facing right),
 * the origin is the centre pixel of the sprite. A worker facing right is about 28 x 18 fine pixels (7 x 4.5 art pixels),
 * a major (soldier) about 44 fine pixels long.
 *
 * Solid parts (gaster, petiole, thorax, head, the major's jaws, the carried crumb) are shapes in model space that are
 * sampled at the destination pixel centres through the inverse rotation, so a rotated body has no holes or doubled pixels,
 * and they are lit like domes with the light at the upper left of the SCREEN whatever the heading. Thin parts (legs,
 * antennae, the worker's mandibles) are rotated vertex by vertex to the nearest pixel and joined with 1 px lines.
 */

export const ANT_DIRS = 16;
export const ANT_FRAMES = 4;
/** Side of one sprite in fine pixels (odd, so that the centre is a pixel). */
export const ANT_SIZE = 49;
/** Index of the centre pixel (the ant's world position is the top-left corner of this pixel). */
export const ANT_CENTER = 24;

export const C_BODY = 1;
export const C_HIGH = 2;
export const C_SHADE = 3;
export const C_LEG = 4;
export const C_CRUMB = 5;
export const C_SHADOW = 6;
/** Lit side of the chitin, between C_BODY and C_HIGH. */
export const C_MID = 7;
/** Specular glint, brighter than C_HIGH. */
export const C_GLINT = 8;
/** Underside rim and the grooves between the segments, darker than C_BODY. */
export const C_RIM = 9;
export const C_EYE = 10;
/** Feet (tarsi) and the tips of the antennae and jaws: the darkest tone. */
export const C_TIP = 11;
/** Penumbra around the ground shadow. */
export const C_SHADOW_SOFT = 12;
export const C_CRUMB_SHADE = 13;
export const C_CRUMB_HIGH = 14;
/** Number of palette entries (every palette table has exactly this many). */
export const ANT_COLOURS = 15;

type Palette = readonly (readonly [number, number, number, number])[];

const CRUMB_AND_SHADOW = {
  crumb: [0xe8, 0xe0, 0xc8, 255],
  shadow: [10, 6, 3, 97], // rgba(10,6,3,.38)
  soft: [8, 6, 3, 46],
  crumbShade: [0xc2, 0xb6, 0x98, 255],
  crumbHigh: [0xf8, 0xf4, 0xe6, 255],
} as const;

/** Lays the nine chitin tones out in palette order; the crumb and the shadows are the same in every palette. */
function palette(
  body: number,
  high: number,
  shade: number,
  leg: number,
  mid: number,
  glint: number,
  rim: number,
  eye: number,
  tip: number,
): Palette {
  const rgb = (v: number): readonly [number, number, number, number] => [(v >> 16) & 255, (v >> 8) & 255, v & 255, 255];
  const k = CRUMB_AND_SHADOW;
  return [[0, 0, 0, 0], rgb(body), rgb(high), rgb(shade), rgb(leg), k.crumb, k.shadow, rgb(mid), rgb(glint), rgb(rim), rgb(eye), rgb(tip), k.soft, k.crumbShade, k.crumbHigh];
}

/** RGBA per colour index (0 = transparent). Everything is black-brown except the carried crumb. */
export const ANT_RGBA: Palette = palette(0x241a12, 0x4e3d2e, 0x3a2c20, 0x1a1410, 0x33271c, 0x7a6a5a, 0x150f0a, 0x0c0806, 0x120d09);

/** The ant the player has selected: the same sprites with a slight green cast. Same layout as ANT_RGBA; the crumb and the shadow are unchanged. */
export const SELECTED_RGBA: Palette = palette(0x24401a, 0x4a7c34, 0x345c26, 0x183012, 0x305224, 0x7cb85a, 0x172c10, 0x0c1a08, 0x10220c);

/** A black ant covered in the red ants' acid: the same sprites with a sickly bright green, clearly different from the player's selection. */
export const ACID_RGBA: Palette = palette(0x4a7a12, 0xa6d82c, 0x78b01c, 0x34580c, 0x649a18, 0xd4f470, 0x3a6210, 0x1c3006, 0x284608);

/** A red ant covered in the black ants' acid: the red sprites gone a sickly olive. */
export const ACID_RED_RGBA: Palette = palette(0x6a5a14, 0x9a9224, 0x7c6e1a, 0x4a400c, 0x80741c, 0xc4bc4c, 0x544810, 0x2a2406, 0x383008);

/** Red raiding ant: the same sprites in reds. Same layout as ANT_RGBA; the crumb and the shadow are unchanged. */
export const RED_RGBA: Palette = palette(0x8a1c10, 0xb8321c, 0x6e140c, 0x4a0c08, 0xa02616, 0xe2704c, 0x64120a, 0x260604, 0x360806);

/**
 * Callow (freshly hatched) ant: the same sprites in a lighter greyish brown, the chitin has not hardened and darkened yet.
 * Same layout as ANT_RGBA; the crumb and the shadow are unchanged. Nothing red-dominant.
 */
export const CALLOW_RGBA: Palette = palette(0x4a4038, 0x5e5348, 0x40362e, 0x302822, 0x544940, 0x80746a, 0x3a3129, 0x1e1814, 0x26201a);

/** Side of one major (big-headed soldier) sprite in fine pixels, and its centre pixel. Majors are drawn in their own, larger art. */
export const MAJOR_ANT_SIZE = 61;
export const MAJOR_ANT_CENTER = 30;

/** Sector (0..15) for a heading in radians (0 = right, positive = down on screen). */
export function antDirection(heading: number): number {
  if (!Number.isFinite(heading)) return 0;
  const k = Math.round((heading * ANT_DIRS) / (2 * Math.PI));
  return ((k % ANT_DIRS) + ANT_DIRS) % ANT_DIRS;
}

// ---- right-facing models ------------------------------------------------------------------------------------------

type Pt = readonly [number, number];

/** A solid, dome-lit shape in model space: an ellipse (superellipse when `p` > 2) or, with (x1, y1), a capsule of radius rx. */
interface Part {
  x: number;
  y: number;
  rx: number;
  ry: number;
  /** Superellipse exponent: 2 = ellipse, larger = squarer. */
  p?: number;
  /** End point of a capsule (a thick line from (x, y), radius rx). */
  x1?: number;
  y1?: number;
  /** Model x of the grooves between the segments (the gaster's bands), and how far they bow towards the head at the sides. */
  bands?: readonly number[];
  bow?: number;
  /** Tone steps taken off the lighting (a duller, darker part). */
  dim?: number;
  /** One flat colour instead of the lit ramp (an eye). */
  flat?: number;
}

/** A polyline of thin parts: one colour per segment; the first `wide` segments are 2 px thick. */
interface Stroke {
  pts: readonly Pt[];
  cols: readonly number[];
  wide?: number;
}

/** One leg of the right-hand side in its neutral pose (the left one is its mirror image): femur, tibia and tarsus. */
interface Leg {
  hip: Pt;
  knee: Pt;
  ankle: Pt;
  toe: Pt;
}

/** Everything that differs between a worker and a major: the size of the grid and the shapes drawn on it. */
interface Spec {
  n: number;
  c: number;
  /** Solid parts under the legs' attachment, in paint order (later ones cover earlier ones). */
  body: readonly Part[];
  /** One-pixel marks on the body (the worker's eyes): [x, y, colour]. */
  dots: readonly (readonly [number, number, number])[];
  crumb: Part;
  legs: readonly Leg[];
  /** Fine pixels a foot swings forward and back from its neutral place. */
  swing: number;
  /** Leading leg segments drawn 2 px thick (the major's heavy femur and tibia). */
  legWide: number;
  antennae(frame: number): Stroke[];
  /** Thin parts at the front of the head (the worker's mandibles). */
  jaws: readonly Stroke[];
  /** Offset of the ground shadow (the light is at the upper left, so it falls to the lower right). */
  shadow: Pt;
}

/** Tripod A = front-left, middle-right, rear-left; tripod B = the other three. */
const IN_TRIPOD_A = (pair: number, side: number): boolean => (pair === 1 ? side === 1 : side === -1);
/** Foot position along the stride per gait phase: planted in front, mid-stance, pushed back, swinging forward again. */
const STRIDE = [1, 0, -1, 0];

/**
 * Leg polylines for a gait frame. Each tripod runs through four phases, half a cycle apart from the other: the foot lands
 * in front (0), passes under the body (1), pushes off behind (2) and swings forward lifted, i.e. drawn in closer (3).
 * The knee follows the foot a little and the ankle more, so the whole leg sweeps instead of just the foot.
 */
function legLines(s: Spec, frame: number): Stroke[] {
  const out: Stroke[] = [];
  for (let pair = 0; pair < 3; pair++) {
    const l = s.legs[pair];
    for (const side of [-1, 1]) {
      const phase = (frame + (IN_TRIPOD_A(pair, side) ? 0 : 2)) % 4;
      const sw = STRIDE[phase] * s.swing;
      const reach = phase === 3 ? 0.84 : 1;
      out.push({
        pts: [
          [l.hip[0], l.hip[1] * side],
          [l.knee[0] + sw * 0.2, l.knee[1] * side * (phase === 3 ? 0.94 : 1)],
          [l.ankle[0] + sw * 0.6, l.ankle[1] * side * reach],
          [l.toe[0] + sw, l.toe[1] * side * reach],
        ],
        cols: [C_LEG, C_LEG, C_TIP],
        wide: s.legWide,
      });
    }
  }
  return out;
}

/**
 * Elbowed antennae (scape, then the funiculus): mid (frames 0, 2), spread wide (1) and drawn in (3) - the twitch.
 * `base` is where the scape leaves the head, `elbow` and `tip` the mid pose; `d` scales the twitch.
 */
function antennaLines(base: Pt, elbow: Pt, tip: Pt, d: number, frame: number): Stroke[] {
  const e: Pt = frame === 3 ? [elbow[0] + 0.3 * d, elbow[1] - 0.6 * d] : frame === 1 ? [elbow[0] - 0.2 * d, elbow[1] + 0.3 * d] : elbow;
  const t: Pt = frame === 3 ? [tip[0] + 0.4 * d, tip[1] - 1.4 * d] : frame === 1 ? [tip[0] - 0.5 * d, tip[1] + 1.2 * d] : tip;
  const mid: Pt = [(e[0] + t[0]) / 2, (e[1] + t[1]) / 2 + 0.25 * d];
  return [-1, 1].map((s) => ({
    pts: [
      [base[0], base[1] * s],
      [e[0], e[1] * s],
      [mid[0], mid[1] * s],
      [t[0], t[1] * s],
    ],
    cols: [C_LEG, C_LEG, C_TIP],
  }));
}

// The worker: a big banded gaster, a one-node waist (petiole), a slim two-part thorax and a round head with eyes,
// small closed mandibles and elbowed antennae, on six thin three-segment legs.
const WORKER: Spec = {
  n: ANT_SIZE,
  c: ANT_CENTER,
  body: [
    { x: -9.7, y: 0, rx: 4.8, ry: 3.6, p: 2.2, bands: [-11.7, -9.3, -7], bow: 0.9 },
    { x: -4.1, y: 0, rx: 1.3, ry: 1.25, dim: 2 },
    { x: -1.5, y: 0, rx: 2.2, ry: 1.7, dim: 1 },
    { x: 1.6, y: 0, rx: 2.7, ry: 2.35 },
    { x: 7.2, y: 0, rx: 2.8, ry: 3.1, p: 2.3 },
  ],
  dots: [
    [8, -2.4, C_EYE],
    [8, 2.4, C_EYE],
  ],
  crumb: { x: 12.5, y: 0, rx: 2.2, ry: 3.2, p: 4 },
  legs: [
    { hip: [2.6, 1.2], knee: [4, 4], ankle: [5.4, 5.8], toe: [6.8, 7] },
    { hip: [0.6, 1.4], knee: [0.8, 4.4], ankle: [-0.2, 6.4], toe: [-1.2, 7.8] },
    { hip: [-1.4, 1], knee: [-3.6, 3.9], ankle: [-6.4, 5.6], toe: [-8.6, 6.9] },
  ],
  swing: 1.8,
  legWide: 0,
  antennae: (frame) => antennaLines([8.8, 1.8], [10.8, 3.6], [13.6, 3.9], 1, frame),
  jaws: [-1, 1].map((s) => ({
    pts: [
      [9.2, 1.2 * s],
      [10.7, 1.1 * s],
      [11.5, 0],
    ],
    cols: [C_LEG, C_TIP],
  })),
  shadow: [1, 2],
};

// The major: a big square head with eyes and strong open mandibles, a heavy thorax and a long striped gaster on thick legs.
const MAJOR: Spec = {
  n: MAJOR_ANT_SIZE,
  c: MAJOR_ANT_CENTER,
  body: [
    { x: -16.2, y: 0, rx: 8.2, ry: 6.2, p: 2.2, bands: [-20.4, -17.2, -14, -11], bow: 0.9 },
    { x: -7, y: 0, rx: 1.9, ry: 2.1, dim: 2 },
    { x: -3.6, y: 0, rx: 3.5, ry: 3.3 },
    { x: 1, y: 0, rx: 4.4, ry: 4.6 },
    // jaws: a stout base and an inward-curving blade on each side, open
    { x: 16.4, y: -3.3, x1: 20.6, y1: -4.3, rx: 1.35, ry: 1.35, dim: 1 },
    { x: 16.4, y: 3.3, x1: 20.6, y1: 4.3, rx: 1.35, ry: 1.35, dim: 1 },
    { x: 20.6, y: -4.3, x1: 22.8, y1: -1.5, rx: 0.95, ry: 0.95, dim: 2 },
    { x: 20.6, y: 4.3, x1: 22.8, y1: 1.5, rx: 0.95, ry: 0.95, dim: 2 },
    // head: squarish, with a lobe on each side of the back of the skull
    { x: 11.2, y: 0, rx: 6.4, ry: 6.5, p: 3 },
    { x: 12.6, y: -5.1, rx: 1.15, ry: 1.15, flat: C_EYE },
    { x: 12.6, y: 5.1, rx: 1.15, ry: 1.15, flat: C_EYE },
  ],
  dots: [],
  crumb: { x: 24.8, y: 0, rx: 3.3, ry: 4.7, p: 4 },
  legs: [
    { hip: [2.4, 2.8], knee: [5.4, 8.2], ankle: [9.4, 12], toe: [12.4, 14.6] },
    { hip: [-1.2, 3.2], knee: [-1, 9], ankle: [-2.8, 13.2], toe: [-4.8, 16] },
    { hip: [-4.6, 2.4], knee: [-8.6, 7.8], ankle: [-13.8, 11.4], toe: [-17.6, 14.2] },
  ],
  swing: 3.4,
  legWide: 2,
  antennae: (frame) => antennaLines([15.4, 5], [19.4, 8.6], [25, 10], 2, frame),
  jaws: [],
  shadow: [1, 3],
};

// ---- rendering --------------------------------------------------------------------------------------------------------

/** Round half away from zero, so the rotation is symmetric about the centre pixel. */
const rnd = (v: number): number => (v < 0 ? -Math.round(-v) : Math.round(v));

// light direction (towards the light): upper left of the screen, out of the ground
const LX = -0.5;
const LY = -0.62;
const LZ = 0.6;
const LN = Math.hypot(LX, LY, LZ);

/** Chitin tones from the shaded rim to the glint. */
const RAMP = [C_RIM, C_BODY, C_MID, C_HIGH, C_GLINT];
const CRUMB_RAMP = [C_CRUMB_SHADE, C_CRUMB, C_CRUMB, C_CRUMB_HIGH, C_CRUMB_HIGH];
/** Light (-1..1) above which each tone of the ramp starts: most of a dome is body colour, a crescent at the upper left is lit. */
const TONE_AT = [-0.3, 0.56, 0.82, 0.96];

function toneOf(light: number): number {
  let t = 0;
  while (t < TONE_AT.length && light > TONE_AT[t]) t++;
  return t;
}

/**
 * Colour of a part at the model point (mx, my), 0 when the point lies outside it. (cos, sin) is the heading, lx the screen x
 * of the light: the dome normal is turned into screen space, so the sheen stays at the upper left at every heading.
 */
function partColour(p: Part, mx: number, my: number, cos: number, sin: number, lx: number, ramp: readonly number[]): number {
  let u: number;
  let v: number;
  if (p.x1 !== undefined && p.y1 !== undefined) {
    const ax = p.x1 - p.x;
    const ay = p.y1 - p.y;
    const t = Math.max(0, Math.min(1, ((mx - p.x) * ax + (my - p.y) * ay) / (ax * ax + ay * ay)));
    u = (mx - p.x - ax * t) / p.rx;
    v = (my - p.y - ay * t) / p.rx;
    if (u * u + v * v > 1) return 0;
  } else {
    u = (mx - p.x) / p.rx;
    v = (my - p.y) / p.ry;
    const e = p.p ?? 2;
    const q = e === 2 ? u * u + v * v : Math.abs(u) ** e + Math.abs(v) ** e;
    if (q > 1) return 0;
    if (e !== 2) {
      // keep the direction, but let the dome reach its rim where the superellipse does
      const len = Math.hypot(u, v);
      const k = len > 0 ? q ** (1 / e) / len : 0;
      u *= k;
      v *= k;
    }
  }
  if (p.flat !== undefined) return p.flat;
  const w = Math.sqrt(Math.max(0, 1 - u * u - v * v));
  const light = ((u * cos - v * sin) * lx + (u * sin + v * cos) * LY + w * LZ) / LN;
  let t = toneOf(light) - (p.dim ?? 0);
  if (p.bands) {
    const bow = (p.bow ?? 0) * v * v;
    for (const b of p.bands) {
      const d = mx - b - bow;
      if (d >= -0.5 && d < 0.5) t--; // the groove
      else if (d >= 0.5 && d < 1.5 && t === 1) t++; // the edge of the plate in front of it catches some light
    }
  }
  return ramp[Math.max(0, Math.min(ramp.length - 1, t))];
}

/** Solid parts: for every destination pixel look up the model point under its centre (leaves no holes). */
function solids(s: Spec, g: Uint8Array, parts: readonly Part[], cos: number, sin: number, lx: number, ramp: readonly number[]): void {
  const N = s.n;
  const C = s.c;
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const ox = x - C;
      const oy = y - C;
      const mx = ox * cos + oy * sin;
      const my = -ox * sin + oy * cos;
      let c = 0;
      for (const p of parts) c = partColour(p, mx, my, cos, sin, lx, ramp) || c;
      if (c !== 0) g[y * N + x] = c;
    }
  }
}

function line(N: number, g: Uint8Array, x0: number, y0: number, x1: number, y1: number, c: number, wide: boolean): void {
  const dx = Math.abs(x1 - x0);
  const dy = Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx - dy;
  for (;;) {
    if (x0 >= 0 && y0 >= 0 && x0 < N && y0 < N) g[y0 * N + x0] = c;
    if (wide) {
      // the second pixel goes across the line's main direction
      const wx = dy > dx ? x0 + 1 : x0;
      const wy = dy > dx ? y0 : y0 + 1;
      if (wx >= 0 && wy >= 0 && wx < N && wy < N) g[wy * N + wx] = c;
    }
    if (x0 === x1 && y0 === y1) return;
    const e2 = 2 * err;
    if (e2 > -dy) {
      err -= dy;
      x0 += sx;
    }
    if (e2 < dx) {
      err += dx;
      y0 += sy;
    }
  }
}

/** Thin parts: rotate every vertex to the nearest pixel and join consecutive vertices, so legs never break up. */
function strokes(s: Spec, g: Uint8Array, lines: readonly Stroke[], cos: number, sin: number): void {
  const C = s.c;
  for (const l of lines) {
    // from the tip inwards, so that where two segments share a pixel the one nearer the body wins
    for (let i = l.pts.length - 2; i >= 0; i--) {
      const [ax, ay] = l.pts[i];
      const [bx, by] = l.pts[i + 1];
      line(s.n, g, C + rnd(ax * cos - ay * sin), C + rnd(ax * sin + ay * cos), C + rnd(bx * cos - by * sin), C + rnd(bx * sin + by * cos), l.cols[i], i < (l.wide ?? 0));
    }
  }
}

const solid = (v: number): boolean => v !== 0 && v !== C_SHADOW && v !== C_SHADOW_SOFT;
const isBody = (v: number): boolean => v === C_BODY || v === C_HIGH || v === C_SHADE || (v >= C_MID && v <= C_EYE);

/** Fills one-pixel pockets in the body (three body neighbours; gaps between legs stay open) and drops stray pixels, so the ant reads as one solid shape at every angle. */
function tidy(N: number, g: Uint8Array, hole: number): void {
  for (let pass = 0; pass < 6; pass++) {
    const fill: number[] = [];
    for (let y = 1; y < N - 1; y++) {
      for (let x = 1; x < N - 1; x++) {
        if (solid(g[y * N + x])) continue;
        let n = 0;
        if (isBody(g[y * N + x - 1])) n++;
        if (isBody(g[y * N + x + 1])) n++;
        if (isBody(g[(y - 1) * N + x])) n++;
        if (isBody(g[(y + 1) * N + x])) n++;
        if (n >= 3) fill.push(y * N + x);
      }
    }
    if (fill.length === 0) break;
    for (const i of fill) g[i] = hole;
  }
  for (let y = 1; y < N - 1; y++) {
    for (let x = 1; x < N - 1; x++) {
      if (!solid(g[y * N + x])) continue;
      let n = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if ((dx || dy) && solid(g[(y + dy) * N + x + dx])) n++;
      if (n === 0) g[y * N + x] = 0;
    }
  }
}

/**
 * One variant. `flip` builds the left-facing twin of direction `dir`: the same shapes drawn with the light on the other
 * side and then mirrored, so its outline is the exact mirror image while the sheen stays at the upper left of the screen.
 */
function build(s: Spec, dir: number, frame: number, carrying: boolean, flip: boolean): Uint8Array {
  const N = s.n;
  const C = s.c;
  const a = (dir * 2 * Math.PI) / ANT_DIRS;
  // exact values at the quarter turns, so those are pure integer rotations
  const cos = dir % 4 === 0 ? [1, 0, -1, 0][dir / 4] : Math.cos(a);
  const sin = dir % 4 === 0 ? [0, 1, 0, -1][dir / 4] : Math.sin(a);
  const lx = flip ? -LX : LX;
  // 1. the solid body on its own (so its mass never depends on the gait)
  const body = new Uint8Array(N * N);
  solids(s, body, s.body, cos, sin, lx, RAMP);
  tidy(N, body, C_BODY);
  for (const [mx, my, c] of s.dots) {
    const i = (C + rnd(mx * sin + my * cos)) * N + C + rnd(mx * cos - my * sin);
    if (body[i] !== 0) body[i] = c;
  }
  const g = new Uint8Array(N * N);
  // 2. soft ground shadow: the body silhouette moved away from the light, with a fainter fringe (everything else is painted over it)
  const sdx = flip ? -s.shadow[0] : s.shadow[0];
  const sdy = s.shadow[1];
  for (let y = 1; y < N - sdy - 1; y++) {
    for (let x = 2; x < N - 2; x++) {
      if (body[y * N + x] === 0) continue;
      const j = (y + sdy) * N + x + sdx;
      g[j] = C_SHADOW;
      for (const k of [j - 1, j + 1, j - N, j + N]) if (g[k] === 0) g[k] = C_SHADOW_SOFT;
    }
  }
  // 3. legs, antennae and jaws, then the body over their roots, then the crumb
  strokes(s, g, legLines(s, frame), cos, sin);
  strokes(s, g, s.antennae(frame), cos, sin);
  strokes(s, g, s.jaws, cos, sin);
  for (let i = 0; i < g.length; i++) if (body[i] !== 0) g[i] = body[i];
  if (carrying) solids(s, g, [s.crumb], cos, sin, lx, CRUMB_RAMP);
  tidy(N, g, C_BODY);
  return flip ? mirror(N, g) : g;
}

function mirror(N: number, src: Uint8Array): Uint8Array {
  const out = new Uint8Array(N * N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) out[y * N + (N - 1 - x)] = src[y * N + x];
  return out;
}

const cache = new Map<number, Uint8Array>();

/**
 * Palette indices (row-major, ANT_SIZE x ANT_SIZE; MAJOR_ANT_SIZE squared for a major) of one variant. Directions facing left
 * have exactly the mirrored outline of the right-facing ones (dir k mirrors dir 8 - k); only the shading differs, because
 * the light stays at the upper left. The returned array is shared: do not modify it.
 */
export function antPixels(dir: number, frame: number, carrying: boolean, major = false): Uint8Array {
  const d = ((dir % ANT_DIRS) + ANT_DIRS) % ANT_DIRS;
  const key = (major ? 10000 : 0) + (carrying ? 1 : 0) * 1000 + frame * 100 + d;
  let p = cache.get(key);
  if (!p) {
    const s = major ? MAJOR : WORKER;
    p = d >= 5 && d <= 11 ? build(s, (8 - d + ANT_DIRS) % ANT_DIRS, frame, carrying, true) : build(s, d, frame, carrying, false);
    cache.set(key, p);
  }
  return p;
}
