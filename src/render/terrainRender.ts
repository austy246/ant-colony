import { MAX_MAP_STEP, NEST } from '../sim/constants';
import { createRng } from '../sim/rng';
import { terrainSize, type Feature, type Terrain } from '../sim/terrain';
import { FINE as F } from './fine';
import { hash2, parseColor, Raster, shade, vnoise } from './raster';
import { SHADOW, type Ctx2D } from './sprites';

/** Minimal canvas surface used by the renderer (HTMLCanvasElement, OffscreenCanvas-like, @napi-rs/canvas). */
export interface CanvasLike {
  width: number;
  height: number;
  getContext(id: '2d'): Ctx2D | null;
}

export type CanvasFactory = (w: number, h: number) => CanvasLike;

const defaultMake: CanvasFactory = (w, h) => {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
};

// Palette (see the design spec); every family has a few intermediate shades for the finer grid.
const SOIL = ['#352517', '#3a291a', '#3e2c1d', '#443120', '#4a3524', '#4f3a28', '#54402c', '#5a4530', '#5f4a33'];
const CLOD = ['#33241a', '#3a2a1b', '#42301f', '#4a3524', '#523c2a', '#5a4430', '#634b34', '#6b5238'];
const MOSS = { deep: '#2f4c1b', dark: '#3d6023', low: '#466d28', mid: '#4f7a2e', high: '#5b883c', light: '#68964a', tip: '#86b35f' };
const LEAVES = ['#7a4a22', '#9a6130', '#6a3d1c', '#a8703a'];
const GRASS = ['#4f7a2e', '#68964a', '#3d6023', '#5b883c', '#466d28'];
const STONE = ['#3a3c36', '#44463f', '#50524c', '#5d5f5b', '#6b6d68', '#797b76', '#868882', '#93958f'];
const BARK = { shade: '#2e1d10', under: '#3a2517', base: '#4c3320', mid: '#6b4a2c', lit: '#8a6339', fleck: '#7a5733', cut: '#b79a6a' };
const BARK_RAMP = [BARK.shade, BARK.under, '#432c1b', BARK.base, '#5b3e26', BARK.mid, BARK.fleck, BARK.lit];
const RIM = ['#44331f', '#4b3a28', '#55412d', '#5f4a33', '#6b5238', '#74593e', '#7d6244', '#8d7152'];
const PEBBLE = ['#3f372e', '#4a4036', '#574d41', '#645a4c', '#716657', '#7d7262', '#8a7e6c', '#968a76'];
const HOLE = ['#050302', '#090503', '#0e0805', '#140c07', '#1b110a', '#21160d', '#2a1c11'];

const SOIL_RGB = SOIL.map(parseColor);
const GRAIN_LIT = parseColor('#6b5238');
const GRAIN_SAND = parseColor('#7d6244');
const GRAIN_DARK = parseColor('#2a1c11');

/** Rectangle in fine px, end exclusive. */
interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * What one paint pass covers (fine px): the rectangle 0..W x 0..H minus the old rectangle 0..OW x 0..OH (empty for the
 * base pass). `n` scales the clod / pebble / crack counts (1 = the base map).
 */
interface PassArea {
  W: number;
  H: number;
  OW: number;
  OH: number;
  n: number;
}

/**
 * Raster that only accepts pixels inside one pass area (global fine px): a pass never paints into the ground of an
 * older pass (which is already on screen) nor beyond its own map size (that ground belongs to a later pass).
 */
class AreaRaster extends Raster {
  private aw = Infinity;
  private ah = Infinity;
  private ow = 0;
  private oh = 0;

  setArea(a: PassArea): void {
    this.aw = a.W;
    this.ah = a.H;
    this.ow = a.OW;
    this.oh = a.OH;
  }

  override px(x: number, y: number, col: string, alpha = 1): void {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    if (ix >= this.aw || iy >= this.ah || (ix < this.ow && iy < this.oh)) return;
    super.px(ix, iy, col, alpha);
  }
}

/**
 * Adds `weight` * vnoise(x, y, scale, seed) for every pixel of the box (x0, y0, w, h) to `acc` (row by row). The
 * lattice values are hashed once per lattice point instead of four times per pixel; the value of a pixel depends only
 * on its global coordinates, never on the box.
 */
function addNoise(acc: Float32Array, x0: number, y0: number, w: number, h: number, scale: number, seed: number, weight: number): void {
  const lx0 = Math.floor(x0 / scale);
  const ly0 = Math.floor(y0 / scale);
  const lw = Math.floor((x0 + w - 1) / scale) - lx0 + 2;
  const lh = Math.floor((y0 + h - 1) / scale) - ly0 + 2;
  const lat = new Float32Array(lw * lh);
  for (let j = 0; j < lh; j++) for (let i = 0; i < lw; i++) lat[j * lw + i] = hash2(lx0 + i, ly0 + j, seed);
  const xi = new Int32Array(w);
  const xt = new Float32Array(w);
  for (let i = 0; i < w; i++) {
    const fx = (x0 + i) / scale;
    const f = Math.floor(fx);
    const t = fx - f;
    xi[i] = f - lx0;
    xt[i] = t * t * (3 - 2 * t);
  }
  for (let j = 0; j < h; j++) {
    const fy = (y0 + j) / scale;
    const f = Math.floor(fy);
    let ty = fy - f;
    ty = ty * ty * (3 - 2 * ty);
    const row = (f - ly0) * lw;
    let o = j * w;
    for (let i = 0; i < w; i++, o++) {
      const k = row + xi[i];
      const a = lat[k];
      const b = lat[k + 1];
      const c = lat[k + lw];
      const d = lat[k + lw + 1];
      const tx = xt[i];
      acc[o] += weight * (a + (b - a) * tx + (c - a) * ty + (a - b - c + d) * tx * ty);
    }
  }
}

/**
 * Ground texture of the pass area (only the pixels inside `clip`), then clods, crumbs, pebbles and cracks scattered
 * over the pass area (pixels outside the raster are dropped). The texture is hashed by coordinates, so neighbouring
 * passes and neighbouring clip boxes join seamlessly; every scatter item makes all its rng draws before it is tested
 * against the clip, so the stream never depends on what is painted.
 */
