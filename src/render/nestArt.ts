/**
 * Pixel art of the underground cross-section (deterministic): the static soil backdrop, chamber and tunnel painters, larva
 * sprites, crumb piles, eggs, the fungus garden and a 6 x 10 bitmap font.
 *
 * The layout (nestLayout.ts) and the choreography work in layout units (320 x 200 for the base picture). The picture is painted
 * on a grid NEST_FINE times finer: one layout unit = NEST_FINE x NEST_FINE scene pixels. Everything that paints here takes
 * chambers, tunnels and slots in layout units and writes scene pixels; the few plain painters that take a position (text,
 * eggs, plates) say so. Nothing here touches the world; underground.ts composes it every frame.
 */
import { createRng } from '../sim/rng';
import { hash2, parseColor, Raster, vnoise } from './raster';
import type { Ctx2D } from './sprites';
import { FLOOR, insideChamber, nestLayout, type Blob, type Pt, type Tunnel } from './nestLayout';

/** Scene pixels per layout unit (the picture is painted this many times finer than the layout grid). */
export const NEST_FINE = 2;
const F = NEST_FINE;

type Rgb = readonly [number, number, number];

const rgbOf = (col: string): Rgb => {
  const [r, g, b] = parseColor(col);
  return [r, g, b];
};
const mix = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const scale = (a: Rgb, f: number): Rgb => [a[0] * f, a[1] * f, a[2] * f];
const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

/** 4 x 4 ordered dither threshold in (0, 1) for a scene pixel. */
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);
const bayer = (x: number, y: number): number => BAYER[((y & 3) << 2) | (x & 3)];

// ---- palette (consistent with the surface: same soil / stone / needle / moss families) ---------------------------------

export const VOID_COLOR = '#120b06';
/** Topsoil (light) to deep soil (dark). */
const SOIL = ['#7a5f3e', '#6b5236', '#5c4630', '#4d3a28', '#40301f', '#33251a', '#2a1d13', '#21160e'];
const STONE = ['#383a34', '#44463f', '#52544e', '#5d5f5b', '#6b6d68', '#797b76', '#93958f'];
const PEBBLE = ['#3d342b', '#4a4036', '#645a4c', '#7d7262', '#968a76'];
const MOSS = ['#2f4c1b', '#3d6023', '#4f7a2e', '#68964a'];
const NEEDLE = ['#c9822f', '#9b5d22'];
const ROOT = { dark: '#3a2517', mid: '#6b4a2c', lit: '#8a6339' };
const CREAM = { sheen: '#fffdf2', light: '#faf3da', body: '#f1e6c4', seg: '#d9c79a', under: '#bda677', edge: '#9c8656' };
const HEAD = ['#9a6c30', '#d4a65e', '#ecc98a'];
const SKY = ['#10170c', '#162010', '#1d2b14', '#243718'];

// ---- per-colony tint ---------------------------------------------------------------------------------------------------

export type Tint = (col: string) => string;
const IDENTITY: Tint = (c) => c;
export const NO_TINT: Tint = IDENTITY;

/** A colony's own shade of the soil: +-6 % brightness and a little warmer or cooler, the same for every colour of the picture. */
export function colonyTint(seed: number): Tint {
  const br = 1 + (hash2(seed, 1, 77) - 0.5) * 0.12;
  const hue = (hash2(seed, 2, 78) - 0.5) * 0.12;
  const cache = new Map<string, string>();
  return (col) => {
    let v = cache.get(col);
    if (v === undefined) {
      const [r, g, b] = parseColor(col);
      const h = (n: number): string => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
      v = `#${h(r * br * (1 + hue * 0.5))}${h(g * br)}${h(b * br * (1 - hue * 0.5))}`;
      cache.set(col, v);
    }
    return v;
  };
}

// ---- backdrop ---------------------------------------------------------------------------------------------------------

/** Rough clearance map (true = free): stones, pebbles and roots keep away from every tunnel and from every chamber at its largest size. */
function clearance(seed: number): (x: number, y: number, r: number) => boolean {
  const l = nestLayout({ seed, queens: 8, pantries: 6, larvaeChambers: 4, loads: { ants: 0, pantry: [], larvae: [] }, width: 320, height: 200 });
  const rooms = l.chambers.map((c) => ({ ...c, rx: c.rxMax, ry: c.ryMax }));
  const pts: { x: number; y: number; w: number }[] = [];
  for (const t of l.tunnels) t.points.forEach((p, i) => pts.push({ x: p.x, y: p.y, w: t.widths[i] }));
  return (x, y, r) => {
    for (const c of rooms) if (insideChamber(c, x, y, r + 3)) return false;
    for (const p of pts) if (Math.hypot(x - p.x, y - p.y) < p.w / 2 + r + 2) return false;
    return true;
  };
}

export const GROUND_Y = 25;
/** x (layout units) of the nest mound, and its half width. */
const MOUND_X = 160;
const MOUND_R = 24;

/** The ground line at x (layout units, a fraction): a gentle swell plus the nest mound with its crater around the entrance. */
function groundAt(x: number, seed: number): number {
  let y = GROUND_Y + vnoise(x, 0, 14, seed + 5) * 3 - 1.5;
  const d = Math.abs(x - MOUND_X);
  if (d < MOUND_R) y -= 9 * (1 - (d / MOUND_R) ** 1.7) - 4 * Math.max(0, 1 - d / 8);
  return y;
}

/** y of the ground line at column x, in layout units. */
export function groundY(x: number, seed: number): number {
  return Math.round(groundAt(x, seed));
}

/** Scene-pixel row of the ground line for every scene-pixel column of a picture `widthPx` wide. */
export function groundLine(seed: number, widthPx: number): Int16Array {
  const out = new Int16Array(widthPx);
  for (let X = 0; X < widthPx; X++) out[X] = Math.round(groundAt((X + 0.5) / F, seed) * F);
  return out;
}

/** An irregular rounded stone (scene px): lit from the upper left, with a few flat facets and a grainy surface. */
function stone(R: Raster, X: number, Y: number, RX: number, RY: number, ramp: readonly string[], seed: number, facets = 2): void {
  const p1 = hash2(seed, 1, 201) * 6.283;
  const p2 = hash2(seed, 2, 201) * 6.283;
  const p3 = hash2(seed, 3, 201) * 6.283;
  const fa: [number, number, number][] = [];
  for (let k = 0; k < facets; k++) {
    const a = hash2(seed, 10 + k, 202) * 6.283;
    fa.push([Math.cos(a), Math.sin(a), (hash2(seed, 20 + k, 202) - 0.5) * 0.7]);
  }
  const n = ramp.length;
  const LN = Math.hypot(0.5, 0.62, 0.6);
  for (let py = Math.floor(Y - RY * 1.25); py <= Math.ceil(Y + RY * 1.25); py++) {
    for (let px = Math.floor(X - RX * 1.25); px <= Math.ceil(X + RX * 1.25); px++) {
      const nx = (px + 0.5 - X) / RX;
      const ny = (py + 0.5 - Y) / RY;
      const th = Math.atan2(ny, nx);
      const rr = 1 + 0.1 * Math.cos(2 * th + p1) + 0.07 * Math.cos(3 * th + p2) + 0.04 * Math.cos(5 * th + p3);
      const rho = Math.hypot(nx, ny) / rr;
      if (rho > 1) continue;
      const u = nx / rr;
      const v = ny / rr;
      const nz = Math.sqrt(Math.max(0, 1 - u * u - v * v));
      let t = ((u * -0.5 + v * -0.62 + nz * 0.6) / LN) * 0.72 + 0.5;
      for (const [fx, fy, fc] of fa) t += u * fx + v * fy > fc ? 0.09 : -0.06;
      t += (hash2(px, py, seed + 7) - 0.5) * 0.2;
      R.px(px, py, ramp[clamp(Math.floor(t * n), 0, n - 1)]);
    }
  }
}

/**
 * The soil picture of a w x h layout (the raster is NEST_FINE times larger). `base` is the part the plan of the nest covers
 * (the whole picture unless a normal-mode nest grew): there the picture is exactly the one of a base-sized backdrop (stones,
 * roots and cracks keep clear of the planned chambers), beyond it the soil continues with only a few pebbles (the new chambers
 * and galleries are painted over them).
 */
