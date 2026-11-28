import { FINE } from './fine';
import { RasterSprite } from './hiveArt';
import { Raster, vnoise } from './raster';
import type { Ctx2D } from './sprites';
import type { CanvasFactory, CanvasLike } from './terrainRender';
import { APHID_SPOTS, BUSH_SCALE, aphidCenter, type Bush } from '../sim/aphids';

/** The bush is drawn this many times larger than its base pattern (about 300 x 270 art px), so it is easy to spot on a big map. */
const SCALE = BUSH_SCALE;
/** Leafy lobes of the bush: [dx, dy, radius] in base units (times SCALE, in art px) around the bush position. */
const BLOBS: readonly (readonly [number, number, number])[] = [
  [-5, 1, 4.5], [0, -2, 5.5], [5, 1, 4.5], [-2, 4, 4], [3, 4.5, 3.8], [0, 1, 4],
];

/** Size of the pre-rendered bush (fine px) and where the bush's centre lies in it. */
export const BUSH_W = 340 * FINE;
export const BUSH_H = 300 * FINE;
const CX = BUSH_W / 2;
const CY = Math.round(BUSH_H * 0.46);

/** Greens from the shadow under the bush to its sunlit leaf tips. */
const LEAF: readonly (readonly [number, number, number])[] = [
  [0x10, 0x2c, 0x16], [0x15, 0x38, 0x1a], [0x1a, 0x45, 0x1e], [0x20, 0x51, 0x21], [0x25, 0x5c, 0x24], [0x2e, 0x68, 0x25], [0x36, 0x74, 0x26],
  [0x42, 0x80, 0x28], [0x4d, 0x8c, 0x2a], [0x5c, 0x98, 0x2d], [0x6a, 0xa4, 0x30], [0x7b, 0xb1, 0x35], [0x8c, 0xbe, 0x3a], [0xb0, 0xd6, 0x4c],
];