function paintGround(R: Raster, r: () => number, seed: number, a: PassArea, clip: Box): void {
  const s0 = (seed * 5 + 9) | 0;
  const s1 = (seed * 7 + 1) | 0;
  const s2 = (seed * 13 + 2) | 0;
  const s3 = (seed * 29 + 3) | 0;
  const s5 = (seed * 37 + 5) | 0;
  const s6 = (seed * 41 + 6) | 0;
  const { W, H, OW, OH } = a;
  const d = R.data;
  // The pass area inside the clip is at most two rectangles: the part right of the old map and the part below it.
  const cx0 = Math.max(0, clip.x0, -R.ox);
  const cx1 = Math.min(W, clip.x1, R.w - R.ox);
  const cy0 = Math.max(0, clip.y0, -R.oy);
  const cy1 = Math.min(H, clip.y1, R.h - R.oy);
  const rects: Box[] = [
    { x0: Math.max(cx0, OW), y0: cy0, x1: cx1, y1: cy1 },
    { x0: cx0, y0: Math.max(cy0, OH), x1: Math.min(cx1, OW), y1: cy1 },
  ];
  for (const { x0: gx0, y0: gy0, x1: gx1, y1: gy1 } of rects) {
    const gw = gx1 - gx0;
    const gh = gy1 - gy0;
    if (gw <= 0 || gh <= 0) continue;
    // Large tonal patches down to fine grain (five octaves of value noise), dithered at the band borders.
    const acc = new Float32Array(gw * gh);
    addNoise(acc, gx0, gy0, gw, gh, 80 * F, s0, 0.13);
    addNoise(acc, gx0, gy0, gw, gh, 35 * F, s1, 0.31);
    addNoise(acc, gx0, gy0, gw, gh, 13 * F, s2, 0.26);
    addNoise(acc, gx0, gy0, gw, gh, 4.5 * F, s3, 0.19);
    addNoise(acc, gx0, gy0, gw, gh, 1.5 * F, s6, 0.11);
    // grain hash of the row above (shifted by one), so a grain's shadow pixel costs no second hash
    let above = new Float32Array(gw + 1);
    let cur = new Float32Array(gw + 1);
    for (let x = 0; x <= gw; x++) above[x] = hash2(gx0 + x - 1, gy0 - 1, s5);
    for (let y = gy0; y < gy1; y++) {
      let i = ((y + R.oy) * R.w + gx0 + R.ox) * 4;
      let o = (y - gy0) * gw;
      cur[0] = hash2(gx0 - 1, y, s5);
      for (let x = gx0; x < gx1; x++, i += 4, o++) {
        const h = hash2(x, y, s5);
        cur[x - gx0 + 1] = h;
        const dither = (h * 977) % 1; // a second, independent-looking value out of the same hash
        const v = 0.5 + (acc[o] - 0.5) * 1.12 + (dither - 0.5) * 0.09;
        let c = SOIL_RGB[v < 0.28 ? 0 : v < 0.32 ? 1 : v < 0.38 ? 2 : v < 0.42 ? 3 : v < 0.58 ? 4 : v < 0.62 ? 5 : v < 0.68 ? 6 : v < 0.72 ? 7 : 8];
        // Sand grains: a lit pixel with its shadow down-right, plus single dark pores.
        if (h < 0.03) c = h < 0.004 ? GRAIN_SAND : v < 0.5 ? SOIL_RGB[6] : GRAIN_LIT;
        else if (above[x - gx0] < 0.03) c = v > 0.55 ? SOIL_RGB[3] : SOIL_RGB[1];
        else if (h > 0.988) c = v > 0.55 ? SOIL_RGB[2] : GRAIN_DARK;
        d[i] = c[0];
        d[i + 1] = c[1];
        d[i + 2] = c[2];
        d[i + 3] = 255;
      }
      const sw = above;
      above = cur;
      cur = sw;
    }
  }
  // A uniform point of the pass area: the whole rectangle (base) or the right / bottom strip by area.
  const rightA = (W - OW) * H;
  const bottomA = OW * (H - OH);
  const point = (): [number, number] => {
    if (OW === 0 && OH === 0) {
      const x = r() * W;
      return [x, r() * H];
    }
    if (r() * (rightA + bottomA) < rightA) {
      const x = OW + r() * (W - OW);
      return [x, r() * H];
    }
    const x = r() * OW;
    return [x, OH + r() * (H - OH)];
  };
  const near = (x: number, y: number, m: number): boolean =>
    x + m >= clip.x0 && x - m < clip.x1 && y + m >= clip.y0 && y - m < clip.y1;
  const u = F / 4;
  // Hairline cracks / root scratches: a dark core with a pale lip on the side away from the light.
  const cracks = Math.round(110 * a.n);
  const path: number[] = [];
  for (let i = 0; i < cracks; i++) {
    let [x, y] = point();
    let ang = r() * 6.28;
    const len = (10 + r() * 18) * u;
    path.length = 0;
    for (let k = 0; k < len; k++) {
      path.push(x, y);
      ang += (r() - 0.5) * 0.5;
      x += Math.cos(ang);
      y += Math.sin(ang) * 0.6;
    }
    if (!near(path[0], path[1], 34 * u)) continue;
    for (let k = 0; k < path.length; k += 2) R.px(path[k] + 1, path[k + 1] + 1, '#6b5238', 0.3);
    for (let k = 0; k < path.length; k += 2) R.px(path[k], path[k + 1], '#20150c', k < 4 || k > path.length - 6 ? 0.4 : 0.72);
  }
  // Crumbs: one or two lit pixels with a shadow pixel under them.
  const crumbs = Math.round(2600 * a.n);
  for (let i = 0; i < crumbs; i++) {
    const [cx, cy] = point();
    const t = r();
    if (!near(cx, cy, 3)) continue;
    R.px(cx, cy, t < 0.45 ? '#6b5238' : t < 0.8 ? '#5f4a33' : '#7d6244');
    if (t > 0.35) R.px(cx + 1, cy, t > 0.7 ? '#5a4430' : '#54402c');
    R.px(cx + 1, cy + 1, '#1c120a', 0.5);
    R.px(cx, cy + 1, '#1c120a', 0.3);
  }
  // Litter: short dry stalks and bits of bark, each with a hairline shadow.
  const litter = Math.round(420 * a.n);
  for (let i = 0; i < litter; i++) {
    const [cx, cy] = point();
    const ang = r() * Math.PI;
    const len = (2 + r() * r() * 7) * u;
    const t = r();
    if (!near(cx, cy, 12 * u)) continue;
    const ex = cx + Math.cos(ang) * len;
    const ey = cy + Math.sin(ang) * len * 0.7;
    R.line(cx + 1, cy + 1, ex + 1, ey + 1, '#1c120a', 1, 0.4);
    R.line(cx, cy, ex, ey, t < 0.4 ? '#6b4a2c' : t < 0.7 ? '#7a5733' : t < 0.88 ? '#8a6339' : '#3a2517', 1, 0.9);
  }
  // Clods: small shaded lumps of earth, lit on top, dark underneath.
  const clods = Math.round(1300 * a.n);
  for (let i = 0; i < clods; i++) {
    const [cx, cy] = point();
    const big = r();
    const rx = (1.8 + big * big * 5.4) * u;
    const ry = rx * (0.55 + r() * 0.3);
    const bias = (r() - 0.5) * 0.18;
    if (!near(cx, cy, 14 * u)) continue;
    R.ell(cx + 1.5 * u, cy + 2.2 * u, rx + 0.6, ry + 0.3, '#1c120a', 0.3);
    R.dome(cx, cy, rx, ry, CLOD, { jitter: 0.22, seed: i, bias: bias - 0.1, contrast: 1.15 });
    R.eachInEllipse(cx, cy, rx, ry, (ix, iy, nx, ny) => {
      const e = nx * 0.55 + ny * 0.83;
      if (e > 0.66) R.px(ix, iy, '#22160d', 0.5);
      else if (e < -0.8 && hash2(ix, iy, i) < 0.6) R.px(ix, iy, '#74593e', 0.5);
    });
  }
  // Pebbles with a lit corner and a contact shadow; then tiny ones.
  const pebbles = Math.round(240 * a.n);
  for (let i = 0; i < pebbles; i++) {
    const [cx, cy] = point();
    const rx = (2.4 + r() * 1.8) * u;
    const ry = (1.8 + r() * 1.2) * u;
    if (!near(cx, cy, 10 * u)) continue;
    R.ell(cx + 1.6 * u, cy + 2 * u, rx + 0.4, ry, '#1a1008', 0.5);
    R.dome(cx, cy, rx, ry, PEBBLE, { jitter: 0.14, seed: i + 9, contrast: 1.25, bias: -0.04 });
    R.px(cx - rx * 0.42, cy - ry * 0.48, '#b3a892', 0.8);
  }
  const grit = Math.round(420 * a.n);
  for (let i = 0; i < grit; i++) {
    const [cx, cy] = point();
    const rr = (1 + r() * 0.9) * u;
    if (!near(cx, cy, 6 * u)) continue;
    R.ell(cx + 1, cy + 1, rr, rr * 0.8, '#1a1008', 0.45);
    R.dome(cx, cy, rr, rr * 0.8, PEBBLE, { seed: i + 77, bias: 0.02 });
  }
}

/** Half extents (fine px) of a moss cushion. */
const MOSS_RX = 15 * F;
const MOSS_RY = 7.5 * F;