export function renderBackdrop(w: number, h: number, seed: number, base: { w: number; h: number } = { w, h }): Raster {
  const W = w * F;
  const H = h * F;
  const R = new Raster(W, H);
  const data = R.data;
  const bw = Math.min(w, base.w);
  const bh = Math.min(h, base.h);
  const free = clearance(seed);
  const T = colonyTint(seed);
  const rng = createRng((seed ^ 0x5eed) >>> 0);
  const gy = groundLine(seed, W);
  const put = (X: number, Y: number, c: Rgb): void => {
    const i = (Y * W + X) * 4;
    data[i] = c[0];
    data[i + 1] = c[1];
    data[i + 2] = c[2];
    data[i + 3] = 255;
  };

  // 1. the night sky over the forest floor (dim, greenish, small stars) and the soil: a dithered depth gradient with three
  //    wavy strata, mottled in two sizes and grainy at the pixel
  const soil: Rgb[] = [];
  for (let i = 0; i < SOIL.length; i++) {
    soil.push(rgbOf(T(SOIL[i])));
    if (i + 1 < SOIL.length) soil.push(mix(rgbOf(T(SOIL[i])), rgbOf(T(SOIL[i + 1])), 0.5));
  }
  const last = soil.length - 1;
  const sky = SKY.map(rgbOf);
  const stars = [rgbOf('#33402c'), rgbOf('#5d6f55'), rgbOf('#8f9f85'), rgbOf('#c4d0b4')];
  const humus = [rgbOf(T('#35261a')), rgbOf(T('#44301f'))];
  const quartz = rgbOf(T('#94805c'));
  const span = bh - GROUND_Y;
  const strata = [0.2, 0.47, 0.73].map((f, i) => ({
    at: (f + (hash2(seed, i, 61) - 0.5) * 0.07) * span,
    half: 1.3 + hash2(seed, i, 62) * 1.2,
    shift: [-1.2, 1.1, -1][i],
    col: rgbOf(T(['#8a6842', '#2c2016', '#77633f'][i])),
    mix: [0.2, 0.22, 0.16][i],
  }));
  const BW = (W >> 1) + 1;
  const wave = strata.map((_, s) => Float32Array.from({ length: BW }, (_v, xb) => vnoise(xb + 0.5, s * 17, 46, seed + 60 + s) * 11 - 5.5 + vnoise(xb + 0.5, s * 5, 9, seed + 70 + s) * 2.4));
  const lowWarp = new Float32Array(BW);
  const lowMott = new Float32Array(BW);
  for (let Y = 0; Y < H; Y++) {
    if ((Y & 1) === 0) {
      const y = (Y >> 1) + 0.5;
      for (let xb = 0; xb < BW; xb++) {
        const x = xb + 0.5;
        lowWarp[xb] = vnoise(x, y, 22, seed + 3) * 9 - 4.5 + vnoise(x, y, 7, seed + 9) * 4 - 2;
        lowMott[xb] = (vnoise(x, y, 3.2, seed + 13) - 0.5) * 1.5 + (vnoise(x, y, 1.4, seed + 14) - 0.5) * 0.9;
      }
    }
    for (let X = 0; X < W; X++) {
      const g = gy[X];
      const n = hash2(X, Y, seed + 23);
      if (Y < g) {
        const v = clamp((Y / (GROUND_Y * F) - 0.2) * 4.2, 0, 2.999);
        const f = clamp((v - Math.floor(v) - 0.3) / 0.4, 0, 1);
        let c = sky[Math.floor(v) + (f > bayer(X, Y) ? 1 : 0)];
        if (Y < g - 10 && n > 0.9962) c = stars[Math.floor(hash2(X, Y, seed + 12) ** 1.2 * stars.length)];
        else if (n < 0.02) c = scale(c, 0.86);
        put(X, Y, c);
        continue;
      }
      const dl = (Y - g) / F;
      const xb = X >> 1;
      const dn = hash2(X, Y, seed + 17) - 0.5;
      let tt = ((dl + lowWarp[xb]) / span) * (last + 0.8) + lowMott[xb] + dn * 1.3;
      let band = -1;
      for (let s = 0; s < strata.length; s++) {
        if (Math.abs(dl + wave[s][xb] - strata[s].at) < strata[s].half + dn * 2) {
          band = s;
          tt += strata[s].shift;
        }
      }
      let k = clamp(Math.floor(tt), 0, last);
      if (n > 0.972) k = Math.max(0, k - 2);
      else if (n < 0.035) k = Math.min(last, k + 2);
      let c = soil[k];
      if (band >= 0) c = mix(c, strata[band].col, strata[band].mix);
      if (n > 0.5 && n < 0.5028) c = quartz;
      // dark humus right under the grass, thinning out downwards
      if (dl < 1.5) c = humus[n < 0.3 ? 1 : 0];
      else if (dl < 4 && n < (4 - dl) * 0.3) c = humus[1];
      put(X, Y, c);
    }
  }

  // 2. stones: a soft contact shadow, an irregular faceted body, a crack or a lichen speck on some
  let placed = 0;
  for (let tries = 0; tries < 800 && placed < 13; tries++) {
    const rx = 3 + Math.floor(rng() * 6);
    const ry = Math.max(2, Math.round(rx * (0.55 + rng() * 0.2)));
    const x = Math.floor(rx + 2 + rng() * (bw - 2 * rx - 4));
    const y = Math.floor(GROUND_Y + 12 + ry + rng() * (bh - GROUND_Y - 14 - 2 * ry));
    if (!free(x, y, Math.max(rx, ry))) continue;
    placed++;
    const X = x * F;
    const Y = y * F;
    const RX = rx * F;
    const RY = ry * F;
    R.ell(X + 2, Y + 3, RX + 3, RY + 3, '#1c120a', 0.3);
    R.ell(X + 1, Y + 2, RX + 1.5, RY + 1.5, '#1c120a', 0.5);
    stone(R, X, Y, RX, RY, STONE, seed * 31 + placed, 2 + (placed % 2));
    // a lit chip near the upper left edge
    R.px(X - Math.floor(RX * 0.42), Y - Math.floor(RY * 0.5), STONE[6]);
    R.px(X - Math.floor(RX * 0.42) + 1, Y - Math.floor(RY * 0.5), STONE[5]);
    if (rng() < 0.45) {
      // a hairline crack running down the body
      let cx = X + (rng() - 0.5) * RX * 0.8;
      for (let j = -Math.floor(RY * 0.55); j < RY * 0.5; j++) {
        cx += (rng() - 0.5) * 1.6;
        R.px(cx, Y + j, STONE[0], 0.75);
      }
    }
    if (y < GROUND_Y + 42) {
      // near the surface: a few specks of moss on the crown
      for (let j = 0; j < 5; j++) R.px(X + Math.round((rng() - 0.6) * RX), Y - RY + 1 + Math.floor(rng() * 3), MOSS[1 + (j % 2)], 0.85);
    }
  }

  // 3. pebbles
  const pebble = (X: number, Y: number, r: () => number): void => {
    const RX = 1.6 + r() * 1.7;
    const RY = Math.max(1.2, RX * (0.6 + r() * 0.25));
    R.ell(X + 1, Y + 1, RX + 0.6, RY + 0.6, '#1c120a', 0.4);
    const k = Math.floor(r() * 2);
    stone(R, X, Y, RX, RY, PEBBLE.slice(k, k + 4).map(T), Math.floor(r() * 1e6), 1);
  };
  for (let i = 0, p = 0; i < 400 && p < 70; i++) {
    const x = Math.floor(rng() * bw);
    const y = Math.floor(GROUND_Y + 6 + rng() * (bh - GROUND_Y - 8));
    if (!free(x, y, 2)) continue;
    p++;
    pebble(x * F + Math.floor(rng() * F), y * F + Math.floor(rng() * F), rng);
  }

  // 4. roots hanging from the surface: they wiggle down, taper to a hair and send out fine side roots
  const rootCol = { dark: T(ROOT.dark), mid: T(ROOT.mid), lit: T(ROOT.lit) };
  const twig = (x0: number, y0: number, dir: number, len: number, thick: number, depth: number): void => {
    let x = x0;
    let y = y0;
    let a = dir;
    for (let j = 0; j < len; j++) {
      a += (rng() - 0.5) * 0.3;
      x += Math.sin(a) * 0.5;
      y += Math.cos(a) * 0.3 + 0.17;
      if (!free(x, y, 1)) return;
      const th = j < len * 0.4 ? thick : 1;
      R.px(x * F, y * F, j % 4 === 0 ? rootCol.lit : rootCol.mid, depth ? 0.85 : 1);
      if (th > 1) R.px(x * F + 1, y * F, rootCol.dark);
      if (depth === 0 && j > 5 && j % 9 === 0 && rng() < 0.45) twig(x, y, a + (rng() < 0.5 ? -0.9 : 0.9), 5 + Math.floor(rng() * 7), 1, 1);
    }
  };
  const rootAt = [22, 52, 93, 128, 205, 238, 276, 304];
  for (const sx of rootAt) {
    let x = sx + rng() * 6;
    let y = gy[Math.min(W - 1, Math.floor(x * F))] / F + 0.5;
    let dir = (rng() - 0.5) * 0.7;
    const len = 2 * (26 + Math.floor(rng() * 34));
    for (let i = 0; i < len; i++) {
      dir += (rng() - 0.5) * 0.32;
      dir = Math.max(-1.1, Math.min(1.1, dir));
      x += Math.sin(dir) * 0.5;
      y += Math.cos(dir) * 0.45 + 0.175;
      if (!free(x, y, 1)) break;
      const th = Math.max(1, Math.round(1 + 3.2 * (1 - i / len) ** 1.3));
      const X = Math.floor(x * F) - (th >> 1);
      const Y = Math.floor(y * F);
      for (let k = 0; k < th; k++) {
        const col = th === 1 ? (i % 3 === 0 ? rootCol.lit : rootCol.mid) : k === 0 ? rootCol.lit : k === th - 1 ? rootCol.dark : rootCol.mid;
        R.px(X + k, Y, i % 7 === 3 && k > 0 && k < th - 1 ? rootCol.dark : col);
      }
      if (i > 14 && i % 17 === 0 && rng() < 0.75) {
        twig(x, y, (rng() < 0.5 ? -1 : 1) * (0.9 + rng() * 0.5), 16 + Math.floor(rng() * 18), th > 2 ? 2 : 1, 0);
      }
    }
  }

  // 5. thin cracks in the subsoil, some forked
  const crack = (x0: number, y0: number, a0: number, len: number, fork: boolean): void => {
    let x = x0;
    let y = y0;
    let a = a0;
    for (let j = 0; j < len; j++) {
      a += (rng() - 0.5) * 0.8;
      x += Math.cos(a) * 0.5;
      y += Math.sin(a) * 0.3;
      if (!free(x, y, 1)) return;
      R.px(x * F, y * F, '#1c120a', j < 2 || j > len - 3 ? 0.4 : 0.72);
      if (j % 3 === 0) R.px(x * F + 1, y * F + 1, '#7d6244', 0.22);
      if (fork && j === Math.floor(len * 0.45)) crack(x, y, a + (rng() < 0.5 ? -1 : 1), Math.floor(len * 0.35), false);
    }
  };
  for (let i = 0, c = 0; i < 80 && c < 6; i++) {
    const x = rng() * bw;
    const y = GROUND_Y + 40 + rng() * (bh - GROUND_Y - 60);
    if (!free(x, y, 2)) continue;
    c++;
    crack(x, y, rng() * Math.PI * 2, 28 + Math.floor(rng() * 28), rng() < 0.6);
  }

  // 6. the surface: a turf line, fine grass blades (bare on the mound), moss cushions, needles in pairs
  for (let X = 0; X < W; X++) {
    const g = gy[X];
    const onMound = Math.abs((X + 0.5) / F - MOUND_X) < 15;
    if (!onMound) {
      R.px(X, g, hash2(X, 8, seed) < 0.5 ? MOSS[1] : MOSS[0]);
      if (hash2(X, 9, seed) < 0.55) R.px(X, g + 1, MOSS[0]);
    }
    if (hash2(X, 3, seed + 31) >= (onMound ? 0.1 : 0.66)) continue;
    const hh = 2 + Math.floor(hash2(X, 5, seed + 37) ** 1.7 * (onMound ? 3 : 8.5));
    const lh = hash2(X, 6, seed + 38);
    const lean = lh < 0.28 ? -1 : lh > 0.72 ? 1 : 0;
    for (let j = 1; j <= hh; j++) {
      R.px(X + (j > hh * 0.6 ? lean : 0), g - j, j === hh ? MOSS[3] : j > hh * 0.45 ? MOSS[2] : MOSS[1]);
    }
    if (!onMound && hash2(X, 7, seed + 39) < 0.035) {
      // a seeding stalk above the turf
      const top = hh + 3 + Math.floor(hash2(X, 4, seed + 40) * 4);
      for (let j = hh; j <= top; j++) R.px(X + lean, g - j, j >= top - 1 ? '#a39a58' : MOSS[2]);
    }
  }
  for (const [mx, mr] of [[18, 7], [64, 6], [112, 8], [208, 7], [262, 8], [300, 6]] as const) {
    if (mx >= w) continue;
    const X = mx * F;
    const my = gy[X];
    R.dome(X, my - 2, mr * F, Math.round(mr * F * 0.45), [...MOSS, '#86b35f'], { contrast: 1.4, jitter: 0.34, seed: mx });
    // spore capsules on thin stalks
    for (let j = 0; j < 4; j++) {
      const sx = X + Math.round((hash2(mx, j, seed + 43) - 0.5) * mr * F * 1.2);
      const sy = my - 2 - Math.round(mr * F * 0.4 * Math.sqrt(Math.max(0, 1 - ((sx - X) / (mr * F)) ** 2)));
      R.px(sx, sy - 1, MOSS[2]);
      R.px(sx, sy - 2, MOSS[2]);
      R.px(sx, sy - 3, '#b0703a');
    }
  }
  const needleAt: [number, number, number][] = [[34, 2, 7], [47, -1, 6], [78, 1, 7], [95, -2, 6], [126, 1, 6], [194, 2, 7], [226, -1, 6], [247, 1, 7], [286, -2, 6]];
  needleAt.forEach(([nx, slope, len], i) => {
    if (nx + len + 1 >= w) return;
    const X = nx * F;
    const y0 = gy[X] - 4;
    const a = NEEDLE[i % 2];
    const b = NEEDLE[(i + 1) % 2];
    // two needles of one fascicle, each a light line with a darker underside
    R.line(X, y0 + 1, X + len * F, y0 + slope * F + 1, '#6e4118');
    R.line(X, y0, X + len * F, y0 + slope * F, a);
    R.line(X + 1, y0 + 4, X + len * F + 2, y0 + 4 + slope * F - 2, '#6e4118');
    R.line(X + 1, y0 + 3, X + len * F + 2, y0 + 3 + slope * F - 2, b);
    R.px(X - 1, y0 + 1, '#4a2c12');
    R.px(X, y0 + 2, '#4a2c12');
  });

  // 7. the nest mound: pale dug-out soil in pellets on its flanks (the shaft itself is carved by the tunnel layer)
  const dug = ['#94775a', '#836849', '#72583c', '#644d35', '#5a452f'].map(T);
  for (let X = (MOUND_X - MOUND_R) * F; X <= (MOUND_X + MOUND_R) * F; X++) {
    if (X < 0 || X >= W) continue;
    const g = gy[X];
    const edge = 1 - Math.abs((X + 0.5) / F - MOUND_X) / MOUND_R;
    const deep = Math.round(2 + edge * 7);
    for (let j = 0; j < deep; j++) {
      const n = hash2(X, g + j, seed + 41);
      const k = clamp(Math.floor((j / deep) * 4 + n * 1.6 - 0.3), 0, 4);
      R.px(X, g + j, dug[k]);
    }
    // loose pellets lying on the slope
    if (hash2(X >> 1, 41, seed) < 0.3 && (X & 1) === 0) {
      R.px(X, g - 1, dug[1]);
      R.px(X + 1, g - 1, dug[2]);
      if (hash2(X >> 1, 42, seed) < 0.4) R.px(X, g - 2, dug[0]);
    }
  }

  // 8. a grown nest: pebbles in the new soil (right of and below the planned part)
  const extra = w * h - bw * bh;
  if (extra > 0) {
    const prng = createRng((seed ^ 0x9e66) >>> 0);
    for (let i = 0; i < Math.round(extra / 900); i++) {
      const x = Math.floor(prng() * w);
      const y = Math.floor(GROUND_Y + 6 + prng() * (h - GROUND_Y - 8));
      if (x < bw && y < bh) continue;
      pebble(x * F, y * F, prng);
    }
  }
  return R;
}

