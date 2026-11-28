import { createCanvas } from '@napi-rs/canvas';
import { describe, expect, it } from 'vitest';
import { NEST, WORLD_H, WORLD_W } from '../sim/constants';
import { extendTerrain, generateTerrain, Surface, type Feature } from '../sim/terrain';
import { FINE } from './fine';
import { extendTerrainCanvas, isGrowthOf, renderTerrain, TERRAIN_TILE, TerrainTiles, terrainStep, type CanvasLike } from './terrainRender';

const make = (w: number, h: number): CanvasLike => createCanvas(w, h) as unknown as CanvasLike;
const FW = WORLD_W * FINE;
const FH = WORLD_H * FINE;

function pixels(c: CanvasLike): Uint8ClampedArray {
  return c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
}

function hash(d: Uint8ClampedArray): number {
  let h = 2166136261;
  for (let i = 0; i < d.length; i++) h = Math.imul(h ^ d[i], 16777619) >>> 0;
  return h;
}

const rgbAt = (d: Uint8ClampedArray, fx: number, fy: number): [number, number, number] => {
  const i = (fy * FW + fx) * 4;
  return [d[i], d[i + 1], d[i + 2]];
};

describe('renderTerrain', () => {
  it('returns a canvas on the fine grid: WORLD_W*FINE x WORLD_H*FINE (1280 x 800)', () => {
    const c = renderTerrain(generateTerrain(1), make);
    expect(FINE).toBe(4);
    expect(c.width).toBe(WORLD_W * FINE);
    expect(c.height).toBe(WORLD_H * FINE);
    expect([c.width, c.height]).toEqual([1280, 800]);
  });

  it('is deterministic for the same seed', () => {
    const a = pixels(renderTerrain(generateTerrain(42), make));
    const b = pixels(renderTerrain(generateTerrain(42), make));
    expect(hash(a)).toBe(hash(b));
  });

  it('differs for different seeds', () => {
    const a = pixels(renderTerrain(generateTerrain(1), make));
    const b = pixels(renderTerrain(generateTerrain(2), make));
    expect(hash(a)).not.toBe(hash(b));
  });

  it('is fully opaque (the ground covers every fine pixel)', () => {
    const d = pixels(renderTerrain(generateTerrain(3), make));
    for (let i = 3; i < d.length; i += 4) if (d[i] !== 255) throw new Error(`transparent pixel at index ${(i - 3) / 4}`);
  });

  // Palette sanity. Sample a 6-fine-pixel grid (~28 000 pixels, nest hole area excluded from the black/white
  // check). Every pixel must be forest-like (not blue-dominant, not near-white / near-black) and at least
  // MIN_NEAR of them must lie within 24 per RGB channel of a declared palette colour (shadow, blend and shading
  // results make up the remainder). MIN_NEAR = 0.97 sits ~3 points below the 0.997 measured on seed 5.
  const PALETTE = [
    '#4a3524', '#54402c', '#3e2c1d', '#5f4a33', '#352517', '#6b5238', '#2a1c11', // ground + specks
    '#4f7a2e', '#3d6023', '#68964a', '#2f4c1b', '#86b35f', // moss / grass
    '#7a4a22', '#9a6130', '#6a3d1c', '#a8703a', // leaves
    '#5d5f5b', '#797b76', '#93958f', '#c4c6c0', '#44463f', // stones
    '#4c3320', '#6b4a2c', '#8a6339', '#2e1d10', '#b79a6a', '#7a5733', // twigs
    '#c9822f', '#9b5d22', '#6d8f2f', '#4f7022', // needles
    '#7d6244', '#8d7152', '#5a432c', // crater
  ].map((h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)));
  const MIN_NEAR = 0.97;
  const GRID = 6;

  function forestStats(d: Uint8ClampedArray): { total: number; near: number; blue: number; blackWhite: number } {
    let total = 0;
    let near = 0;
    let blue = 0;
    let blackWhite = 0;
    for (let y = 0; y < FH; y += GRID) {
      for (let x = 0; x < FW; x += GRID) {
        const [r, g, b] = rgbAt(d, x, y);
        total++;
        if (b > r + 20) blue++;
        const inHole = Math.hypot(x / FINE - NEST.x, y / FINE - NEST.y) < 14;
        if (!inHole && !(r + g + b > 15 && r + g + b < 700)) blackWhite++;
        if (PALETTE.some((p) => Math.abs(p[0] - r) <= 24 && Math.abs(p[1] - g) <= 24 && Math.abs(p[2] - b) <= 24)) near++;
      }
    }
    return { total, near, blue, blackWhite };
  }

  it('ground pixels stay within the forest palette', () => {
    const s = forestStats(pixels(renderTerrain(generateTerrain(5), make)));
    expect(s.blue, 'blue-dominant pixels').toBe(0);
    expect(s.blackWhite, 'black / white pixels outside the hole').toBe(0);
    expect(s.near / s.total).toBeGreaterThanOrEqual(MIN_NEAR);
  });

  it('the palette check is not vacuous: off-palette pollution is rejected by the same thresholds', () => {
    const d = pixels(renderTerrain(generateTerrain(5), make)).slice();
    // Control: paint ~25 % of the sampled pixels vivid blue and ~5 % flat grey (far from every palette colour).
    for (let y = 0; y < FH; y += GRID) {
      for (let x = 0; x < FW; x += GRID) {
        const k = ((x / GRID) * 7 + (y / GRID) * 13) % 20;
        const i = (y * FW + x) * 4;
        if (k < 5) [d[i], d[i + 1], d[i + 2]] = [40, 90, 220];
        else if (k < 6) [d[i], d[i + 1], d[i + 2]] = [128, 128, 128];
      }
    }
    const s = forestStats(d);
    expect(s.blue).toBeGreaterThan(0);
    expect(s.near / s.total).toBeLessThan(MIN_NEAR);
  });

  it('draws a dark nest hole at the nest position scaled to the fine grid', () => {
    const d = pixels(renderTerrain(generateTerrain(7), make));
    const [r, g, b] = rgbAt(d, Math.round(NEST.x * FINE), Math.round(NEST.y * FINE));
    expect(r + g + b).toBeLessThan(60);
    // The rim around the hole (5 art px above the centre) is lighter dirt.
    const [rr, rg, rb] = rgbAt(d, Math.round(NEST.x * FINE), Math.round(NEST.y * FINE) - 5 * FINE);
    expect(rr + rg + rb).toBeGreaterThan(150);
  });

  it('the hole deepens in soft steps: darker and darker from its lip to its middle, with many tones on the way', () => {
    const d = pixels(renderTerrain(generateTerrain(7), make));
    const cx = Math.round(NEST.x * FINE);
    const cy = Math.round(NEST.y * FINE);
    const sum = (x: number, y: number): number => rgbAt(d, x, y).reduce((a, b) => a + b, 0);
    // walking in from the left lip (7 art px out) the brightness never jumps up by more than the dither
    const tones = new Set<number>();
    let prev = Infinity;
    for (let dx = -6.5 * FINE; dx <= 0; dx += 2) {
      const v = (sum(cx + dx, cy) + sum(cx + dx + 1, cy) + sum(cx + dx, cy + 1) + sum(cx + dx + 1, cy + 1)) / 4;
      expect(v, `dx ${dx}`).toBeLessThanOrEqual(prev + 12);
      prev = Math.min(prev, v);
      tones.add(sum(cx + dx, cy));
    }
    expect(tones.size).toBeGreaterThanOrEqual(5);
  });

  it('the rim of the crater is a ring of excavated grains: lighter than the soil around it and many-toned', () => {
    const d = pixels(renderTerrain(generateTerrain(7), make));
    const cx = NEST.x * FINE;
    const cy = NEST.y * FINE;
    const tones = new Set<number>();
    let rim = 0;
    let n = 0;
    for (let a = 0; a < 6.28; a += 0.01) {
      // 9.5 art px out on the 12 x 6.5 art px ring
      const [r, g, b] = rgbAt(d, Math.round(cx + Math.cos(a) * 9.5 * FINE), Math.round(cy + Math.sin(a) * 5.1 * FINE));
      tones.add((r << 16) | (g << 8) | b);
      rim += r + g + b;
      n++;
    }
    expect(tones.size).toBeGreaterThan(8);
    expect(rim / n).toBeGreaterThan(245); // plain soil is about 3 * 62
  });

  it('draws finer detail than the art grid: horizontal neighbours inside one art pixel often differ', () => {
    const d = pixels(renderTerrain(generateTerrain(5), make));
    let differing = 0;
    let pairs = 0;
    for (let y = 0; y < FH; y += FINE) {
      for (let x = 0; x < FW; x += FINE) {
        const a = rgbAt(d, x, y);
        const b = rgbAt(d, x + 1, y);
        pairs++;
        if (a[0] !== b[0] || a[1] !== b[1] || a[2] !== b[2]) differing++;
      }
    }
    expect(differing / pairs).toBeGreaterThan(0.25);
  });

  it('the soil has fine grain on top of larger tonal patches, at the old overall brightness', () => {
    const d = pixels(renderTerrain(generateTerrain(5), make));
    // mean brightness of 10 x 10 art px blocks: the blocks differ (patches), single pixels differ much more (grain)
    const B = 10 * FINE;
    const means: number[] = [];
    let all = 0;
    for (let by = 0; by + B <= FH; by += B) {
      for (let bx = 0; bx + B <= FW; bx += B) {
        let m = 0;
        for (let y = by; y < by + B; y += 2) for (let x = bx; x < bx + B; x += 2) m += rgbAt(d, x, y)[0];
        means.push(m / ((B / 2) * (B / 2)));
        all += m / ((B / 2) * (B / 2));
      }
    }
    const mean = all / means.length;
    const sd = Math.sqrt(means.reduce((a, m) => a + (m - mean) * (m - mean), 0) / means.length);
    expect(mean).toBeGreaterThan(64); // the soil's middle tone is #4a3524 (red 74); features and shadows pull the mean about
    expect(mean).toBeLessThan(88);
    expect(sd).toBeGreaterThan(3);
    expect(sd).toBeLessThan(22);
    // grain: single lit sand grains (#6b5238 and lighter) and dark pores are scattered all over the bare soil
    let lit = 0;
    let n = 0;
    for (let y = 0; y < FH; y += 3) {
      for (let x = 0; x < FW; x += 3) {
        const [r, g, b] = rgbAt(d, x, y);
        n++;
        if (r >= 0x6b && r > g && g > b && r < 0x90) lit++;
      }
    }
    expect(lit / n).toBeGreaterThan(0.02);
  });
});