function paintMoss(R: Raster, cx: number, cy: number, k: number): void {
  const RX = MOSS_RX;
  const RY = MOSS_RY;
  const P = 0.06; // share of pixels that carry the lit tip of a stalk
  const bx = Math.floor(cx - RX * 1.6);
  const by = Math.floor(cy - RY * 1.6);
  const bw = Math.ceil(cx + RX * 1.6) - bx + 1;
  const bh = Math.ceil(cy + RY * 1.6) - by + 1;
  const wobF = new Float32Array(bw * bh);
  addNoise(wobF, bx, by, bw, bh, 5 * F, k, 0.6);
  addNoise(wobF, bx, by, bw, bh, 2 * F, k + 7, 0.3);
  addNoise(wobF, bx, by, bw, bh, 0.8 * F, k + 9, 0.12);
  const toneF = new Float32Array(bw * bh);
  addNoise(toneF, bx, by, bw, bh, 3 * F, k + 3, 1);
  // Cushions: one little dome of moss per cell of a jittered grid (the nearest centre owns the pixel).
  const G = 1.5 * F;
  const gx0 = Math.floor(bx / G) - 1;
  const gy0 = Math.floor(by / G) - 1;
  const gw = Math.floor((bx + bw) / G) - gx0 + 2;
  const gh = Math.floor((by + bh) / G) - gy0 + 2;
  const px = new Float32Array(gw * gh);
  const py = new Float32Array(gw * gh);
  const pt = new Float32Array(gw * gh);
  for (let j = 0; j < gh; j++) {
    for (let i = 0; i < gw; i++) {
      px[j * gw + i] = (gx0 + i + 0.15 + hash2(gx0 + i, gy0 + j, k + 20) * 0.7) * G;
      py[j * gw + i] = (gy0 + j + 0.15 + hash2(gx0 + i, gy0 + j, k + 21) * 0.7) * G;
      pt[j * gw + i] = hash2(gx0 + i, gy0 + j, k + 22);
    }
  }
  for (let iy = by; iy < by + bh; iy++) {
    for (let ix = bx; ix < bx + bw; ix++) {
      const o = (iy - by) * bw + ix - bx;
      const dx = (ix + 0.5 - cx) / RX;
      const dy = (iy + 0.5 - cy) / RY;
      const q = Math.hypot(dx, dy) + wobF[o] - 0.51;
      if (q > 1.22) continue;
      // nearest cushion
      const ci = Math.floor((ix + 0.5) / G) - gx0;
      const cj = Math.floor((iy + 0.5) / G) - gy0;
      let best = 1e9;
      let bi = 0;
      for (let j = cj - 1; j <= cj + 1; j++) {
        for (let i = ci - 1; i <= ci + 1; i++) {
          const g = j * gw + i;
          const ex = ix + 0.5 - px[g];
          const ey = (iy + 0.5 - py[g]) * 1.25;
          const dd = ex * ex + ey * ey;
          if (dd < best) {
            best = dd;
            bi = g;
          }
        }
      }
      const tone = pt[bi];
      // towards the rim whole cushions are missing, so the patch ends in clumps, not in a straight edge
      const alive = q < 0.72 || tone > (q - 0.72) * 2.6;
      if (q > 1.0 || !alive) {
        if (q > 0.8 && hash2(ix, iy, k + 5) < (0.34 * (1.22 - q)) / 0.42 + 0.05) R.px(ix, iy, '#2a2412', 0.5); // damp dark soil halo
        continue;
      }
      const cush = Math.max(0, 1 - Math.sqrt(best) / (G * 0.8)); // 1 on top of the cushion, 0 in the crevice
      const lit = ((ix + 0.5 - px[bi]) * -0.5 + (iy + 0.5 - py[bi]) * -0.62) / (G * 0.8);
      const t = 0.2 + cush * 0.36 + lit * 0.2 + (tone - 0.5) * 0.2 + (toneF[o] - 0.5) * 0.3 + hash2(ix, iy, k + 4) * 0.16 - dx * 0.08 - dy * 0.14;
      let col = t < 0.3 ? MOSS.deep : t < 0.4 ? MOSS.dark : t < 0.5 ? MOSS.low : t < 0.6 ? MOSS.mid : t < 0.7 ? MOSS.high : MOSS.light;
      // Tiny stalks: a bright tip, the stalk under it, a shadow pixel beside it.
      if (cush > 0.25) {
        if (hash2(ix, iy, k + 8) < P) col = t > 0.5 ? MOSS.tip : MOSS.light;
        else if (hash2(ix, iy - 1, k + 8) < P) col = t > 0.5 ? MOSS.high : MOSS.mid;
        else if (hash2(ix - 1, iy - 1, k + 8) < P) col = MOSS.deep;
      }
      if (q > 0.93 && dy > 0) col = MOSS.deep; // the lower edge is in its own shade
      R.px(ix, iy, col);
    }
  }
  // Sprouts (1 px wide stalks with a bright tip and a shadow).
  for (let i = 0; i < 38; i++) {
    const a = hash2(i, 3, k) * 6.28;
    const dd = Math.sqrt(hash2(i, 4, k)) * 0.75;
    const sx = Math.floor(cx + Math.cos(a) * dd * RX);
    const sy = Math.floor(cy + Math.sin(a) * dd * RY);
    const h = 3 + ((hash2(i, 5, k) * 4) | 0);
    const lean = hash2(i, 6, k) < 0.5 ? -1 : 1;
    R.px(sx + 1, sy, SHADOW, 0.7);
    R.px(sx + 2, sy + 1, SHADOW, 0.5);
    for (let j = 0; j < h; j++) {
      const x = sx + (j >= h - 2 && h > 4 ? lean : 0);
      R.px(x, sy - j, j === h - 1 ? MOSS.tip : j === 0 ? MOSS.dark : j === h - 2 ? MOSS.light : MOSS.mid);
    }
  }
}

function paintLeaf(R: Raster, cx: number, cy: number, base: string, ang: number, k: number): void {
  const u = F / 2;
  const L = (9 + hash2(k, 1, 7) * 2.5) * u;
  const Wd = (4.6 + hash2(k, 2, 7) * 0.8) * u;
  const ca = Math.cos(ang);
  const sa = Math.sin(ang);
  const curve = (hash2(k, 3, 7) - 0.5) * 0.45;
  // Leaf frame: u along the midrib (stalk at -L, tip at +L), v across; the blade is widest behind the middle.
  // frame(ix, iy, ox, oy) fills fu, fv and returns the blade's half width there (-1 beyond the ends).
  let fu = 0;
  let fv = 0;
  const frame = (ix: number, iy: number, ox: number, oy: number): number => {
    const dx = ix + 0.5 - cx - ox;
    const dy = iy + 0.5 - cy - oy;
    fu = dx * ca + dy * sa;
    if (Math.abs(fu) > L) return -1;
    fv = -dx * sa + dy * ca - (curve * fu * fu) / L;
    const m = (fu + L * 0.18) / (fu > -L * 0.18 ? L * 1.18 : L * 0.82);
    const tooth = 1 - 0.07 * ((Math.abs(fu) / (1.75 * u)) % 1);
    return Wd * (1 - Math.pow(Math.min(1, Math.abs(m)), fu > 0 ? 1.5 : 2.1)) * tooth;
  };
  const at = (uu: number): [number, number] => {
    const v = (curve * uu * uu) / L;
    return [cx + ca * uu - sa * v, cy + sa * uu + ca * v];
  };
  // A small hole eaten into the blade of some leaves.
  const holes: number[] = [];
  const nh = hash2(k, 4, 7) < 0.4 ? 1 : 0;
  for (let i = 0; i < nh; i++) holes.push((hash2(k, 6 + i, 7) - 0.4) * L, (hash2(k, 8 + i, 7) - 0.5) * Wd * 0.9, 1.2 + hash2(k, 10 + i, 7) * 0.9);
  const ext = Math.ceil(L + 4 * u);
  const tones = [0.8, 0.9, 1, 1.08, 1.17].map((f) => shade(base, f));
  const rib = shade(base, 0.58);
  const ribLit = shade(base, 1.22);
  const vein = shade(base, 0.76);
  const curl = shade(base, 1.32);
  const under = shade(base, 0.52);
  const spot = shade(base, 0.66);
  for (let iy = Math.floor(cy) - ext; iy <= Math.ceil(cy) + ext; iy++) {
    for (let ix = Math.floor(cx) - ext; ix <= Math.ceil(cx) + ext; ix++) {
      const hw = frame(ix, iy, 1.5 * u, 2 * u);
      if (hw >= 0 && Math.abs(fv) <= hw + 0.4) R.px(ix, iy, SHADOW);
    }
  }
  // Stalk.
  const [p0x, p0y] = at(-L + 1);
  const [p1x, p1y] = at(-L - 3.5 * u);
  R.line(p0x + 1, p0y + 2, p1x + 1, p1y + 2, SHADOW);
  R.line(p0x, p0y, p1x, p1y, rib);
  for (let iy = Math.floor(cy) - ext; iy <= Math.ceil(cy) + ext; iy++) {
    for (let ix = Math.floor(cx) - ext; ix <= Math.ceil(cx) + ext; ix++) {
      const hw = frame(ix, iy, 0, 0);
      if (hw < 0 || Math.abs(fv) > hw) continue;
      const uu = fu;
      const v = fv;
      let holed = false;
      for (let i = 0; i < holes.length; i += 3) if (Math.hypot(uu - holes[i], v - holes[i + 1]) < holes[i + 2]) holed = true;
      if (holed) {
        R.px(ix, iy, hash2(ix, iy, k + 5) < 0.5 ? SOIL[2] : SOIL[4]); // the ground shows through
        continue;
      }
      const e = hw - Math.abs(v);
      const av = Math.abs(v);
      // The blade is folded along the midrib: the half towards the light is brighter; blotchy with age.
      const tone = 2 + (v < 0 ? 0.5 : -0.6) + (vnoise(ix, iy, 2.5 * u, k) - 0.5) * 2.4 + (hash2(ix, iy, k) - 0.5) * 0.9;
      let col = tones[Math.max(0, Math.min(4, Math.round(tone)))];
      if (av < 0.6 && uu < L - 1.5) col = rib;
      else if (v < 0 && av < 1.6 && uu < L - 3) col = ribLit;
      else {
        const ph = (uu - av * 0.9) / (2.3 * u);
        if (e > 1.2 && ph - Math.floor(ph) < 0.2 && uu < L - 3) col = vein;
        else if (hash2(ix >> 1, iy >> 1, k + 3) > 0.965) col = spot;
      }
      if (e < 1.25) col = v < 0 ? curl : under; // curled upper edge catches light, lower edge is in shade
      R.px(ix, iy, col);
    }
  }
}

