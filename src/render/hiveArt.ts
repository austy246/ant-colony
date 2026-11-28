import type { Bee, Hive } from '../sim/hive';
import { FINE } from './fine';
import { hash2, Raster, vnoise } from './raster';
import type { Ctx2D } from './sprites';
import type { CanvasFactory, CanvasLike } from './terrainRender';

const PX = 1 / FINE;
/** One art pixel in fine pixels. */
const A = FINE;

/** Snaps a world coordinate to the fine grid, so a sprite's pixels stay square while it moves. */
const snap = (v: number): number => Math.round(v * FINE) / FINE;

/**
 * A prop painted once (lazily, on first use) in the software raster and kept on a small offscreen canvas made through
 * the injectable canvas factory. Local (0, 0) of the raster is the sprite's anchor: draw(c, x, y) puts it at the
 * world position (x, y) snapped to the fine grid, one raster pixel = one fine pixel.
 */
export class RasterSprite {
  private canvas: CanvasLike | null = null;
  private w = 0;
  private h = 0;
  private ox = 0;
  private oy = 0;

  constructor(
    private make: CanvasFactory,
    private paint: () => Raster,
  ) {}

  draw(c: Ctx2D, x: number, y: number): void {
    if (!this.canvas) {
      const R = this.paint();
      const cv = this.make(R.w, R.h);
      const ctx = cv.getContext('2d');
      if (ctx) {
        const img = ctx.createImageData(R.w, R.h);
        img.data.set(R.data);
        ctx.putImageData(img, 0, 0);
      }
      this.canvas = cv;
      this.w = R.w;
      this.h = R.h;
      this.ox = R.ox;
      this.oy = R.oy;
    }
    if (c.imageSmoothingEnabled) c.imageSmoothingEnabled = false;
    c.drawImage(this.canvas as unknown as CanvasImageSource, snap(x) - this.ox * PX, snap(y) - this.oy * PX, this.w * PX, this.h * PX);
  }
}

/** Half the base width and the height (art px) of the hive. */
const HALF_W = 14;
const HEIGHT = 26;
/** Height (art px) of one layer of its paper shell. */
const BAND = 4;
/** Paper / straw tones from the shaded side to the sunlit one (lit from the upper left). */
const PAPER: readonly string[] = ['#6e5018', '#8a661f', '#a77a26', '#c0902f', '#d6a843', '#e8c15a', '#f3d67c'];

/** Lower edge (art px above the base) of shell layer i at column x (art px): layers overlap in shallow scallops. */
const edge = (i: number, x: number): number => i * BAND + 0.8 * Math.sin(x * 0.55 + i * 2.4) + 0.35 * Math.sin(x * 1.4 + i);

/**
 * The wild hive as pixels: a dome of overlapping paper layers (each with fine fibres, a lit lip and a dark seam) on a
 * wooden slab, a dark entrance at its foot, a knob on top and, where the shell is torn away, the honeycomb inside with
 * its six-sided cells, some of them full of honey. Local (0, 0) is the middle of the base.
 */
