import { FINE } from './fine';
import { RasterSprite } from './hiveArt';
import { Raster } from './raster';
import type { Ctx2D } from './sprites';
import type { CanvasFactory } from './terrainRender';

/** Web thread colour: light and semi-transparent, the ground and the ants show through. */
const WEB = 'rgba(235,230,215,0.35)';
/** A drop of dew on a thread: brighter, still translucent. */
const DEW = 'rgba(244,250,255,0.66)';
const BODY = '#1a1410';
const BACK = '#6b2a1d';

const PX = 1 / FINE;
const SPOKES = 12;
/** Rings at these fractions of the radius: a tight hub, then wider and wider (the last one is the rim). */
const RINGS = [0.1, 0.24, 0.4, 0.56, 0.72, 0.86, 0.96];
/** How far a ring sags towards the centre midway between two spokes (fraction of its radius). */
const SAG = 0.07;
const ROT = 0.17;

/** Small integer hash -> 0..1 (which crossings carry dew). */
function hash(a: number, b: number): number {
  let h = (Math.imul(a + 11, 0x9e3779b1) ^ Math.imul(b + 5, 0x85ebca6b)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0;
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

/** Fine-pixel cells of one web pose: [dx, dy] pairs relative to the floored centre cell; `dew` cells are not in `thread`. */
interface WebCells {
  thread: Int16Array;
  dew: Int16Array;
}

const webCache = new Map<string, WebCells>();

function buildWeb(x: number, y: number, r: number, sway: readonly number[]): WebCells {
  const seen = new Set<number>();
  const cx = Math.floor(x * FINE);
  const cy = Math.floor(y * FINE);
  const rf = r * FINE;
  const thread: number[] = [];
  const dew: number[] = [];
  const plot = (px: number, py: number, out: number[]): void => {
    const ix = Math.floor(px * FINE);
    const iy = Math.floor(py * FINE);
    // The circle test uses the exact (unfloored) centre so the web is round; the dedupe key only needs a stable cell index,
    // hence the floored centre.
    if (Math.hypot(ix + 0.5 - x * FINE, iy + 0.5 - y * FINE) > rf) return;
    const key = (iy - cy + 4096) * 8192 + (ix - cx + 4096);
    if (seen.has(key)) return;
    seen.add(key);
    out.push(ix - cx, iy - cy);
  };
  const seg = (Math.PI * 2) / SPOKES;
  const radius = (k: number, a: number): number => {
    const f = (((a - ROT) / seg) % 1 + 1) % 1; // 0 at a spoke, 0.5 midway
    return r * RINGS[k] * (1 - SAG * Math.sin(Math.PI * f)) + sway[k];
  };
  // Dew first (so a thread never paints over a drop): on some crossings of a ring and a spoke, and a few hanging
  // midway along an arc.
  for (let k = 1; k < RINGS.length; k++) {
    for (let i = 0; i < SPOKES; i++) {
      const a = ROT + i * seg;
      if (hash(k, i) < 0.3) plot(x + Math.cos(a) * radius(k, a), y + Math.sin(a) * radius(k, a), dew);
      const m = a + seg * (0.3 + hash(i, k + 40) * 0.4);
      if (hash(k + 20, i) < 0.14) plot(x + Math.cos(m) * radius(k, m), y + Math.sin(m) * radius(k, m), dew);
    }
  }
  for (let i = 0; i < SPOKES; i++) {
    const a = ROT + i * seg;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    for (let d = PX; d <= r; d += PX / 2) plot(x + ca * d, y + sa * d, thread);
  }
  for (let k = 0; k < RINGS.length; k++) {
    const steps = Math.ceil((Math.PI * 2 * r * RINGS[k]) / (PX / 2));
    for (let s = 0; s < steps; s++) {
      const a = (s / steps) * Math.PI * 2;
      const rad = radius(k, a);
      plot(x + Math.cos(a) * rad, y + Math.sin(a) * rad, thread);
    }
  }
  return { thread: Int16Array.from(thread), dew: Int16Array.from(dew) };
}

/**
 * Pixel-art web of radius `r` (art px) around (x, y): thin spokes and sagging concentric arcs, one fine pixel thick, every
 * fine pixel painted once (so crossings do not get more opaque), with drops of dew on some of the crossings. `time` makes
 * the inner rings sway very slowly (the rim is still). Nothing is painted farther than r from the centre (to a fine pixel).
 */
export function drawWeb(c: Ctx2D, x: number, y: number, r: number, time: number): void {
  // The inner rings sway slightly (in steps of half a fine pixel); the rim stays put so nothing is painted beyond r.
  const sway = RINGS.map((_, k) => (k === RINGS.length - 1 ? 0 : Math.round(Math.sin(time * 0.5 + k) * 0.1 * FINE * 2) / (FINE * 2)));
  const key = `${x},${y},${r},${sway.join(',')}`;
  let cells = webCache.get(key);
  if (!cells) {
    if (webCache.size > 200) webCache.clear();
    cells = buildWeb(x, y, r, sway);
    webCache.set(key, cells);
  }
  const cx = Math.floor(x * FINE);
  const cy = Math.floor(y * FINE);
  c.fillStyle = WEB;
  const t = cells.thread;
  for (let i = 0; i < t.length; i += 2) c.fillRect((cx + t[i]) * PX, (cy + t[i + 1]) * PX, PX, PX);
  c.fillStyle = DEW;
  const d = cells.dew;
  for (let i = 0; i < d.length; i += 2) c.fillRect((cx + d[i]) * PX, (cy + d[i + 1]) * PX, PX, PX);
}

/** Dark tones of the spider's body, shaded side to lit side (all dark: it must read as a black shape on the web). */
const SHELL = ['#0c0806', '#120d0a', '#1a1410', '#201813', '#261d16'];
const LEG = '#1a1410';
const LEG_BAND = '#3a2c22';

/** The four legs of the right side as hip, knee, foot (fine px at FINE = 4, relative to the body centre); mirrored for the left. */
const LEGS: readonly (readonly number[])[] = [
  [4, -8, 12, -15, 21, -17, 27, -15],
  [5, -6, 15, -10, 25, -8, 29, -5],
  [5, -4, 15, -1, 25, 4, 29, 7],
  [4, -1, 11, 8, 20, 15, 25, 17],
];

/**
 * The spider as pixels (60 x 36 fine px at FINE = 4, i.e. 15 x 9 art px; local (0, 0) is its centre): eight legs with
 * a knee and a banded shin, a small head part with two rows of eyes and two fangs, and a round abdomen with dark red
 * chevrons down its back.
 */
export function spiderPixels(): Raster {
  const u = FINE / 4;
  const R = new Raster(72 * u, 48 * u, 36 * u, 22 * u);
  const P = (v: number): number => v * u;
  // shadow on the web / ground
  R.ell(P(2), P(8), P(9.5), P(8), 'rgba(10,6,3,.3)');
  for (const side of [-1, 1]) {
    for (const L of LEGS) {
      for (let j = 0; j + 3 < L.length; j += 2) {
        R.line(P(side * L[j] + 1.5), P(L[j + 1] + 2.5), P(side * L[j + 2] + 1.5), P(L[j + 3] + 2.5), 'rgba(10,6,3,.28)', j === 0 ? 2 : 1);
      }
    }
  }
  // legs: a thick thigh to the knee, a thinner banded shin, a hair-thin foot
  for (const side of [-1, 1]) {
    for (const L of LEGS) {
      const [hx, hy, kx, ky, fx, fy, tx, ty] = L;
      R.line(P(side * hx), P(hy), P(side * kx), P(ky), LEG, Math.max(2, Math.round(2 * u)));
      R.line(P(side * kx), P(ky), P(side * fx), P(fy), LEG, Math.max(1, Math.round(u)));
      R.line(P(side * fx), P(fy), P(side * tx), P(ty), LEG, 1);
      // paler bands on the shin and a glint on the knee
      for (const f of [0.35, 0.75]) R.px(P(side * (kx + (fx - kx) * f)), P(ky + (fy - ky) * f), LEG_BAND);
      R.px(P(side * kx), P(ky) - 1, LEG_BAND);
      R.px(P(side * (hx + (kx - hx) * 0.55)), P(hy + (ky - hy) * 0.55) - 1, '#2e231b');
    }
  }
  // abdomen, then the head part over its front edge
  R.dome(0, P(5), P(9), P(8.5), SHELL, { bias: -0.02, contrast: 1.1 });
  R.dome(0, P(-6), P(6), P(5), SHELL, { bias: 0.02, contrast: 1.1 });
  // the waist between them stays dark
  R.rect(P(-3), P(-3), P(6), P(2), SHELL[0]);
  // chevrons down the back (dark red, a paler core), kept off the very centre
  for (const [cy, w] of [[5, 4], [9, 3], [12, 2]] as const) {
    for (let i = 0; i <= w * u; i++) {
      for (const s of [-1, 1]) {
        R.px(s * i, P(cy) - Math.round(i * 0.6), BACK);
        R.px(s * i, P(cy) - Math.round(i * 0.6) + 1, i < w * u * 0.5 ? '#8a3a26' : BACK);
      }
    }
  }
  R.px(P(-5), P(2), BACK);
  R.px(P(5) - 1, P(2), BACK);
  R.px(P(-6), P(6), '#4a1d14');
  R.px(P(6) - 1, P(6), '#4a1d14');
  // eyes: two bright ones in front, two smaller dim ones behind; fangs under them
  R.px(P(-2), P(-9), '#d8d0c0');
  R.px(P(2) - 1, P(-9), '#d8d0c0');
  R.px(P(-4), P(-8), '#7a7468');
  R.px(P(4) - 1, P(-8), '#7a7468');
  R.px(P(-1), P(-7), '#5a5248');
  R.px(P(1) - 1, P(-7), '#5a5248');
  R.rect(P(-2), P(-12), Math.max(1, Math.round(u)), P(2), BODY);
  R.rect(P(2) - 1, P(-12), Math.max(1, Math.round(u)), P(2), BODY);
  R.px(P(-2), P(-12), LEG_BAND);
  R.px(P(2) - 1, P(-12), LEG_BAND);
  return R;
}

/** The spider sprite (painted once per renderer). */
export class SpiderSprite extends RasterSprite {
  constructor(make: CanvasFactory) {
    super(make, spiderPixels);
  }
}

/** Dark pixel-art spider (8 jointed legs, eyes, dark-red chevrons on the back), 15 x 9 art pixels, centred on (x, y). */
export function drawSpider(c: Ctx2D, x: number, y: number, sprite: SpiderSprite): void {
  sprite.draw(c, x, y);
}