function paintNeedle(R: Raster, x: number, y: number, a: number, len: number, main: string, tip: string, base: string): void {
  const ca = Math.cos(a);
  const sa = Math.sin(a);
  const x1 = x + ca * len;
  const y1 = y + sa * len;
  R.line(x + 1, y + 2, x1 + 1, y1 + 2, SHADOW, 1, 0.8);
  // a darker underside one pixel below / right of the lit line gives the needle a round section
  const ox = Math.abs(ca) > Math.abs(sa) ? 0 : 1;
  R.line(x + ox, y + 1 - ox, x1 + ox, y1 + 1 - ox, shade(main, 0.7));
  R.line(x, y, x1, y1, main);
  const tl = Math.min(len * 0.3, 1.2 * F);
  R.line(x1 - ca * tl, y1 - sa * tl, x1, y1, tip);
  R.px(x1, y1, shade(tip, 1.25));
  R.line(x, y, x + ca * 0.5 * F, y + sa * 0.5 * F, base);
}

/** Like Raster.line, but every pixel is painted once: a translucent thick line does not darken where the brush overlaps itself. */
function strokeOnce(R: Raster, x0: number, y0: number, x1: number, y1: number, col: string, t: number): void {
  const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
  const half = Math.floor((t - 1) / 2);
  const seen = new Set<number>();
  for (let i = 0; i <= n; i++) {
    const x = Math.floor(x0 + ((x1 - x0) * i) / n);
    const y = Math.floor(y0 + ((y1 - y0) * i) / n);
    for (let j = 0; j < t; j++) {
      for (let k = 0; k < t; k++) {
        const px = x - half + k;
        const py = y - half + j;
        const key = py * 65536 + px;
        if (seen.has(key)) continue;
        seen.add(key);
        R.px(px, py, col);
      }
    }
  }
}

type Twig = Extract<Feature, { kind: 'twig' }>;

function paintTwig(R: Raster, w: Twig, k: number): void {
  const u = F / 2;
  const x0 = w.x0 * F;
  const y0 = w.y0 * F;
  const x1 = w.x1 * F;
  const y1 = w.y1 * F;
  const hw0 = (w.t * F) / 2; // half thickness in fine px (same footprint as the sim's twig of thickness t)
  const dx = x1 - x0;
  const dy = y1 - y0;
  const L = Math.hypot(dx, dy) || 1;
  const ux = dx / L;
  const uy = dy / L;
  let nx = -uy;
  let ny = ux;
  if (nx * -0.6 + ny * -0.8 < 0) {
    nx = -nx;
    ny = -ny;
  } // normal pointing towards the light (up-left)
  const pad = Math.ceil(hw0) + 4 * u;
  const bx0 = Math.floor(Math.min(x0, x1)) - pad;
  const bx1 = Math.ceil(Math.max(x0, x1)) + pad;
  const by0 = Math.floor(Math.min(y0, y1)) - pad;
  const by1 = Math.ceil(Math.max(y0, y1)) + pad;
  const hwAt = (s: number): number => hw0 * (0.9 + 0.1 * Math.sin((s * 0.11) / u + k));
  // probe(px, py) fills ps (position along the twig), pv (signed offset towards the light), ph (half width there)
  // and returns the distance to the centre line.
  let ps = 0;
  let pv = 0;
  let ph = 0;
  const probe = (px: number, py: number): number => {
    const rx = px - x0;
    const ry = py - y0;
    ps = Math.max(0, Math.min(L, rx * ux + ry * uy));
    pv = rx * nx + ry * ny;
    ph = hwAt(ps);
    return Math.hypot(rx - ux * ps, ry - uy * ps);
  };
  // Contact shadow (down-right), with a soft outer step for the thick ones.
  const big = hw0 >= 3 * u;
  const reach = hw0 * 1.05 + 0.6 + u;
  // columns of row iy that can lie within `rr` of the twig's line (the whole box for a level twig)
  let c0 = 0;
  let c1 = 0;
  const span = (iy: number, rr: number): void => {
    c0 = bx0;
    c1 = bx1;
    if (Math.abs(uy) < 0.02) return;
    const xc = x0 + ((iy + 0.5 - y0) * ux) / uy;
    const half = rr / Math.abs(uy) + 1;
    c0 = Math.max(bx0, Math.floor(xc - half));
    c1 = Math.min(bx1, Math.ceil(xc + half));
  };
  for (let iy = by0; iy <= by1; iy++) {
    span(iy - 2 * u, reach);
    c0 += u - 1;
    c1 += u + 1;
    for (let ix = c0; ix <= c1; ix++) {
      const d = probe(ix + 0.5 - u, iy + 0.5 - 2 * u);
      if (d > reach) continue;
      if (d <= ph + 0.6) R.px(ix, iy, SHADOW);
      else if (big && d <= ph + 0.6 + u) R.px(ix, iy, SHADOW, 0.45);
    }
  }
  const thin = hw0 <= 1.1 * u;
  const n = BARK_RAMP.length;
  for (let iy = by0; iy <= by1; iy++) {
    span(iy, hw0 * 1.05);
    for (let ix = c0; ix <= c1; ix++) {
      const pd = probe(ix + 0.5, iy + 0.5);
      if (pd > ph) continue;
      const rel = pd === 0 ? 0 : Math.max(-1, Math.min(1, pv / ph)); // +1 = lit edge, -1 = shaded edge
      let col: string;
      if (thin) col = rel > 0.1 ? BARK.mid : BARK.base;
      else {
        // Round section: brightest a little inside the lit edge, darkest at the far edge; streaky along the grain.
        const tone = 0.47 + rel * 0.4 - Math.max(0, rel - 0.82) * 1.1 + (vnoise(ps, pv * 4, 5 * u, k) - 0.5) * 0.2 + (hash2(ix, iy, k + 10) - 0.5) * 0.08;
        col = BARK_RAMP[Math.max(0, Math.min(n - 1, Math.floor(tone * n)))];
      }
      if (hw0 > 1.6 * u) {
        // Bark grooves: wavy dark lines along the length, broken into dashes, each with a paler ridge beside it.
        const lv = (pv + hw0 + Math.sin(ps / (9 * u) + k) * 0.9 * u) / (1.6 * u);
        const lane = Math.floor(lv);
        const fr = (lv - lane) * 1.6 * u;
        const dash = hash2(Math.floor(ps / (5 * u) + lane * 0.37), lane, k) < 0.62;
        if (dash && rel > -0.85 && rel < 0.8 && fr < 1) col = BARK.shade;
        else if (dash && rel > -0.6 && rel < 0.7 && fr >= 1 && fr < 2) col = rel > 0.2 ? BARK.lit : BARK.mid;
        else if (hash2(ix, iy, k + 11) > 0.975) col = BARK.fleck;
        else if (rel > 0.45 && vnoise(ix, iy, 3.5 * u, k + 12) > 0.7) col = hash2(ix, iy, k + 13) < 0.4 ? MOSS.mid : hash2(ix, iy, k + 13) < 0.75 ? MOSS.dark : MOSS.light; // moss on the lit side
      }
      R.px(ix, iy, col);
    }
  }
  // Knots: a dark ring around a paler core.
  if (big) {
    const nk = 1 + (hash2(k, 21, 3) < 0.5 ? 1 : 0);
    for (let i = 0; i < nk; i++) {
      const s = L * (0.2 + hash2(k, 22 + i, 3) * 0.6);
      const v = (hash2(k, 24 + i, 3) - 0.5) * hw0 * 0.9;
      const kx = x0 + ux * s + nx * v;
      const ky = y0 + uy * s + ny * v;
      const kr = Math.max(1.3 * u, hw0 * 0.34);
      R.ell(kx, ky, kr + 0.8 * u, kr * 0.8 + 0.6 * u, BARK.under);
      R.ell(kx, ky, kr, kr * 0.75, BARK.shade);
      R.ell(kx, ky, kr * 0.5, kr * 0.4, BARK.base);
      R.px(kx, ky, BARK.shade);
      R.eachInEllipse(kx, ky, kr + 0.8 * u, kr * 0.8 + 0.6 * u, (ix, iy, ex, ey) => {
        if (ex * ex + ey * ey > 0.7 && ex + ey < -0.9) R.px(ix, iy, BARK.lit);
      });
    }
  }
  // Side shoots with pale cut ends.
  if (big) {
    const ns = 1 + (hash2(k, 31, 3) < 0.55 ? 1 : 0);
    for (let i = 0; i < ns; i++) {
      const s = L * (0.25 + hash2(k, 32 + i, 3) * 0.5);
      const side = hash2(k, 34 + i, 3) < 0.5 ? 1 : -1;
      const ang = Math.atan2(uy, ux) + side * (0.55 + hash2(k, 36 + i, 3) * 0.45);
      const len = (9 + hash2(k, 38 + i, 3) * 9) * u;
      const sx = x0 + ux * s;
      const sy = y0 + uy * s;
      const ex = sx + Math.cos(ang) * len;
      const ey = sy + Math.sin(ang) * len;
      const th = (hw0 >= 5 * u ? 3 : 2) * u;
      strokeOnce(R, sx + u, sy + 2 * u, ex + u, ey + 2 * u, SHADOW, th);
      R.line(sx, sy, ex, ey, BARK.under, th);
      R.line(sx - 1, sy - 1, ex - 1, ey - 1, BARK.base, th - 1);
      R.line(sx - u, sy - u, ex - u, ey - u, BARK.mid, Math.max(1, th - 3));
      R.line(sx - u, sy - u - 1, ex - u, ey - u - 1, BARK.lit, 1);
      const cr = th / 2 + 0.5;
      R.ell(ex, ey, cr + 0.6, cr + 0.6, BARK.under);
      R.ell(ex, ey, cr, cr, BARK.cut);
      R.px(ex, ey, '#8f7650');
    }
  }
  // Pale cut end with growth rings, a pith and a drying crack at (x1, y1).
  const cr = Math.max(hw0 * 0.85, 1.2 * u);
  R.ell(x1, y1, cr + 0.6 * u, cr + 0.6 * u, BARK.under);
  R.ell(x1, y1, cr, cr, BARK.cut);
  if (cr >= 2.4 * u) {
    const rings = Math.max(2, Math.round(cr / (1.4 * u)));
    R.eachInEllipse(x1, y1, cr, cr, (ix, iy, ex, ey) => {
      const q = Math.hypot(ex, ey) + (vnoise(ix, iy, 2 * u, k + 40) - 0.5) * 0.08;
      const ph = q * rings;
      if (q > 0.9) R.px(ix, iy, '#9c8257');
      else if (ph - Math.floor(ph) < 0.34 && q > 0.16) R.px(ix, iy, '#8f7650');
      else if (ex + ey < -0.5 && q > 0.5) R.px(ix, iy, '#c9b07e');
    });
    const ca = hash2(k, 41, 3) * 6.28;
    R.line(x1, y1, x1 + Math.cos(ca) * cr * 0.8, y1 + Math.sin(ca) * cr * 0.8, '#6b5238');
    R.px(x1, y1, '#5f4a33');
    R.px(x1 - 1, y1 - 1, '#d6c394');
  } else {
    R.px(x1, y1, '#8f7650');
    R.px(x1 - 0.5 * u, y1 - 0.5 * u, '#d6c394');
  }
}

