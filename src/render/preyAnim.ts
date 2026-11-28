/**
 * Pixel art of the living prey and their corpses, on the fine grid (FINE = 4 fine pixels per art pixel, one fine pixel
 * is one screen pixel at the default zoom).
 *
 * Every creature is a right-facing model (+x is the way it looks, +y its right-hand side on screen, in fine pixels)
 * rendered into one PREY_SIZE x PREY_SIZE RGBA grid per (direction x frame): solid parts are sampled at the destination
 * pixel centres (so rotated shapes never get holes and the light always comes from the upper left of the SCREEN),
 * hair-thin parts (tarsi, antennae, bristles) are rotated vertex by vertex to the nearest pixel and joined with lines -
 * the same technique as the worker ant (antArt.ts). No canvas rotate(), everything is crisp and deterministic.
 *
 * Variants (each built lazily, once):
 *   - beetle        16 directions x 4 walk frames (tripod gait, twitching antennae), with its soft ground shadow
 *   - fly           8 directions x 4 poses: 0 folded, 1 fidget, 2/3 airborne wing-beat; WITHOUT shadow (see flyShadowPixels)
 *   - dead beetle   8 directions, on its back, curled legs (and a dried-out brown variant: the plain carrion)
 *   - dead fly      8 directions, on its back, curled legs, splayed wings
 *   - caterpillar   16 directions x 4 wave frames x {calm, fleeing}: seven green segments with a travelling body wave, tiny feet
 *   - dead caterpillar  8 directions, curled on its side, dull colours, a few pale-yellow droplets
 *
 * The painter (Pix) is exported: the static food sprites and the queen (preyArt.ts) are painted with it as well.
 */
import { hash2, parseColor, type Rgba } from './raster';

export const PREY_SIZE = 85;
export const PREY_CENTER = 42;
export const BEETLE_DIRS = 16;
export const BEETLE_FRAMES = 4;
export const FLY_DIRS = 8;
export const FLY_POSES = 4;
export const CATERPILLAR_DIRS = 16;
export const CATERPILLAR_FRAMES = 4;
export const CATERPILLAR_CORPSE_DIRS = 8;
/** Art pixels a calm caterpillar crawls per full body-wave cycle (a fleeing one runs the wave at twice the speed). */
export const CATERPILLAR_STRIDE_ART_PX = 3;
/** Apex height of a fly hop in art pixels. */
export const FLY_LIFT_ART_PX = 8;
/** Art pixels a beetle walks per full leg cycle. */
export const BEETLE_STRIDE_ART_PX = 4;

// ---- small pure helpers ----------------------------------------------------------------------------------------------

/** Sector (0..n-1) of a heading in radians (0 = right, positive = down on screen); 0 for a missing/non-finite heading. */
export function preyDirection(heading: number | undefined, n: number): number {
  if (heading === undefined || !Number.isFinite(heading)) return 0;
  const k = Math.round((heading * n) / (2 * Math.PI));
  return ((k % n) + n) % n;
}

/** Height (art px) of a hopping fly at hop progress u = t / dur: a parabola, 0 at both ends. */
export function flyLift(u: number): number {
  if (!Number.isFinite(u) || u <= 0 || u >= 1) return 0;
  return FLY_LIFT_ART_PX * 4 * u * (1 - u);
}

/** Pose of a grounded fly: a brief fidget (pose 1) about once a second, shifted per fly so they do not twitch in unison. */
export function flyIdlePose(time: number, id: number): number {
  const ph = (((time + id * 0.37) % 1) + 1) % 1;
  return ph < 0.14 ? 1 : 0;
}

/** Wing-beat frame (2 or 3) of an airborne fly, alternating every 0.06 s. */
export function flyHopPose(hopT: number): number {
  const k = Number.isFinite(hopT) && hopT > 0 ? Math.floor(hopT / 0.06) : 0;
  return 2 + (k & 1);
}

/** Dust puff frame (0..2) for an age in seconds, -1 when it is over (or not yet there). The puff lasts 0.4 s. */
export function puffFrame(age: number): number {
  if (!Number.isFinite(age) || age < 0 || age >= 0.4) return -1;
  return Math.min(2, Math.floor((age / 0.4) * 3));
}

// ---- tiny rotated pixel painter ------------------------------------------------------------------------------------------

export type Pt = readonly [number, number];
export type Deco = readonly [string, number?];
/** Specular steps, weakest first: [threshold of n.h (0..1), colour, alpha]. */
export type Spec = readonly (readonly [number, string, number?])[];

/** Round half away from zero, so rotation is symmetric about the centre pixel. */
const rnd = (v: number): number => (v < 0 ? -Math.round(-v) : Math.round(v));

// light from the upper left of the screen, and the half vector between it and the viewer (for the specular shine)
const LX = -0.5;
const LY = -0.62;
const LZ = 0.6;
const LN = Math.hypot(LX, LY, LZ);
const HN = Math.hypot(LX / LN, LY / LN, LZ / LN + 1);
const HX = LX / LN / HN;
const HY = LY / LN / HN;
const HZ = (LZ / LN + 1) / HN;

const SHADOW_RGBA = 'rgba(10,6,3,.38)';
/** The feathered rim of a ground shadow. */
const SHADOW_SOFT = 'rgba(10,6,3,.17)';

export const ramp = (cols: readonly string[]): Rgba[] => cols.map(parseColor);

export interface BlobOpts {
  id: number;
  seed?: number;
  jitter?: number;
  bias?: number;
  contrast?: number;
  alpha?: number;
  /** Darkens the outermost ring of the dome by up to this much tone (a rim shadow that separates overlapping parts). */
  rim?: number;
  /** 0..1: bends the surface into two ridges along the x axis with a valley on it (a pair of wing cases). */
  split?: number;
  /** Rotation of the ellipse in the model (radians). */
  ang?: number;
  /** Glossy shine: steps of a specular highlight on the side facing the light. */
  spec?: Spec;
  /** Keeps only the pixels for which this holds (model x, model y, normalised x, normalised y in the ellipse). */
  clip?: (mx: number, my: number, nx: number, ny: number) => boolean;
  /** Per-pixel override: (model x, model y, dest offset x, dest offset y, normalised x, normalised y in the ellipse). */
  deco?: (mx: number, my: number, ox: number, oy: number, nx: number, ny: number) => Deco | undefined;
}

export class Pix {
  readonly d: Uint8ClampedArray;
  readonly ids: Uint8Array;

  /** (mox, moy): model point that lies on the sprite centre; n x n pixels, centre pixel c; k enlarges the whole model. */
  constructor(
    readonly cos: number,
    readonly sin: number,
    readonly mox = 0,
    readonly moy = 0,
    readonly n = PREY_SIZE,
    readonly c = PREY_CENTER,
    readonly k = 1,
  ) {
    this.d = new Uint8ClampedArray(n * n * 4);
    this.ids = new Uint8Array(n * n);
  }

  /** Destination offset (from the centre pixel) of a model point. */
  ox(mx: number, my: number): number {
    return ((mx - this.mox) * this.cos - (my - this.moy) * this.sin) * this.k;
  }
  oy(mx: number, my: number): number {
    return ((mx - this.mox) * this.sin + (my - this.moy) * this.cos) * this.k;
  }
  /** Model coordinates under a destination offset. */
  mx(ox: number, oy: number): number {
    return (ox * this.cos + oy * this.sin) / this.k + this.mox;
  }
  my(ox: number, oy: number): number {
    return (-ox * this.sin + oy * this.cos) / this.k + this.moy;
  }

