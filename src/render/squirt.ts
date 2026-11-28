import { SPRAY_ANIM_S } from '../sim/constants';
import { FINE } from './fine';
import type { Ctx2D } from './sprites';

const PX = 1 / FINE;
const snap = (v: number): number => Math.round(v * FINE) / FINE;

const ACID = '#a6d82c';
const ACID_LIT = '#d4f06a';
const ACID_SHINE = '#f0fbb4';
const ACID_DARK = '#7fae1e';

/** Row widths (fine px) of round drops by size: a 6 px bead, a 4 px drop, a 3 px one, a 2 px one, a single pixel of mist. */
const DROPS: readonly (readonly number[])[] = [[2, 4, 6, 6, 4, 2], [2, 4, 4, 2], [1, 3, 1], [2, 2], [1]];

/** One round drop of acid centred on (x, y) (art px, snapped to the fine grid): lit body, shaded lower right, a shine. */
function drop(c: Ctx2D, x: number, y: number, size: number, pale: boolean): void {
  const rows = DROPS[size];
  const h = rows.length;
  const max = Math.max(...rows);
  const x0 = snap(x) - Math.floor(max / 2) * PX;
  const y0 = snap(y) - Math.floor(h / 2) * PX;
  c.fillStyle = pale ? ACID_LIT : ACID;
  for (let j = 0; j < h; j++) c.fillRect(x0 + ((max - rows[j]) / 2) * PX, y0 + j * PX, rows[j] * PX, PX);
  if (h >= 3) {
    c.fillStyle = ACID_DARK; // the side away from the light
    const j = h - 1;
    c.fillRect(x0 + ((max - rows[j]) / 2) * PX, y0 + j * PX, rows[j] * PX, PX);
    c.fillRect(x0 + ((max + rows[h - 2]) / 2 - 1) * PX, y0 + (h - 2) * PX, PX, PX);
    c.fillStyle = ACID_SHINE;
    c.fillRect(x0 + Math.floor(max / 2 - 1) * PX, y0 + PX, PX, PX);
    if (h >= 6) c.fillRect(x0 + PX, y0 + 2 * PX, PX, PX);
  }
}

/**
 * An ant squirting acid: it cocks its abdomen up (a green bead at its rear, pulsing), then a jet of fine green droplets
 * flies in an arc to the ant in front of it (`r.sprayTo`): a few round drops in front, a thinning mist behind them.
 * Drawn over the ant while `r.sprayT` runs.
 */
export function drawSquirt(c: Ctx2D, r: { x: number; y: number; heading: number; sprayT?: number; sprayTo?: { x: number; y: number } }): void {
  if (r.sprayT === undefined || !r.sprayTo) return;
  const t = Math.max(0, Math.min(1, 1 - r.sprayT / SPRAY_ANIM_S)); // 0 at the start of the flick, 1 at its end
  const hx = Math.cos(r.heading);
  const hy = Math.sin(r.heading);
  // the abdomen: a lifted green bead behind the ant that pulses
  const pulse = Math.abs(Math.sin(t * Math.PI * 4));
  const lift = 1 + pulse * 2;
  drop(c, r.x - hx * 3.5 + 0.25, r.y - hy * 3.5 - lift + 0.25, pulse > 0.5 ? 0 : 1, false);
  // the squirt flies from t = 0.35 on: droplets strung along an arc to the target
  if (t < 0.35) return;
  const k = (t - 0.35) / 0.65;
  const sx = r.x + hx * 1.5;
  const sy = r.y + hy * 1.5 - 1;
  const ex = r.sprayTo.x;
  const ey = r.sprayTo.y;
  const N = 11;
  for (let i = N - 1; i >= 0; i--) {
    const u = Math.min(1, Math.max(0, k * 1.2 - i * 0.045));
    if (u <= 0) continue;
    // every other droplet strays a little off the arc, so the jet reads as a spray
    const off = i % 2 === 0 ? 0 : (i % 4 === 1 ? 0.5 : -0.5) * (1 - u * 0.5);
    const x = sx + (ex - sx) * u - hy * off;
    const y = sy + (ey - sy) * u - Math.sin(u * Math.PI) * 3 + hx * off;
    drop(c, x + 0.5, y + 0.5, i < 2 ? 1 : i < 5 ? 2 : i < 8 ? 3 : 4, i % 2 === 1);
  }
}
