import { describe, expect, it } from 'vitest';
import {
  ACID_RED_RGBA,
  ACID_RGBA,
  ANT_CENTER,
  ANT_COLOURS,
  ANT_DIRS,
  ANT_FRAMES,
  ANT_RGBA,
  ANT_SIZE,
  antDirection,
  antPixels,
  C_BODY,
  C_CRUMB,
  C_CRUMB_HIGH,
  C_CRUMB_SHADE,
  C_EYE,
  C_GLINT,
  C_HIGH,
  C_LEG,
  C_MID,
  C_RIM,
  C_SHADE,
  C_SHADOW,
  C_SHADOW_SOFT,
  C_TIP,
  CALLOW_RGBA,
  MAJOR_ANT_CENTER,
  MAJOR_ANT_SIZE,
  RED_RGBA,
  SELECTED_RGBA,
} from './antArt';

const N = ANT_SIZE;
const at = (p: Uint8Array, x: number, y: number): number => (x < 0 || y < 0 || x >= N || y >= N ? 0 : p[y * N + x]);
const solid = (v: number): boolean => v !== 0 && v !== C_SHADOW && v !== C_SHADOW_SOFT;
/** Chitin of the solid body parts (every tone of the lit ramp, the segment grooves and the eyes). */
const BODY = new Set([C_BODY, C_HIGH, C_SHADE, C_MID, C_GLINT, C_RIM, C_EYE]);
const isBody = (v: number): boolean => BODY.has(v);
const isCrumb = (v: number): boolean => v === C_CRUMB || v === C_CRUMB_SHADE || v === C_CRUMB_HIGH;
const isThin = (v: number): boolean => v === C_LEG || v === C_TIP;
const isShadow = (v: number): boolean => v === C_SHADOW || v === C_SHADOW_SOFT;
/** What a pixel is, whatever its shade: 0 nothing, 1 body, 2 thin part, 3 crumb, 4 shadow. */
const kind = (v: number): number => (isBody(v) ? 1 : isThin(v) ? 2 : isCrumb(v) ? 3 : isShadow(v) ? 4 : 0);
/** The same without the shadow. */
const shape = (v: number): number => (solid(v) ? kind(v) : 0);
const ALL: [number, number, boolean][] = [];
for (const carrying of [false, true]) for (let f = 0; f < ANT_FRAMES; f++) for (let k = 0; k < ANT_DIRS; k++) ALL.push([k, f, carrying]);

function hash(p: Uint8Array): number {
  let h = 2166136261;
  for (const v of p) h = Math.imul(h ^ v, 16777619) >>> 0;
  return h;
}
const count = (p: Uint8Array): number => p.reduce((n, v) => n + (solid(v) ? 1 : 0), 0);

describe('antDirection', () => {
  it('maps headings (0 = right, positive = down) to 16 sectors of 22.5 degrees', () => {
    expect(antDirection(0)).toBe(0);
    expect(antDirection(Math.PI / 2)).toBe(4);
    expect(antDirection(Math.PI)).toBe(8);
    expect(antDirection(-Math.PI / 2)).toBe(12);
    expect(antDirection(-Math.PI)).toBe(8);
    expect(antDirection(Math.PI / 8)).toBe(1);
    expect(antDirection(Math.PI / 16 - 0.001)).toBe(0);
    expect(antDirection(Math.PI / 16 + 0.001)).toBe(1);
    expect(antDirection(-0.001)).toBe(0);
    expect(antDirection(Math.PI * 2 + 0.01)).toBe(0);
    expect(antDirection(-100)).toBeGreaterThanOrEqual(0);
    expect(antDirection(-100)).toBeLessThan(16);
    expect(antDirection(NaN)).toBe(0);
  });
});