  /** Blends one pixel (destination offsets from the centre); `only` restricts it to pixels already owned by that part id. */
  put(dx: number, dy: number, colour: string | Rgba, alpha = 1, id = 0, only = -1): void {
    const x = this.c + dx;
    const y = this.c + dy;
    if (x < 0 || y < 0 || x >= this.n || y >= this.n) return;
    const i = y * this.n + x;
    if (only >= 0 && this.ids[i] !== only) return;
    const [r, g, b, a0] = typeof colour === 'string' ? parseColor(colour) : colour;
    const a = a0 * alpha;
    if (a <= 0) return;
    const d = this.d;
    const o = i * 4;
    if (a >= 0.999) {
      d[o] = r;
      d[o + 1] = g;
      d[o + 2] = b;
      d[o + 3] = 255;
    } else {
      const da = d[o + 3] / 255;
      const oa = a + da * (1 - a);
      d[o] = (r * a + d[o] * da * (1 - a)) / oa;
      d[o + 1] = (g * a + d[o + 1] * da * (1 - a)) / oa;
      d[o + 2] = (b * a + d[o + 2] * da * (1 - a)) / oa;
      d[o + 3] = oa * 255;
    }
    this.ids[i] = id;
  }

  /** One model pixel, rotated to the nearest destination pixel. */
  dot(mx: number, my: number, colour: string, id: number, alpha = 1, only = -1): void {
    this.put(rnd(this.ox(mx, my)), rnd(this.oy(mx, my)), colour, alpha, id, only);
  }

  /**
   * One-pixel polyline through model vertices: every vertex rotated to the nearest pixel, consecutive ones joined by a line.
   * `alt` = [colour, period] paints every period-th pixel in a second colour (the beads of an antenna, the joints of a tarsus).
   */
  stroke(pts: readonly Pt[], colour: string, id: number, alpha = 1, only = -1, alt?: readonly [string, number]): void {
    let k = 0;
    for (let i = 0; i + 1 < pts.length; i++) {
      let x0 = rnd(this.ox(pts[i][0], pts[i][1]));
      let y0 = rnd(this.oy(pts[i][0], pts[i][1]));
      let x1 = rnd(this.ox(pts[i + 1][0], pts[i + 1][1]));
      let y1 = rnd(this.oy(pts[i + 1][0], pts[i + 1][1]));
      // always walk from the upper end, so a left/right mirrored line is the exact mirror (no Bresenham tie differences)
      if (y0 > y1 || (y0 === y1 && x0 > x1)) {
        [x0, x1] = [x1, x0];
        [y0, y1] = [y1, y0];
      }
      const dx = Math.abs(x1 - x0);
      const dy = Math.abs(y1 - y0);
      const sx = x0 < x1 ? 1 : -1;
      const sy = y0 < y1 ? 1 : -1;
      let err = dx - dy;
      for (;;) {
        this.put(x0, y0, alt && k % alt[1] === alt[1] - 1 ? alt[0] : colour, alpha, id, only);
        k++;
        if (x0 === x1 && y0 === y1) break;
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
  }

  /**
   * Thick tapering limb through model vertices (`widths` in pixels, one per vertex), sampled at the destination pixel
   * centres: no holes at any rotation and an exact mirror image when mirrored. `lit` colours the side facing the light.
   */
  limb(pts: readonly Pt[], widths: readonly number[], colour: string, id: number, lit?: string): void {
    for (let i = 0; i + 1 < pts.length; i++) {
      const ax = this.ox(pts[i][0], pts[i][1]);
      const ay = this.oy(pts[i][0], pts[i][1]);
      const bx = this.ox(pts[i + 1][0], pts[i + 1][1]);
      const by = this.oy(pts[i + 1][0], pts[i + 1][1]);
      const w0 = widths[i] * this.k;
      const w1 = widths[i + 1] * this.k;
      const r = Math.max(w0, w1) / 2 + 1;
      const vx = bx - ax;
      const vy = by - ay;
      const len2 = vx * vx + vy * vy || 1;
      for (let y = Math.floor(Math.min(ay, by) - r); y <= Math.ceil(Math.max(ay, by) + r); y++) {
        for (let x = Math.floor(Math.min(ax, bx) - r); x <= Math.ceil(Math.max(ax, bx) + r); x++) {
          const t = Math.max(0, Math.min(1, ((x - ax) * vx + (y - ay) * vy) / len2));
          const qx = x - (ax + vx * t);
          const qy = y - (ay + vy * t);
          const half = (w0 + (w1 - w0) * t) / 2;
          if (qx * qx + qy * qy > half * half) continue;
          this.put(x, y, lit && qx * LX + qy * LY > half * 0.3 ? lit : colour, 1, id);
        }
      }
    }
  }

  /** Ellipse (model coordinates) shaded like a lit dome, light from the upper left of the screen; `cols` runs dark -> light. */
  blob(cx: number, cy: number, rx: number, ry: number, cols: readonly Rgba[], o: BlobOpts): void {
    const n = cols.length;
    const c = this.c;
    const ccx = this.ox(cx, cy);
    const ccy = this.oy(cx, cy);
    const r = Math.max(rx, ry) * this.k + 1;
    const ca = o.ang ? Math.cos(o.ang) : 1;
    const sa = o.ang ? Math.sin(o.ang) : 0;
    // the rotation of the ellipse frame on the screen
    const rc = ca * this.cos - sa * this.sin;
    const rs = sa * this.cos + ca * this.sin;
    const split = o.split ?? 0;
    for (let y = Math.max(-c, Math.floor(ccy - r)); y <= Math.min(c, Math.ceil(ccy + r)); y++) {
      for (let x = Math.max(-c, Math.floor(ccx - r)); x <= Math.min(c, Math.ceil(ccx + r)); x++) {
        const mx = this.mx(x, y);
        const my = this.my(x, y);
        const dx = mx - cx;
        const dy = my - cy;
        const nx = (dx * ca + dy * sa) / rx;
        const ny = (-dx * sa + dy * ca) / ry;
        const rr = nx * nx + ny * ny;
        if (rr >= 1 || (o.clip && !o.clip(mx, my, nx, ny))) continue;
        let sy = ny;
        if (split) {
          const s = Math.sqrt(1 - nx * nx);
          const v = s > 1e-6 ? (Math.abs(ny) / s) * 2 - 1 : 0;
          sy = Math.sign(ny) * ((1 - split) * Math.abs(ny) + split * v * s);
        }
        const nz = Math.sqrt(Math.max(0, 1 - nx * nx - sy * sy));
        const snx = nx * rc - sy * rs;
        const sny = nx * rs + sy * rc;
        const l = (snx * LX + sny * LY + nz * LZ) / LN;
        let t = l * 0.5 * (o.contrast ?? 1) + 0.5 + (o.bias ?? 0);
        if (o.rim) {
          const e = 1 - Math.sqrt(1 - rr) * 2;
          if (e > 0) t -= o.rim * e;
        }
        if (o.jitter) t += (hash2(Math.round(mx), Math.round(my), o.seed ?? 0) - 0.5) * o.jitter;
        this.put(x, y, cols[Math.max(0, Math.min(n - 1, Math.floor(t * n)))], o.alpha ?? 1, o.id);
        if (o.spec) {
          const sp = snx * HX + sny * HY + nz * HZ;
          for (let k = o.spec.length - 1; k >= 0; k--) {
            if (sp < o.spec[k][0]) continue;
            this.put(x, y, o.spec[k][1], o.spec[k][2] ?? 1, o.id);
            break;
          }
        }
        const deco = o.deco?.(mx, my, x, y, nx, ny);
        if (deco) this.put(x, y, deco[0], deco[1] ?? 1, o.id); // over the dome colour, so a translucent mark never opens a hole
      }
    }
  }

  /**
   * Flat shape on an axis from (bx, by) towards `ang` (model): `half(s)` is its half width at s = 0..1 along the length L.
   * fn gets (u along the axis, v across, half width there) and returns the pixel (or nothing).
   */
  shape(bx: number, by: number, ang: number, L: number, half: (s: number) => number, fn: (u: number, v: number, hw: number) => Deco | undefined, id: number): void {
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    const c = this.c;
    const ccx = this.ox(bx + (ca * L) / 2, by + (sa * L) / 2);
    const ccy = this.oy(bx + (ca * L) / 2, by + (sa * L) / 2);
    const r = (L / 2) * this.k + 2;
    for (let y = Math.max(-c, Math.floor(ccy - r)); y <= Math.min(c, Math.ceil(ccy + r)); y++) {
      for (let x = Math.max(-c, Math.floor(ccx - r)); x <= Math.min(c, Math.ceil(ccx + r)); x++) {
        const dx = this.mx(x, y) - bx;
        const dy = this.my(x, y) - by;
        const u = dx * ca + dy * sa;
        if (u < 0 || u > L) continue;
        const v = -dx * sa + dy * ca;
        const hw = half(u / L);
        if (Math.abs(v) > hw) continue;
        const col = fn(u, v, hw);
        if (col) this.put(x, y, col[0], col[1] ?? 1, id);
      }
    }
  }

  /** Soft ground shadow: the silhouette of the parts in `mask` (bit per part id) moved by (dx, dy), only where nothing else is. */
  shadow(dx: number, dy: number, mask: number): void {
    const n = this.n;
    const core = new Uint8Array(n * n);
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const i = y * n + x;
        if (this.d[i * 4 + 3] === 0 || ((1 << this.ids[i]) & mask) === 0) continue;
        const tx = x + dx;
        const ty = y + dy;
        if (tx < 0 || ty < 0 || tx >= n || ty >= n) continue;
        core[ty * n + tx] = 1;
      }
    }
    this.softShadow(core);
  }