export function hivePixels(): Raster {
  const ox = (HALF_W + 7) * A;
  const oy = (HEIGHT + 5) * A;
  const R = new Raster(ox * 2, oy + 8 * A, ox, oy);
  // shadow on the ground
  R.ell(2 * A, 2 * A, (HALF_W + 4) * A, 4.6 * A, 'rgba(10,6,2,.2)');
  R.ell(2 * A, 2 * A, (HALF_W + 3) * A, 4 * A, 'rgba(10,6,2,.3)');
  // the slab it stands on: planks with grain, a lit top edge and a dark underside
  const sw = (HALF_W + 2) * A;
  for (let y = -A; y < 2 * A; y++) {
    for (let x = -sw; x < sw; x++) {
      const v = (y + A) / (3 * A);
      let col = v < 0.12 ? '#8a6339' : v > 0.68 ? '#3a2814' : '#5a3d20';
      if (v >= 0.12 && v <= 0.68) {
        if (hash2(Math.floor(x / 9), y, 5) < 0.3) col = '#4c3320';
        else if (hash2(Math.floor(x / 7), y, 6) < 0.18) col = '#6b4a2c';
      }
      if (x < -sw + 2 || x >= sw - 2) col = v > 0.5 ? '#2e1d10' : '#4c3320';
      if (((x + sw) % (11 * A)) === 0 && x > -sw + 4) col = '#3a2814'; // gap between two planks
      R.px(x, y, col);
    }
  }
  // the dome
  const n = PAPER.length;
  for (let y = -A - 1; y >= -(HEIGHT + 1) * A; y--) {
    const r = (-A - 1 - y + 0.5) / A; // art px above the base
    const t = (HEIGHT - r) / HEIGHT; // 1 at the base, 0 at the top
    const half = HALF_W * Math.sqrt(Math.max(0, 1 - (1 - t) * (1 - t))) * A;
    if (half < 0.5) continue;
    for (let x = Math.ceil(-half); x < half; x++) {
      const xa = x / A;
      const xn = (x + 0.5) / half; // -1 .. 1 across the dome
      let i = Math.floor(r / BAND);
      if (r < edge(i, xa)) i--;
      else if (r >= edge(i + 1, xa)) i++;
      const d = (r - edge(i, xa)) * A; // fine px above this layer's lower edge
      const dn = d / ((edge(i + 1, xa) - edge(i, xa)) * A);
      // round body: lit on the upper left, in shade on the right and under the bulge
      let tone = 3.1 - xn * 2.3 + (0.45 - t) * 1.2 + ((i & 1) === 0 ? 0.35 : -0.35);
      if (d < 1) tone = Math.min(tone, 1) - 1.2; // dark seam under the layer
      else if (d < 2.6) tone += 1; // its lip catches the light
      else if (dn > 0.8) tone -= 0.9; // shade under the next layer's lip
      // paper fibres: thin streaks running down each layer
      const fibre = hash2(x + i * 37, i, 11);
      if (fibre < 0.2) tone -= 0.8;
      else if (fibre > 0.86) tone += 0.7;
      tone += (hash2(x, y, 12) - 0.5) * 0.5;
      if (xn > 0.9) tone -= 1.2; // shaded outline
      R.px(x, y, PAPER[Math.max(0, Math.min(n - 1, Math.round(tone)))]);
    }
  }
  // the knob on top
  R.dome(0, -(HEIGHT + 1.4) * A, 2.2 * A, 1.6 * A, PAPER, { jitter: 0.12, seed: 3, bias: 0.05 });
  // where the shell is torn away the comb shows: six-sided cells in offset rows, some capped with honey
  const cx = 4.6 * A;
  const cy = -12.5 * A;
  const crx = 5.4 * A;
  const cry = 4.4 * A;
  const cell = 1.6 * A;
  for (let y = Math.floor(cy - cry * 1.2); y <= cy + cry * 1.2; y++) {
    for (let x = Math.floor(cx - crx * 1.2); x <= cx + crx * 1.2; x++) {
      const q = Math.hypot((x + 0.5 - cx) / crx, (y + 0.5 - cy) / cry) + (vnoise(x, y, 5, 21) - 0.5) * 0.35;
      if (q > 1) continue;
      if (R.get(x, y)[3] < 255) continue; // only where the dome is
      if (q > 0.86) {
        R.px(x, y, y < cy ? '#5a4012' : '#8a661f'); // torn edge: in shade on top, a pale curl below
        continue;
      }
      const row = Math.floor((y - cy) / (cell * 0.86) + 100);
      const fx = (x - cx) / cell + ((row & 1) === 0 ? 0 : 0.5) + 100;
      const col = Math.floor(fx);
      const dx = (fx - col - 0.5) * cell;
      const dy = ((y - cy) / (cell * 0.86) + 100 - row - 0.5) * cell * 0.86;
      const dd = Math.max(Math.abs(dx), Math.abs(dx) * 0.5 + Math.abs(dy) * 0.9); // six-sided distance
      const honey = hash2(col, row, 22) < 0.42;
      let c: string;
      if (dd > cell * 0.36) c = dx + dy < 0 ? '#f0c040' : '#b07818'; // wax wall: lit towards the light
      else if (honey) c = dx + dy < -cell * 0.22 ? '#ffd76a' : dd > cell * 0.22 ? '#c47a10' : '#e09a20';
      else c = dd > cell * 0.2 ? '#5a3208' : '#3a2006';
      if (q > 0.72 && y < cy) c = c === '#f0c040' ? '#b07818' : c === '#b07818' ? '#7a5210' : '#2e1a05'; // under the overhang
      R.px(x, y, c);
    }
  }
  // the entrance: a dark arch with a paler lip
  const erx = 3 * A;
  const ery = 4.6 * A;
  const ey = -A - 1;
  for (let y = Math.floor(ey - ery) - 2; y <= ey; y++) {
    for (let x = -erx - 2; x <= erx + 2; x++) {
      const q = Math.hypot((x + 0.5) / erx, (y + 0.5 - ey) / ery);
      if (q > 1.22) continue;
      if (q > 1) R.px(x, y, x + (y - ey) * 0.4 < -erx * 0.4 ? '#f3d67c' : x > erx * 0.4 ? '#6e5018' : '#c0902f');
      else R.px(x, y, q > 0.8 ? '#2a1809' : q > 0.5 ? '#1a0f06' : '#0c0703');
    }
  }
  return R;
}