describe('ant sprite pixels', () => {
  it('has 16 directions x 4 frames on a 49x49 fine-pixel grid', () => {
    expect(ANT_DIRS).toBe(16);
    expect(ANT_FRAMES).toBe(4);
    expect(ANT_SIZE).toBe(49);
    expect(ANT_CENTER).toBe(24);
    expect(antPixels(0, 0, false)).toHaveLength(49 * 49);
  });

  it('facing right the worker is about 28 fine px long and 14 - 19 tall (the same size on screen as the old 14 x 9 one)', () => {
    for (let f = 0; f < ANT_FRAMES; f++) {
      const p = antPixels(0, f, false);
      let x0 = N;
      let x1 = -1;
      let y0 = N;
      let y1 = -1;
      for (let y = 0; y < N; y++) {
        for (let x = 0; x < N; x++) {
          if (!solid(at(p, x, y))) continue;
          x0 = Math.min(x0, x);
          x1 = Math.max(x1, x);
          y0 = Math.min(y0, y);
          y1 = Math.max(y1, y);
        }
      }
      expect(x1 - x0 + 1, `frame ${f} length`).toBeGreaterThanOrEqual(26);
      expect(x1 - x0 + 1, `frame ${f} length`).toBeLessThanOrEqual(30);
      expect(y1 - y0 + 1, `frame ${f} height`).toBeGreaterThanOrEqual(14);
      expect(y1 - y0 + 1, `frame ${f} height`).toBeLessThanOrEqual(19);
    }
  });

  it('every palette table has an entry for every colour index, with the crumb and the shadows shared', () => {
    for (const pal of [ANT_RGBA, SELECTED_RGBA, ACID_RGBA, ACID_RED_RGBA, RED_RGBA, CALLOW_RGBA]) {
      expect(pal).toHaveLength(ANT_COLOURS);
      expect(pal[0][3]).toBe(0);
      for (const i of [C_CRUMB, C_CRUMB_SHADE, C_CRUMB_HIGH, C_SHADOW, C_SHADOW_SOFT]) expect(pal[i]).toEqual(ANT_RGBA[i]);
      const lum = (i: number): number => pal[i][0] * 0.3 + pal[i][1] * 0.6 + pal[i][2] * 0.1;
      // the lit ramp runs from the rim up to the glint; eyes and feet are the darkest tones
      expect(lum(C_RIM)).toBeLessThan(lum(C_BODY));
      expect(lum(C_BODY)).toBeLessThan(lum(C_MID));
      expect(lum(C_MID)).toBeLessThan(lum(C_HIGH));
      expect(lum(C_HIGH)).toBeLessThan(lum(C_GLINT));
      expect(lum(C_EYE)).toBeLessThan(lum(C_RIM));
      expect(lum(C_TIP)).toBeLessThan(lum(C_LEG));
    }
    expect(ANT_RGBA[C_SHADOW_SOFT][3]).toBeLessThan(ANT_RGBA[C_SHADOW][3]);
  });

  it('every variant paints between 150 and 330 solid pixels, and stays inside the grid with a margin', () => {
    for (const [k, f, c] of ALL) {
      const p = antPixels(k, f, c);
      const n = count(p);
      expect(n, `dir ${k} frame ${f} carry ${c}`).toBeGreaterThanOrEqual(150);
      expect(n, `dir ${k} frame ${f} carry ${c}`).toBeLessThanOrEqual(330);
      for (let i = 0; i < N; i++) {
        for (const e of [0, N - 1]) {
          expect(solid(at(p, i, e)) || solid(at(p, e, i)), `edge dir ${k} frame ${f}`).toBe(false);
        }
      }
    }
  });

  it('only uses the black palette (+ crumb only when carrying, + soft shadow)', () => {
    for (const [k, f, c] of ALL) {
      const p = antPixels(k, f, c);
      let crumbs = 0;
      for (const v of p) {
        expect(v >= 0 && v < ANT_COLOURS, `value ${v}`).toBe(true);
        if (isCrumb(v)) crumbs++;
      }
      if (c) expect(crumbs, `dir ${k} frame ${f}`).toBeGreaterThanOrEqual(18);
      else expect(crumbs).toBe(0);
    }
  });

  it('left-facing has the exact mirror-image shape of right-facing (dir k vs 8 - k); only the shading differs', () => {
    for (const carrying of [false, true]) {
      for (let f = 0; f < ANT_FRAMES; f++) {
        for (let k = 0; k < ANT_DIRS; k++) {
          const a = antPixels(k, f, carrying);
          const b = antPixels((8 - k + ANT_DIRS) % ANT_DIRS, f, carrying);
          let diff = 0;
          for (let y = 0; y < N; y++) {
            for (let x = 0; x < N; x++) {
              // the light stays at the upper left of the screen, so the tones (and the side the shadow falls to) are not
              // mirrored: compare what each pixel is, not its shade
              const u = shape(at(a, x, y));
              const w = shape(at(b, N - 1 - x, y));
              if (u !== w && !(k % 8 === 4 && (u === 2 || w === 2))) diff++;
            }
          }
          // (The shadow falls to the lower right in both, so it is left out. Straight up / down - dir 4, 12 - is its own
          // mirror direction, but the tripod gait is not left/right symmetric there, so legs and antennae are left out
          // of that comparison.)
          expect(diff, `dir ${k} frame ${f}`).toBe(0);
        }
      }
    }
  });

  it('down (dir 4) and up (dir 12) are quarter turns of right (dir 0), within a few pixels', () => {
    const c = ANT_CENTER;
    for (let f = 0; f < ANT_FRAMES; f++) {
      for (const carrying of [false, true]) {
        const right = antPixels(0, f, carrying);
        for (const [dir, turn] of [
          [4, 1],
          [12, -1],
        ] as const) {
          const got = antPixels(dir, f, carrying);
          let diff = 0;
          for (let y = 0; y < N; y++) {
            for (let x = 0; x < N; x++) {
              // rotate the right-facing pixel (x, y) by turn * 90 degrees (positive = clockwise on screen) about the centre
              const dx = x - c;
              const dy = y - c;
              const rx = c - turn * dy;
              const ry = c + turn * dx;
              if (solid(at(right, x, y)) !== solid(at(got, rx, ry))) diff++;
            }
          }
          expect(diff, `dir ${dir} frame ${f}`).toBeLessThanOrEqual(4);
        }
      }
    }
  });

  it('a pixel is never isolated and has no one-pixel holes (reads as one solid ant)', () => {
    for (const [k, f, c] of ALL) {
      const p = antPixels(k, f, c);
      for (let y = 1; y < N - 1; y++) {
        for (let x = 1; x < N - 1; x++) {
          const v = at(p, x, y);
          const n4 = [at(p, x - 1, y), at(p, x + 1, y), at(p, x, y - 1), at(p, x, y + 1)].filter(solid).length;
          if (solid(v)) {
            let n8 = n4;
            for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) if (solid(at(p, x + dx, y + dy))) n8++;
            expect(n8, `isolated pixel dir ${k} frame ${f} at ${x},${y}`).toBeGreaterThan(0);
          } else {
            const nb = [at(p, x - 1, y), at(p, x + 1, y), at(p, x, y - 1), at(p, x, y + 1)].filter(isBody).length;
            expect(nb, `hole dir ${k} frame ${f} at ${x},${y}`).toBeLessThan(3);
          }
        }
      }
    }
  });

  it('is one 8-connected blob (legs and antennae stay attached) in every variant', () => {
    for (const [k, f, c] of ALL) {
      const p = antPixels(k, f, c);
      const seen = new Uint8Array(N * N);
      const stack: number[] = [];
      let total = 0;
      for (let i = 0; i < N * N; i++) if (solid(p[i])) total++;
      const start = ANT_CENTER * N + ANT_CENTER;
      expect(solid(p[start]), `centre dir ${k}`).toBe(true);
      stack.push(start);
      seen[start] = 1;
      let reached = 0;
      while (stack.length) {
        const i = stack.pop()!;
        reached++;
        const x = i % N;
        const y = (i / N) | 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const j = (y + dy) * N + x + dx;
            if (x + dx < 0 || x + dx >= N || y + dy < 0 || y + dy >= N || seen[j] || !solid(p[j])) continue;
            seen[j] = 1;
            stack.push(j);
          }
        }
      }
      expect(reached, `dir ${k} frame ${f} carry ${c}`).toBe(total);
    }
  });

  it('the 4 frames differ (at least 3 distinct) in every direction and the body mass stays within +-2 pixels', () => {
    for (let k = 0; k < ANT_DIRS; k++) {
      for (const carrying of [false, true]) {
        const frames = Array.from({ length: ANT_FRAMES }, (_, f) => antPixels(k, f, carrying));
        expect(new Set(frames.map(hash)).size, `dir ${k}`).toBeGreaterThanOrEqual(3);
        // body mass (gaster, thorax, head) is constant: legs and antennae only move around it
        const mass = frames.map((p) => p.reduce((n, v) => n + (isBody(v) ? 1 : 0), 0));
        expect(Math.max(...mass) - Math.min(...mass), `dir ${k} body: ${mass}`).toBeLessThanOrEqual(2);
        // ...and the whole ant (legs included) does not visibly swell or shrink either
        const counts = frames.map(count);
        expect(Math.max(...counts) - Math.min(...counts), `dir ${k}: ${counts}`).toBeLessThanOrEqual(16);
      }
    }
  });

  it('the legs swap in an alternating tripod gait: frames 0 and 2 are different poses, 1 and 3 are transitions', () => {
    // facing right the six legs live left and right of the body axis; the tripod groups swap forward/back
    const f0 = antPixels(0, 0, false);
    const f2 = antPixels(0, 2, false);
    let diff = 0;
    for (let i = 0; i < f0.length; i++) if (solid(f0[i]) !== solid(f2[i])) diff++;
    expect(diff).toBeGreaterThanOrEqual(12);
  });

  it('the carried crumb is on the head side for each of the 16 directions', () => {
    for (let k = 0; k < ANT_DIRS; k++) {
      for (let f = 0; f < ANT_FRAMES; f++) {
        const p = antPixels(k, f, true);
        const a = (k * Math.PI) / 8;
        const hx = ANT_CENTER + Math.cos(a) * 6;
        const hy = ANT_CENTER + Math.sin(a) * 6;
        const bx = ANT_CENTER - Math.cos(a) * 10;
        const by = ANT_CENTER - Math.sin(a) * 10;
        let sx = 0;
        let sy = 0;
        let n = 0;
        for (let y = 0; y < N; y++) {
          for (let x = 0; x < N; x++) {
            if (!isCrumb(at(p, x, y))) continue;
            sx += x;
            sy += y;
            n++;
          }
        }
        expect(n).toBeGreaterThanOrEqual(18);
        expect(n).toBeLessThanOrEqual(34); // about 4 x 6 fine pixels with rounded corners, a little more on the diagonals
        const cx = sx / n;
        const cy = sy / n;
        expect(Math.hypot(cx - hx, cy - hy), `dir ${k} frame ${f}`).toBeLessThan(Math.hypot(cx - bx, cy - by));
      }
    }
  });

  it('the sheen stays at the upper left of the screen in every direction', () => {
    for (const major of [false, true]) {
      const M = major ? MAJOR_ANT_SIZE : ANT_SIZE;
      for (let k = 0; k < ANT_DIRS; k++) {
        const p = antPixels(k, 0, false, major);
        // a lit pixel has more body towards the lower right of it than towards the upper left
        let good = 0;
        let bad = 0;
        for (let y = 2; y < M - 2; y++) {
          for (let x = 2; x < M - 2; x++) {
            const v = p[y * M + x];
            if (v !== C_GLINT && v !== C_HIGH) continue;
            let towards = 0;
            let away = 0;
            for (let d = 1; d <= 2; d++) {
              if (isBody(p[(y - d) * M + x - d])) towards++;
              if (isBody(p[(y + d) * M + x + d])) away++;
            }
            if (towards === away) continue;
            if (away > towards) good++;
            else bad++;
          }
        }
        expect(good, `dir ${k} major ${major}: ${good} vs ${bad}`).toBeGreaterThan(bad * 3);
      }
    }
  });

  it('is deterministic and the variants are cached copies of the same data', () => {
    expect(hash(antPixels(5, 2, true))).toBe(hash(antPixels(5, 2, true)));
    expect(hash(antPixels(5, 2, true))).not.toBe(hash(antPixels(5, 2, false)));
    expect(hash(antPixels(0, 0, false))).not.toBe(hash(antPixels(4, 0, false)));
  });
});