  /** Soft elliptical ground shadow (model coordinates, axis-aligned on the screen), only where nothing else is. */
  shadowEll(cx: number, cy: number, rx: number, ry: number): void {
    const n = this.n;
    const core = new Uint8Array(n * n);
    const ccx = this.ox(cx, cy) + this.c;
    const ccy = this.oy(cx, cy) + this.c;
    rx *= this.k;
    ry *= this.k;
    for (let y = Math.max(0, Math.floor(ccy - ry)); y <= Math.min(n - 1, Math.ceil(ccy + ry)); y++) {
      for (let x = Math.max(0, Math.floor(ccx - rx)); x <= Math.min(n - 1, Math.ceil(ccx + rx)); x++) {
        if (((x - ccx) / rx) ** 2 + ((y - ccy) / ry) ** 2 <= 1) core[y * n + x] = 1;
      }
    }
    this.softShadow(core);
  }

  /** Paints the shadow mask where the sprite is still empty, with a one-pixel feathered rim around it. */
  private softShadow(core: Uint8Array): void {
    const n = this.n;
    const full = parseColor(SHADOW_RGBA);
    const soft = parseColor(SHADOW_SOFT);
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const i = y * n + x;
        if (this.d[i * 4 + 3] !== 0) continue;
        let col: Rgba | null = null;
        if (core[i]) col = full;
        else if ((x > 0 && core[i - 1]) || (x < n - 1 && core[i + 1]) || (y > 0 && core[i - n]) || (y < n - 1 && core[i + n])) col = soft;
        if (!col) continue;
        this.d[i * 4] = col[0];
        this.d[i * 4 + 1] = col[1];
        this.d[i * 4 + 2] = col[2];
        this.d[i * 4 + 3] = Math.round(col[3] * 255);
      }
    }
  }
}

function rotation(dir: number, dirs: number): [number, number] {
  const a = (dir * 2 * Math.PI) / dirs;
  const q = (dirs / 4) | 0;
  // exact values at the quarter turns, so those are pure integer rotations
  if (dir % q === 0) return [[1, 0, -1, 0][dir / q], [0, 1, 0, -1][dir / q]];
  return [Math.cos(a), Math.sin(a)];
}

const wrapDir = (d: number, n: number): number => ((d % n) + n) % n;

// part ids
const ID_SHELL = 1;
const ID_PRON = 2;
const ID_HEAD = 3;
const ID_THIN = 4;
const ID_WING = 5;
const ID_EYE = 6;
const ID_BODY = 7;
const ID_THORAX = 8;

/** Short bristles standing out of the outline of an ellipse at the given angles (model radians). */
function bristles(p: Pix, cx: number, cy: number, rx: number, ry: number, angles: readonly number[], len: number, colour: string): void {
  for (const a of angles) {
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    p.stroke(
      [
        [cx + ca * (rx - 0.5), cy + sa * (ry - 0.5)],
        [cx + ca * (rx + len), cy + sa * (ry + len)],
      ],
      colour,
      ID_THIN,
    );
  }
}

// ---- beetle -----------------------------------------------------------------------------------------------------------

const BEETLE_RAMP = ramp(['#070d0b', '#0b1512', '#101d18', '#152820', '#1c352b', '#244537', '#2d5446', '#3a6a58', '#4a8570']);
const PRON_RAMP = ramp(['#050a08', '#08100d', '#0d1713', '#121f1a', '#1a2f26', '#223c31', '#2b4c3f']);
const HEAD_RAMP = ramp(['#060b09', '#0b1410', '#101c17', '#15241d', '#1c3028', '#254236']);
const BEETLE_EYE = ramp(['#020403', '#070c0a', '#141f1a', '#2a3a33']);
const BEETLE_SPEC: Spec = [
  [0.95, '#6aa78f', 0.55],
  [0.972, '#a8d9c6', 0.85],
  [0.99, '#e6f6ee'],
];
const PRON_SPEC: Spec = [
  [0.975, '#4f8a74', 0.7],
  [0.992, '#b8dccd'],
];

/** Tripod A = front-left, middle-right, rear-left; B = the other three (as for the ant). */
const inTripodA = (pair: number, side: number): boolean => (pair === 1 ? side === 1 : side === -1);
const SWING_A = [4, 0, -4, 0];
const SWING_B = [-4, 0, 4, 0];
/** [x of the hip, lean: 1 forwards, 0 sideways, -1 backwards] */
const BEETLE_LEGS: readonly (readonly [number, number])[] = [
  [11, 1],
  [1, 0],
  [-11, -1],
];
const ANTENNA_TIP = [12, 14, 12, 10];
/** Rows of punctures on a wing case, as fractions of its half width. */
const STRIAE = [0.3, 0.54, 0.77];