/** The hive sprite (painted once per renderer). */
export class HiveSprite extends RasterSprite {
  constructor(make: CanvasFactory) {
    super(make, hivePixels);
  }
}

/** The wild hive; (x, y) of the hive is the middle of its base. */
export function drawHive(c: Ctx2D, hive: Hive, sprite: HiveSprite): void {
  sprite.draw(c, hive.x, hive.y);
}

/**
 * The guard bees (3 x 1.5 art px, on the fine grid): a dark head, a fuzzy thorax, a yellow abdomen with black stripes
 * and a sting, and two translucent wings that beat between two poses; a faint shadow on the ground shows that they
 * fly. Asleep they sit still in the mouth of the hive with their wings folded.
 */
export function drawBees(c: Ctx2D, bees: readonly Bee[], time: number, asleep: boolean): void {
  for (const b of bees) {
    const x = snap(b.x);
    const y = snap(b.y);
    const s = Math.cos(b.heading) < 0 ? -1 : 1; // facing left or right
    // rect in fine px relative to the bee, mirrored for a bee facing left
    const r = (fx: number, fy: number, w: number, h: number): void => {
      c.fillRect(x + (s > 0 ? fx : -fx - w) * PX, y + fy * PX, w * PX, h * PX);
    };
    if (!asleep) {
      c.fillStyle = 'rgba(10,6,2,.22)';
      r(-4, 7, 9, 2);
      r(-3, 6, 7, 4);
    }
    // abdomen: sting, then black and yellow bands
    c.fillStyle = '#1a1208';
    r(-7, -1, 1, 1);
    r(-6, -2, 2, 3);
    r(-2, -3, 2, 5);
    c.fillStyle = '#f2c230';
    r(-4, -3, 2, 5);
    r(0, -3, 2, 5);
    c.fillStyle = '#ffe07a'; // sheen along the back
    r(-4, -3, 2, 1);
    r(0, -3, 2, 1);
    c.fillStyle = '#b8860f'; // belly in shade
    r(-4, 1, 2, 1);
    r(0, 1, 2, 1);
    // thorax and head
    c.fillStyle = '#c98f1c';
    r(2, -3, 2, 5);
    c.fillStyle = '#e8b43a';
    r(2, -3, 2, 2);
    c.fillStyle = '#1a1208';
    r(4, -2, 2, 4);
    r(6, -1, 1, 2);
    r(6, -3, 1, 1); // feeler
    r(7, -4, 1, 1);
    c.fillStyle = '#6b5a3a';
    r(5, -2, 1, 1); // eye glint
    // legs
    c.fillStyle = '#1a1208';
    r(-1, 2, 1, 1);
    r(2, 2, 1, 2);
    r(4, 2, 1, 1);
    // wings
    if (asleep) {
      c.fillStyle = 'rgba(235,245,255,.5)';
      r(-5, -4, 7, 2);
      c.fillStyle = 'rgba(255,255,255,.7)';
      r(-5, -5, 6, 1);
    } else if (Math.floor(time * 30 + b.id) % 2 === 0) {
      c.fillStyle = 'rgba(235,245,255,.5)';
      r(-1, -8, 4, 5);
      r(-3, -9, 4, 4);
      c.fillStyle = 'rgba(255,255,255,.75)';
      r(-3, -10, 3, 1);
      r(-4, -9, 1, 2);
    } else {
      c.fillStyle = 'rgba(235,245,255,.42)';
      r(-6, -6, 8, 3);
      r(-7, -5, 2, 3);
      c.fillStyle = 'rgba(255,255,255,.65)';
      r(-6, -7, 6, 1);
    }
  }
}