// ---- chambers and tunnels (software painted patches of scene pixels) ------------------------------------------------

/** A painted rectangle of the scene: `rim` goes under the tunnel interiors, `inner` over them. Both are opaque or empty per pixel. */
export interface Patch {
  x: number;
  y: number;
  w: number;
  h: number;
  rim: Uint8ClampedArray;
  inner: Uint8ClampedArray;
}

const RIM_OUT = '#1d130a';
const RIM_SOFT = '#2c1e12';
const RIM_HI = '#8d7150';
const RIM_LIT = '#7a5f40';
const RIM_MID = '#5f4a33';
const RIM_DARK = '#46341f';
const ROOMS = ['#3a2616', '#46301b', '#533821', '#614327', '#6d4a2b', '#7d5833'];
/** Where (dy / ry) each tone of ROOMS sits: a dark ceiling, a lighter packed floor. */
const ROOM_AT = [-0.8, -0.42, -0.1, 0.2, 0.48, 0.66];
const TUNNEL = '#523823';
/** Width of the compacted wall and of the dark outline around it, in layout units. */
const RIM_WALL = 1.3;
const RIM_EDGE = 2.3;
const GLOW: Rgb = [224, 150, 64];
const DARK: Rgb = [14, 8, 3];
const FLOOR_LIT: Rgb = [156, 106, 54];
const WARM: Rgb = [200, 150, 90];

interface Pal {
  out: Rgb;
  soft: Rgb;
  hi: Rgb;
  lit: Rgb;
  mid: Rgb;
  dark: Rgb;
  rooms: Rgb[];
  tunnel: Rgb;
}
const pals = new WeakMap<Tint, Pal>();
function palOf(tint: Tint): Pal {
  let p = pals.get(tint);
  if (!p) {
    const c = (s: string): Rgb => rgbOf(tint(s));
    p = { out: c(RIM_OUT), soft: c(RIM_SOFT), hi: c(RIM_HI), lit: c(RIM_LIT), mid: c(RIM_MID), dark: c(RIM_DARK), rooms: ROOMS.map(c), tunnel: c(TUNNEL) };
    pals.set(tint, p);
  }
  return p;
}

const set = (d: Uint8ClampedArray, i: number, c: Rgb): void => {
  d[i] = c[0];
  d[i + 1] = c[1];
  d[i + 2] = c[2];
  d[i + 3] = 255;
};