/** `reach` < 1 draws the legs in towards the body (a beetle at rest). */
function buildBeetle(dir: number, frame: number, reach = 1): Uint8ClampedArray {
  const [cos, sin] = rotation(dir, BEETLE_DIRS);
  const p = new Pix(cos, sin, 8, 0);
  const LEG = '#0a120e';
  const LEG_LIT = '#1e3229';
  // 1. six jointed legs (thick femur, thinner tibia, hair-thin tarsus with a claw), the swing of the tripods shifts the feet
  // Gait and twitch are keyed by the SCREEN side (gs), so a left-facing beetle is the mirror image of a right-facing one.
  const flip = cos < -1e-9 ? -1 : 1;
  BEETLE_LEGS.forEach(([xi, k], pair) => {
    for (const s of [-1, 1]) {
      const sw = (inTripodA(pair, s * flip) ? SWING_A : SWING_B)[frame];
      const knee: Pt = [xi + k * 5 + 1 + sw * 0.5, s * 16.5 * reach];
      const ankle: Pt = [knee[0] + k * 4 + sw * 0.6 + (k === 0 ? 1 : 0), s * 21 * reach];
      const toe: Pt = [ankle[0] + k * 2 + 1, s * 22.5 * reach];
      p.limb([[xi, s * 7], knee, ankle], [3, 2.2, 1.3], LEG, ID_THIN, LEG_LIT);
      p.stroke([ankle, toe], LEG, ID_THIN, 1, -1, ['#24382f', 2]);
      p.dot(knee[0], knee[1], '#35524a', ID_THIN);
    }
  });
  // 2. wing cases: two glossy ridges with the seam between them, rows of punctures and the little scutellum behind the pronotum
  p.blob(-6, 0, 21, 14.4, BEETLE_RAMP, {
    id: ID_SHELL,
    seed: 11,
    jitter: 0.05,
    bias: -0.02,
    rim: 0.3,
    split: 0.5,
    spec: BEETLE_SPEC,
    deco: (mx, my, _ox, _oy, nx) => {
      const ay = Math.abs(my);
      if (ay < 0.6) return ['#040807'];
      if (mx > 1.2 && ay < (mx - 1.2) * 0.55) return ay > (mx - 2.6) * 0.55 ? ['#040807', 0.85] : ['#13241d']; // scutellum
      const s = Math.sqrt(Math.max(0, 1 - nx * nx));
      for (const k of STRIAE) {
        if (Math.abs(ay - k * 14.4 * s) < 0.55) return ['#060c0a', ((Math.round(mx) % 3) + 3) % 3 === 0 ? 0.25 : 0.6];
      }
      return undefined;
    },
  });
  // 3. pronotum with its median line, head, bulging eyes, pincer mandibles
  p.blob(14, 0, 8.8, 10.8, PRON_RAMP, {
    id: ID_PRON,
    seed: 5,
    jitter: 0.04,
    rim: 0.35,
    spec: PRON_SPEC,
    deco: (mx, my, _ox, _oy, nx) => (Math.abs(my) < 0.55 && nx < 0.55 && mx > 6 ? ['#030605', 0.55] : undefined),
  });
  for (const s of [-1, 1]) p.blob(25.6, s * 5.4, 2.5, 2.2, BEETLE_EYE, { id: ID_EYE, spec: [[0.975, '#d6e2dc']] });
  p.blob(25, 0, 6.6, 6, HEAD_RAMP, { id: ID_HEAD, seed: 3, rim: 0.3, spec: [[0.985, '#5f9a84', 0.8]] });
  for (const s of [-1, 1]) {
    p.limb(
      [
        [29.5, s * 2.4],
        [33.5, s * 3.8],
        [35.6, s * 1.2],
      ],
      [2.6, 1.8, 1],
      '#070c0a',
      ID_THIN,
      '#2b4c3f',
    );
    p.stroke(
      [
        [30, s * 4.6],
        [32.5, s * 6.2],
      ],
      LEG,
      ID_THIN,
    );
  }
  // 4. beaded antennae; the two twitch out of step
  for (const s of [-1, 1]) {
    const tipY = ANTENNA_TIP[(frame + (s * flip > 0 ? 0 : 2)) % 4];
    p.stroke(
      [
        [28, s * 5.5],
        [32, s * (tipY - 3)],
        [36, s * tipY],
        [41, s * (tipY + 1)],
      ],
      LEG,
      ID_THIN,
      1,
      -1,
      ['#2c4439', 2],
    );
  }
  p.shadow(4, 6, (1 << ID_SHELL) | (1 << ID_PRON) | (1 << ID_HEAD) | (1 << ID_EYE));
  return p.d;
}

// ---- fly --------------------------------------------------------------------------------------------------------------------

const FLY_RAMP = ramp(['#0a0c0e', '#0f1214', '#16191c', '#1c1f22', '#24282b', '#2b3033', '#353b3f', '#3e4549', '#4c5357', '#5b6165']);
const FLY_HEAD = ramp(['#0a0c0e', '#0f1214', '#1c1f22', '#2b3033', '#3e4549']);
const EYE_RAMP = ramp(['#2a0a08', '#40100c', '#581710', '#6e1e14', '#82271a', '#943320', '#a6422c', '#b6563a']);
const EYE_SPEC: Spec = [
  [0.96, '#cf8062', 0.7],
  [0.988, '#f4c8b0'],
];
const FLY_SPEC: Spec = [
  [0.972, '#7b8288', 0.6],
  [0.99, '#aab1b6', 0.9],
];
/** [x of the hip, lean] */
const FLY_LEGS: readonly (readonly [number, number])[] = [
  [8, 1],
  [1, 0],
  [-7, -1],
];

/** Half width of a wing along its length (narrow at the root, widest at 70 %, rounded tip), 1 = the widest place. */
const wingHalf = (s: number): number => (Math.pow(s, 0.6) * Math.sqrt(Math.max(0, 1 - s * s * s * s))) / 0.7;

/** Membrane of a fly's wing: darker leading edge (v < 0), three long veins from the root, two cross veins, a streak of sheen. */
function wingColour(u: number, v: number, hw: number, L: number, fill: string, edge: string, vein: string): Deco | undefined {
  if (hw - Math.abs(v) < 0.95) return [edge, v < 0 ? 1 : 0.75];
  if (u < L * 0.1) return [vein, 0.85];
  const q = v / hw;
  for (const c of [-0.5, -0.06, 0.42]) if (Math.abs(v - c * hw) < 0.55) return [vein];
  if (Math.abs(u - L * 0.5) < 0.55 && q > -0.06 && q < 0.42) return [vein, 0.8];
  if (Math.abs(u - L * 0.74) < 0.55 && q > -0.5 && q < -0.06) return [vein, 0.8];
  if (u > L * 0.52 && u < L * 0.86 && q > -0.4 && q < -0.18) return ['rgba(250,253,255,.5)'];
  return [fill];
}