describe('terrain features map 1:1 onto the fine grid', () => {
  const t = generateTerrain(5);
  const d = pixels(renderTerrain(t, make));
  const near = (f: { x: number; y: number }, x: number, y: number, r: number): boolean => Math.hypot(f.x - x, f.y - y) < r;
  const grass = t.features.filter((f): f is Extract<Feature, { kind: 'grass' }> => f.kind === 'grass');

  it('the centre of every stone feature (x*FINE, y*FINE) is grey', () => {
    const stones = t.features.filter((f): f is Extract<Feature, { kind: 'stone' }> => f.kind === 'stone');
    expect(stones.length).toBeGreaterThanOrEqual(7);
    let checked = 0;
    for (const s of stones) {
      // grass blades are drawn above stones; skip the (rare) stone with a tuft right on its centre
      if (grass.some((g) => near(g, s.x, s.y, 5))) continue;
      const [r, g, b] = rgbAt(d, Math.floor(s.x * FINE), Math.floor(s.y * FINE));
      const msg = `stone at ${s.x.toFixed(1)},${s.y.toFixed(1)} rgb ${r},${g},${b}`;
      expect(Math.abs(r - g), msg).toBeLessThan(25);
      expect(Math.abs(g - b), msg).toBeLessThan(25);
      expect(r + g + b, msg).toBeGreaterThan(150);
      checked++;
    }
    expect(checked).toBeGreaterThanOrEqual(5);
  });

  it('the centreline of every big twig is brown (r > g > b) at its fine-grid position', () => {
    const twigs = t.features.filter((f): f is Extract<Feature, { kind: 'twig' }> => f.kind === 'twig' && f.t >= 4);
    expect(twigs.length).toBeGreaterThanOrEqual(2);
    let checked = 0;
    for (const w of twigs) {
      for (const u of [0.25, 0.5, 0.75]) {
        const x = w.x0 + (w.x1 - w.x0) * u;
        const y = w.y0 + (w.y1 - w.y0) * u;
        // only where the sim itself says "big twig" (a stone may sit on top)
        if (t.surface[Math.round(y) * t.w + Math.round(x)] !== Surface.BigTwig) continue;
        if (grass.some((g) => near(g, x, y, 4))) continue;
        const [r, g, b] = rgbAt(d, Math.floor(x * FINE), Math.floor(y * FINE));
        expect(r > g && g > b, `twig at ${x.toFixed(1)},${y.toFixed(1)} rgb ${r},${g},${b}`).toBe(true);
        checked++;
      }
    }
    expect(checked).toBeGreaterThanOrEqual(3);
  });

  it('most sim stone cells are drawn grey and most big-twig cells brown (rendering matches the speed map)', () => {
    let stoneCells = 0;
    let greyCells = 0;
    let twigCells = 0;
    let brownCells = 0;
    for (let y = 0; y < t.h; y++) {
      for (let x = 0; x < t.w; x++) {
        const s = t.surface[y * t.w + x];
        if (s !== Surface.Stone && s !== Surface.BigTwig) continue;
        const [r, g, b] = rgbAt(d, x * FINE + FINE / 2, y * FINE + FINE / 2);
        if (s === Surface.Stone) {
          stoneCells++;
          if (Math.abs(r - g) < 25 && Math.abs(g - b) < 25) greyCells++;
        } else {
          twigCells++;
          if (r > g && g >= b) brownCells++;
        }
      }
    }
    expect(greyCells / stoneCells).toBeGreaterThan(0.8);
    expect(brownCells / twigCells).toBeGreaterThan(0.8);
  });
});