/** A compacted earth wall: one of three tones (lit above the cavity, dark below it) with a few lighter and darker grains. */
function wallTone(p: Pal, v: number, X: number, Y: number): Rgb {
  const n = hash2(X, Y, 97);
  const k = clamp(Math.floor(v + (n - 0.5) * 0.9), 0, 2);
  const c = k === 0 ? p.lit : k === 1 ? p.mid : p.dark;
  return n > 0.93 ? scale(c, 1.12) : n < 0.08 ? scale(c, 0.86) : c;
}

/** y of the lit line of the packed floor, in layout units: ants, crumbs and eggs stand on it. */
export const floorY = (ch: Blob, ry: number): number => Math.round(ch.cy) + Math.floor(FLOOR * ry) - 2;

/**
 * A chamber at its displayed radii, painted pixel by pixel: `rim` holds the dark outline and the compacted wall (lit on the
 * upper half: light from the upper left), `inner` the warm dim room: a dithered gradient from the dark ceiling to the lighter
 * floor, a faint glow, a soft shadow under the ceiling (not across the mouths of `tunnels`), scoop marks of the digging and a
 * packed floor with trodden crumbs. The texture is fixed to the scene, so a growing chamber uncovers it without shimmer.
 */
export function chamberPixels(ch: Blob, rx: number, ry: number, tint: Tint = IDENTITY, tunnels: readonly Tunnel[] = []): Patch {
  const b: Blob = { cx: ch.cx, cy: ch.cy, rx, ry, lobes: ch.lobes };
  const amp = 1 + ch.lobes.reduce((s, l) => s + Math.abs(l.a), 0);
  const x = Math.floor((b.cx - rx * amp - RIM_EDGE) * F) - 1;
  const y = Math.floor((b.cy - ry * amp - RIM_EDGE) * F) - 1;
  const w = Math.max(1, Math.ceil((b.cx + rx * amp + RIM_EDGE) * F) + 1 - x);
  const h = Math.max(1, Math.ceil((b.cy + FLOOR * ry + RIM_EDGE) * F) + 1 - y);
  const rim = new Uint8ClampedArray(w * h * 4);
  const inner = new Uint8ClampedArray(w * h * 4);
  const p = palOf(tint);
  const fy = floorY(ch, ry) * F;
  // the mouths of the tunnels: no wall shadow there
  const open: number[] = [];
  const ex = rx * amp + 4;
  const ey = ry * amp + 4;
  for (const t of tunnels) {
    for (let i = 0; i < t.points.length; i++) {
      const q = t.points[i];
      if (Math.abs(q.x - b.cx) < ex && Math.abs(q.y - b.cy) < ey) open.push(q.x, q.y, (t.widths[i] / 2 + 0.8) ** 2);
    }
  }
  const atMouth = (lx: number, ly: number): boolean => {
    for (let i = 0; i < open.length; i += 3) if ((lx - open[i]) ** 2 + (ly - open[i + 1]) ** 2 < open[i + 2]) return true;
    return false;
  };
  const gcy = b.cy - ry * 0.18;
  for (let j = 0; j < h; j++) {
    const Y = y + j;
    const ly = (Y + 0.5) / F;
    const t = (ly - b.cy) / ry;
    for (let i = 0; i < w; i++) {
      const X = x + i;
      const lx = (X + 0.5) / F;
      const o = (j * w + i) * 4;
      if (!insideChamber(b, lx, ly)) {
        if (insideChamber(b, lx, ly, RIM_WALL)) {
          // the wall: its inner edge catches the light on the upper half
          let c = wallTone(p, (t + 0.35) / 0.55 + 0.5, X, Y);
          if (t < -0.15 && insideChamber(b, lx, ly, 0.5)) c = mix(c, p.hi, 0.6);
          set(rim, o, c);
        } else if (insideChamber(b, lx, ly, RIM_EDGE)) {
          set(rim, o, insideChamber(b, lx, ly, RIM_EDGE - 0.5) ? p.out : p.soft);
        }
        continue;
      }
      const n = hash2(X, Y, 131);
      let c: Rgb;
      if (Y >= fy) {
        // the packed floor: a lit edge (two rows, inset from the walls), dark trodden earth below it
        const k = clamp((t - ROOM_AT[4]) / (ROOM_AT[5] - ROOM_AT[4]), 0, 1);
        c = mix(p.rooms[4], p.rooms[5], k);
        if (Y < fy + 2 && insideChamber(b, lx - 2, ly) && insideChamber(b, lx + 2, ly)) {
          c = mix(c, FLOOR_LIT, Y === fy ? 0.62 : 0.4);
          if (n > 0.9) c = scale(c, 1.1);
        } else {
          c = mix(c, DARK, 0.46);
          if (n > 0.93) c = mix(c, p.lit, 0.45);
          else if (n < 0.1) c = scale(c, 0.8);
        }
      } else {
        // the room: a dithered gradient between the tones (the dither only where two tones meet)
        let v = 0;
        while (v < ROOM_AT.length - 2 && t > ROOM_AT[v + 1]) v++;
        const f = clamp((t - ROOM_AT[v]) / (ROOM_AT[v + 1] - ROOM_AT[v]), 0, 1);
        c = p.rooms[clamp(v + (clamp((f - 0.28) / 0.44, 0, 1) > bayer(X, Y) ? 1 : 0), 0, 4)];
        // the warm glow in the middle, in a few dithered steps
        const g = 1 - ((lx - b.cx) / (rx * 0.82)) ** 2 - ((ly - gcy) / (ry * 0.7)) ** 2;
        if (g > 0) c = mix(c, GLOW, (Math.floor(g * 3.2 + bayer(X + 2, Y + 1)) / 4) * 0.27);
        // the shadow under the ceiling, fading down the side walls
        if (!insideChamber(b, lx, ly, -1.9) && !atMouth(lx, ly)) {
          const up = clamp(0.3 - t * 0.9, 0.22, 1);
          c = mix(c, DARK, (insideChamber(b, lx, ly, -0.8) ? 0.2 : 0.42) * up);
        }
        // scoop marks of the digging: short dark dashes with a light lip, and a few grains
        const cxk = X >> 3;
        const cyk = Y >> 2;
        const m = hash2(cxk, cyk, 311);
        if (m < 0.2) {
          const mx = (X & 7) - Math.floor(hash2(cxk, cyk, 312) * 5);
          const my = (Y & 3) - Math.floor(hash2(cxk, cyk, 313) * 3);
          if (my === 0 && mx >= 0 && mx < 3) c = scale(c, 0.84);
          else if (my === 1 && mx >= 1 && mx < 3) c = mix(c, WARM, 0.12);
        }
        if (n > 0.975) c = mix(c, WARM, 0.16);
        else if (n < 0.03) c = scale(c, 0.88);
        // crumbs trodden into the floor, right above its edge
        if (Y >= fy - 2 && hash2(X >> 1, fy, 317) < 0.16 && (Y === fy - 1 || hash2(X >> 1, fy, 318) < 0.35)) {
          c = mix(c, hash2(X >> 1, fy, 319) < 0.5 ? FLOOR_LIT : DARK, 0.5);
        }
      }
      set(inner, o, c);
    }
  }
  return { x, y, w, h, rim, inner };
}

/** The painted polyline of a tunnel: the shaft starts above the mound top so the entrance is an open hole. */
export function paintedPoints(t: Tunnel, mouthY: number): Pt[] {
  if (t.to !== 'shaft') return t.points;
  const f = t.points[0];
  const out: Pt[] = [];
  for (let y = mouthY; y < f.y; y += 2) out.push({ x: f.x, y });
  return [...out, ...t.points];
}

function paintedWidths(t: Tunnel, n: number): number[] {
  return t.to !== 'shaft' ? t.widths : [...Array<number>(n - t.widths.length).fill(t.widths[0]), ...t.widths];
}

/** How far (layout units) the paint of a tunnel reaches beyond its polyline. */
const TUNNEL_REACH = 5 / 2 + 2 + 1;
/** The shaft is painted from this far above the mouth; the ground line then cuts it open. */
const SHAFT_ABOVE = 8;

/** Bounding box (scene px, not clipped to the scene) of everything tunnelPixels paints for these tunnels. */
export function tunnelBounds(tunnels: readonly Tunnel[], mouthY: number): { x: number; y: number; w: number; h: number } {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const t of tunnels) {
    for (const q of t.points) {
      if (q.x < x0) x0 = q.x;
      if (q.x > x1) x1 = q.x;
      if (q.y < y0) y0 = q.y;
      if (q.y > y1) y1 = q.y;
    }
    if (t.to === 'shaft' && t.points.length) y0 = Math.min(y0, mouthY - SHAFT_ABOVE);
  }
  if (x0 > x1) return { x: 0, y: 0, w: 0, h: 0 };
  const x = Math.floor((x0 - TUNNEL_REACH) * F);
  const y = Math.floor((y0 - TUNNEL_REACH) * F);
  return { x, y, w: Math.ceil((x1 + TUNNEL_REACH) * F) - x, h: Math.ceil((y1 + TUNNEL_REACH) * F) - y };
}