function buildFly(dir: number, pose: number): Uint8ClampedArray {
  const [cos, sin] = rotation(dir, FLY_DIRS);
  const p = new Pix(cos, sin, 0, 0);
  const air = pose >= 2;
  const LEG = '#121416';
  const wing = (bx: number, by: number, ang: number, L: number, W: number, s: number, fill: string, edge: string, vein: string): void =>
    p.shape(bx, by, ang, L, (t) => W * wingHalf(t), (u, v, hw) => wingColour(u, v * s, hw, L, fill, edge, vein), ID_WING);
  // 1. airborne: spread, translucent wings behind the body (two wing-beat frames)
  if (air) {
    for (const s of [-1, 1]) {
      const up = pose === 3;
      const ang = up ? Math.atan2(s * 0.95, -0.45) : Math.atan2(s * 0.64, -0.76);
      wing(1, s * 5, ang, up ? 29 : 33, up ? 5.6 : 7, s, 'rgba(214,232,246,.36)', 'rgba(140,160,176,.85)', 'rgba(96,116,134,.85)');
    }
  }
  // 2. legs: standing, rubbing the front pair (fidget) or trailing behind (airborne); bristly, with pale joints
  FLY_LEGS.forEach(([xi, k], pair) => {
    for (const s of [-1, 1]) {
      let knee: Pt;
      let foot: Pt;
      let toe: Pt;
      if (air) {
        knee = [xi - 2, s * 12];
        foot = [xi - 8, s * 14];
        toe = [xi - 11, s * 13];
      } else if (pose === 1 && pair === 0) {
        knee = [16, s * 12];
        foot = [22, s * 5];
        toe = [24, s * 2];
      } else {
        knee = [xi + k * 6, s * 13.5];
        foot = [knee[0] + k * 5 + 1.5, s * 17.5];
        toe = [foot[0] + k * 2 + 1, s * 19.5];
      }
      p.limb([[xi, s * 5], knee], [2.4, 1.6], LEG, ID_THIN, '#2b3033');
      p.stroke([knee, foot, toe], LEG, ID_THIN, 1, -1, ['#3e4549', 3]);
      p.dot(knee[0], knee[1], '#5b6165', ID_THIN);
      p.dot((knee[0] + foot[0]) / 2 + 1, (knee[1] + foot[1]) / 2 + s, LEG, ID_THIN); // a bristle on the shin
    }
  });
  // 3. abdomen with banded segments and a bristly tip, thorax with three dark stripes, head with big compound eyes
  bristles(p, -12, 0, 13.2, 9.6, [Math.PI, 2.75, -2.75, 2.35, -2.35], 3, '#0a0c0e');
  p.blob(-12, 0, 13.2, 9.6, FLY_RAMP, {
    id: ID_BODY,
    seed: 31,
    jitter: 0.07,
    bias: -0.03,
    rim: 0.3,
    spec: FLY_SPEC,
    deco: (mx, my, _ox, _oy, _nx, ny) => {
      for (const b of [-19, -12.5, -6]) {
        const d = mx - (b - 3 * ny * ny);
        if (Math.abs(d) < 0.75) return ['#050607', 0.8];
        if (d > 0.75 && d < 2.2) return ['#8a9298', 0.22]; // the dusted front edge of the next segment
      }
      if (Math.abs(my) < 0.6) return ['#050607', 0.45];
      return undefined;
    },
  });
  bristles(p, 3, 0, 9.6, 8.8, [1.2, -1.2, 1.75, -1.75, 2.3, -2.3], 2.4, '#0a0c0e');
  p.blob(3, 0, 9.6, 8.8, FLY_RAMP, {
    id: ID_THORAX,
    seed: 32,
    jitter: 0.07,
    bias: 0.04,
    rim: 0.3,
    spec: FLY_SPEC,
    deco: (mx, my, _ox, _oy, nx) => {
      const ay = Math.abs(my);
      if (nx > -0.82 && nx < 0.8 && (ay < 0.8 || Math.abs(ay - 3.7) < 0.9)) return ['#0c0e10', 0.75];
      // rows of short bristles
      const ix = Math.round(mx);
      const iy = Math.round(my);
      if ((((ix * 3 + iy * 5) % 17) + 17) % 17 === 0) return ['#050607', 0.55];
      return undefined;
    },
  });
  p.blob(-6.4, 0, 3.2, 4.6, FLY_RAMP, { id: ID_THORAX, seed: 35, bias: 0.02, rim: 0.4, spec: FLY_SPEC }); // scutellum
  p.blob(14, 0, 6.2, 7, FLY_HEAD, {
    id: ID_HEAD,
    seed: 33,
    rim: 0.3,
    deco: (_mx, my, _ox, _oy, nx) => (Math.abs(my) < 1.3 && nx > -0.2 ? ['#9aa2a8', 0.55] : undefined), // silvery face between the eyes
  });
  for (const s of [-1, 1]) {
    p.blob(15, s * 4.9, 4.5, 4.2, EYE_RAMP, {
      id: ID_EYE,
      seed: 34,
      rim: 0.25,
      spec: EYE_SPEC,
      deco: (_mx, _my, ox, oy) => (((ox + oy) & 1) === 0 ? ['#2a0a08', 0.22] : undefined), // facets
    });
    p.stroke(
      [
        [19.5, s * 1.4],
        [21.6, s * 2.2],
      ],
      LEG,
      ID_THIN,
    );
  }
  p.limb(
    [
      [19.5, 0],
      [pose === 1 ? 25 : 23, 0],
    ],
    [2, 1.4],
    LEG,
    ID_THIN,
  );
  // 4. grounded: translucent wings folded over the back (the fidget lifts and spreads their tips a little)
  if (!air) {
    for (const s of [-1, 1]) {
      const a = pose === 1 ? 0.3 : 0.17;
      wing(5, s * 3.4, Math.atan2(s * Math.sin(a), -Math.cos(a)), 30, 5.4, s, 'rgba(214,232,246,.30)', 'rgba(140,160,176,.72)', 'rgba(96,116,134,.7)');
    }
  }
  return p.d;
}

/** The fly's ground shadow on its own (the airborne fly keeps it on the ground while the body is lifted). */
function buildFlyShadow(): Uint8ClampedArray {
  const p = new Pix(1, 0, 0, 0);
  p.shadowEll(6, 8, 19, 10.5);
  return p.d;
}

// ---- corpses ------------------------------------------------------------------------------------------------------------

interface DeadBeetleColours {
  rim: Rgba[];
  belly: Rgba[];
  head: Rgba[];
  line: string;
  lightLine: string;
  leg: string;
  legLit: string;
  joint: string;
  mould: string;
  feeler: string;
}

const DEAD_BEETLE: DeadBeetleColours = {
  rim: ramp(['#090d0b', '#0c1210', '#121a16', '#1a2b24', '#22382e']),
  belly: ramp(['#161a15', '#1d221c', '#242a22', '#2b3229', '#333b30', '#3c4538', '#454f40', '#4f5a49', '#5a6652']),
  head: ramp(['#0b0e0b', '#101410', '#1b211a', '#2b3328', '#3c4638']),
  line: '#11150f',
  lightLine: '#6f7b66',
  leg: '#2e382c',
  legLit: '#4a5746',
  joint: '#7f8c76',
  mould: '#b4bca4',
  feeler: '#3c4638',
};

/** The plain carrion: the same corpse long dead, dried out to grey-brown. */
const DRY_BEETLE: DeadBeetleColours = {
  rim: ramp(['#1c160f', '#241d14', '#30271c', '#3b3226', '#463c2e']),
  belly: ramp(['#30281e', '#3b3226', '#453a2d', '#4f4234', '#5c4e3d', '#6a5a46', '#77654f', '#857158', '#978366']),
  head: ramp(['#1a140e', '#241d14', '#3b3226', '#4f4234', '#6a5a46']),
  line: '#241c13',
  lightLine: '#a08a6a',
  leg: '#4e4030',
  legLit: '#6e5c46',
  joint: '#9a8664',
  mould: '#c4bda0',
  feeler: '#5a4a38',
};