type Stone = Extract<Feature, { kind: 'stone' }>;

/** `body` false skips the (costly) shaded body when it lies outside the raster; the rng draws stay the same. */
function paintStone(R: Raster, s: Stone, k: number, r: () => number, body = true): void {
  const u = F / 2;
  const cx = s.x * F;
  const cy = s.y * F;
  const rx = s.rx * F;
  const ry = s.ry * F;
  if (body) {
    // Ground darkening that fades out, then the contact shadow.
    R.ell(cx + u, cy + 2 * u, rx + 4.5 * u, ry + 3.6 * u, SHADOW, 0.22);
    R.ell(cx + u, cy + 2 * u, rx + 3 * u, ry + 2.5 * u, SHADOW, 0.3);
    R.ell(cx + 1.5 * u, cy + 2.5 * u, rx + 1.8 * u, ry + 1.4 * u, SHADOW, 0.5);
    R.ell(cx + 2 * u, cy + 3 * u, rx + 1.2 * u, ry + 0.8 * u, SHADOW);
    // Facets: a handful of flat faces, each with its own tone, with a dark crease where two meet.
    const nf = 5 + ((hash2(k, 51, 9) * 4) | 0);
    const fx: number[] = [];
    const fy: number[] = [];
    const ft: number[] = [];
    for (let i = 0; i < nf; i++) {
      const a = hash2(k, 52 + i, 9) * 6.28;
      const dd = Math.sqrt(hash2(k, 62 + i, 9)) * 0.85;
      fx.push(Math.cos(a) * dd);
      fy.push(Math.sin(a) * dd);
      ft.push((hash2(k, 72 + i, 9) - 0.5) * 0.2 - (Math.cos(a) * 0.5 + Math.sin(a) * 0.62) * dd * 0.12);
    }
    const bx = Math.floor(cx - rx) - 1;
    const by = Math.floor(cy - ry) - 1;
    const bw = Math.ceil(cx + rx) - bx + 2;
    const bh = Math.ceil(cy + ry) - by + 2;
    const field = (scale: number, seed: number, w2 = 0, scale2 = 1, seed2 = 0): Float32Array => {
      const f = new Float32Array(bw * bh);
      addNoise(f, bx, by, bw, bh, scale, seed, 1);
      if (w2) addNoise(f, bx, by, bw, bh, scale2, seed2, w2);
      return f;
    };
    const warpX = field(3 * u, k + 2);
    const warpY = field(3 * u, k + 3);
    const toneF = field(6 * u, k, 0.5, 1.7 * u, k + 1);
    const lichenF = field(2.6 * u, k + 41);
    const creaseW = 1.6 / Math.min(rx, ry);
    R.dome(cx, cy, rx, ry, STONE, {
      jitter: 0.1,
      seed: k,
      bias: -0.28,
      contrast: 1.45,
      noise: (x, y) => {
        const o = (y - by) * bw + x - bx;
        const px = (x + 0.5 - cx) / rx + (warpX[o] - 0.5) * 0.12;
        const py = (y + 0.5 - cy) / ry + (warpY[o] - 0.5) * 0.12;
        let d1 = 9;
        let d2 = 9;
        let i1 = 0;
        for (let i = 0; i < nf; i++) {
          const dd = Math.hypot(px - fx[i], py - fy[i]);
          if (dd < d1) {
            d2 = d1;
            d1 = dd;
            i1 = i;
          } else if (dd < d2) d2 = dd;
        }
        return ft[i1] + (d2 - d1 < creaseW ? -0.13 : 0) + (toneF[o] - 0.75) * 0.2;
      },
    });
    // Dark lower rim (touching the ground), a thin lit upper-left rim, mineral speckle and pale lichen crusts.
    const rm = Math.min(rx, ry);
    R.eachInEllipse(cx, cy, rx, ry, (ix, iy, nx, ny) => {
      const q = Math.hypot(nx, ny);
      const e = (1 - q) * rm; // fine px from the edge
      if (e < 3.2 * u && ny > 0.15 && nx > -0.7) R.px(ix, iy, '#34362f', e < 1.4 * u ? 0.95 : 0.55);
      else if (e < 1.5 && nx + ny < -0.85) R.px(ix, iy, '#a9aba5', 0.85);
      else if (e < 3 && nx + ny < -1.05) R.px(ix, iy, '#a9aba5', 0.4);
      else {
        const h = hash2(ix, iy, k + 31);
        if (h < 0.03) R.px(ix, iy, '#2f312c', 0.35);
        else if (h > 0.975) R.px(ix, iy, '#b9bbb5', 0.4);
        if (q > 0.45 && q < 0.93 && ny < 0.25 && lichenF[(iy - by) * bw + ix - bx] > 0.72 && hash2(ix, iy, k + 42) < 0.7) {
          R.px(ix, iy, hash2(ix, iy, k + 43) < 0.5 ? '#a3a77c' : '#8f9a6a', 0.6);
        }
      }
    });
  }
  // Cracks walking inwards from the rim, never reaching the centre.
  const cracks = 1 + ((r() * 2) | 0);
  for (let c = 0; c < cracks; c++) {
    const a = r() * 6.28;
    let x = cx + Math.cos(a) * rx * 0.92;
    let y = cy + Math.sin(a) * ry * 0.92;
    for (let step = 0; step < 14 * u; step++) {
      const nxn = (x - cx) / rx;
      const nyn = (y - cy) / ry;
      if (Math.hypot(nxn, nyn) < 0.5) break;
      R.px(x + 1, y + 1, '#8d8f89', 0.45);
      R.px(x, y, '#2f312c');
      const ta = Math.atan2(cy - y, cx - x) + (r() - 0.5) * 1.6;
      x += Math.cos(ta);
      y += Math.sin(ta) * 0.9;
    }
  }
  // Specular highlights.
  const hx = cx - rx * 0.42;
  const hy = cy - ry * 0.5;
  R.rect(hx, hy, u + 1, 1, '#c4c6c0');
  R.rect(hx - 1, hy + 1, u, 1, '#c4c6c0');
  R.px(hx - 2, hy + 2, '#aeb0aa');
  R.px(hx + u + 1, hy, '#aeb0aa');
  if (s.rx >= 5) {
    R.px(cx + rx * 0.25, cy - ry * 0.55, '#b4b6b0');
    R.px(cx + rx * 0.25 + 1, cy - ry * 0.55, '#a9aba5');
  }
  // Moss tufts on the upper rim (kept off the centre): a dark base with brighter stalk tips.
  const tufts = 2 + ((r() * 3) | 0);
  for (let i = 0; i < tufts; i++) {
    const a = -Math.PI * (0.1 + r() * 0.8);
    const dd = 0.58 + r() * 0.3;
    const tx = cx + Math.cos(a) * rx * dd;
    const ty = cy + Math.sin(a) * ry * dd;
    const n = (4 + ((r() * 7) | 0)) * 3;
    for (let j = 0; j < n; j++) {
      const px = tx + (r() - 0.5) * 6 * u;
      const py = ty + (r() - 0.5) * 3 * u;
      const c1 = r();
      const c2 = r();
      const q = Math.hypot((px - cx) / rx, (py - cy) / ry);
      if (q > 0.96 || q < 0.5) continue;
      R.px(px, py + 1, MOSS.deep);
      R.px(px, py, c1 < 0.45 ? MOSS.mid : c2 < 0.5 ? MOSS.dark : MOSS.light);
    }
  }
  for (let i = 0; i < 12; i++) {
    const a = r() * 6.28;
    const dd = 0.55 + r() * 0.38;
    R.px(cx + Math.cos(a) * rx * dd, cy + Math.sin(a) * ry * dd, r() < 0.5 ? '#b0b08a' : '#8f9a6a', 0.85);
  }
}