/**
 * The part of the tunnels that falls into `region` (scene px), painted pixel by pixel from round brush stamps along the
 * polylines: `rim` holds the dark outline and the compacted wall (lit above the gallery, darker below it), `inner` the
 * gallery itself with a shadow under its ceiling, a lit trodden floor and a little wall texture. Joining tunnels merge
 * seamlessly. `ground` (see groundLine) cuts everything above the ground line away, so the shaft opens to the sky.
 */
export function tunnelPixels(
  tunnels: readonly Tunnel[],
  mouthY: number,
  tint: Tint,
  ground: ArrayLike<number> | null,
  region: { x: number; y: number; w: number; h: number },
): Patch {
  const M = 4;
  const w = Math.max(0, region.w);
  const h = Math.max(0, region.h);
  const bw = w + 2 * M;
  const bh = h + 2 * M;
  const ox = region.x - M;
  const oy = region.y - M;
  const mask = new Uint8Array(bw * bh);
  const stamp = (cx: number, cy: number, r: number): void => {
    const R = r + 4;
    const x0 = Math.max(0, Math.floor(cx - R - ox));
    const x1 = Math.min(bw - 1, Math.ceil(cx + R - ox));
    const y0 = Math.max(0, Math.floor(cy - R - oy));
    const y1 = Math.min(bh - 1, Math.ceil(cy + R - oy));
    if (x0 > x1 || y0 > y1) return;
    const r3 = r * r;
    const r2 = (r + 2) * (r + 2);
    const r1 = R * R;
    for (let py = y0; py <= y1; py++) {
      const dy = py + oy + 0.5 - cy;
      for (let px = x0; px <= x1; px++) {
        const dx = px + ox + 0.5 - cx;
        const d = dx * dx + dy * dy;
        if (d > r1) continue;
        const lv = d <= r3 ? 3 : d <= r2 ? 2 : 1;
        const k = py * bw + px;
        if (mask[k] < lv) mask[k] = lv;
      }
    }
  };
  const lx0 = (ox - 10) / F;
  const lx1 = (ox + bw + 10) / F;
  const ly0 = (oy - 10) / F;
  const ly1 = (oy + bh + 10) / F;
  for (const t of tunnels) {
    if (!t.points.length) continue;
    const pts = paintedPoints(t, t.to === 'shaft' ? mouthY - SHAFT_ABOVE : mouthY);
    const ws = paintedWidths(t, pts.length);
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const c = pts[Math.min(i + 1, pts.length - 1)];
      if ((a.x < lx0 && c.x < lx0) || (a.x > lx1 && c.x > lx1) || (a.y < ly0 && c.y < ly0) || (a.y > ly1 && c.y > ly1)) continue;
      const wa = ws[i];
      const wc = ws[Math.min(i + 1, pts.length - 1)];
      const n = Math.max(1, Math.ceil((Math.hypot(c.x - a.x, c.y - a.y) * F) / 2));
      for (let s = 0; s < n; s++) {
        const u = s / n;
        stamp((a.x + (c.x - a.x) * u) * F, (a.y + (c.y - a.y) * u) * F, ((wa + (wc - wa) * u) * F) / 2);
      }
    }
  }
  if (ground) {
    for (let px = 0; px < bw; px++) {
      const X = px + ox;
      if (X < 0 || X >= ground.length) continue;
      const top = Math.min(bh, ground[X] - oy);
      for (let py = 0; py < top; py++) mask[py * bw + px] = 0;
    }
  }
  const rim = new Uint8ClampedArray(w * h * 4);
  const inner = new Uint8ClampedArray(w * h * 4);
  const p = palOf(tint);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const k = (j + M) * bw + i + M;
      const m = mask[k];
      if (m === 0) continue;
      const X = region.x + i;
      const Y = region.y + j;
      const o = (j * w + i) * 4;
      if (m === 1) {
        set(rim, o, mask[k - 1] && mask[k + 1] && mask[k - bw] && mask[k + bw] ? p.out : p.soft);
      } else if (m === 2) {
        const below = mask[k + bw] === 3 || mask[k + 2 * bw] === 3 || mask[k + 3 * bw] === 3;
        const above = mask[k - bw] === 3 || mask[k - 2 * bw] === 3 || mask[k - 3 * bw] === 3;
        let c = wallTone(p, below ? 0.5 : above ? 2.5 : 1.5, X, Y);
        if (below && mask[k + bw] === 3) c = mix(c, p.hi, 0.5);
        set(rim, o, c);
      } else {
        const n = hash2(X, Y, 151);
        let c = p.tunnel;
        if (mask[k - bw] !== 3) c = mix(c, DARK, 0.5);
        else if (mask[k - 2 * bw] !== 3) c = mix(c, DARK, 0.26);
        else if (mask[k + bw] !== 3) c = mix(c, WARM, n > 0.8 ? 0.55 : 0.42);
        else if (mask[k + 2 * bw] !== 3) c = mix(c, WARM, 0.18);
        else if (mask[k - 1] !== 3) c = mix(c, DARK, 0.3);
        else if (mask[k + 1] !== 3) c = mix(c, WARM, 0.16);
        else if (n > 0.955) c = mix(c, WARM, 0.14);
        else if (n < 0.05) c = scale(c, 0.87);
        set(inner, o, c);
      }
    }
  }
  return { x: region.x, y: region.y, w, h, rim, inner };
}

// ---- small pixel patterns ------------------------------------------------------------------------------------------------

/** Horizontal runs of a tiny pattern: dx, dy, width and the index of the colour. */
type Runs = readonly (readonly [number, number, number, number])[];

/** Compiles rows of characters into runs; the i-th character of `keys` paints with colour i, anything else is empty. */
function compile(rows: readonly string[], keys: string): Runs {
  const out: [number, number, number, number][] = [];
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; ) {
      const k = keys.indexOf(row[x]);
      let e = x + 1;
      while (e < row.length && row[e] === row[x]) e++;
      if (k >= 0) out.push([x, y, e - x, k]);
      x = e;
    }
  });
  return out.sort((a, b) => a[3] - b[3]);
}

function paintRuns(c: Ctx2D, runs: Runs, x: number, y: number, colors: readonly string[]): void {
  let cur = -1;
  for (const [dx, dy, w, k] of runs) {
    if (k !== cur) {
      c.fillStyle = colors[k];
      cur = k;
    }
    c.fillRect(x + dx, y + dy, w, 1);
  }
}

// ---- bitmap font (6 x 10 scene px, upper case, Czech accents above the letter) ----------------------------------------

const GLYPHS: Record<string, string[]> = {
  A: ['..##..', '.####.', '##..##', '##..##', '##..##', '######', '######', '##..##', '##..##', '##..##'],
  B: ['#####.', '######', '##..##', '##..##', '#####.', '######', '##..##', '##..##', '######', '#####.'],
  C: ['.####.', '######', '##..##', '##....', '##....', '##....', '##....', '##..##', '######', '.####.'],
  D: ['####..', '#####.', '##.###', '##..##', '##..##', '##..##', '##..##', '##.###', '#####.', '####..'],
  E: ['######', '######', '##....', '##....', '#####.', '#####.', '##....', '##....', '######', '######'],
  H: ['##..##', '##..##', '##..##', '##..##', '######', '######', '##..##', '##..##', '##..##', '##..##'],
  I: ['.####.', '.####.', '..##..', '..##..', '..##..', '..##..', '..##..', '..##..', '.####.', '.####.'],
  K: ['##..##', '##..##', '##.##.', '####..', '###...', '###...', '####..', '##.##.', '##..##', '##..##'],
  L: ['##....', '##....', '##....', '##....', '##....', '##....', '##....', '##....', '######', '######'],
  M: ['##..##', '######', '######', '######', '##..##', '##..##', '##..##', '##..##', '##..##', '##..##'],
  N: ['##..##', '###.##', '###.##', '######', '######', '##.###', '##.###', '##..##', '##..##', '##..##'],
  O: ['.####.', '######', '##..##', '##..##', '##..##', '##..##', '##..##', '##..##', '######', '.####.'],
  P: ['#####.', '######', '##..##', '##..##', '######', '#####.', '##....', '##....', '##....', '##....'],
  R: ['#####.', '######', '##..##', '##..##', '######', '#####.', '##.##.', '##..##', '##..##', '##..##'],
  S: ['.####.', '######', '##..##', '##....', '#####.', '.#####', '....##', '##..##', '######', '.####.'],
  T: ['######', '######', '..##..', '..##..', '..##..', '..##..', '..##..', '..##..', '..##..', '..##..'],
  U: ['##..##', '##..##', '##..##', '##..##', '##..##', '##..##', '##..##', '##..##', '######', '.####.'],
  V: ['##..##', '##..##', '##..##', '##..##', '##..##', '##..##', '##..##', '.####.', '.####.', '..##..'],
  Y: ['##..##', '##..##', '##..##', '.####.', '.####.', '..##..', '..##..', '..##..', '..##..', '..##..'],
  Z: ['######', '######', '....##', '...##.', '..##..', '..##..', '.##...', '##....', '######', '######'],
  '0': ['.####.', '######', '##..##', '##.###', '######', '###.##', '##..##', '##..##', '######', '.####.'],
  '1': ['..##..', '.###..', '####..', '..##..', '..##..', '..##..', '..##..', '..##..', '######', '######'],
  '2': ['.####.', '######', '##..##', '....##', '...##.', '..##..', '.##...', '##....', '######', '######'],
  '3': ['.####.', '######', '##..##', '....##', '..###.', '..####', '....##', '##..##', '######', '.####.'],
  '4': ['...###', '..####', '.##.##', '##..##', '##..##', '######', '######', '....##', '....##', '....##'],
  '5': ['######', '######', '##....', '#####.', '######', '....##', '....##', '##..##', '######', '.####.'],
  '6': ['.####.', '######', '##....', '#####.', '######', '##..##', '##..##', '##..##', '######', '.####.'],
  '7': ['######', '######', '....##', '...##.', '...##.', '..##..', '..##..', '.##...', '.##...', '.##...'],
  '8': ['.####.', '######', '##..##', '##..##', '.####.', '.####.', '##..##', '##..##', '######', '.####.'],
  '9': ['.####.', '######', '##..##', '##..##', '######', '.#####', '....##', '....##', '######', '.####.'],
};
/** Accent rows, drawn in the three rows that end one row above the glyph. */
const ACUTE = ['....##', '...##.', '..##..'];
const CARON = ['##..##', '.####.', '..##..'];
const ACCENT: Record<string, { base: string; rows: string[] }> = {
  Á: { base: 'A', rows: ACUTE },
  É: { base: 'E', rows: ACUTE },
  Í: { base: 'I', rows: ACUTE },
  Ý: { base: 'Y', rows: ACUTE },
  Č: { base: 'C', rows: CARON },
  Ř: { base: 'R', rows: CARON },
  Š: { base: 'S', rows: CARON },
  Ž: { base: 'Z', rows: CARON },
};
export const GLYPH_W = 6;
export const GLYPH_H = 10;
/** Rows above the glyph that an accent uses (three rows of accent, one free row). */
export const ACCENT_H = 4;
const ADVANCE = 8;