function buildDeadBeetle(dir: number, col: DeadBeetleColours, k = 1): Uint8ClampedArray {
  const [cos, sin] = rotation(dir, FLY_DIRS);
  const p = new Pix(cos, sin, 6, 0, PREY_SIZE, PREY_CENTER, k);
  // the dull edge of the wing cases under the belly, belly plates on top
  p.blob(-4, 0, 23.6, 16, col.rim, { id: ID_SHELL, seed: 21, jitter: 0.05, rim: 0.3 });
  p.blob(-4, 0, 21.2, 13.4, col.belly, {
    id: ID_BODY,
    seed: 22,
    jitter: 0.05,
    bias: -0.05,
    rim: 0.35,
    deco: (mx, my, _ox, _oy, _nx, ny) => {
      // the sutures between the belly plates bow backwards at the sides, each with a lit lip behind it
      for (const plate of [-20, -14.5, -9, -3.5]) {
        const d = mx - (plate - 4 * ny * ny);
        if (Math.abs(d) < 0.7) return [col.line, 0.9];
        if (d < -0.7 && d > -1.9) return [col.lightLine, 0.4];
      }
      // the chest: a keel down the middle and the plates the legs are set in
      if (mx > 0.5 && Math.abs(my) < 0.7) return [col.line, 0.7];
      if (Math.abs(mx - 1.2) < 0.7) return [col.line, 0.85];
      if (mx > 1.9 && Math.abs(mx - 9) < 0.6) return [col.line, 0.55];
      return undefined;
    },
  });
  p.blob(17.5, 0, 6.6, 9.6, col.belly, { id: ID_BODY, seed: 24, jitter: 0.05, bias: -0.12, rim: 0.4 }); // the plate under the pronotum
  p.blob(26.4, 0, 7.2, 7, col.head, { id: ID_HEAD, seed: 23, rim: 0.3 });
  for (const s of [-1, 1]) {
    p.dot(28.5, s * 4.5, '#080a07', ID_HEAD);
    p.dot(29.5, s * 4, '#080a07', ID_HEAD);
  }
  // six legs curled up over the belly: thick femur out, tibia curling back in, the tarsus hooked; lit joints
  for (const [xi, k] of [
    [12, 1],
    [3, 0],
    [-6, -1],
  ] as const) {
    for (const s of [-1, 1]) {
      const kx = xi + k * 6 + (k === 0 ? 2 : 0);
      const knee: Pt = [kx, s * 18];
      const ankle: Pt = [kx + k * 3 - 2, s * 20.5];
      p.blob(xi, s * 5.5, 2.8, 3.2, col.belly, { id: ID_BODY, rim: 0.5, bias: 0.08 }); // the hip
      p.limb([[xi, s * 7], knee, ankle], [3, 2.4, 1.4], col.leg, ID_THIN, col.legLit);
      p.stroke([ankle, [kx + k * 2 - 6, s * 17], [kx + k * 2 - 6.5, s * 13.5]], col.leg, ID_THIN, 1, -1, [col.line, 3]);
      p.dot(knee[0], knee[1], col.joint, ID_THIN);
    }
  }
  // dry mould specks
  for (const [mx, my] of [
    [-8, 6],
    [-7, 5],
    [-7, 6],
    [6, -6],
    [7, -6],
    [-18, 4],
    [-19, 5],
    [-18, 5],
    [-12, -5],
  ]) {
    p.dot(mx, my, col.mould, ID_BODY, 0.8, ID_BODY);
  }
  // limp mandibles and antennae
  for (const s of [-1, 1]) {
    p.limb(
      [
        [32, s * 3.4],
        [37.5, s * 5.6],
      ],
      [2.4, 1],
      col.line,
      ID_THIN,
    );
    p.stroke(
      [
        [30.5, s * 6],
        [35, s * 12],
        [39, s * 13.5],
        [42, s * 11.5],
      ],
      col.feeler,
      ID_THIN,
      1,
      -1,
      [col.line, 3],
    );
  }
  p.shadow(4, 6, (1 << ID_SHELL) | (1 << ID_BODY) | (1 << ID_HEAD));
  return p.d;
}

const DEAD_FLY_BELLY = ramp(['#2a2824', '#34322e', '#3f3d37', '#4b4841', '#5a564d', '#69645a', '#777165', '#868071', '#958e7d', '#a39b88']);
const DEAD_FLY_HEAD = ramp(['#161614', '#1e1e1c', '#2e2d2a', '#403e39', '#58554d']);
const DEAD_EYE = ramp(['#1c0e0e', '#241212', '#341a1a', '#4a2626', '#5e3434']);

function buildDeadFly(dir: number): Uint8ClampedArray {
  const [cos, sin] = rotation(dir, FLY_DIRS);
  const p = new Pix(cos, sin, 0, 0);
  // wings splayed flat to the sides, dry and faint (one a little more bent than the other)
  for (const s of [-1, 1]) {
    const ang = Math.atan2(s * 0.55, -0.83) + (s > 0 ? 0.2 : 0);
    const L = 31;
    p.shape(1, s * 5, ang, L, (t) => 6.4 * wingHalf(t), (u, v, hw) => wingColour(u, v * s, hw, L, 'rgba(200,214,226,.28)', 'rgba(120,134,148,.65)', 'rgba(110,124,138,.6)'), ID_WING);
  }
  bristles(p, -12, 0, 13.2, 9.6, [Math.PI, 2.7, -2.7], 2.6, '#1e1e1c');
  p.blob(-12, 0, 13.2, 9.6, DEAD_FLY_BELLY, {
    id: ID_BODY,
    seed: 41,
    jitter: 0.06,
    bias: -0.05,
    rim: 0.35,
    deco: (mx, _my, _ox, _oy, _nx, ny) => {
      for (const b of [-20, -14, -8, -2.5]) {
        const d = mx - (b - 3 * ny * ny);
        if (Math.abs(d) < 0.7) return ['#211f1c', 0.8];
        if (d < -0.7 && d > -1.8) return ['#b8b09c', 0.3];
      }
      return undefined;
    },
  });
  p.blob(3, 0, 9.6, 8.8, DEAD_FLY_BELLY, {
    id: ID_THORAX,
    seed: 42,
    jitter: 0.06,
    bias: -0.14,
    rim: 0.35,
    deco: (_mx, my, _ox, _oy, nx) => (Math.abs(my) < 0.7 && Math.abs(nx) < 0.85 ? ['#211f1c', 0.6] : undefined),
  });
  p.blob(14, 0, 6.2, 7, DEAD_FLY_HEAD, { id: ID_HEAD, seed: 43, rim: 0.3 });
  for (const s of [-1, 1]) p.blob(15, s * 4.9, 4.5, 4.2, DEAD_EYE, { id: ID_EYE, seed: 44, jitter: 0.06, rim: 0.3 });
  p.limb(
    [
      [19.5, 0],
      [23, 0],
    ],
    [2, 1.4],
    '#211f1c',
    ID_THIN,
  );
  // six legs drawn up over the belly, curled in
  const LEG = '#1c1a18';
  for (const [xi, k] of [
    [8, 1],
    [1, 0],
    [-7, -1],
  ] as const) {
    for (const s of [-1, 1]) {
      const knee: Pt = [xi + k * 6, s * 13.5];
      p.blob(xi, s * 4.4, 2.2, 2.4, DEAD_FLY_BELLY, { id: ID_THORAX, rim: 0.5, bias: -0.1 }); // the hip
      p.limb([[xi, s * 5.5], knee], [2.4, 1.6], LEG, ID_THIN, '#3a3731');
      p.stroke([knee, [xi + k * 10, s * 12], [xi + k * 5, s * 7.5], [xi + k * 3 + 1, s * 7.5]], LEG, ID_THIN, 1, -1, ['#3a3731', 3]);
      p.dot(knee[0], knee[1], '#6b6558', ID_THIN);
    }
  }
  p.shadow(4, 6, (1 << ID_BODY) | (1 << ID_THORAX) | (1 << ID_HEAD) | (1 << ID_EYE));
  return p.d;
}

// ---- caterpillar ------------------------------------------------------------------------------------------------------

