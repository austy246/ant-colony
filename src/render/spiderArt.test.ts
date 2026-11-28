import { createCanvas } from '@napi-rs/canvas';
import { describe, expect, it } from 'vitest';
import { drawSpider, drawWeb, SpiderSprite, spiderPixels } from './spiderArt';
import type { CanvasLike } from './terrainRender';
import type { Ctx2D } from './sprites';

const SCALE = 4;
const SIZE = 120;
const CENTRE = 15; // art px; the screen centre is CENTRE * SCALE

function paint(fn: (c: Ctx2D) => void): Uint8ClampedArray {
  const canvas = createCanvas(SIZE, SIZE);
  const c = canvas.getContext('2d');
  c.imageSmoothingEnabled = false;
  c.scale(SCALE, SCALE);
  fn(c as unknown as Ctx2D);
  return c.getImageData(0, 0, SIZE, SIZE).data as unknown as Uint8ClampedArray;
}

const painted = (d: Uint8ClampedArray): number => {
  let n = 0;
  for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++;
  return n;
};

describe('spiderArt', () => {
  it('drawWeb paints something and stays inside the circle', () => {
    const r = 12;
    const d = paint((c) => drawWeb(c, CENTRE, CENTRE, r, 3.7));
    expect(painted(d)).toBeGreaterThan(150);
    let far = 0;
    for (let y = 0; y < SIZE; y++) {
      for (let x = 0; x < SIZE; x++) {
        if (d[(y * SIZE + x) * 4 + 3] === 0) continue;
        if (Math.hypot(x + 0.5 - CENTRE * SCALE, y + 0.5 - CENTRE * SCALE) / SCALE > r + 1) far++;
      }
    }
    expect(far).toBe(0);
  });

  it('drawWeb is light and semi-transparent', () => {
    const d = paint((c) => drawWeb(c, CENTRE, CENTRE, 12, 0));
    let checked = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] === 0) continue;
      checked++;
      expect(d[i]).toBeGreaterThan(200);
      expect(d[i + 3]).toBeLessThan(200);
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('drawWeb hangs drops of dew on the threads: a few brighter, more opaque pixels', () => {
    const d = paint((c) => drawWeb(c, CENTRE, CENTRE, 12, 0));
    let thread = 0;
    let dew = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] === 0) continue;
      if (d[i + 3] > 140) dew++;
      else thread++;
    }
    expect(dew).toBeGreaterThan(5);
    expect(dew).toBeLessThan(thread / 8);
  });

  it('drawWeb threads are one fine pixel thin: a quarter of an art pixel', () => {
    // along the horizontal line through a point half way out, no run of painted pixels is longer than a crossing or two
    const d = paint((c) => drawWeb(c, CENTRE, CENTRE, 12, 0));
    const y = CENTRE * SCALE - 30;
    let run = 0;
    let longest = 0;
    for (let x = 0; x < SIZE; x++) {
      run = d[(y * SIZE + x) * 4 + 3] > 0 ? run + 1 : 0;
      longest = Math.max(longest, run);
    }
    expect(longest).toBeGreaterThan(0);
    expect(longest).toBeLessThanOrEqual(8);
  });

  it('drawSpider is not blank and differs from the web', () => {
    const sprite = new SpiderSprite((w, h) => createCanvas(w, h) as unknown as CanvasLike);
    const s = paint((c) => drawSpider(c, CENTRE, CENTRE, sprite));
    const w = paint((c) => drawWeb(c, CENTRE, CENTRE, 12, 0));
    expect(painted(s)).toBeGreaterThan(600); // 15 x 9 art px of body and legs on the fine grid
    expect(Array.from(s)).not.toEqual(Array.from(w));
    // a dark body pixel in the middle
    const mid = (CENTRE * SCALE * SIZE + CENTRE * SCALE) * 4;
    expect(Math.max(s[mid], s[mid + 1], s[mid + 2])).toBeLessThan(60);
    expect(s[mid + 3]).toBe(255);
  });

  it('the spider has eight jointed legs, eyes and a dark red mark on its back, and its body stays black', () => {
    const R = spiderPixels();
    const at = (x: number, y: number): number[] => R.get(x, y);
    // opaque dark body in the middle
    expect(at(0, 0)[3]).toBe(255);
    expect(Math.max(...at(0, 0).slice(0, 3))).toBeLessThan(45);
    let red = 0;
    let eyes = 0;
    let solid = 0;
    const cols = new Set<number>();
    for (let y = -R.oy; y < R.h - R.oy; y++) {
      for (let x = -R.ox; x < R.w - R.ox; x++) {
        const [r, g, , a] = at(x, y);
        if (a !== 255) continue;
        solid++;
        cols.add(x);
        if (r > 90 && r > g * 1.8 && r < 160) red++;
        if (r > 200 && g > 190) eyes++;
      }
    }
    expect(red, 'dark red chevrons').toBeGreaterThan(10);
    expect(eyes, 'two bright eyes').toBe(2);
    // the legs spread about 15 art px wide (60 fine px)
    expect(Math.max(...cols) - Math.min(...cols)).toBeGreaterThan(50);
    expect(Math.max(...cols) - Math.min(...cols)).toBeLessThan(66);
    // the picture is symmetric left to right in its solid outline (legs mirrored)
    expect(Math.abs(Math.max(...cols) + Math.min(...cols))).toBeLessThanOrEqual(2);
    expect(solid).toBeGreaterThan(450);
  });
});