/** Width of a text in scene px (8 px per character, 2 px gap): 4 layout units per character less one. */
export function textWidth(s: string): number {
  return Math.max(0, s.length * ADVANCE - (ADVANCE - GLYPH_W));
}

/** Draws `s` (upper-cased) with the top-left pixel of its first glyph at (x, y) scene px; accents go above y. An optional 1 px drop shadow keeps it readable. */
export function drawText(c: Ctx2D, s: string, x: number, y: number, color: string, shadow?: string): void {
  const up = s.toUpperCase();
  for (const pass of shadow ? [1, 0] : [0]) {
    c.fillStyle = pass ? shadow! : color;
    for (let i = 0; i < up.length; i++) {
      const ch = up[i];
      const acc = ACCENT[ch];
      const g = GLYPHS[acc ? acc.base : ch];
      if (!g) continue;
      const gx = x + i * ADVANCE + pass;
      const gy = y + pass;
      const rows = (r: readonly string[], y0: number): void => {
        for (let j = 0; j < r.length; j++) {
          for (let q = 0; q < GLYPH_W; ) {
            if (r[j][q] !== '#') {
              q++;
              continue;
            }
            let e = q + 1;
            while (e < GLYPH_W && r[j][e] === '#') e++;
            c.fillRect(gx + q, y0 + j, e - q, 1);
            q = e;
          }
        }
      };
      rows(g, gy);
      if (acc) rows(acc.rows, gy - ACCENT_H);
    }
  }
}

/** A label plate (scene px): a dark tablet with a lit upper edge, cut corners and the text on it. */
export function paintPlate(c: Ctx2D, x: number, y: number, w: number, h: number, text: string): void {
  c.fillStyle = 'rgba(18,10,5,.92)';
  c.fillRect(x + 1, y, w - 2, h);
  c.fillRect(x, y + 1, 1, h - 2);
  c.fillRect(x + w - 1, y + 1, 1, h - 2);
  c.fillStyle = 'rgba(140,104,62,.95)';
  c.fillRect(x + 1, y, w - 2, 1);
  c.fillStyle = 'rgba(92,66,38,.8)';
  c.fillRect(x, y + 1, 1, h - 2);
  c.fillRect(x + w - 1, y + 1, 1, h - 2);
  c.fillStyle = 'rgba(58,40,22,.95)';
  c.fillRect(x + 1, y + h - 1, w - 2, 1);
  drawText(c, text, x + (w - textWidth(text) >> 1), y + ACCENT_H + 1, '#ecdcb0', '#120a05');
}

// ---- larvae ---------------------------------------------------------------------------------------------------------

export const LARVA_VARIANTS = 3;
export const LARVA_FRAMES = 2;
export const LARVA_GROW = 4;
/** Side of a larva sprite in scene px. */
export const LARVA_SIZE = 32;

/** Opening direction (rad) of the C per variant; the second frame rocks it a little (the wriggle). */
const MOUTH = [0, 0.75, -0.75];
const LARVA_SEGMENTS = 6;

/**
 * A cream C-shaped grub: plump segments with creases between them, lit from the upper left with a sheen on the back, a darker
 * belly edge and an amber head capsule. `grow` (0..3) makes it fatter and bigger (the larva that hatches next); the second
 * frame breathes in (a little fatter) and rocks.
 */
export function larvaRaster(variant: number, frame: number, grow: number): Raster {
  const S = LARVA_SIZE;
  const R = new Raster(S, S, S / 2, S / 2);
  const g = Math.max(0, Math.min(LARVA_GROW - 1, Math.round(grow)));
  const breath = frame % 2;
  const mean = 4.7 + g * 0.9;
  const half = 2.9 + g * 0.44 + breath * 0.3;
  const mouth = MOUTH[variant % LARVA_VARIANTS] + (breath ? 0.28 : -0.12);
  const gap = 0.95;
  const arc = 2 * Math.PI - 2 * gap;
  const LN = Math.hypot(0.5, 0.62, 0.6);
  /** Half thickness along the body (0 = head end, 1 = tail): thick in the middle, a narrower tail, a bulge per segment. */
  const thick = (s: number): number => half * (0.8 + 0.2 * Math.sin(Math.PI * Math.min(1, s * 1.25)) ** 0.8) + 0.3 * Math.abs(Math.sin(Math.PI * s * LARVA_SEGMENTS)) - 0.15;
  const ends = [mouth + gap, mouth - gap].map((a) => [Math.cos(a) * mean, Math.sin(a) * mean]);
  for (let iy = -S / 2; iy < S / 2; iy++) {
    for (let ix = -S / 2; ix < S / 2; ix++) {
      const dx = ix + 0.5;
      const dy = iy + 0.5;
      const r = Math.hypot(dx, dy);
      const th = Math.atan2(dy, dx);
      let a = th - mouth - gap;
      a -= Math.floor(a / (2 * Math.PI)) * 2 * Math.PI; // 0 .. 2 pi, 0 at the head end
      let s: number;
      let dist: number;
      let ux: number;
      let uy: number;
      if (a <= arc) {
        s = a / arc;
        dist = Math.abs(r - mean);
        const sign = r >= mean ? 1 : -1;
        ux = Math.cos(th) * sign;
        uy = Math.sin(th) * sign;
      } else {
        // the rounded ends
        const e = a - arc < (2 * Math.PI - arc) / 2 ? 1 : 0;
        s = e;
        dist = Math.hypot(dx - ends[e][0], dy - ends[e][1]);
        ux = dist > 0 ? (dx - ends[e][0]) / dist : 0;
        uy = dist > 0 ? (dy - ends[e][1]) / dist : 0;
      }
      const hw = thick(s);
      if (dist > hw) continue;
      const u = dist / hw;
      const nz = Math.sqrt(Math.max(0, 1 - u * u));
      const l = (ux * u * -0.5 + uy * u * -0.62 + nz * 0.6) / LN;
      const seg = s * LARVA_SEGMENTS;
      const crease = seg - Math.floor(seg) < 0.3 && s > 0.2;
      const edge = dist > hw - 1;
      let col: string;
      if (s < 0.1) {
        // the head capsule
        col = HEAD[l > 0.72 ? 2 : l > 0.3 ? 1 : 0];
      } else if (edge && l < 0.42) {
        col = l < 0.12 ? CREAM.edge : CREAM.under;
      } else {
        const k = l > 0.93 ? 4 : l > 0.7 ? 3 : l > 0.42 ? 2 : l > 0.2 ? 1 : 0;
        col = [CREAM.under, CREAM.seg, CREAM.body, CREAM.light, CREAM.sheen][crease ? Math.min(1, k) : k];
      }
      R.px(ix, iy, col);
    }
  }
  // the dark mouthparts at the tip of the head
  const ha = mouth + gap - 0.22;
  R.px(Math.cos(ha) * (mean - 0.6), Math.sin(ha) * (mean - 0.6), '#4a3524');
  R.px(Math.cos(ha) * (mean + 0.9), Math.sin(ha) * (mean + 0.9), '#6b4a26');
  return R;
}