const GRASS_BLADES = 10;

/** `paint` false only consumes the tuft's rng draws (the tuft lies outside the raster). */
function paintGrass(R: Raster, gx: number, gy: number, r: () => number, paint: boolean): void {
  const u = F / 2;
  const x0 = Math.floor(gx * F);
  const y0 = Math.floor(gy * F);
  if (paint) {
    R.ell(x0 + u, y0 + 1, 4.5 * u, 1.3 * u, SHADOW, 0.6);
    R.ell(x0 + 0.5 * u, y0 + 0.5, 3 * u, 0.9 * u, SHADOW, 0.6);
  }
  for (let b = 0; b < GRASS_BLADES; b++) {
    const bx = x0 + Math.round(((b + 0.5) / GRASS_BLADES - 0.5) * 9 * u);
    const lean = (r() - 0.5) * 9 * u;
    const h = (7 + r() * 8) * u;
    const col = GRASS[(r() * GRASS.length) | 0];
    if (!paint) continue;
    const dark = shade(col, 0.68);
    const tip = shade(col, 1.25);
    const droop = Math.abs(lean) * 0.35;
    let px = bx;
    let py = y0;
    for (let j = 1; j <= h; j++) {
      const t = j / h;
      const x = bx + lean * t * t;
      const y = y0 - j + droop * t * t * t;
      const c = t <= 0.3 ? dark : t >= 0.86 ? tip : col;
      R.line(px, py, x, y, c);
      if (t <= 0.38) R.line(px + 1, py, x + 1, y, t <= 0.18 ? shade(col, 0.55) : dark); // the blade is two pixels wide at its foot
      px = x;
      py = y;
    }
  }
}

/** Half extents (fine px) of the nest crater's dirt rim and of its hole. */
const CRATER_RX = 12 * F;
const CRATER_RY = 6.5 * F;
const HOLE_RX = 7 * F;
const HOLE_RY = 3.7 * F;

function paintCrater(R: Raster, r: () => number): void {
  const u = F / 2;
  const cx = NEST.x * F;
  const cy = NEST.y * F;
  const RX = CRATER_RX;
  const RY = CRATER_RY;
  R.ell(cx + 2 * u, cy + 3 * u, RX + 4 * u, RY + 2.5 * u, SHADOW, 0.45);
  R.ell(cx + 2 * u, cy + 3 * u, RX + 2 * u, RY + u, SHADOW);
  // Dirt rim of excavated grains with a crumbling edge.
  const n = RIM.length;
  for (let iy = Math.floor(cy - RY * 1.35); iy <= Math.ceil(cy + RY * 1.35); iy++) {
    for (let ix = Math.floor(cx - RX * 1.35); ix <= Math.ceil(cx + RX * 1.35); ix++) {
      const nx = (ix + 0.5 - cx) / RX;
      const ny = (iy + 0.5 - cy) / RY;
      const q = Math.hypot(nx, ny) + (vnoise(ix, iy, 4 * u, 77) - 0.5) * 0.22 + (vnoise(ix, iy, 1.4 * u, 76) - 0.5) * 0.1;
      if (q > 1) {
        // fallen crumbs, thinning out away from the rim
        if (q < 1.3 && hash2(ix, iy, 78) < 0.36 * (1.3 - q) / 0.3) R.px(ix, iy, hash2(ix, iy, 79) < 0.5 ? '#5a432c' : '#6b5238');
        else if (q < 1.3 && hash2(ix - 1, iy - 1, 78) < 0.36 * (1.3 - q) / 0.3) R.px(ix, iy, '#1c120a', 0.45);
        continue;
      }
      const nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny * 0.8));
      const hq = Math.hypot((ix + 0.5 - cx) / HOLE_RX, (iy + 0.5 - cy) / HOLE_RY);
      // grains: soft lumps two or three pixels across plus single-pixel sparkle, darker towards the hole
      const grain = (vnoise(ix, iy, 1.1 * u, 82) - 0.5) * 0.3 + (hash2(ix, iy, 80) - 0.5) * 0.2;
      const l = (nx * -0.45 + ny * -0.65 + nz * 0.6) * 0.5 + 0.5 + grain - Math.max(0, 1.3 - hq) * 0.35 - (q > 0.9 ? 0.08 : 0);
      R.px(ix, iy, RIM[Math.max(0, Math.min(n - 1, Math.floor((l * 5.2 - 0.3) * (n / 5))))]);
    }
  }
  // Crumbs and pebbles carried out of the nest, lying on the rim.
  for (let i = 0; i < 150; i++) {
    const a = r() * 6.28;
    const dd = 0.6 + r() * 0.42;
    const rr = (0.55 + r() * r() * 1.3) * u;
    const stone = r() < 0.16;
    const px = cx + Math.cos(a) * RX * dd;
    const py = cy + Math.sin(a) * RY * dd;
    if (Math.hypot((px - cx) / (HOLE_RX + 3 * u), (py - cy) / (HOLE_RY + 2.5 * u)) < 1) continue;
    R.ell(px + 0.6 * u, py + 0.8 * u, rr + 0.3, rr * 0.75, '#1a1008', 0.5);
    R.dome(px, py, rr, rr * 0.75, stone ? PEBBLE : RIM, { jitter: 0.15, seed: i + 300, bias: stone ? 0 : 0.06, contrast: 1.2 });
  }
  // The hole: a pale inner lip on the far side, then deepening to black in dithered steps.
  R.eachInEllipse(cx, cy, HOLE_RX, HOLE_RY, (ix, iy, nx, ny) => {
    const q = Math.hypot(nx, ny) + (hash2(ix, iy, 81) - 0.5) * 0.1 + (vnoise(ix, iy, 2 * u, 83) - 0.5) * 0.06;
    let col = HOLE[q > 0.9 ? 6 : q > 0.8 ? 5 : q > 0.69 ? 4 : q > 0.57 ? 3 : q > 0.44 ? 2 : q > 0.3 ? 1 : 0];
    if (ny < -0.2 && q > 0.88) col = '#4b3a28'; // far wall catches a little light
    else if (ny < -0.25 && q > 0.74) col = hash2(ix, iy, 84) < 0.25 ? '#33241a' : '#3a2a1b';
    else if (ny < -0.3 && q > 0.64 && hash2(ix, iy, 84) < 0.4) col = '#2a1c11';
    else if (ny > 0.35 && q > 0.86) col = '#140c07'; // near lip: the overhang is in shade
    R.px(ix, iy, col);
  });
}