const CAT_RAMP = ramp(['#2f4a14', '#3a5a1a', '#45661e', '#4f7022', '#628a2c', '#79a93a', '#84b642', '#8fc24a', '#a4d05e']);
const CAT_HEAD_RAMP = ramp(['#2a1508', '#3a1f0c', '#4a2911', '#5a3416', '#6a3f1c', '#7a4a22', '#8a5529', '#9a6130', '#b57a44']);
const CAT_SPEC: Spec = [
  [0.965, '#c5e58a', 0.75],
  [0.99, '#ecf8c4'],
];
const CAT_HEAD_SPEC: Spec = [
  [0.97, '#cf9a62', 0.75],
  [0.991, '#f4d8b0'],
];
const CAT_SEGMENTS = 7;

/**
 * Living caterpillar: seven round segments with a body wave running from the head to the tail (4 frames, one quarter of a
 * cycle each). Every segment is shifted sideways by the wave and a little along the body (the hump travels), the feet
 * (true legs in front, stubby prolegs behind, a pair of claspers at the tail) alternate. The fleeing set is stretched out
 * (wider spacing, bigger swing).
 */
function buildCaterpillar(dir: number, frame: number, flee: boolean, size = PREY_SIZE, k = 1): Uint8ClampedArray {
  const [cos, sin] = rotation(dir, CATERPILLAR_DIRS);
  const p = new Pix(cos, sin, 0, 0, size, (size - 1) / 2, k);
  const spacing = flee ? 8.3 : 7.8;
  const amp = flee ? 3.8 : 2.8;
  const ph = (frame * Math.PI) / 2;
  const at = (i: number): { x: number; y: number } => ({
    x: (i - 3) * spacing - 3.8 + 1.2 * Math.cos(i * 0.95 - ph),
    y: amp * Math.sin(i * 0.95 - ph),
  });
  const FOOT = '#2c4212';
  for (let i = 0; i < CAT_SEGMENTS; i++) {
    const { x, y } = at(i);
    const ry = 6.3 + 1.0 * Math.sin((Math.PI * i) / (CAT_SEGMENTS - 1));
    // feet on both flanks, the two sets swap with the wave
    const fx = (i + frame) % 2 === 0 ? -1.6 : 1.6;
    for (const s of [-1, 1]) {
      if (i === 0) {
        p.limb([[x - 2.5, y + s * 3], [x - 6.8, y + s * 4.6]], [3, 1.8], '#4f7022', ID_THIN, '#79a93a'); // claspers
      } else if (i >= CAT_SEGMENTS - 2) {
        // true legs: thin, brown, pointed
        for (const o of [-1.8, 1.8]) p.stroke([[x + fx * 0.6 + o, y + s * (ry - 1)], [x + fx * 0.6 + o + 0.8, y + s * (ry + 2.4)]], '#3a2410', ID_THIN);
      } else {
        // prolegs: stubby, with a dark sole
        p.limb([[x + fx, y + s * (ry - 1.5)], [x + fx, y + s * (ry + 0.9)]], [3.2, 2.8], '#4f7022', ID_THIN, '#79a93a');
        p.dot(x + fx, y + s * (ry + 1.9), FOOT, ID_THIN);
      }
    }
    p.blob(x, y, 6.2, ry, CAT_RAMP, {
      id: ID_BODY,
      seed: 20 + i,
      jitter: 0.04,
      bias: i % 2 ? -0.07 : -0.01,
      rim: 0.42,
      spec: CAT_SPEC,
      deco: (mx, my, _ox, _oy, nx, ny) => {
        const dx = mx - x;
        const dy = my - y;
        if (nx < -0.8 && Math.abs(ny) < 0.9) return ['#263c10', 0.7]; // the crease on the tail-side edge
        if (Math.abs(dy) < 0.75) return ['#d4ec9c', 0.5]; // pale line down the back
        const fl = Math.abs(dy) - ry * 0.68; // spiracle on each flank: a dark dot with a pale lip
        if (Math.abs(dx - 0.6) < 0.6 && Math.abs(fl) < 0.6) return ['#22330c'];
        if (Math.abs(dx + 0.6) < 0.6 && Math.abs(fl) < 0.6) return ['#d0e09a', 0.6];
        if (i % 3 === 1 && Math.abs(dx + 1.8) < 0.6 && Math.abs(Math.abs(dy) - 2.9) < 0.6) return ['#f0e27a']; // a pair of yellow warts
        return undefined;
      },
    });
  }
  // head capsule: glossy brown, the pale inverted Y of the sutures, a row of tiny eyes, mandibles and two short feelers
  const hx = at(CAT_SEGMENTS - 1).x + spacing * 0.86;
  const hy = at(CAT_SEGMENTS).y * 0.8;
  for (const s of [-1, 1]) {
    p.stroke(
      [
        [hx + 3, hy + s * 3.6],
        [hx + 6.4, hy + s * 6],
      ],
      '#2a1a0c',
      ID_THIN,
    );
    p.limb(
      [
        [hx + 4, hy + s * 1.8],
        [hx + 7, hy + s * 0.8],
      ],
      [2.2, 1.2],
      '#1c1008',
      ID_THIN,
    );
  }
  p.blob(hx, hy, 5.8, 5.8, CAT_HEAD_RAMP, {
    id: ID_HEAD,
    seed: 7,
    jitter: 0.04,
    rim: 0.4,
    spec: CAT_HEAD_SPEC,
    deco: (mx, my) => {
      const dx = mx - hx;
      const ay = Math.abs(my - hy);
      if (dx < 0.5 ? ay < 0.6 : Math.abs(ay - (dx - 0.5) * 0.7) < 0.6) return ['#d9a868', 0.6];
      return undefined;
    },
  });
  for (const s of [-1, 1]) {
    p.dot(hx + 3.4, hy + s * 3.4, '#0c0806', ID_HEAD, 1, ID_HEAD);
    p.dot(hx + 4.2, hy + s * 2.4, '#0c0806', ID_HEAD, 1, ID_HEAD);
    p.dot(hx + 2.4, hy + s * 4.2, '#0c0806', ID_HEAD, 1, ID_HEAD);
  }
  p.shadow(Math.round(4 * k), Math.round(6 * k), (1 << ID_BODY) | (1 << ID_HEAD));
  return p.d;
}

const DEAD_CAT_RAMP = ramp(['#1d1f16', '#25271d', '#2c2f23', '#33362a', '#3c3f31', '#454839', '#4f5240', '#5a5d48', '#706f58']);
const DEAD_CAT_HEAD = ramp(['#16110c', '#1f1812', '#2e231a', '#42332a', '#574539']);
const DEAD_CAT_RIM = ramp(['#10120c', '#14160f', '#1c1f15']);