describe('major ant art', () => {
  const M = MAJOR_ANT_SIZE;
  const count = (p: Uint8Array): number => p.reduce((n, v) => n + (solid(v) ? 1 : 0), 0);
  it('is its own larger sprite: every variant has M x M pixels and more solid pixels than the worker', () => {
    for (const [k, f, carrying] of ALL) {
      const m = antPixels(k, f, carrying, true);
      expect(m.length).toBe(M * M);
      expect(count(m)).toBeGreaterThan(count(antPixels(k, f, carrying)) * 1.8);
    }
  });
  it('keeps clear of the edge of its sprite, so nothing is cut off at any angle', () => {
    for (const [k, f, carrying] of ALL) {
      const m = antPixels(k, f, carrying, true);
      for (let i = 0; i < M; i++) for (const e of [0, M - 1]) expect(solid(m[e * M + i]) || solid(m[i * M + e])).toBe(false);
    }
  });
  it('has the head, thorax and abdomen as one connected body facing right, jaws included', () => {
    const m = antPixels(0, 0, false, true);
    const c = MAJOR_ANT_CENTER;
    for (let dx = -22; dx <= 17; dx++) expect(solid(m[c * M + c + dx]), `dx ${dx}`).toBe(true);
    // the open mandibles reach beyond the head on both sides of the axis, with a gap between their tips
    for (const side of [-1, 1]) {
      let beyond = 0;
      for (let dx = 19; dx <= 23; dx++) for (let dy = 1; dy <= 6; dy++) if (solid(m[(c + dy * side) * M + c + dx])) beyond++;
      expect(beyond, `side ${side}`).toBeGreaterThanOrEqual(6);
    }
    expect(solid(m[c * M + c + 21])).toBe(false);
  });
  it('is about 44 fine px long facing right (the same size on screen as the old 22 px one)', () => {
    const m = antPixels(0, 0, false, true);
    let x0 = M;
    let x1 = -1;
    for (let y = 0; y < M; y++) {
      for (let x = 0; x < M; x++) {
        if (!solid(m[y * M + x])) continue;
        x0 = Math.min(x0, x);
        x1 = Math.max(x1, x);
      }
    }
    expect(MAJOR_ANT_SIZE).toBe(61);
    expect(MAJOR_ANT_CENTER).toBe(30);
    expect(x1 - x0 + 1).toBeGreaterThanOrEqual(40);
    expect(x1 - x0 + 1).toBeLessThanOrEqual(52);
  });
  it('left-facing views mirror the shape of the right-facing ones (the shadow aside)', () => {
    const a = antPixels(3, 1, true, true);
    const b = antPixels(5, 1, true, true);
    for (let y = 0; y < M; y++) for (let x = 0; x < M; x++) expect(shape(b[y * M + (M - 1 - x)])).toBe(shape(a[y * M + x]));
  });
});