describe('terrain features use the finer grid for detail', () => {
  const t = generateTerrain(5);
  const d = pixels(renderTerrain(t, make));
  const key = (p: number[]): number => (p[0] << 16) | (p[1] << 8) | p[2];

  it('a stone is faceted and speckled: many grey tones, lighter towards the upper left than the lower right', () => {
    const stones = t.features.filter((f): f is Extract<Feature, { kind: 'stone' }> => f.kind === 'stone').sort((a, b) => b.rx - a.rx);
    const s = stones[0];
    const tones = new Set<number>();
    let ul = 0;
    let lr = 0;
    let n = 0;
    for (let v = -0.6; v <= 0.6; v += 0.05) {
      for (let u = -0.6; u <= 0.6; u += 0.05) {
        if (Math.hypot(u, v) > 0.6) continue;
        const p = rgbAt(d, Math.floor((s.x + u * s.rx) * FINE), Math.floor((s.y + v * s.ry) * FINE));
        tones.add(key(p));
        if (u + v < -0.3) { ul += p[0]; n++; }
        if (u + v > 0.3) lr += p[0];
      }
    }
    expect(tones.size).toBeGreaterThan(8);
    expect(ul / n).toBeGreaterThan(lr / n + 8);
  });

  it('a thick twig has a round, grooved bark: several browns across it, and a pale cut end with rings', () => {
    const w = t.features.filter((f): f is Extract<Feature, { kind: 'twig' }> => f.kind === 'twig').sort((a, b) => b.t - a.t)[0];
    expect(w.t).toBeGreaterThanOrEqual(4);
    const L = Math.hypot(w.x1 - w.x0, w.y1 - w.y0);
    const nx = -(w.y1 - w.y0) / L;
    const ny = (w.x1 - w.x0) / L;
    const tones = new Set<number>();
    for (const f of [0.3, 0.4, 0.5, 0.6]) {
      for (let v = -w.t * 0.4; v <= w.t * 0.4; v += 0.25) {
        tones.add(key(rgbAt(d, Math.floor((w.x0 + (w.x1 - w.x0) * f + nx * v) * FINE), Math.floor((w.y0 + (w.y1 - w.y0) * f + ny * v) * FINE))));
      }
    }
    expect(tones.size).toBeGreaterThanOrEqual(5);
    // cut end at (x1, y1): pale wood (#b79a6a family) with darker ring pixels in it
    let pale = 0;
    let ring = 0;
    for (let dy = -w.t * 0.35; dy <= w.t * 0.35; dy += 0.25) {
      for (let dx = -w.t * 0.35; dx <= w.t * 0.35; dx += 0.25) {
        const [r, g, b] = rgbAt(d, Math.floor((w.x1 + dx) * FINE), Math.floor((w.y1 + dy) * FINE));
        if (r > 170 && g > 140 && b > 90) pale++;
        else if (r > 130 && r < 170 && g > 105 && b > 60) ring++;
      }
    }
    expect(pale).toBeGreaterThan(10);
    expect(ring).toBeGreaterThan(5);
  });

  it('grass blades are one fine pixel thin: a green run across a tuft is at most two pixels wide near the tips', () => {
    const grass = t.features.filter((f): f is Extract<Feature, { kind: 'grass' }> => f.kind === 'grass');
    const green = (p: number[]): boolean => p[1] > p[0] + 12 && p[1] > p[2] + 12;
    let runs = 0;
    let thin = 0;
    for (const g of grass.slice(0, 20)) {
      // a line 4.5 art px above the foot of the tuft
      const y = Math.floor(g.y * FINE) - 18;
      if (y < 0) continue;
      let run = 0;
      for (let x = Math.floor(g.x * FINE) - 30; x <= Math.floor(g.x * FINE) + 30; x++) {
        if (x >= 0 && x < FW && green(rgbAt(d, x, y))) run++;
        else {
          if (run > 0) {
            runs++;
            if (run <= 2) thin++;
          }
          run = 0;
        }
      }
    }
    expect(runs).toBeGreaterThan(30);
    expect(thin / runs).toBeGreaterThan(0.7);
  });

  it('moss is a patch of small cushions: several greens, from deep shade in the crevices to lit stalk tips', () => {
    const m = t.features.filter((f): f is Extract<Feature, { kind: 'moss' }> => f.kind === 'moss')[0];
    const tones = new Map<number, number>();
    let green = 0;
    let n = 0;
    for (let dy = -3; dy <= 3; dy += 0.25) {
      for (let dx = -6; dx <= 6; dx += 0.25) {
        const x = Math.floor((m.x + dx) * FINE);
        const y = Math.floor((m.y + dy) * FINE);
        if (x < 0 || y < 0 || x >= FW || y >= FH) continue;
        const p = rgbAt(d, x, y);
        n++;
        if (p[1] > p[0] && p[1] > p[2]) {
          green++;
          tones.set(key(p), (tones.get(key(p)) ?? 0) + 1);
        }
      }
    }
    expect(green / n).toBeGreaterThan(0.6);
    expect(tones.size).toBeGreaterThanOrEqual(6);
    expect(tones.get(0x2f4c1b) ?? 0, 'deep crevice shade').toBeGreaterThan(0);
    expect(tones.get(0x86b35f) ?? 0, 'lit stalk tips').toBeGreaterThan(0);
  });
});