/** Stable positions (layout units relative to the chamber centre) of the larvae: a staggered lattice, nearest to the middle first. */
export function larvaSlots(count: number): { dx: number; dy: number; variant: number }[] {
  const all: { dx: number; dy: number; variant: number; d: number }[] = [];
  const sx = 10.5;
  const sy = 8;
  for (let j = -1; j <= 0; j++) {
    for (let i = -4; i <= 4; i++) {
      const dx = i * sx + (Math.abs(j) % 2) * (sx / 2) + (hash2(i, j, 71) - 0.5) * 2.2;
      const dy = j * sy + (hash2(i, j, 72) - 0.5) * 1.2 + 1;
      const lenX = dx / 1.0;
      const lenY = dy / 0.62;
      all.push({ dx: Math.round(dx * F) / F, dy: Math.round(dy * F) / F, variant: Math.floor(hash2(i, j, 73) * LARVA_VARIANTS), d: Math.hypot(lenX, lenY) });
    }
  }
  all.sort((a, b) => a.d - b.d || a.dx - b.dx);
  return all.slice(0, Math.max(0, Math.min(count, all.length))).map(({ dx, dy, variant }) => ({ dx, dy, variant }));
}

/** The warm halo around the larva that hatches next (centre in scene px), stronger with the hatch progress `frac`. */
export function paintLarvaHalo(c: Ctx2D, x: number, y: number, frac: number): void {
  const rows: [number, number, number][] = [[18, 8, 0.045], [15, 11, 0.05], [11, 14, 0.055], [7, 16, 0.04]];
  for (const [hw, hh, a] of rows) {
    c.fillStyle = `rgba(255,214,130,${(a * (0.45 + frac)).toFixed(3)})`;
    c.fillRect(x - hw, y - hh, hw * 2, hh * 2);
  }
}

// ---- pantry crumbs -------------------------------------------------------------------------------------------------

/** What a crumb of the heap is a bit of (the food kinds of the surface). */
interface CrumbKind {
  runs: Runs;
  colors: readonly string[];
  w: number;
  h: number;
}

const kind = (rows: string[], light: string, base: string, dark: string, extra: string[] = []): CrumbKind => ({
  runs: compile(rows, 'Lbdxy'),
  colors: [light, base, dark, ...extra],
  w: rows[0].length,
  h: rows.length,
});

const CRUMB_KINDS: CrumbKind[] = [
  // pale crumbs of carrion and caterpillar meat (the most common)
  kind(['.LLbb.', 'LLbbbd', 'Lbbbbd', 'bbbbdd', '.bddd.'], '#fbf6e4', '#e9e1c6', '#b3a47c'),
  kind(['.Lbb.', 'LLbbd', 'Lbbbd', 'bbbdd', '.ddd.'], '#fbf6e4', '#e9e1c6', '#b3a47c'),
  kind(['.Lbbb.', 'Lbbbbd', 'bbbbdd', '.bddd.'], '#f6eed0', '#d8cba0', '#a08e62'),
  // a sugar crystal
  kind(['LLLb', 'LLbb', 'Lbbd', 'bbdd'], '#ffffff', '#f0ecdf', '#bdb8a8'),
  // a bit of berry
  kind(['.bbb.', 'bLbbd', 'bbbbd', 'bbbdd', '.ddd.'], '#e88a6a', '#c0583a', '#8a3526'),
  // beetle shell with a leg or two
  kind(['.bbbb.', 'bLLbbd', 'bbbbdd', 'x.dd.x'], '#9a6e44', '#6b4526', '#3f2715', ['#1a1410']),
  // a piece of mushroom: tan cap, pale stem
  kind(['.bbbb.', 'bLLbbd', '.dxyd.', '..xy..'], '#e3c58a', '#b98a52', '#86602f', ['#ece2c0', '#b9ad88']),
  // a scrap of leaf with its midrib
  kind(['.bbb..', 'bLLbb.', '.bxxbd', '..bdd.'], '#9cc063', '#6f9a45', '#476c2c', ['#b4d37c']),
  // a drop of honey
  kind(['.bb.', 'bLbb', 'bLbd', 'bbbd', '.dd.'], '#f8d778', '#e0a030', '#a56c1a'),
];
/** How often each kind turns up in the heap (indices into CRUMB_KINDS). */
const CRUMB_MIX = [0, 0, 1, 1, 2, 2, 2, 2, 3, 4, 4, 5, 5, 6, 7, 8];

export interface Crumb {
  /** column of the heap (0 = middle) and row above the floor. */
  col: number;
  row: number;
  /** jitter in scene px. */
  jx: number;
  jy: number;
  kind: CrumbKind;
}

export const MAX_CRUMBS = 80;
const HEAP_COLS = 9;
/** Size of a heap cell in layout units. */
const CELL_W = 2.7;
const CELL_H = 2.2;
/** Height of the heap (rows) over column c: a rounded mound. */
const HEAP_TOP = 8;
const heapRows = (c: number): number => Math.max(1, Math.round(HEAP_TOP * (1 - (c / (HEAP_COLS + 1)) ** 2)));

let heap: Crumb[] | null = null;

/**
 * The heap of food crumbs: crumb `i` is always the same crumb, and the heap fills from the floor and the middle outward
 * (low rows first), so more stock means a wider and taller mound. At most MAX_CRUMBS.
 */
export function pantryCrumbs(count: number): Crumb[] {
  if (!heap) {
    const cells: { c: number; r: number; key: number }[] = [];
    for (let c = -HEAP_COLS; c <= HEAP_COLS; c++) {
      for (let r = 0; r < heapRows(c); r++) cells.push({ c, r, key: r * 0.85 + Math.abs(c) * 0.5 + hash2(c, r, 6) * 1.9 });
    }
    cells.sort((p, q) => p.key - q.key || p.c - q.c);
    heap = cells.slice(0, MAX_CRUMBS).map(({ c, r }, i) => ({
      col: c,
      row: r,
      jx: Math.round((hash2(c, r, 7) - 0.5) * 2.4),
      jy: Math.round(hash2(c, r, 8) * 1.6),
      kind: CRUMB_KINDS[CRUMB_MIX[Math.floor(hash2(i, 91, 5) * CRUMB_MIX.length)]],
    }));
  }
  const n = Math.max(0, Math.min(MAX_CRUMBS, Math.floor(Number.isFinite(count) ? count : 0)));
  return heap.slice(0, n);
}

/** Paints the pantry's crumb heap inside chamber `ch` at its displayed radii (crumbs outside the walls are skipped). */
export function paintCrumbs(c: Ctx2D, ch: Blob, rx: number, ry: number, crumbs: readonly Crumb[]): void {
  const base = floorY(ch, ry) * F;
  const here = { cx: ch.cx, cy: ch.cy, rx, ry, lobes: ch.lobes };
  // from the top of the heap down, so every crumb lies on the ones below and behind it
  for (let row = HEAP_TOP; row >= 0; row--) {
    for (const k of crumbs) {
      if (k.row !== row) continue;
      const x = Math.round((ch.cx + k.col * CELL_W) * F) - (k.kind.w >> 1) + k.jx;
      const y = base - k.kind.h - Math.round(k.row * CELL_H * F) + k.jy;
      if (!insideChamber(here, x / F, y / F, -1.5) || !insideChamber(here, (x + k.kind.w) / F, y / F, -1.5)) continue;
      paintRuns(c, k.kind.runs, x, y, k.kind.colors);
    }
  }
}

const FLY = compile(
  [
    '......eeeeeee......',
    '....eewwwvwwwee....',
    '..eewwvvwwwvwwwe...',
    '.ewwwvwwwvvwwwwwe..',
    '..eewwwvvwwwweee...',
    'kg..eeeeeeeee..e.e.',
    'gkk.....k....eewve.',
    'kkk.k....k..ewwvwe.',
    '.k...k....k..eeee..',
  ],
  'wvekg',
);
const FLY_COLORS = ['rgba(205,218,214,.5)', 'rgba(238,244,242,.7)', 'rgba(150,170,168,.62)', '#1a1410', '#4a3d34'];

/** Fly remains next to the food (decoration only): a veined wing pair, a bit of the thorax and a few legs. */
export function paintFlyRemains(c: Ctx2D, ch: Blob, rx: number, ry: number): void {
  paintRuns(c, FLY, Math.round((ch.cx + rx * 0.05) * F) - 4, floorY(ch, ry) * F - 9, FLY_COLORS);
}

// ---- mushroom garden -----------------------------------------------------------------------------------------------------

/** Deterministic 0..1 noise for the mushroom placement. */
const gh = (a: number, b: number): number => {
  const f = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return f - Math.floor(f);
};

/**
 * A mushroom garden on the floor of a chamber (the left part, so the pantry's crumbs stay on the right): a lumpy dark bed of
 * leaf mould overgrown with pale mycelium, mushrooms with round tan or reddish caps on pale stems, a few buttons between
 * them, and spores drifting up (`time` in seconds). `seed` differs per garden.
 */
