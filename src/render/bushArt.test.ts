import { describe, expect, it } from 'vitest';
import { aphidPixels, BUSH_H, BUSH_W, bushPixels } from './bushArt';
import { FINE } from './fine';

describe('bushPixels', () => {
  const px = bushPixels();
  const at = (x: number, y: number): number[] => Array.from(px.slice((y * BUSH_W + x) * 4, (y * BUSH_W + x) * 4 + 4));

  it('is deterministic', () => {
    expect(Array.from(bushPixels().slice(0, 4000))).toEqual(Array.from(px.slice(0, 4000)));
  });

  it('is a leafy green bush: opaque green in the middle, transparent in the corners, lighter on top than at the bottom', () => {
    const mid = at(BUSH_W / 2, Math.round(BUSH_H * 0.46));
    expect(mid[3]).toBe(255);
    expect(mid[1]).toBeGreaterThan(mid[0]); // green, not red
    expect(mid[1]).toBeGreaterThan(mid[2]);
    expect(at(2, 2)[3]).toBe(0);
    expect(at(BUSH_W - 3, BUSH_H - 3)[3]).toBe(0);
    const lum = (y: number): number => {
      let s = 0;
      let n = 0;
      for (let x = BUSH_W / 2 - 60; x < BUSH_W / 2 + 60; x++) {
        const p = at(x, y);
        if (p[3] === 255) { s += p[1]; n++; }
      }
      return n ? s / n : 0;
    };
    expect(lum(Math.round(BUSH_H * 0.22))).toBeGreaterThan(lum(Math.round(BUSH_H * 0.78)) + 15);
  });

  it('has varied leaf shades (not a flat fill)', () => {
    const shades = new Set<number>();
    for (let x = BUSH_W / 2 - 40; x < BUSH_W / 2 + 40; x++) shades.add(at(x, Math.round(BUSH_H * 0.4))[1]);
    expect(shades.size).toBeGreaterThan(4);
  });

  it('is drawn on the fine grid: 340 x 300 art px', () => {
    expect([BUSH_W, BUSH_H]).toEqual([340 * FINE, 300 * FINE]);
    expect(px.length).toBe(BUSH_W * BUSH_H * 4);
  });

  it('the foliage is layered: single leaves a few pixels across, deep shade between them, a paler midrib on many', () => {
    // a 40 x 40 art px window in the sunlit upper middle of the bush
    const x0 = BUSH_W / 2 - 20 * FINE;
    const y0 = Math.round(BUSH_H * 0.3);
    const tones = new Map<number, number>();
    let runs = 0;
    let len = 0;
    for (let y = y0; y < y0 + 40 * FINE; y++) {
      let prev = -1;
      let run = 0;
      for (let x = x0; x < x0 + 40 * FINE; x++) {
        const g = at(x, y)[1];
        tones.set(g, (tones.get(g) ?? 0) + 1);
        if (g === prev) run++;
        else {
          if (run > 0) {
            runs++;
            len += run;
          }
          run = 1;
          prev = g;
        }
      }
    }
    // many greens, from the shade inside the bush to lit leaves
    expect(tones.size).toBeGreaterThanOrEqual(9);
    const sorted = [...tones.keys()].sort((a, b) => a - b);
    expect(sorted[sorted.length - 1] - sorted[0]).toBeGreaterThan(80);
    // flat runs of one shade are short (leaf detail, not big flat blobs): well under the 3 art px of an old leaf cell
    expect(len / runs).toBeLessThan(2 * FINE);
    expect(len / runs).toBeGreaterThan(1.2);
  });
});

describe('aphidPixels', () => {
  const count = (R: ReturnType<typeof aphidPixels>, test: (r: number, g: number, b: number, x: number, y: number) => boolean): number => {
    let n = 0;
    for (let y = -R.oy; y < R.h - R.oy; y++) {
      for (let x = -R.ox; x < R.w - R.ox; x++) {
        const [r, g, b, a] = R.get(x, y);
        if (a === 255 && test(r, g, b, x, y)) n++;
      }
    }
    return n;
  };

  it('is a light green pear about 12 x 8 art px, wider at the rear than at the head', () => {
    const R = aphidPixels(1);
    const body = (r: number, g: number, b: number): boolean => g > 140 && g > r && g > b + 60;
    const b = { x0: 99, x1: -99, y0: 99, y1: -99 };
    count(R, (r, g, bl, x, y) => {
      if (!body(r, g, bl)) return false;
      b.x0 = Math.min(b.x0, x);
      b.x1 = Math.max(b.x1, x);
      b.y0 = Math.min(b.y0, y);
      b.y1 = Math.max(b.y1, y);
      return true;
    });
    expect((b.x1 - b.x0 + 1) / FINE).toBeGreaterThan(9.5);
    expect((b.x1 - b.x0 + 1) / FINE).toBeLessThanOrEqual(12);
    expect((b.y1 - b.y0 + 1) / FINE).toBeGreaterThan(5);
    expect((b.y1 - b.y0 + 1) / FINE).toBeLessThanOrEqual(8);
    // the centre is body; the rear half (x > 0, head to the left) holds more body than the front half
    expect(R.get(0, 0)[3]).toBe(255);
    const rear = count(R, (r, g, bl, x) => body(r, g, bl) && x > 2);
    const front = count(R, (r, g, bl, x) => body(r, g, bl) && x < -2);
    expect(rear).toBeGreaterThan(front * 1.2);
  });

  it('has dark legs sticking out on both sides and two dark eyes at the head end; the other facing is its mirror image', () => {
    const L = aphidPixels(1);
    const dark = (r: number, g: number, b: number): boolean => r + g + b < 200;
    expect(count(L, (r, g, b, _x, y) => dark(r, g, b) && y < -3.2 * FINE)).toBeGreaterThan(6); // legs above
    expect(count(L, (r, g, b, _x, y) => dark(r, g, b) && y > 3.2 * FINE)).toBeGreaterThan(6); // legs below
    const eyes = (R: typeof L, left: boolean): number => count(R, (r, g, b, x) => r < 80 && g < 60 && b < 40 && (left ? x < -4 * FINE : x > 4 * FINE));
    expect(eyes(L, true)).toBeGreaterThanOrEqual(2);
    expect(eyes(L, false)).toBe(0);
    const Rt = aphidPixels(-1);
    expect(eyes(Rt, false)).toBeGreaterThanOrEqual(2);
    expect(eyes(Rt, true)).toBe(0);
    expect(count(Rt, () => true)).toBeGreaterThan(count(L, () => true) * 0.97);
    expect(count(Rt, () => true)).toBeLessThan(count(L, () => true) * 1.03);
  });
});