describe('TerrainTiles: the ground painted lazily, tile by tile', () => {
  const sub = (c: CanvasLike, x: number, y: number, w: number, h: number): Uint8ClampedArray => c.getContext('2d')!.getImageData(x, y, w, h).data;
  const t0 = generateTerrain(12345);
  const t1 = extendTerrain(t0, 1);
  const t2 = extendTerrain(t1, 2);

  function expectTilesEqual(tiles: TerrainTiles, whole: CanvasLike): void {
    expect([tiles.cols, tiles.rows]).toEqual([Math.ceil(whole.width / TERRAIN_TILE), Math.ceil(whole.height / TERRAIN_TILE)]);
    for (let ty = 0; ty < tiles.rows; ty++) {
      for (let tx = 0; tx < tiles.cols; tx++) {
        const c = tiles.get(tx, ty);
        const w = Math.min(TERRAIN_TILE, whole.width - tx * TERRAIN_TILE);
        const h = Math.min(TERRAIN_TILE, whole.height - ty * TERRAIN_TILE);
        expect([c.width, c.height], `tile ${tx},${ty} size`).toEqual([w, h]);
        expect(hash(pixels(c)), `tile ${tx},${ty}`).toBe(hash(sub(whole, tx * TERRAIN_TILE, ty * TERRAIN_TILE, w, h)));
      }
    }
  }

  it('the tiles of the base map are, pixel for pixel, the whole-map render cut into 512 x 512 pieces', () => {
    const tiles = new TerrainTiles(make);
    tiles.setTerrain(t0);
    expect(tiles.count).toBe(0); // nothing is painted until it is asked for
    expectTilesEqual(tiles, renderTerrain(t0, make));
    expect(tiles.count).toBe(6);
  });

  it('the same holds for a grown map (a loaded save): every tile, including those cut by old map edges', () => {
    const tiles = new TerrainTiles(make);
    tiles.setTerrain(t2);
    expectTilesEqual(tiles, renderTerrain(t2, make));
  });

  it('painting does not depend on the tile size: 200 px tiles give the same picture', () => {
    const whole = renderTerrain(t1, make);
    const tiles = new TerrainTiles(make, 200);
    tiles.setTerrain(t1);
    for (const [tx, ty] of [[0, 0], [3, 2], [6, 3], [7, 4], [2, 4]]) {
      const c = tiles.get(tx, ty);
      expect(hash(pixels(c)), `tile ${tx},${ty}`).toBe(hash(sub(whole, tx * 200, ty * 200, c.width, c.height)));
    }
  });

  it('on growth the tiles wholly inside the old map are kept as they are; the ones on the old edge are rebuilt and equal a fresh render', () => {
    const tiles = new TerrainTiles(make);
    tiles.setTerrain(t0);
    const before = new Map<string, CanvasLike>();
    for (let ty = 0; ty < 2; ty++) for (let tx = 0; tx < 3; tx++) before.set(`${tx},${ty}`, tiles.get(tx, ty));
    tiles.setTerrain(t1);
    expect(tiles.get(0, 0)).toBe(before.get('0,0'));
    expect(tiles.get(1, 0)).toBe(before.get('1,0'));
    for (const k of ['2,0', '0,1', '1,1', '2,1']) {
      const [tx, ty] = k.split(',').map(Number);
      expect(tiles.get(tx, ty), k).not.toBe(before.get(k));
    }
    expectTilesEqual(tiles, renderTerrain(t1, make));
    // two steps at once, from tiles that were not all painted
    const some = new TerrainTiles(make);
    some.setTerrain(t0);
    some.get(2, 1);
    some.setTerrain(t2);
    expectTilesEqual(some, renderTerrain(t2, make));
  });

  it('a tile on the old edge that was not on screen in the last frame is dropped, not rebuilt', () => {
    const tiles = new TerrainTiles(make);
    tiles.setTerrain(t0);
    tiles.get(2, 0);
    tiles.frame++; // a frame in which only (0, 0) is seen
    tiles.get(0, 0);
    tiles.frame++;
    tiles.get(0, 0);
    tiles.setTerrain(t1);
    expect(tiles.count).toBe(1);
    expect(tiles.peek(2, 0)).toBeNull();
    expect(tiles.peek(0, 0)).not.toBeNull();
  });

  it('a different terrain drops every tile', () => {
    const tiles = new TerrainTiles(make);
    tiles.setTerrain(t0);
    tiles.get(0, 0);
    tiles.setTerrain(generateTerrain(7));
    expect(tiles.count).toBe(0);
  });

  it('trim drops the least recently used tiles beyond the bound, never one used in the current frame', () => {
    const tiles = new TerrainTiles(make);
    tiles.setTerrain(t0);
    tiles.get(0, 0);
    tiles.get(1, 0);
    tiles.get(2, 0);
    tiles.frame++;
    tiles.get(1, 0); // used again: (0, 0) is now the oldest, then (2, 0)
    tiles.get(0, 1);
    tiles.trim(3);
    expect(tiles.count).toBe(3);
    expect(tiles.peek(0, 0)).toBeNull();
    expect(tiles.peek(2, 0)).not.toBeNull();
    tiles.frame++;
    tiles.get(2, 1);
    tiles.get(1, 1);
    tiles.trim(1); // two tiles of this frame stay although the bound is one
    expect(tiles.count).toBe(2);
    expect(() => tiles.get(9, 9)).toThrow();
  });
});