/** Dead caterpillar: curled on its side like a 'C', dull olive-grey, tiny pins of legs on the inner side, a few pale-yellow droplets. */
function buildDeadCaterpillar(dir: number): Uint8ClampedArray {
  const [cos, sin] = rotation(dir, CATERPILLAR_CORPSE_DIRS);
  const p = new Pix(cos, sin, 0, 0);
  const R = 15.2;
  const a = (i: number): number => 0.6 + i * 0.66;
  const xy = (i: number, r: number): [number, number] => [r * Math.cos(a(i)), r * Math.sin(a(i))];
  // pins of legs on the inner side of the curl (the body is drawn over their roots)
  for (let i = 0; i < CAT_SEGMENTS; i++) {
    for (const o of [-0.12, 0.12]) {
      const ang = a(i) + o;
      p.stroke(
        [
          [(R - 5) * Math.cos(ang), (R - 5) * Math.sin(ang)],
          [(R - 11) * Math.cos(ang + 0.12), (R - 11) * Math.sin(ang + 0.12)],
        ],
        i >= CAT_SEGMENTS - 2 ? '#1b150e' : '#26281c',
        ID_THIN,
      );
    }
  }
  // dull edge under the body first, then the segments
  for (let i = 0; i < CAT_SEGMENTS; i++) {
    const [x, y] = xy(i, R);
    p.blob(x, y, 8, 8, DEAD_CAT_RIM, { id: ID_SHELL, seed: 50 + i });
  }
  for (let i = 0; i < CAT_SEGMENTS; i++) {
    const [x, y] = xy(i, R);
    const ca = Math.cos(a(i));
    const sa = Math.sin(a(i));
    p.blob(x, y, 6.7, 6.7, DEAD_CAT_RAMP, {
      id: ID_BODY,
      seed: 60 + i,
      jitter: 0.06,
      bias: -0.04,
      rim: 0.4,
      deco: (mx, my) => {
        // u along the body (around the curl), v across it (outwards)
        const u = (mx - x) * -sa + (my - y) * ca;
        const v = (mx - x) * ca + (my - y) * sa;
        if (u < -4.6 && Math.abs(v) < 5.5) return ['#14160e', 0.75]; // the crease to the previous segment
        if (Math.abs(v - 0.5) < 0.7) return ['#7c7c62', 0.35]; // faded line down the back
        const sp = u * u + (v + 3.6) * (v + 3.6); // spiracle on the inner flank
        if (sp < 0.6) return ['#0f100a', 0.85];
        return undefined;
      },
    });
  }
  const [hx, hy] = xy(CAT_SEGMENTS, R - 0.6);
  p.blob(hx, hy, 6, 6, DEAD_CAT_HEAD, { id: ID_HEAD, seed: 77, rim: 0.4 });
  const [ex, ey] = xy(CAT_SEGMENTS + 0.25, R - 3.4);
  p.dot(ex, ey, '#070504', ID_HEAD, 1, ID_HEAD);
  const [fx, fy] = xy(CAT_SEGMENTS + 0.33, R - 1.6);
  p.dot(fx, fy, '#070504', ID_HEAD, 1, ID_HEAD);
  // pale-yellow droplets: two bigger ones near the head and the middle, two small specks
  const drop = (x: number, y: number, big: boolean): void => {
    const dx = Math.round(p.ox(x, y));
    const dy = Math.round(p.oy(x, y));
    const dots: readonly (readonly [number, number, string])[] = big
      ? [
          [0, -1, '#e4d98a'],
          [1, -1, '#e4d98a'],
          [-1, 0, '#e4d98a'],
          [0, 0, '#fff3b0'],
          [1, 0, '#e4d98a'],
          [2, 0, '#b8a85a'],
          [-1, 1, '#e4d98a'],
          [0, 1, '#e4d98a'],
          [1, 1, '#e4d98a'],
          [2, 1, '#b8a85a'],
          [0, 2, '#b8a85a'],
          [1, 2, '#b8a85a'],
        ]
      : [
          [0, 0, '#fff3b0'],
          [1, 0, '#e4d98a'],
          [0, 1, '#e4d98a'],
          [1, 1, '#b8a85a'],
        ];
    for (const [ox, oy, c] of dots) p.put(dx + ox, dy + oy, c, 1, ID_THIN);
  };
  const [d1x, d1y] = xy(CAT_SEGMENTS, R + 9.4);
  drop(d1x, d1y, true);
  const [d2x, d2y] = xy(3, R + 9.4);
  drop(d2x, d2y, true);
  const [d3x, d3y] = xy(5, R - 12.4);
  drop(d3x, d3y, false);
  const [d4x, d4y] = xy(1, R + 11);
  drop(d4x, d4y, false);
  p.shadow(4, 6, (1 << ID_SHELL) | (1 << ID_BODY) | (1 << ID_HEAD));
  return p.d;
}

// ---- caches ---------------------------------------------------------------------------------------------------------------------

const cache = new Map<number, Uint8ClampedArray>();

function cached(key: number, build: () => Uint8ClampedArray): Uint8ClampedArray {
  let v = cache.get(key);
  if (!v) {
    v = build();
    cache.set(key, v);
  }
  return v;
}

/** RGBA (PREY_SIZE x PREY_SIZE, row-major) of one living-beetle variant. The array is shared: do not modify it. */
export function beetlePixels(dir: number, frame: number): Uint8ClampedArray {
  const d = wrapDir(dir, BEETLE_DIRS);
  const f = wrapDir(frame, BEETLE_FRAMES);
  return cached(d * 10 + f, () => buildBeetle(d, f));
}

/** RGBA of a beetle standing still with its legs drawn in, facing right. Shared array. */
export function restingBeetlePixels(): Uint8ClampedArray {
  return cached(900, () => buildBeetle(0, 1, 0.85));
}

/** RGBA of one living-fly variant (pose 0 folded, 1 fidget, 2/3 airborne wing-beat), without shadow. Shared array. */
export function flyPixels(dir: number, pose: number): Uint8ClampedArray {
  const d = wrapDir(dir, FLY_DIRS);
  const q = wrapDir(pose, FLY_POSES);
  return cached(1000 + d * 10 + q, () => buildFly(d, q));
}

export function flyShadowPixels(): Uint8ClampedArray {
  return cached(2000, buildFlyShadow);
}

export function deadBeetlePixels(dir: number): Uint8ClampedArray {
  const d = wrapDir(dir, FLY_DIRS);
  return cached(3000 + d, () => buildDeadBeetle(d, DEAD_BEETLE));
}

/** RGBA of the dried-out, grey-brown beetle corpse (the plain carrion: a slightly bigger beetle), head to the right. Shared array. */
export function dryBeetlePixels(): Uint8ClampedArray {
  return cached(3500, () => buildDeadBeetle(0, DRY_BEETLE, 1.06));
}

export function deadFlyPixels(dir: number): Uint8ClampedArray {
  const d = wrapDir(dir, FLY_DIRS);
  return cached(4000 + d, () => buildDeadFly(d));
}

/** RGBA of one living-caterpillar variant: direction (16), wave frame (4) and whether it is fleeing (stretched). Shared array. */
export function caterpillarPixels(dir: number, frame: number, flee: boolean): Uint8ClampedArray {
  const d = wrapDir(dir, CATERPILLAR_DIRS);
  const f = wrapDir(frame, CATERPILLAR_FRAMES);
  return cached(5000 + (flee ? 500 : 0) + d * 10 + f, () => buildCaterpillar(d, f, flee));
}

/** Side of the square grid of fatCaterpillarPixels(). */
export const FAT_CATERPILLAR_SIZE = 121;

/** RGBA (FAT_CATERPILLAR_SIZE squared) of a motionless, well-fed caterpillar (1.38 times the usual one), facing left. Shared array. */
export function fatCaterpillarPixels(): Uint8ClampedArray {
  return cached(5900, () => buildCaterpillar(CATERPILLAR_DIRS / 2, 0, false, FAT_CATERPILLAR_SIZE, 1.38));
}

/** RGBA of the curled corpse of a caterpillar (8 directions). Shared array. */
export function deadCaterpillarPixels(dir: number): Uint8ClampedArray {
  const d = wrapDir(dir, CATERPILLAR_CORPSE_DIRS);
  return cached(6000 + d, () => buildDeadCaterpillar(d));
}
