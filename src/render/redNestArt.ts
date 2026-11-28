import { FINE } from './fine';
import { RasterSprite } from './hiveArt';
import { hash2, Raster, vnoise } from './raster';
import type { Ctx2D } from './sprites';
import type { CanvasFactory } from './terrainRender';
import type { RedNest } from '../sim/raid';

const PX = 1 / FINE;
/** Half-width / half-height (art px) of the crater and of the mound around it. */
const RX = 15;
const RY = 9;

/** Earth of the mound, dark to lit: the red ants' reddish soil and the plain brown of a nest the colony has taken. */
const RED_EARTH = ['#4a1a12', '#5e2016', '#6c251a', '#7a2a1c', '#8a3220', '#9a3a26', '#ad4a30', '#c05a3a'];
const BROWN_EARTH = ['#33271c', '#3f3024', '#46362a', '#4e3d2e', '#5c4833', '#6b5238', '#7d6244', '#8d7152'];
const HOLE = ['#050302', '#0a0604', '#140d08', '#1c120b', '#26180f'];

/**
 * The mound as pixels: a low heap of dug-out earth with a crumbling edge, built of grains (soft lumps, single lit
 * crumbs with a shadow pixel, a few bigger clods), darker towards the entrance, and the hole itself fading to black
 * with a little light on its far wall. Local (0, 0) is the nest position.
 */
export function redNestPixels(red: boolean): Raster {
  const A = FINE;
  const ox = (RX + 5) * A;
  const oy = (RY + 4) * A;
  const R = new Raster(ox * 2, oy * 2 + 3 * A, ox, oy);
  const ramp = red ? RED_EARTH : BROWN_EARTH;
  const n = ramp.length;
  const rx = RX * A;
  const ry = RY * A;
  const hx = rx * 0.4;
  const hy = ry * 0.4;
  const hcy = -0.5 * A;
  const sd = red ? 31 : 57;
  R.ell(A, 3 * A, rx + 2 * A, ry + 0.6 * A, 'rgba(10,6,3,.2)');
  R.ell(A, 3 * A, rx + A, ry, 'rgba(10,6,3,.3)');
  for (let y = Math.floor(-ry * 1.3); y <= ry * 1.3; y++) {
    for (let x = Math.floor(-rx * 1.3); x <= rx * 1.3; x++) {
      const nx = (x + 0.5) / rx;
      const ny = (y + 0.5) / ry;
      const q = Math.hypot(nx, ny) + (vnoise(x, y, 2 * A, sd) - 0.5) * 0.2 + (vnoise(x, y, 0.7 * A, sd + 1) - 0.5) * 0.1;
      if (q > 1) {
        // crumbs that rolled off the heap, thinning out
        if (q < 1.26 && hash2(x, y, sd + 2) < (0.2 * (1.26 - q)) / 0.26) R.px(x, y, ramp[hash2(x, y, sd + 3) < 0.5 ? 2 : 4]);
        else if (q < 1.26 && hash2(x - 1, y - 1, sd + 2) < (0.2 * (1.26 - q)) / 0.26) R.px(x, y, 'rgba(10,6,3,.45)');
        continue;
      }
      const nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny * 0.8));
      const hq = Math.hypot((x + 0.5) / hx, (y + 0.5 - hcy) / hy);
      const grain = (vnoise(x, y, 0.55 * A, sd + 4) - 0.5) * 0.3 + (hash2(x, y, sd + 5) - 0.5) * 0.18;
      // a raised ring around the entrance: brightest half way out, darker at the foot and at the lip of the hole
      const ring = 0.12 - Math.abs(q - 0.55) * 0.3;
      const l = (nx * -0.45 + ny * -0.65 + nz * 0.6) * 0.5 + 0.5 + grain + ring - Math.max(0, 1.4 - hq) * 0.3;
      R.px(x, y, ramp[Math.max(0, Math.min(n - 1, Math.floor(l * n - (red ? 1.5 : 0.6))))]);
    }
  }
  // clods and crumbs lying on the heap
  for (let i = 0; i < 130; i++) {
    const a = hash2(i, 1, sd) * 6.28;
    const d = 0.5 + hash2(i, 2, sd) * 0.5;
    const rr = (0.3 + hash2(i, 3, sd) * hash2(i, 4, sd) * 0.75) * A;
    const px = Math.cos(a) * rx * d;
    const py = Math.sin(a) * ry * d;
    if (Math.hypot(px / (hx + 1.5 * A), (py - hcy) / (hy + 1.2 * A)) < 1) continue;
    R.ell(px + 0.3 * A, py + 0.4 * A, rr + 0.3, rr * 0.75, 'rgba(10,6,3,.5)');
    R.dome(px, py, rr, rr * 0.75, ramp, { jitter: 0.15, seed: i + sd, bias: red ? -0.06 : 0.06, contrast: 1.2 });
  }
  // the entrance
  R.eachInEllipse(0, hcy, hx, hy, (ix, iy, ex, ey) => {
    const q = Math.hypot(ex, ey) + (hash2(ix, iy, sd + 6) - 0.5) * 0.1;
    let col = HOLE[q > 0.88 ? 4 : q > 0.72 ? 3 : q > 0.52 ? 2 : q > 0.32 ? 1 : 0];
    if (ey < -0.2 && q > 0.86) col = ramp[1]; // the far wall catches a little light
    else if (ey < -0.25 && q > 0.72) col = ramp[0];
    R.px(ix, iy, col);
  });
  // the red ants' nest: brighter grains of their soil in a loose ring around the entrance
  if (red) {
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * Math.PI * 2;
      const px = Math.cos(a) * rx * 0.62;
      const py = hcy + Math.sin(a) * ry * 0.55 + 0.5 * A;
      R.ell(px + 1, py + 1, 2.2, 1.7, 'rgba(10,6,3,.5)');
      R.dome(px, py, 2.2, 1.7, ['#8a3220', '#ad4a30', '#c4472e', '#d85a3c'], { seed: i });
    }
  }
  return R;
}

/** The two mound sprites (red and taken), painted once per renderer. */
export class RedNestSprites {
  private red: RasterSprite;
  private black: RasterSprite;

  constructor(make: CanvasFactory) {
    this.red = new RasterSprite(make, () => redNestPixels(true));
    this.black = new RasterSprite(make, () => redNestPixels(false));
  }

  get(red: boolean): RasterSprite {
    return red ? this.red : this.black;
  }
}

/**
 * The red ants' nest: a mound of reddish earth with a dark entrance hole. Once the black ants have taken it (owner 'black')
 * it is a nest of the colony: the same mound in dark brown, and the hole is ringed with pale larva-white grains that
 * slowly go round.
 */
export function drawRedNest(c: Ctx2D, nest: RedNest, time: number, sprites: RedNestSprites): void {
  const red = nest.owner === 'red';
  sprites.get(red).draw(c, nest.x, nest.y);
  if (red) return;
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI * 2 + time * 0.1;
    const x = Math.round((nest.x + Math.cos(a) * RX * 0.62) * FINE) / FINE;
    const y = Math.round((nest.y + Math.sin(a) * RY * 0.55) * FINE) / FINE;
    c.fillStyle = 'rgba(10,6,3,.45)';
    c.fillRect(x - PX, y + PX, 3 * PX, PX);
    c.fillStyle = '#e8e0c8';
    c.fillRect(x - PX, y - PX, 3 * PX, 2 * PX);
    c.fillStyle = '#fffaf0';
    c.fillRect(x - PX, y - PX, 2 * PX, PX);
    c.fillStyle = '#b8ae90';
    c.fillRect(x + PX, y, PX, PX);
  }
}