describe('map growth repaints only the new strips', () => {
  const sub = (c: CanvasLike, w: number, h: number): Uint8ClampedArray => c.getContext('2d')!.getImageData(0, 0, w, h).data;
  const t0 = generateTerrain(12345);
  const c0 = renderTerrain(t0, make);
  const t1 = extendTerrain(t0, 1);
  const c1 = extendTerrainCanvas(c0, t1, 0, make);
  const t2 = extendTerrain(t1, 2);
  const c2 = extendTerrainCanvas(c1, t2, 1, make);

  it('terrainStep reads the growth step from the size (custom sizes count as step 0)', () => {
    expect(terrainStep(t0)).toBe(0);
    expect(terrainStep(t1)).toBe(1);
    expect(terrainStep(t2)).toBe(2);
    expect(terrainStep({ ...t0, w: 50, h: 30 })).toBe(0);
  });

  it('isGrowthOf accepts only an extendTerrain result of the same terrain', () => {
    expect(isGrowthOf(t0, t1)).toBe(true);
    expect(isGrowthOf(t0, t2)).toBe(true);
    expect(isGrowthOf(t1, t0)).toBe(false);
    expect(isGrowthOf(t1, t1)).toBe(false);
    expect(isGrowthOf(generateTerrain(1), extendTerrain(generateTerrain(1), 1))).toBe(false); // different feature objects
    expect(isGrowthOf(t0, extendTerrain(generateTerrain(7), 1))).toBe(false);
  });

  it('the grown canvas has the new size and keeps the old rectangle byte-identical', () => {
    expect([c1.width, c1.height]).toEqual([t1.w * FINE, t1.h * FINE]);
    expect(hash(sub(c1, c0.width, c0.height))).toBe(hash(pixels(c0)));
    expect(hash(sub(c2, c1.width, c1.height))).toBe(hash(pixels(c1)));
  });

  it('the new strips are painted (fully opaque, forest palette, not one flat colour)', () => {
    const d = pixels(c2);
    const W = c2.width;
    const colours = new Set<number>();
    for (let y = 0; y < c2.height; y++) {
      for (let x = 0; x < W; x++) {
        if (x < FW && y < FH) continue;
        const i = (y * W + x) * 4;
        if (d[i + 3] !== 255) throw new Error(`transparent pixel at ${x},${y}`);
        if (d[i + 2] > d[i] + 20) throw new Error(`blue pixel at ${x},${y}`);
        colours.add((d[i] << 16) | (d[i + 1] << 8) | d[i + 2]);
      }
    }
    expect(colours.size).toBeGreaterThan(30);
  });

  it('incremental growth equals the render of the grown terrain from scratch (loaded save)', () => {
    expect(hash(pixels(renderTerrain(t2, make)))).toBe(hash(pixels(c2)));
    // two steps at once (save loaded with mapStep 2 after a base render) give the same pixels too
    expect(hash(pixels(extendTerrainCanvas(c0, t2, 0, make)))).toBe(hash(pixels(c2)));
  });

  it('is deterministic', () => {
    expect(hash(pixels(extendTerrainCanvas(c0, t1, 0, make)))).toBe(hash(pixels(c1)));
  });
});