/** Small integer hash -> 0..1 (deterministic: the bush looks the same every time). */
function hash(x: number, y: number, s = 0): number {
  let h = (Math.imul(x | 0, 0x9e3779b1) ^ Math.imul(y | 0, 0x85ebca6b) ^ Math.imul(s | 0, 0xc2b2ae35)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0;
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39) >>> 0;
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

/** Set by depthAt: where the pixel lies in the lobe that owns it (-1 .. 1 from the lobe's centre). */
let lobeX = 0;
let lobeY = 0;

/**
 * Is the fine pixel (px, py) (relative to the bush's centre) inside the ragged union of the lobes? Returns how deep
 * (>= 0 inside, the edge at 0, in base units; exact up to 0.9, deeper pixels may report any value >= 0.9), or -1.
 */
function depthAt(px: number, py: number): number {
  const unit = SCALE * FINE;
  let best = -1;
  lobeX = 0;
  lobeY = 0;
  for (let b = 0; b < BLOBS.length; b++) {
    const [dx, dy, r] = BLOBS[b];
    const ddx = px - dx * unit;
    const ddy = py - dy * unit;
    const R = r * unit;
    const dist = Math.hypot(ddx, ddy);
    if (dist > R * 1.16) continue; // beyond the farthest the edge can wobble
    const inner = (R * 0.84 - dist) / unit;
    if (inner >= 0.9) {
      // well inside whatever the wobble: the exact depth does not matter any more
      if (inner > best) {
        best = inner;
        lobeX = ddx / R;
        lobeY = ddy / R;
      }
      continue;
    }
    const ang = Math.atan2(ddy, ddx);
    // ragged edge: a few sine waves per lobe make leaf clusters poke out, finer ones make single leaves stick out
    const wob =
      1 + 0.07 * Math.sin(ang * 7 + b * 2.1) + 0.05 * Math.sin(ang * 13 + b) + 0.03 * Math.sin(ang * 23 + b * 3) + 0.012 * Math.sin(ang * 61 + b * 5);
    const d = (R * wob - dist) / unit;
    if (d > best) {
      best = d;
      lobeX = ddx / R;
      lobeY = ddy / R;
    }
  }
  return best >= 0 ? best : -1;
}

/** Side (fine px) of one cell of the leaf grid: every cell holds one leaf of each layer, somewhere in it, at its own angle. */
const CELL = 2 * FINE;

/** One layer of leaves: per grid cell the leaf's centre, direction, half length, half width, shade and stacking order. */
interface LeafLayer {
  gw: number;
  x: Float32Array;
  y: Float32Array;
  ca: Float32Array;
  sa: Float32Array;
  a: Float32Array;
  b: Float32Array;
  tone: Float32Array;
  prio: Float32Array;
}

function leafLayer(seed: number): LeafLayer {
  const gw = Math.ceil(BUSH_W / CELL) + 2;
  const gh = Math.ceil(BUSH_H / CELL) + 2;
  const mk = (): Float32Array => new Float32Array(gw * gh);
  const L: LeafLayer = { gw, x: mk(), y: mk(), ca: mk(), sa: mk(), a: mk(), b: mk(), tone: mk(), prio: mk() };
  for (let j = 0; j < gh; j++) {
    for (let i = 0; i < gw; i++) {
      const g = j * gw + i;
      L.x[g] = (i - 1 + hash(i, j, seed)) * CELL;
      L.y[g] = (j - 1 + hash(i, j, seed + 1)) * CELL;
      // most leaves point down and outwards, each at its own angle
      const ang = 0.6 + (hash(i, j, seed + 2) - 0.5) * 2.6;
      L.ca[g] = Math.cos(ang);
      L.sa[g] = Math.sin(ang);
      L.a[g] = (0.62 + hash(i, j, seed + 3) * 0.36) * CELL; // never longer than one cell, so 3 x 3 cells cover a pixel
      L.b[g] = L.a[g] * (0.4 + hash(i, j, seed + 4) * 0.16);
      L.tone[g] = hash(i, j, seed + 5);
      L.prio[g] = hash(i, j, seed + 6);
    }
  }
  return L;
}

/** Set by leafAt: the leaf found (grid index), the pixel's place along (-1 .. 1) and across (-1 .. 1) it, its half width there. */
let leafG = 0;
let leafU = 0;
let leafV = 0;
let leafHw = 0;

/** The topmost leaf of a layer covering fine pixel (x, y); false in a gap between leaves. */
function leafAt(L: LeafLayer, x: number, y: number): boolean {
  const ci = Math.floor(x / CELL) + 1;
  const cj = Math.floor(y / CELL) + 1;
  let top = -1;
  for (let j = cj - 1; j <= cj + 1; j++) {
    for (let i = ci - 1; i <= ci + 1; i++) {
      const g = j * L.gw + i;
      if (L.prio[g] <= top) continue;
      const ex = x + 0.5 - L.x[g];
      const ey = y + 0.5 - L.y[g];
      const a = L.a[g];
      const u = ex * L.ca[g] + ey * L.sa[g];
      if (u > a || u < -a) continue;
      const v = -ex * L.sa[g] + ey * L.ca[g];
      // pointed at the tip (+u), rounder at the stalk end
      const hw = L.b[g] * (1 - Math.pow(Math.abs(u) / a, u > 0 ? 1.5 : 2.4));
      if (v > hw || v < -hw) continue;
      top = L.prio[g];
      leafG = g;
      leafU = u / a;
      leafV = v;
      leafHw = hw;
    }
  }
  return top >= 0;
}

/** Light of the leaf last found by leafAt: its own shade, folded along the midrib (the half towards the light is brighter), a pale midrib, a rim. */
function leafLight(L: LeafLayer, veins: boolean): number {
  const g = leafG;
  // +v points along (-sa, ca); the light comes from the upper left
  const lit = L.sa[g] * 0.5 - L.ca[g] * 0.62 > 0 ? 1 : -1;
  const side = (leafV / Math.max(1, L.b[g])) * lit;
  let l = (L.tone[g] - 0.5) * 0.5 + side * 0.16;
  const e = leafHw - Math.abs(leafV);
  if (e < 1) l += side > 0 ? 0.1 : -0.2; // rim: bright towards the light, dark where the leaf lies on the next one
  else if (veins) {
    if (Math.abs(leafV) < 0.6) l += 0.13; // midrib
    else {
      const ph = (leafU * L.a[g] - Math.abs(leafV) * 0.9) / (0.8 * FINE);
      if (ph - Math.floor(ph) < 0.3) l -= 0.06; // side veins running out towards the tip
    }
  }
  if (leafU > 0.7) l += 0.08; // tips catch the light
  return l;
}

/**
 * The bush as RGBA pixels (BUSH_W x BUSH_H fine px): foliage lit from above left, dark underneath, built of two layers of
 * leaves (the front ones with a midrib and veins, darker ones showing in the gaps behind them, deep shade where neither
 * is), a ragged outline, a shadow under it and a few fallen leaves on the ground.
 */
export function bushPixels(): Uint8ClampedArray {
  const out = new Uint8ClampedArray(BUSH_W * BUSH_H * 4);
  const put = (x: number, y: number, r: number, g: number, b: number, a = 255): void => {
    if (x < 0 || y < 0 || x >= BUSH_W || y >= BUSH_H) return;
    const i = (y * BUSH_W + x) * 4;
    out[i] = r;
    out[i + 1] = g;
    out[i + 2] = b;
    out[i + 3] = a;
  };
  const unit = SCALE * FINE;
  // vertical extent of the foliage (for the light-to-dark gradient)
  const top = -7.5 * unit;
  const bottom = 8.5 * unit;
  // soft shadow on the ground under the bush (two steps)
  for (const [grow, alpha] of [[1.06, 46], [1, 80]] as const) {
    for (let y = Math.floor(CY + (7.7 - 1.8 * grow) * unit); y < CY + (7.7 + 1.8 * grow) * unit; y++) {
      const v = (y - (CY + 7.7 * unit)) / (1.8 * grow * unit);
      const half = 9 * grow * unit * Math.sqrt(Math.max(0, 1 - v * v));
      for (let x = Math.floor(CX - half); x < CX + half; x++) put(x, y, 10, 6, 3, alpha);
    }
  }
  const n = LEAF.length - 1;
  const frontL = leafLayer(11);
  const backL = leafLayer(31);
  for (let y = 0; y < BUSH_H; y++) {
    for (let x = 0; x < BUSH_W; x++) {
      const px = x - CX;
      const py = y - CY;
      const d = depthAt(px, py);
      if (d < 0) continue;
      // light: from above and a little from the left; the lower the darker
      const h = Math.min(1, Math.max(0, (py - top) / (bottom - top)));
      let light = 0.8 - 0.62 * h - 0.16 * ((px / (9.5 * unit)) * 0.5 + 0.5);
      // every lobe is a rounded mass of its own: lit on its upper left, in shade on its lower right
      light -= lobeX * 0.09 + lobeY * 0.15;
      // leaves: the front layer, else the layer behind it (darker), else the deep shade inside the bush
      const front = leafAt(frontL, x, y);
      if (front) light += leafLight(frontL, true);
      else if (leafAt(backL, x, y)) light += leafLight(backL, false) * 0.6 - 0.22;
      else light -= 0.4;
      // twigs of leaves clump into lighter and darker masses
      light += (vnoise(x, y, 7 * FINE, 2) - 0.5) * 0.34 + (vnoise(x, y, 2.6 * FINE, 3) - 0.5) * 0.14;
      // lobes overlap: the rim of each lobe shades the one behind
      light -= Math.max(0, 0.9 - d) * 0.22;
      // the very bottom is in shadow
      if (h > 0.84) light -= (h - 0.84) * 3;
      const k = Math.max(0, Math.min(n, Math.round(light * n)));
      const [r, g, b] = LEAF[k];
      put(x, y, r, g, b);
      // a glint on a leaf here and there on the sunlit side
      if (h < 0.7 && front && hash(x, y, 3) > 0.994) put(x, y, 0xc8, 0xe4, 0x6a);
    }
  }
  // outline: dark (two pixels) on the lower half of the edge, a broken bright line on the upper half
  const copy = out.slice();
  const solid = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < BUSH_W && y < BUSH_H && copy[(y * BUSH_W + x) * 4 + 3] === 255;
  for (let y = 2; y < BUSH_H - 2; y++) {
    for (let x = 2; x < BUSH_W - 2; x++) {
      if (!solid(x, y)) continue;
      const edge1 = !(solid(x - 1, y) && solid(x + 1, y) && solid(x, y - 1) && solid(x, y + 1));
      if (y > CY) {
        if (edge1 || !(solid(x - 2, y) && solid(x + 2, y) && solid(x, y + 2))) put(x, y, 0x0c, 0x24, 0x12);
      } else if (edge1 && hash(x >> 1, y >> 1, 4) > 0.45) put(x, y, 0x9a, 0xc8, 0x40);
    }
  }
  // fallen leaves on the ground just below the bush: small pointed leaves with a darker midrib and a shadow
  for (let i = 0; i < 26; i++) {
    const lx = Math.floor(CX + (hash(i, 7, 5) - 0.5) * 17 * unit);
    const ly = Math.floor(CY + 8.4 * unit + hash(i, 8, 5) * 1.4 * unit);
    const w = Math.round((1.5 + hash(i, 9, 5) * 2.5) * FINE);
    const c = LEAF[2 + Math.floor(hash(i, 10, 5) * 5)];
    const tilt = (hash(i, 11, 5) - 0.5) * 0.8;
    for (let k = 0; k < w; k++) {
      const hh = Math.max(0, Math.round(Math.sin((Math.PI * (k + 0.5)) / w) * w * 0.26));
      const my = ly + Math.round(k * tilt);
      for (let j = -hh; j <= hh; j++) {
        put(lx + k + 1, my + j + 2, 10, 6, 3, 90);
      }
    }
    for (let k = 0; k < w; k++) {
      const hh = Math.max(0, Math.round(Math.sin((Math.PI * (k + 0.5)) / w) * w * 0.26));
      const my = ly + Math.round(k * tilt);
      for (let j = -hh; j <= hh; j++) {
        const f = j === 0 && hh > 0 ? 0.7 : j < 0 ? 1.15 : 0.92;
        put(lx + k, my + j, Math.min(255, c[0] * f), Math.min(255, c[1] * f), Math.min(255, c[2] * f));
      }
    }
  }
  return out;
}

/** Aphid body tones, shaded side to lit side. */
const APHID = ['#6f8f2a', '#86a834', '#9cc040', '#aed24a', '#bde054', '#cbe76a', '#d8ee84'];
const APHID_LEG = '#3f5a1c';

/**
 * One aphid as pixels (12 x 8 art px, seen from above; local (0, 0) is its centre): a pear-shaped light green body (a
 * small head with two dark eyes, a broad abdomen with faint segment lines and a pale shine), six thin jointed legs, two
 * feelers swept back along its sides and the two little tubes at its rear. `flip` 1 = head to the left, -1 = to the right.
 */
export function aphidPixels(flip: 1 | -1): Raster {
  const u = FINE / 4;
  const R = new Raster(64 * u, 52 * u, 32 * u, 26 * u);
  const X = (v: number): number => v * u * flip;
  const Y = (v: number): number => v * u;
  const t2 = Math.max(1, Math.round(2 * u));
  // shadow on the leaf
  R.ell(X(-2) + 2 * u, Y(3), 21 * u, 11 * u, 'rgba(8,24,10,.32)');
  // legs: thigh out to the knee, thin shin down to the foot
  for (const s of [-1, 1]) {
    for (const [hx, kx, fx] of [[-13, -17, -20], [-4, -5, -7], [6, 9, 13]] as const) {
      R.line(X(hx), Y(s * 6), X(kx), Y(s * 14), APHID_LEG, t2);
      R.line(X(kx), Y(s * 14), X(fx), Y(s * 19), APHID_LEG, 1);
      R.px(X(kx), Y(s * 14), '#5a7a24');
    }
    // feeler, swept back along the side
    R.line(X(-20), Y(s * 3), X(-13), Y(s * 9), '#5a7a24', 1);
    R.line(X(-13), Y(s * 9), X(-2), Y(s * 12.5), '#5a7a24', 1);
    // the tube at the rear
    R.line(X(13), Y(s * 6), X(20), Y(s * 10), APHID_LEG, t2);
    R.px(X(21), Y(s * 10.5), '#86a834');
  }
  // body: abdomen, chest, head (each a lit dome), and the little tail
  R.ell(X(21), Y(0), 2.5 * u, 2 * u, APHID[1]);
  R.dome(X(5), Y(0), 15 * u, 12 * u, APHID, { bias: 0.04, contrast: 1.1 });
  R.dome(X(-11), Y(0), 9 * u, 7.5 * u, APHID, { bias: 0.06, contrast: 1.05 });
  R.dome(X(-19), Y(0), 5 * u, 4.6 * u, APHID, { bias: 0.02 });
  // segment lines across the abdomen (curved, fading towards the sides)
  for (const sx of [-1, 5, 11, 16]) {
    const half = sx === 16 ? 6 : sx === 11 ? 9.5 : 11;
    for (let yy = -half * u; yy <= half * u; yy++) {
      const bend = ((yy / (12 * u)) * yy) / (12 * u);
      R.px(X(sx) + Math.round(bend * 3 * u) * flip, yy, '#7d9e30', 0.5);
    }
  }
  // shine
  R.ell(X(1), Y(-5.5), 5.5 * u, 2 * u, '#eef8c4', 0.85);
  R.ell(X(-12), Y(-3.5), 3 * u, 1.3 * u, '#eef8c4', 0.7);
  R.px(X(9), Y(-7), '#eef8c4');
  // eyes
  for (const s of [-1, 1]) {
    R.rect(X(-21) - (flip < 0 ? t2 - 1 : 0), Y(s * 3.5) - (s < 0 ? 0 : t2 - 1), t2, t2, '#3a0f0c');
    R.px(X(-21), Y(s * 3.5), '#1c2a0c');
  }
  return R;
}

/** The pre-rendered bush and aphids on small offscreen canvases (built once, on first use, through the injectable canvas factory). */
export class BushSprite {
  private canvas: CanvasLike | null = null;
  private aphids: [RasterSprite, RasterSprite];

  constructor(private make: CanvasFactory) {
    this.aphids = [new RasterSprite(make, () => aphidPixels(1)), new RasterSprite(make, () => aphidPixels(-1))];
  }

  get(): CanvasLike {
    if (!this.canvas) {
      const cv = this.make(BUSH_W, BUSH_H);
      const ctx = cv.getContext('2d');
      if (ctx) {
        const img = ctx.createImageData(BUSH_W, BUSH_H);
        img.data.set(bushPixels());
        ctx.putImageData(img, 0, 0);
      }
      this.canvas = cv;
    }
    return this.canvas;
  }

  /** The aphid sprite facing left (true) or right. */
  aphid(left: boolean): RasterSprite {
    return this.aphids[left ? 0 : 1];
  }
}

/** The bush (the pre-rendered sprite, drawn at the bush's position) with its aphids on top (even ones face left, odd ones right). */
export function drawBush(c: Ctx2D, bush: Bush, time: number, sprite: BushSprite): void {
  if (c.imageSmoothingEnabled) c.imageSmoothingEnabled = false;
  c.drawImage(sprite.get() as unknown as CanvasImageSource, bush.x - CX / FINE, bush.y - CY / FINE, BUSH_W / FINE, BUSH_H / FINE);
  const n = Math.min(bush.aphids, APHID_SPOTS.length);
  for (let i = 0; i < n; i++) {
    const wob = Math.sin(time * 2 + i * 1.7) > 0.8 ? 1 : 0;
    const p = aphidCenter(bush, i);
    sprite.aphid(i % 2 === 0).draw(c, p.x, p.y + wob * 0.5);
  }
}