/**
 * Growth step of a terrain, read from its size: terrainSize(s) for s = 1..MAX_MAP_STEP; any other size (the base map,
 * custom test terrains) counts as step 0 and is painted in one pass over the whole map.
 */
export function terrainStep(t: Pick<Terrain, 'w' | 'h'>): number {
  for (let s = 1; s <= MAX_MAP_STEP; s++) {
    const z = terrainSize(s);
    if (z.w === t.w && z.h === t.h) return s;
  }
  return 0;
}

/** True if `t` is `prev` grown by extendTerrain (same seed, bigger step, the old features kept as they are). */
export function isGrowthOf(prev: Terrain, t: Terrain): boolean {
  const ps = terrainStep(prev);
  const base = terrainSize(ps);
  if (prev.w !== base.w || prev.h !== base.h) return false;
  if (t.seed !== prev.seed || terrainStep(t) <= ps) return false;
  const n = prev.features.length;
  return t.features.length >= n && (n === 0 || t.features[n - 1] === prev.features[n - 1]);
}

/** Pass p covers terrainSize(p) minus terrainSize(p - 1); pass 0 is the base map (the whole map at step 0). */
function passArea(t: Terrain, p: number): PassArea {
  if (p === 0) {
    const z = terrainStep(t) === 0 ? { w: t.w, h: t.h } : terrainSize(0);
    return { W: z.w * F, H: z.h * F, OW: 0, OH: 0, n: 1 };
  }
  const o = terrainSize(p - 1);
  const z = terrainSize(p);
  const b = terrainSize(0);
  return { W: z.w * F, H: z.h * F, OW: o.w * F, OH: o.h * F, n: (z.w * z.h - o.w * o.h) / (b.w * b.h) };
}

/** Features per pass, by anchor point: extendTerrain puts every new feature's anchor into the new L-shaped area. */
function featuresByPass(t: Terrain): Feature[][] {
  const step = terrainStep(t);
  const out: Feature[][] = Array.from({ length: step + 1 }, () => []);
  if (step === 0) {
    out[0] = t.features;
    return out;
  }
  for (const f of t.features) {
    const x = f.kind === 'twig' ? f.x0 : f.x;
    const y = f.kind === 'twig' ? f.y0 : f.y;
    let p = 0;
    for (; p < step; p++) {
      const z = terrainSize(p);
      if (x < z.w && y < z.h) break;
    }
    out[p].push(f);
  }
  return out;
}

/**
 * One paint pass: the ground of the pass area and the pass's own features, clipped to `clip` (the raster). Pass 0 uses
 * the terrain's render rng; pass p >= 1 has its own rng and seeds (deterministic in (seed, p)), so painting a later
 * pass never changes how an earlier one looks. Features whose footprint misses the clip are skipped, but their rng
 * draws are still made, so clipping never shifts the stream: any clip box gives the same pixels.
 */
function paintPass(R: Raster, t: Terrain, p: number, feats: Feature[], clip: Box): void {
  const a = passArea(t, p);
  const r = createRng(p === 0 ? t.seed ^ 0x51ed : (t.seed ^ 0x51ed ^ Math.imul(p, 0x2c1b3c6d)) >>> 0);
  const sk = (t.seed & 255) + p * 1009;
  const hit = (x0: number, y0: number, x1: number, y1: number): boolean =>
    x1 >= clip.x0 && x0 < clip.x1 && y1 >= clip.y0 && y0 < clip.y1;
  paintGround(R, r, t.seed, a, clip);

  const of = <K extends Feature['kind']>(kind: K) =>
    feats.filter((f): f is Extract<Feature, { kind: K }> => f.kind === kind);

  for (const [i, m] of of('moss').entries()) {
    const cx = m.x * F;
    const cy = m.y * F;
    const ex = MOSS_RX * 1.6 + 4;
    const ey = MOSS_RY * 1.6 + 8;
    if (hit(cx - ex, cy - ey, cx + ex, cy + ey)) paintMoss(R, cx, cy, 100 + i * 17 + sk);
  }

  for (const [i, l] of of('leaf').entries()) {
    const ang = r() * Math.PI * 2;
    const cx = l.x * F;
    const cy = l.y * F;
    const e = 10 * F;
    if (hit(cx - e, cy - e, cx + e, cy + e)) paintLeaf(R, cx, cy, LEAVES[l.c % LEAVES.length], ang, 200 + i * 5 + sk);
  }

  // Needle pairs: consecutive needles sharing a base point.
  let baseX = NaN;
  let baseY = NaN;
  let green = false;
  let second = false;
  for (const n of of('needle')) {
    if (n.x === baseX && n.y === baseY) {
      second = true;
    } else {
      baseX = n.x;
      baseY = n.y;
      green = r() < 0.18;
      second = false;
    }
    const e = n.len * F + 4;
    if (!hit(n.x * F - e, n.y * F - e, n.x * F + e, n.y * F + e)) continue;
    const main = green ? (second ? '#4f7022' : '#6d8f2f') : second ? '#9b5d22' : '#c9822f';
    const tip = green ? '#9fc24a' : second ? '#c98a45' : '#e8a64e';
    paintNeedle(R, n.x * F, n.y * F, n.a, n.len * F, main, tip, second ? '#4c3320' : '#6b4a2c');
  }

  for (const [i, w] of of('twig').entries()) {
    const m = (w.t * F) / 2 + 16 * F;
    const bx0 = Math.min(w.x0, w.x1) * F - m;
    const by0 = Math.min(w.y0, w.y1) * F - m;
    if (hit(bx0, by0, Math.max(w.x0, w.x1) * F + m, Math.max(w.y0, w.y1) * F + m)) paintTwig(R, w, 300 + i * 3 + sk);
  }
  for (const [i, s] of of('stone').entries()) {
    const ex = s.rx * F + 4 * F;
    const ey = s.ry * F + 4 * F;
    paintStone(R, s, 400 + i * 3 + sk, r, hit(s.x * F - ex, s.y * F - ey, s.x * F + ex, s.y * F + ey));
  }
  for (const g of of('grass')) {
    const e = 10 * F;
    paintGrass(R, g.x, g.y, r, hit(g.x * F - e, g.y * F - e, g.x * F + e, g.y * F + 2 * F));
  }
  // the crater draws last, so skipping it (when it misses the clip) cannot shift any later rng draw
  const ex = CRATER_RX * 1.35 + 2 * F;
  const ey = CRATER_RY * 1.35 + 2 * F;
  if (p === 0 && hit(NEST.x * F - ex, NEST.y * F - ey, NEST.x * F + ex, NEST.y * F + ey)) paintCrater(R, r);
}

/**
 * Paints the ground inside `box` (fine px) into a raster of that size. Every pixel belongs to exactly one pass (the
 * growth step that added it) and shows that pass alone, cut at the pass's borders exactly like the simulation's
 * surface map: growth never repaints ground that already exists. The result does not depend on how the map is cut
 * into boxes, which is what lets the renderer paint it tile by tile and strip by strip.
 */
function paintRegion(t: Terrain, byPass: Feature[][], box: Box): Raster {
  const R = new AreaRaster(box.x1 - box.x0, box.y1 - box.y0, -box.x0, -box.y0);
  const step = terrainStep(t);
  for (let p = 0; p <= step; p++) {
    const a = passArea(t, p);
    if (box.x0 >= a.W || box.y0 >= a.H) continue; // the box lies beyond this pass
    if (box.x1 <= a.OW && box.y1 <= a.OH) continue; // the box lies inside older ground
    R.setArea(a);
    paintPass(R, t, p, byPass[p], box);
  }
  return R;
}