export function paintGarden(c: Ctx2D, ch: Blob, rx: number, ry: number, seed: number, time: number): void {
  const base = floorY(ch, ry) * F;
  const w = Math.max(16, Math.min(44, Math.round(rx * 1.1))) * F;
  const x0 = Math.round((ch.cx - rx * 0.55) * F);
  // the bed: leaf mould in lumps, lighter on top
  const top: number[] = [];
  for (let i = 0; i < w; i++) {
    const e = Math.min(i, w - 1 - i);
    top.push(Math.min(e + 1, 3 + Math.floor(gh(i >> 2, seed + 1) * 2.4)));
  }
  c.fillStyle = '#2b2218';
  c.fillRect(x0, base, w, 1);
  c.fillRect(x0 + 1, base + 1, w - 2, 1);
  for (let i = 0; i < w; i++) c.fillRect(x0 + i, base - top[i], 1, top[i]);
  c.fillStyle = '#3d3022';
  for (let i = 0; i < w; i++) if (gh(i, seed + 21) < 0.3) c.fillRect(x0 + i, base - 1 - Math.floor(gh(i, seed + 22) * (top[i] - 1)), 1, 1);
  c.fillStyle = '#4f3f2b';
  for (let i = 1; i < w - 1; i++) c.fillRect(x0 + i, base - top[i], 1, 1);
  // mycelium: pale tufts on the bed and threads creeping over it
  for (let i = 0; i < w; i += 7) {
    const tx = x0 + i + Math.floor(gh(i, seed) * 4);
    const ty = base - top[Math.min(w - 1, tx - x0)];
    c.fillStyle = 'rgba(232,226,206,.78)';
    c.fillRect(tx, ty, 3, 1);
    c.fillRect(tx + 1, ty - 1, 1, 1);
    c.fillStyle = 'rgba(232,226,206,.4)';
    c.fillRect(tx - 1, ty + 1, 2, 1);
    c.fillRect(tx + 3, ty + 1, 1, 1);
    c.fillRect(tx + 2, ty + 2, 1, 1);
  }
  c.fillStyle = '#5a7a3a'; // a little moss at the rim
  for (let i = 3; i < w; i += 11) c.fillRect(x0 + i + Math.floor(gh(i, seed + 2) * 3), base - top[Math.min(w - 1, i)], 2, 1);
  const n = Math.max(3, Math.floor(w / (5 * F)));
  for (let i = 0; i < n; i++) {
    const cap = 9 + Math.floor(gh(i, seed + 11) * 7); // cap width 9..15
    const mx = x0 + 3 + Math.floor(((i + gh(i, seed + 3) * 0.7) / n) * (w - 8 - cap)) + (cap >> 1);
    const sh = 7 + Math.floor(gh(i, seed + 7) * 9); // stem height 7..15
    const capH = Math.max(4, Math.round(cap * 0.45));
    const red = gh(i, seed + 13) < 0.35;
    const stemTop = base - 3 - sh;
    const capTop = stemTop - capH + 1;
    const half = (r: number): number => Math.max(1, Math.round((cap / 2) * Math.sqrt(1 - ((capH - 1 - r) / capH) ** 2)));
    // a faint glow around the cap so the garden stands out from the crumbs of the pantry
    c.fillStyle = 'rgba(150,230,170,.1)';
    c.fillRect(mx - (cap >> 1) - 3, capTop - 2, cap + 6, capH + 4);
    c.fillStyle = 'rgba(150,230,170,.12)';
    c.fillRect(mx - (cap >> 1) - 1, capTop - 3, cap + 2, capH + 5);
    // the stem: pale, shaded on the right, a ring under the cap
    const sw = cap > 11 ? 3 : 2;
    c.fillStyle = '#e6dcb8';
    c.fillRect(mx - (sw >> 1), stemTop + 1, sw, sh + 1);
    c.fillStyle = '#b9ad88';
    c.fillRect(mx - (sw >> 1) + sw - 1, stemTop + 2, 1, sh);
    c.fillRect(mx - (sw >> 1) - 1, stemTop + 3, sw + 2, 1);
    // the cap: a dome, lit from the upper left, dark gills under its edge
    const body = red ? '#c0583e' : '#d2ae6c';
    const lit = red ? '#e07f62' : '#ecd193';
    const dark = red ? '#8a3a28' : '#a07f45';
    for (let r = 0; r < capH; r++) {
      const hw = half(r);
      c.fillStyle = body;
      c.fillRect(mx - hw, capTop + r, hw * 2, 1);
      c.fillStyle = dark;
      c.fillRect(mx + hw - 1 - (r > 1 ? 1 : 0), capTop + r, 1 + (r > 1 ? 1 : 0), 1);
      if (r < capH - 1) {
        c.fillStyle = lit;
        c.fillRect(mx - hw + 1, capTop + r, Math.max(1, Math.round(hw * 0.7)), 1);
      }
    }
    const hw = half(capH - 1);
    c.fillStyle = red ? '#6e2c20' : '#7d6034';
    c.fillRect(mx - hw + 1, stemTop + 1, hw * 2 - 2, 1);
    c.fillStyle = '#fff6dc'; // pale specks on the cap
    c.fillRect(mx - Math.round(hw * 0.4), capTop + 1, 1, 1);
    c.fillRect(mx + Math.round(hw * 0.3), capTop + 2, 1, 1);
    if (cap > 11) c.fillRect(mx - Math.round(hw * 0.7), capTop + capH - 2, 1, 1);
    // a button mushroom beside it
    if (gh(i, seed + 17) < 0.6) {
      const bx = mx + (gh(i, seed + 19) < 0.5 ? -1 : 1) * ((cap >> 1) + 1);
      const by = base - top[clamp(bx - x0, 0, w - 1)];
      c.fillStyle = '#e6dcb8';
      c.fillRect(bx, by - 2, 1, 2);
      c.fillStyle = body;
      c.fillRect(bx - 1, by - 4, 3, 2);
      c.fillStyle = lit;
      c.fillRect(bx - 1, by - 4, 1, 1);
    }
  }
  // spores: a few faint greenish motes rising from the bed
  for (let i = 0; i < 5; i++) {
    const phase = (time * 0.35 + i * 0.21 + gh(i, seed)) % 1;
    c.fillStyle = `rgba(170,215,140,${(0.6 * (1 - phase * 0.7)).toFixed(2)})`;
    c.fillRect(x0 + 6 + Math.floor(gh(i, seed + 5) * (w - 12)) + Math.round(Math.sin(phase * 6 + i) * 3), base - 16 - Math.floor(phase * 24), 1, 1);
  }
}

// ---- eggs ------------------------------------------------------------------------------------------------------------

const EGG = compile(['.Lbb.', 'LLbbb', 'Lbbbb', 'bbbbd', 'bbbdd', '.ddd.'], 'Lbd');
const EGG_SIDE = compile(['.LLbb.', 'Lbbbbb', 'bbbbbd', 'bbbbdd', '.ddd..'], 'Lbd');
const EGG_COLORS = ['#fffaf0', '#efe6c9', '#b9a67c'];
/** Size of an upright egg in scene px. */
export const EGG_W = 5;
export const EGG_H = 6;

/** Fixed positions (scene px; the bottom row of slots sits on the floor) of the eggs of a pile, in the order they appear. */
const EGG_SLOTS: readonly (readonly [number, number])[] = [[0, 0], [5, 1], [11, 0], [2, -4], [8, -5], [14, -4]];
/** Width of a full pile in scene px. */
export const EGG_PILE_W = 19;

/**
 * A pile of `count` glossy eggs (0..6) with its left end at x, lying on the floor line `floor` (scene px); the first slots
 * are always the same ones, so a pile only ever loses its last egg.
 */
export function paintEggPile(c: Ctx2D, x: number, floor: number, count: number): void {
  const n = Math.max(0, Math.min(EGG_SLOTS.length, Math.floor(Number.isFinite(count) ? count : 0)));
  // the upper eggs first: the ones on the floor lie in front of them
  for (const upper of [true, false]) {
    for (let i = 0; i < n; i++) if (EGG_SLOTS[i][1] < -1 === upper) paintRuns(c, EGG, x + EGG_SLOTS[i][0], floor - EGG_H - 1 + EGG_SLOTS[i][1], EGG_COLORS);
  }
}

/** One egg centred at (x, y) scene px, lying on its side when `wide` (the egg a nurse holds in her jaws). */
export function paintEgg(c: Ctx2D, x: number, y: number, wide: boolean): void {
  if (wide) paintRuns(c, EGG_SIDE, x - 3, y - 2, EGG_COLORS);
  else paintRuns(c, EGG, x - 2, y - 3, EGG_COLORS);
}

// ---- vignette -------------------------------------------------------------------------------------------------------

/** RGBA pixels (w x h) of a faint dark vignette: a handful of alpha steps, dithered into each other (no banding, no grid). */
export function vignettePixels(w: number, h: number): Uint8ClampedArray {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const nx = (x + 0.5 - w / 2) / (w / 2);
      const ny = (y + 0.5 - h / 2) / (h / 2);
      const r = Math.hypot(nx * 0.95, ny);
      const t = Math.max(0, Math.min(1, (r - 0.55) / 0.75));
      const a = Math.floor(t * t * 7 + hash2(x, y, 5)) / 7;
      const i = (y * w + x) * 4;
      d[i] = 8;
      d[i + 1] = 5;
      d[i + 2] = 2;
      d[i + 3] = Math.round(Math.min(1, a) * 0.5 * 255);
    }
  }
  return d;
}