function context(canvas: CanvasLike): Ctx2D {
  const c = canvas.getContext('2d');
  if (!c) throw new Error('2d context unavailable');
  return c;
}

function blitRegion(c: Ctx2D, t: Terrain, byPass: Feature[][], box: Box, dx: number, dy: number): void {
  if (box.x1 <= box.x0 || box.y1 <= box.y0) return;
  const R = paintRegion(t, byPass, box);
  const img = c.createImageData(R.w, R.h);
  img.data.set(R.data);
  c.putImageData(img, dx, dy);
}

/** Largest raster painted in one go by renderTerrain / extendTerrainCanvas (fine px per side). */
const CHUNK = 1024;

function blitChunks(c: Ctx2D, t: Terrain, byPass: Feature[][], box: Box): void {
  for (let y = box.y0; y < box.y1; y += CHUNK) {
    for (let x = box.x0; x < box.x1; x += CHUNK) {
      blitRegion(c, t, byPass, { x0: x, y0: y, x1: Math.min(box.x1, x + CHUNK), y1: Math.min(box.y1, y + CHUNK) }, x, y);
    }
  }
}

/**
 * Prerenders the whole ground (soil texture, stones, twigs, needles, leaf litter, moss, grass, nest crater) into
 * one t.w*FINE x t.h*FINE canvas (fine pixels = quarter art pixels), pixel by pixel in a software raster.
 * A feature at (x, y) in art pixels lies at (x*FINE, y*FINE) here, sizes scale by FINE, so what is drawn matches the
 * simulation's speed map exactly; only the amount of detail differs. Deterministic for a given terrain (seed ^ 0x51ed).
 * A grown terrain (terrainStep > 0) shows the base map plus each growth step's strip, i.e. exactly what
 * extendTerrainCanvas produces when the map grows during play. The game itself draws the ground from TerrainTiles
 * (the same pixels, painted lazily); this whole-map canvas is for tests and tools.
 */
export function renderTerrain(t: Terrain, make: CanvasFactory = defaultMake): CanvasLike {
  const canvas = make(t.w * F, t.h * F);
  blitChunks(context(canvas), t, featuresByPass(t), { x0: 0, y0: 0, x1: t.w * F, y1: t.h * F });
  return canvas;
}

/**
 * Map growth: `prev` is the canvas of the terrain at step `fromStep`, `t` the same terrain grown by extendTerrain.
 * Returns a canvas of the new size with `prev` copied unchanged at 0,0 and only the new strips painted, so the ground
 * already on screen stays pixel-identical and the cost follows the new area. Gives the same pixels as renderTerrain(t).
 */
export function extendTerrainCanvas(prev: CanvasLike, t: Terrain, fromStep: number, make: CanvasFactory = defaultMake): CanvasLike {
  const o = terrainSize(fromStep);
  const step = terrainStep(t);
  if (step <= fromStep || prev.width !== o.w * F || prev.height !== o.h * F) {
    throw new Error(`extendTerrainCanvas: ${prev.width}x${prev.height} canvas cannot grow from step ${fromStep} to ${t.w}x${t.h}`);
  }
  const canvas = make(t.w * F, t.h * F);
  const c = context(canvas);
  c.drawImage(prev as unknown as CanvasImageSource, 0, 0);
  const byPass = featuresByPass(t);
  blitChunks(c, t, byPass, { x0: o.w * F, y0: 0, x1: t.w * F, y1: t.h * F });
  blitChunks(c, t, byPass, { x0: 0, y0: o.h * F, x1: o.w * F, y1: t.h * F });
  return canvas;
}

/** Side of a ground tile (fine px). */
export const TERRAIN_TILE = 512;

interface Tile {
  canvas: CanvasLike;
  /** Frame (see TerrainTiles.frame) in which the tile was last asked for. */
  seen: number;
}

/**
 * The ground as lazily painted tiles of TERRAIN_TILE x TERRAIN_TILE fine px (the last column / row is cut at the map
 * edge), so the biggest map never needs one huge canvas: a tile is painted when it is first asked for and the least
 * recently used ones are dropped beyond a bound. Put together, the tiles are pixel for pixel what renderTerrain draws.
 */
export class TerrainTiles {
  private tiles = new Map<number, Tile>();
  private terrain: Terrain | null = null;
  private byPass: Feature[][] = [];
  /** Advanced by the caller once per drawn frame; a tile asked for in the current frame is never dropped. */
  frame = 0;

  constructor(
    private make: CanvasFactory = defaultMake,
    readonly size = TERRAIN_TILE,
  ) {}

  /** Tiles across / down for the current terrain. */
  get cols(): number {
    return this.terrain ? Math.ceil((this.terrain.w * F) / this.size) : 0;
  }

  get rows(): number {
    return this.terrain ? Math.ceil((this.terrain.h * F) / this.size) : 0;
  }

  /** Number of tiles painted and kept right now. */
  get count(): number {
    return this.tiles.size;
  }

  private box(tx: number, ty: number, t: Terrain): Box {
    const x0 = tx * this.size;
    const y0 = ty * this.size;
    return { x0, y0, x1: Math.min(t.w * F, x0 + this.size), y1: Math.min(t.h * F, y0 + this.size) };
  }

  /**
   * Switches to terrain `t`. If it is the current terrain grown by extendTerrain, the tiles that lie wholly in the old
   * map are kept as they are; a tile cut by the old edge that was on screen in the last frame is rebuilt in place (its
   * old pixels copied, only the new ground painted), the others on the old edge are dropped and repainted when next
   * seen. Any other terrain drops everything.
   */
  setTerrain(t: Terrain): void {
    const prev = this.terrain;
    if (prev === t) return;
    this.terrain = t;
    this.byPass = featuresByPass(t);
    if (!prev || !isGrowthOf(prev, t)) {
      this.tiles.clear();
      return;
    }
    const ow = prev.w * F;
    const oh = prev.h * F;
    for (const [key, tile] of [...this.tiles]) {
      const tx = key % 4096;
      const ty = Math.floor(key / 4096);
      const b = this.box(tx, ty, t);
      if (b.x1 <= ow && b.y1 <= oh) continue; // wholly old ground
      this.tiles.delete(key);
      if (tile.seen < this.frame) continue;
      const canvas = this.make(b.x1 - b.x0, b.y1 - b.y0);
      const c = context(canvas);
      c.drawImage(tile.canvas as unknown as CanvasImageSource, 0, 0);
      const ex = Math.min(b.x1, ow); // right end of the old ground inside this tile
      blitRegion(c, t, this.byPass, { x0: ex, y0: b.y0, x1: b.x1, y1: b.y1 }, ex - b.x0, 0);
      const ey = Math.min(b.y1, oh);
      blitRegion(c, t, this.byPass, { x0: b.x0, y0: ey, x1: ex, y1: b.y1 }, 0, ey - b.y0);
      this.tiles.set(key, { canvas, seen: tile.seen });
    }
  }

  /** The tile if it is already painted (marks it as used in this frame), else null. */
  peek(tx: number, ty: number): CanvasLike | null {
    const key = ty * 4096 + tx;
    const tile = this.tiles.get(key);
    if (!tile) return null;
    tile.seen = this.frame;
    // re-insert: the map's iteration order is the least-recently-used order
    this.tiles.delete(key);
    this.tiles.set(key, tile);
    return tile.canvas;
  }

  /** The tile, painted now if it is not there yet. */
  get(tx: number, ty: number): CanvasLike {
    const have = this.peek(tx, ty);
    if (have) return have;
    const t = this.terrain;
    if (!t || tx < 0 || ty < 0 || tx >= this.cols || ty >= this.rows) throw new Error(`TerrainTiles: no tile ${tx},${ty}`);
    const b = this.box(tx, ty, t);
    const canvas = this.make(b.x1 - b.x0, b.y1 - b.y0);
    blitRegion(context(canvas), t, this.byPass, b, 0, 0);
    this.tiles.set(ty * 4096 + tx, { canvas, seen: this.frame });
    return canvas;
  }

  /** Drops the least recently used tiles beyond `keep`, never one that was used in the current frame. */
  trim(keep: number): void {
    if (this.tiles.size <= keep) return;
    for (const [key, tile] of this.tiles) {
      if (this.tiles.size <= keep) break;
      if (tile.seen < this.frame) this.tiles.delete(key);
    }
  }
}
