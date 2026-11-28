import { createCanvas } from '@napi-rs/canvas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { World, type Ant } from '../sim/world';
import { ANT_SIZE, MAJOR_ANT_SIZE } from './antArt';
import {
  ACCENT_H, chamberPixels, drawText, GLYPH_H, GLYPH_W, groundLine, LARVA_FRAMES, LARVA_GROW, LARVA_SIZE, LARVA_VARIANTS, larvaRaster,
  NEST_FINE, NO_TINT, textWidth, tunnelBounds, tunnelPixels,
} from './nestArt';
import { MOUTH_RISE, nestAntPose } from './nestChoreo';
import { DIG_S, MAX_DRAWN_NEST_ANTS, MAX_STANDERS, nestHud, nestZoom, UndergroundView } from './underground';
import type { CanvasLike } from './terrainRender';
import { insideChamber, nestLayout, type NestLayout } from './nestLayout';

const make = (w: number, h: number): CanvasLike => createCanvas(w, h) as unknown as CanvasLike;

beforeEach(() => vi.stubGlobal('window', { devicePixelRatio: 1, innerWidth: 640, innerHeight: 400 }));
afterEach(() => vi.unstubAllGlobals());

/** A colony of surface ants with the given stock (the nest was sized for it) and number of queens. */
function colony(ants: number, stock: number, queens = 1, seed = 5): World {
  const w = World.create(seed);
  for (let i = 0; i < ants; i++) w.spawnAnt();
  setStock(w, stock);
  w.totalDelivered = (queens - 1) * 100;
  return w;
}

/** Sets the stock and lets the nest peaks follow (the simulation does it every step). */
function setStock(w: World, stock: number): void {
  w.stock = stock;
  w.peakStock = Math.max(w.peakStock, stock);
  w.peakLarvae = Math.max(w.peakLarvae, w.larvae);
}

function setup(world: World, cw = 640, ch = 400) {
  const canvas = createCanvas(1, 1);
  Object.assign(canvas, { clientWidth: cw, clientHeight: ch });
  const view = new UndergroundView(canvas as unknown as HTMLCanvasElement, world, make);
  const settle = (frames = 60): void => {
    for (let i = 0; i < frames; i++) view.draw(0.05);
  };
  const pixels = (): Uint8ClampedArray => {
    const c = canvas.getContext('2d');
    return c.getImageData(0, 0, canvas.width, canvas.height).data as unknown as Uint8ClampedArray;
  };
  /** Counts pixels matching `test` inside the target box of a chamber (device pixels). */
  const count = (id: string, test: (r: number, g: number, b: number) => boolean, from: NestLayout = view.currentLayout!): number => {
    const ch = from.chambers.find((x) => x.id === id)!;
    const m = view.metrics;
    const x0 = Math.max(0, Math.floor(m.ox + (ch.cx - ch.rx) * m.zoom));
    const x1 = Math.min(canvas.width, Math.ceil(m.ox + (ch.cx + ch.rx) * m.zoom));
    const y0 = Math.max(0, Math.floor(m.oy + (ch.cy - ch.ry) * m.zoom));
    const y1 = Math.min(canvas.height, Math.ceil(m.oy + (ch.cy + ch.ry) * m.zoom));
    const d = pixels();
    let n = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * canvas.width + x) * 4;
        if (test(d[i], d[i + 1], d[i + 2])) n++;
      }
    }
    return n;
  };
  return { canvas, view, settle, pixels, count };
}

const cream = (r: number, g: number, b: number): boolean => r > 215 && g > 200 && b > 150 && b < 215;
const crumb = (r: number, g: number, b: number): boolean => (r > 215 && g > 205 && b > 190) || (r > 160 && g < 100 && b < 75);
const black = (r: number, g: number, b: number): boolean => r < 70 && g < 55 && b < 45;
/** Pale food under the dark corner of the vignette (nothing of the soil or of a chamber is that light). */
const dimCrumb = (r: number, g: number, b: number): boolean => r > 165 && g > 155 && b > 135;

const pixelDiff = (a: Uint8ClampedArray, b: Uint8ClampedArray): number => {
  let n = 0;
  for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 30) n++;
  return n;
};

describe('UndergroundView pictures', () => {
  it('paints a non-empty picture, scaled by an integer zoom and centred', () => {
    const t = setup(colony(1, 10));
    t.settle(3);
    // 640 x 400 -> zoom 2: one device pixel per scene pixel (the scene is NEST_FINE times finer than the layout)
    expect(t.view.metrics.zoom).toBe(2);
    expect(t.view.metrics.zoom / NEST_FINE).toBe(1);
    expect(t.view.metrics.ox).toBe(0);
    const d = t.pixels();
    const colours = new Set<number>();
    for (let i = 0; i < d.length; i += 4 * 97) colours.add((d[i] << 16) | (d[i + 1] << 8) | d[i + 2]);
    expect(colours.size).toBeGreaterThan(15);
    // 1280 x 800 -> zoom 4 (2 x 2 device pixels per scene pixel); a wider window centres the picture
    const w = setup(colony(1, 10), 1500, 900);
    w.settle(2);
    expect(w.view.metrics.zoom).toBe(4);
    expect(w.view.metrics.ox).toBe(110);
    expect(w.view.metrics.oy).toBe(50);
  });

  it('is deterministic', () => {
    const a = setup(colony(5, 25, 2));
    const b = setup(colony(5, 25, 2));
    a.settle(5);
    b.settle(5);
    expect(pixelDiff(a.pixels(), b.pixels())).toBe(0);
  });

  it('looks different for different colonies (seed) and the same for the same one', () => {
    const a = setup(colony(2, 30, 2, 5));
    const b = setup(colony(2, 30, 2, 6));
    a.settle(4);
    b.settle(4);
    expect(pixelDiff(a.pixels(), b.pixels())).toBeGreaterThan(3000);
  });

  it('more larvae paint more cream pixels in the larvae chamber', () => {
    const few = setup(colony(1, 10));
    const many = setup(colony(1, 150));
    few.settle();
    many.settle();
    const a = few.count('larvae0', cream);
    const b = many.count('larvae0', cream);
    expect(a).toBeGreaterThan(0);
    expect(b).toBeGreaterThan(a * 2);
  });

  it('more stock paints more crumb pixels in the pantry', () => {
    const little = setup(colony(1, 5));
    const lots = setup(colony(1, 24));
    little.settle();
    lots.settle();
    const a = little.count('pantry0', crumb);
    const b = lots.count('pantry0', crumb);
    expect(a).toBeGreaterThan(0);
    expect(b).toBeGreaterThan(a * 2);
    const none = setup(colony(1, 0));
    none.settle();
    expect(none.count('pantry0', crumb)).toBe(0);
  });

  it('several pantries each hold their own share of the stock: crumbs in more than one chamber, the first one filled first', () => {
    const t = setup(colony(1, 70));
    t.settle();
    const l = t.view.currentLayout!;
    expect(l.chambers.filter((c) => c.kind === 'pantry')).toHaveLength(3);
    const counts = [0, 1, 2].map((i) => t.count(`pantry${i}`, crumb));
    expect(counts[0]).toBeGreaterThan(20);
    expect(counts[1]).toBeGreaterThan(20);
    expect(counts[2]).toBeGreaterThan(0);
    expect(counts[0]).toBeGreaterThanOrEqual(counts[2]);
  });

  it('larvae are spread over the larvae chambers, the first one filling first', () => {
    const t = setup(colony(1, 70)); // 14 larvae: 10 + 4
    t.settle();
    expect(t.view.currentLayout!.chambers.filter((c) => c.kind === 'larvae')).toHaveLength(2);
    const a = t.count('larvae0', cream);
    const b = t.count('larvae1', cream);
    expect(a).toBeGreaterThan(b);
    expect(b).toBeGreaterThan(0);
  });

  it('two queens paint a second queen chamber with a queen in it (each queen has her own chamber)', () => {
    const one = setup(colony(2, 10, 1));
    const two = setup(colony(2, 10, 2));
    one.settle();
    two.settle();
    expect(two.view.currentLayout!.chambers.filter((c) => c.kind === 'queen')).toHaveLength(2);
    const ch = two.view.currentLayout!.chambers.find((c) => c.id === 'queen1')!;
    const m = two.view.metrics;
    const a = one.pixels();
    const b = two.pixels();
    let changed = 0;
    for (let y = Math.floor(m.oy + (ch.cy - ch.ry) * m.zoom); y < m.oy + (ch.cy + ch.ry) * m.zoom; y++) {
      for (let x = Math.floor(m.ox + (ch.cx - ch.rx) * m.zoom); x < m.ox + (ch.cx + ch.rx) * m.zoom; x++) {
        const i = (y * 640 + x) * 4;
        if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 30) changed++;
      }
    }
    expect(changed).toBeGreaterThan(800);
    expect(two.count('queen1', black)).toBeGreaterThan(150);
    expect(two.count('queen0', black)).toBeGreaterThan(150);
  });

  it('the loads change the picture: the same nest with more food in it looks different', () => {
    const a = setup(colony(5, 20));
    const b = setup(colony(5, 20));
    a.settle(3);
    b.settle(3);
    const w = (b.view as unknown as { world: World }).world;
    w.ants.length = 0;
    setStock(w, 20);
    w.stock = 5; // same peaks (same nest), less food now
    b.settle(60);
    expect(pixelDiff(a.pixels(), b.pixels())).toBeGreaterThan(40);
  });

  it('has no cosmetic carriers or walkers any more: nothing is drawn for a delivery or a new ant by itself', () => {
    const w = colony(3, 10);
    w.ants.forEach((a) => {
      a.state = 'wander'; // everybody on the surface
      delete a.nestKind;
    });
    const t = setup(w);
    t.settle(2);
    t.view.draw(0);
    const before = t.pixels();
    w.deliveryCount += 5;
    w.spawnAnt();
    w.ants[w.ants.length - 1].state = 'wander';
    t.view.draw(0);
    expect(t.view.walkerCount()).toBe(0);
    expect(pixelDiff(before, t.pixels())).toBe(0);
  });

  it('enter() snaps the chambers again and keeps drawing the ants that are inside', () => {
    const w = nestWorld([{ kind: 'hatch', timer: 20 }, { kind: 'nurse', timer: 0 }]);
    const t = setup(w);
    t.settle(2);
    t.view.enter();
    t.view.draw(0.05);
    expect(t.view.walkerCount()).toBe(2);
  });
});

/** A world with a started colony whose ants are all underground, one per entry (ids 1, 2, ...). */
function nestWorld(specs: { kind: 'hatch' | 'unload' | 'nurse'; timer: number }[], queens = 1, stock = 30): World {
  const w = colony(0, stock, queens);
  w.ants.length = 0;
  specs.forEach((s, i) => {
    w.ants.push({
      id: i + 1,
      x: 40,
      y: 150,
      heading: 0,
      state: 'nest',
      age: 0,
      carry: 0,
      targetFood: null,
      timer: s.timer,
      nestKind: s.kind,
      role: s.kind === 'nurse' ? 'nurse' : 'forager',
    } as Ant);
  });
  w.time = 12.3;
  return w;
}

describe('UndergroundView nest ants', () => {
  it('shows the real nest ants: the picture differs from the one with no ants inside, per ant', () => {
    const none = setup(nestWorld([]));
    none.settle(4);
    const base = none.pixels();
    let prev = 0;
    for (const n of [1, 3, 6]) {
      const specs = [
        { kind: 'nurse' as const, timer: 0 },
        { kind: 'nurse' as const, timer: 0 },
        { kind: 'hatch' as const, timer: 20 },
        { kind: 'unload' as const, timer: 3 },
        { kind: 'nurse' as const, timer: 0 },
        { kind: 'hatch' as const, timer: 3 },
      ].slice(0, n);
      const t = setup(nestWorld(specs));
      t.settle(4);
      const d = pixelDiff(base, t.pixels());
      expect(d, `n ${n}`).toBeGreaterThan(prev + 10);
      prev = d;
      expect(t.view.walkerCount()).toBe(n);
    }
  });

  it('underground draws a major larger than a normal ant', () => {
    const widths = (major: boolean): number[] => {
      const seen: number[] = [];
      const spy = (w: number, h: number): CanvasLike => {
        const cv = make(w, h);
        const get = cv.getContext.bind(cv) as (k: string) => any;
        (cv as any).getContext = (k: string) => {
          const ctx = get(k);
          if (w === ANT_SIZE && !ctx.__spied) {
            ctx.__spied = true;
          }
          const orig = ctx.drawImage.bind(ctx);
          if (!ctx.__wrapped) {
            ctx.__wrapped = true;
            ctx.drawImage = (img: { width: number }, ...a: number[]) => {
              if (img.width === ANT_SIZE || img.width === MAJOR_ANT_SIZE) seen.push(a.length >= 4 ? a[2] : img.width);
              return orig(img, ...a);
            };
          }
          return ctx;
        };
        return cv;
      };
      const w = nestWorld([{ kind: 'nurse', timer: 0 }]);
      if (major) w.ants[0].major = true;
      const canvas = createCanvas(1, 1);
      Object.assign(canvas, { clientWidth: 640, clientHeight: 400 });
      const view = new UndergroundView(canvas as unknown as HTMLCanvasElement, w, spy);
      view.draw(0.05);
      return seen;
    };
    const normal = widths(false);
    const major = widths(true);
    expect(normal.length).toBeGreaterThan(0);
    expect(Math.max(...normal)).toBe(ANT_SIZE);
    expect(Math.max(...major)).toBe(MAJOR_ANT_SIZE);
  });

  it('ants on the surface are not drawn underground', () => {
    const w = nestWorld([{ kind: 'nurse', timer: 0 }]);
    const t = setup(w);
    t.settle(3);
    const one = t.pixels();
    w.ants.push({ ...w.ants[0], id: 2, state: 'wander', nestKind: undefined, role: 'forager' } as Ant);
    w.ants.push({ ...w.ants[0], id: 3, state: 'carry', nestKind: undefined, role: 'forager', carry: 1 } as Ant);
    t.view.draw(0);
    expect(t.view.walkerCount()).toBe(1);
    expect(pixelDiff(one, t.pixels())).toBe(0);
  });

  it('draws at most 60 walkers (the first 60 by id) however many ants are inside', () => {
    const specs = Array.from({ length: 150 }, (_, i) => ({
      kind: (i % 3 === 0 ? 'nurse' : i % 3 === 1 ? 'hatch' : 'unload') as 'nurse' | 'hatch' | 'unload',
      timer: 3 + (i % 20),
    }));
    const w = nestWorld(specs, 8, 400);
    const t = setup(w);
    t.settle(3);
    expect(t.view.walkerCount()).toBe(MAX_DRAWN_NEST_ANTS);
    expect(MAX_DRAWN_NEST_ANTS).toBe(60);
    const sixty = t.pixels();
    w.ants.length = 60;
    t.view.draw(0);
    expect(pixelDiff(sixty, t.pixels())).toBe(0);
    // a 300 ant colony is still fast
    const many = nestWorld(Array.from({ length: 300 }, () => ({ kind: 'nurse' as const, timer: 0 })), 8, 500);
    const f = setup(many);
    f.settle(2);
    const t0 = performance.now();
    for (let i = 0; i < 30; i++) f.view.draw(1 / 30);
    expect(performance.now() - t0).toBeLessThan(3000);
  });

  it('draws at most 6 standing ants in a chamber, so a crowd does not hide the larvae', () => {
    const w = nestWorld(Array.from({ length: 30 }, () => ({ kind: 'hatch' as const, timer: 25 })), 1, 30);
    // every hatchling picks the only larvae chamber and stands or shuffles on its floor
    const t = setup(w);
    t.settle(4);
    let most = 0;
    for (let k = 0; k < 40; k++) {
      w.time += 0.37;
      t.view.draw(0);
      most = Math.max(most, t.view.standersIn('larvae0'));
      expect(t.view.standersIn('larvae0')).toBeLessThanOrEqual(MAX_STANDERS);
    }
    expect(most).toBeGreaterThan(0);
    expect(MAX_STANDERS).toBe(6);
  });

  it('is deterministic and driven by the simulation time (same time, same picture; later time, other picture)', () => {
    const specs = [{ kind: 'nurse' as const, timer: 0 }, { kind: 'nurse' as const, timer: 0 }, { kind: 'hatch' as const, timer: 12 }];
    const a = setup(nestWorld(specs));
    const b = setup(nestWorld(specs));
    a.settle(5);
    b.settle(5);
    expect(pixelDiff(a.pixels(), b.pixels())).toBe(0);
    const wb = (b.view as unknown as { world: World }).world;
    wb.time += 3.3;
    b.view.draw(0);
    expect(pixelDiff(a.pixels(), b.pixels())).toBeGreaterThan(10);
  });

  it('a hatchling is drawn in the lighter callow colours, a nurse in the black worker colours', () => {
    const callowBody = (r: number, g: number, b: number): boolean => Math.abs(r - 0x4a) < 8 && Math.abs(g - 0x40) < 8 && Math.abs(b - 0x38) < 8;
    const none = setup(nestWorld([]));
    none.settle(4);
    const base = none.count('larvae0', callowBody);
    const young = setup(nestWorld([{ kind: 'hatch', timer: 20 }]));
    young.settle(4);
    expect(young.count('larvae0', callowBody) - base).toBeGreaterThanOrEqual(12);
    const old = setup(nestWorld([{ kind: 'nurse', timer: 0 }]));
    old.settle(4);
    expect(old.count('larvae0', callowBody) - base).toBeLessThan(6);
  });

  it('a nurse carrying an egg takes it from the pile of her queen: one egg fewer while the egg is on its way', () => {
    const w = nestWorld([{ kind: 'nurse', timer: 0 }]);
    const probe = setup(w);
    probe.settle(2);
    const layout = probe.view.currentLayout!;
    let tEgg = -1;
    let tNone = -1;
    for (let t = 0; t < 30 && (tEgg < 0 || tNone < 0); t += 0.1) {
      const p = nestAntPose(w.ants[0], layout, t);
      if (p.carrying === 'egg' && p.pose === 'walk' && tEgg < 0) tEgg = t;
      if (p.carrying === null && p.pose === 'walk' && tNone < 0) tNone = t;
    }
    expect(tEgg).toBeGreaterThanOrEqual(0);
    w.time = tNone;
    probe.view.draw(0);
    const full = probe.view.queenEggs(0);
    expect(full).toBeGreaterThanOrEqual(2);
    w.time = tEgg;
    probe.view.draw(0);
    expect(probe.view.queenEggs(0)).toBe(full - 1);
  });

  it('the egg piles of the queens grow with the number of queens and the hatch progress', () => {
    const count = (queens: number, frac: number): number => {
      const w = nestWorld([], queens, 30);
      w.hatchProgress = w.hatchInterval * frac;
      const t = setup(w);
      t.settle(2);
      return t.view.queenEggs(0);
    };
    expect(count(1, 0)).toBeGreaterThanOrEqual(1);
    expect(count(1, 0.95)).toBeGreaterThan(count(1, 0));
    expect(count(8, 0.5)).toBeGreaterThan(count(1, 0.5));
    expect(count(8, 0.95)).toBeLessThanOrEqual(6);
  });
});

describe('UndergroundView labels', () => {
  it('draws a label plate per chamber (numbered only when there are several of a kind) and the plates never overlap', () => {
    // few enough chambers to keep their labels (more than MAX_LABELED_CHAMBERS shown hides them all)
    const t = setup(colony(40, 40, 3));
    t.settle(60);
    const texts = t.view.labelPlatesShown.map((p) => p.text);
    expect(texts).toContain('Spíž 1');
    expect(texts).toContain('Královna 3');
    const single = setup(colony(1, 10));
    single.settle(10);
    expect(single.view.labelPlatesShown.map((p) => p.text).sort()).toEqual(['Královna', 'Larvy', 'Spíž']);
    const ps = t.view.labelPlatesShown;
    for (let a = 0; a < ps.length; a++) {
      for (let b = a + 1; b < ps.length; b++) {
        const A = ps[a];
        const B = ps[b];
        expect(A.x < B.x + B.w && B.x < A.x + A.w && A.y < B.y + B.h && B.y < A.y + A.h).toBe(false);
      }
    }
  });
});

describe('UndergroundView many chambers', () => {
  it('shows no label plates when more than MAX_LABELED_CHAMBERS chambers are shown', () => {
    const t = setup(colony(60, 80, 3));
    t.settle(60);
    expect(t.view.labelPlatesShown).toEqual([]);
  });
});

describe('UndergroundView growth', () => {
  it('eases chamber sizes towards the target, never snapping or overshooting', () => {
    const w = colony(1, 10);
    const t = setup(w);
    t.settle(5);
    const start = t.view.shownRadii('pantry0')!.rx;
    setStock(w, 25);
    let prev = start;
    t.view.draw(1 / 60);
    const target = t.view.currentLayout!.chambers.find((c) => c.id === 'pantry0')!.rx;
    const first = t.view.shownRadii('pantry0')!.rx;
    expect(first).toBeGreaterThan(start);
    expect(first).toBeLessThan(start + (target - start) * 0.2);
    for (let i = 0; i < 150; i++) {
      t.view.draw(1 / 60);
      const r = t.view.shownRadii('pantry0')!.rx;
      expect(r).toBeGreaterThanOrEqual(prev);
      expect(r).toBeLessThanOrEqual(target);
      prev = r;
    }
    expect(prev).toBeGreaterThan(target - 1);
  });
});

describe('UndergroundView digging', () => {
  it('chambers that exist at the start (or when the view is opened) are there at once, without digging', () => {
    const w = colony(5, 80, 3);
    const t = setup(w);
    t.view.draw(0);
    for (const c of t.view.currentLayout!.chambers) {
      expect(t.view.digProgress(c.id), c.id).toBe(1);
      expect(t.view.shownRadii(c.id)!.rx, c.id).toBeCloseTo(c.rx, 5);
    }
    // a chamber that became needed while the view was closed is shown at once after enter()
    setStock(w, 150);
    t.view.enter();
    t.view.draw(0);
    for (const c of t.view.currentLayout!.chambers) expect(t.view.digProgress(c.id), c.id).toBe(1);
    expect(t.view.shownRadii('pantry5')).toBeDefined();
  });

  it('a new chamber is dug: its tunnel grows for about 3 s, then the chamber grows from nothing; the others stay put', () => {
    const w = colony(1, 10, 1);
    const t = setup(w);
    t.settle(5);
    const old = t.view.currentLayout!.chambers.map((c) => [c.id, c.cx, c.cy]);
    w.totalDelivered = 100; // a second queen
    t.view.draw(0.05);
    const target = t.view.currentLayout!.chambers.find((c) => c.id === 'queen1')!;
    expect(t.view.digProgress('queen1')).toBeLessThan(0.1);
    expect(t.view.shownRadii('queen1')).toBeUndefined();
    for (let i = 0; i < 25; i++) t.view.draw(0.05);
    expect(t.view.digProgress('queen1')!).toBeGreaterThan(0.3);
    expect(t.view.digProgress('queen1')!).toBeLessThan(0.6);
    expect(t.view.shownRadii('queen1')).toBeUndefined();
    for (let i = 0; i < 36; i++) t.view.draw(0.05);
    expect(t.view.digProgress('queen1')).toBe(1);
    const grown = t.view.shownRadii('queen1')!;
    expect(grown.rx).toBeLessThan(target.rx * 0.5);
    for (const [id, cx, cy] of old) {
      const c = t.view.currentLayout!.chambers.find((x) => x.id === id)!;
      expect([c.cx, c.cy]).toEqual([cx, cy]);
    }
    expect(DIG_S).toBe(3);
  });

  it('draws a growing tunnel while digging: the picture changes more and more as the head advances', () => {
    const w = colony(1, 10, 1);
    const t = setup(w);
    t.settle(5);
    const base = t.pixels();
    w.totalDelivered = 100;
    const diffs: number[] = [];
    for (const secs of [0.4, 1.2, 2.0, 2.8]) {
      t.view.draw(secs - (diffs.length ? [0.4, 1.2, 2.0, 2.8][diffs.length - 1] : 0));
      diffs.push(pixelDiff(base, t.pixels()));
    }
    for (let i = 1; i < diffs.length; i++) expect(diffs[i], `step ${i}: ${diffs.join(',')}`).toBeGreaterThan(diffs[i - 1]);
    expect(diffs[0]).toBeGreaterThan(5);
  });

  it('never digs an existing chamber again (not after enter(), not when the picture is redrawn)', () => {
    const w = colony(1, 10, 1);
    const t = setup(w);
    t.settle(5);
    w.totalDelivered = 100;
    t.settle(80);
    expect(t.view.digProgress('queen1')).toBe(1);
    t.view.enter();
    t.view.draw(0);
    expect(t.view.digProgress('queen1')).toBe(1);
    expect(t.view.digProgress('queen0')).toBe(1);
    const r = t.view.shownRadii('queen1')!.rx;
    t.view.draw(0.016);
    expect(t.view.shownRadii('queen1')!.rx).toBeGreaterThanOrEqual(r);
  });

  it('a nest that needs a second pantry and larvae chamber digs them too, and the ants only walk in what is dug', () => {
    const w = nestWorld([{ kind: 'nurse', timer: 0 }, { kind: 'hatch', timer: 20 }], 1, 10);
    const t = setup(w);
    t.settle(5);
    setStock(w, 60);
    for (let i = 0; i < 12; i++) {
      t.view.draw(0.1);
      expect(t.view.walkerCount()).toBe(2);
    }
    expect(t.view.digProgress('pantry1')!).toBeLessThan(1);
    t.settle(60);
    expect(t.view.digProgress('pantry1')).toBe(1);
    expect(t.view.digProgress('larvae1')).toBe(1);
  });
});

describe('UndergroundView normal mode: the underground grows with the colony', () => {
  /** A normal-mode colony whose nest was sized for `peakStock` food (and a fifth of it in larvae). */
  function normalColony(peakStock: number, seed = 5): World {
    const w = World.create(seed, 'normal');
    for (let i = 0; i < 20; i++) w.spawnAnt();
    w.stock = 40;
    w.peakStock = peakStock;
    w.peakLarvae = Math.floor(peakStock / 5);
    w.totalDelivered = 700;
    return w;
  }

  it('underground view picks a zoom that fits the grown scene', () => {
    for (const [peak, cw, ch] of [[600, 640, 400], [600, 1280, 800], [3000, 1280, 800], [3000, 640, 400], [6400, 1280, 800]]) {
      const t = setup(normalColony(peak), cw, ch);
      t.settle(2);
      const l = t.view.currentLayout!;
      const m = t.view.metrics;
      expect(l.width, `${peak}`).toBeGreaterThan(320);
      expect([m.width, m.height]).toEqual([l.width, l.height]);
      expect(m.ox).toBeGreaterThanOrEqual(0);
      expect(m.oy).toBeGreaterThanOrEqual(0);
      expect(m.ox + l.width * m.zoom).toBeLessThanOrEqual(cw + 1e-6);
      expect(m.oy + l.height * m.zoom).toBeLessThanOrEqual(ch + 1e-6);
      // whole zooms whenever the picture fits at 1:1 or more
      if (l.width <= cw && l.height <= ch) expect(Number.isInteger(m.zoom)).toBe(true);
      for (const c of l.chambers) {
        const x = m.ox + c.cx * m.zoom;
        const y = m.oy + c.cy * m.zoom;
        expect(x >= 0 && x < cw && y >= 0 && y < ch, `${peak} ${c.id}`).toBe(true);
      }
    }
  });

  it('sandbox keeps the fixed 320 x 200 picture however big the stock', () => {
    const w = World.create(5);
    w.peakStock = 3000;
    w.peakLarvae = 600;
    const t = setup(w, 1280, 800);
    t.settle(2);
    expect([t.view.metrics.width, t.view.metrics.height, t.view.metrics.zoom]).toEqual([320, 200, 4]);
    expect(t.view.currentLayout!.chambers).toHaveLength(1 + 6 + 4);
  });

  it('a grown nest is painted in the new area and a chamber that becomes needed is dug there', () => {
    const w = normalColony(300);
    w.stock = 300; // every pantry full
    const t = setup(w, 1280, 800);
    t.settle(5);
    const before = t.view.currentLayout!;
    expect(before.chambers.some((c) => c.id === 'pantry11')).toBe(true);
    expect(before.chambers.some((c) => c.id === 'pantry12')).toBe(false);
    // the new area is painted: chamber pantry11 lies outside the old 320 x 200 picture and shows up on the canvas
    const p11 = before.chambers.find((c) => c.id === 'pantry11')!;
    expect(p11.cx > 320 || p11.cy > 200).toBe(true);
    expect(t.count('pantry11', dimCrumb)).toBeGreaterThan(0);
    w.peakStock = 325; // pantry 13
    t.view.draw(0.05);
    expect(t.view.digProgress('pantry12')!).toBeLessThan(0.1);
    expect(t.view.shownRadii('pantry12')).toBeUndefined();
    for (let i = 0; i < 70; i++) t.view.draw(0.05);
    expect(t.view.digProgress('pantry12')).toBe(1);
    expect(t.view.shownRadii('pantry12')!.rx).toBeGreaterThan(0);
    // nothing that was there moved
    for (const c of before.chambers) {
      const o = t.view.currentLayout!.chambers.find((x) => x.id === c.id)!;
      expect([o.cx, o.cy]).toEqual([c.cx, c.cy]);
    }
  });

  it('draws a nest at the safety cap within a sane time per frame', () => {
    const w = normalColony(1e6);
    for (let i = 0; i < 80; i++) {
      const a = w.spawnAnt();
      a.state = 'nest';
      a.nestKind = i % 3 === 0 ? 'nurse' : i % 3 === 1 ? 'hatch' : 'unload';
      if (a.nestKind === 'nurse') a.role = 'nurse';
      a.timer = 3 + (i % 7);
    }
    const t = setup(w, 1280, 800);
    t.settle(3);
    expect(t.view.currentLayout!.chambers.length).toBeGreaterThan(300);
    const t0 = performance.now();
    t.settle(20);
    expect((performance.now() - t0) / 20).toBeLessThan(150);
  }, 60000);
});

describe('the fine scene', () => {
  /** Share of the blocks (block x block device pixels, aligned to the scene) of the picture that are not of one colour. */
  const mixedUnits = (t: ReturnType<typeof setup>, block: number): number => {
    const d = t.pixels();
    const m = t.view.metrics;
    const W = t.canvas.width;
    let mixed = 0;
    let n = 0;
    for (let y = m.oy; y + block <= m.oy + m.height * m.zoom; y += block) {
      for (let x = m.ox; x + block <= m.ox + m.width * m.zoom; x += block) {
        n++;
        const i0 = (y * W + x) * 4;
        search: for (let j = 0; j < block; j++) {
          for (let i = 0; i < block; i++) {
            const k = ((y + j) * W + x + i) * 4;
            if (d[k] !== d[i0] || d[k + 1] !== d[i0 + 1] || d[k + 2] !== d[i0 + 2]) {
              mixed++;
              break search;
            }
          }
        }
      }
    }
    return mixed / n;
  };

  it('is painted NEST_FINE times finer than the layout: detail inside the layout units, a scene pixel of zoom / NEST_FINE device pixels', () => {
    expect(NEST_FINE).toBe(2);
    // zoom 2: a scene pixel is one device pixel, and most layout units (2 x 2) hold more than one colour
    const small = setup(colony(3, 30, 2));
    small.settle(3);
    expect(small.view.metrics.zoom).toBe(2);
    expect(mixedUnits(small, 2)).toBeGreaterThan(0.5);
    // zoom 4: every scene pixel is a 2 x 2 block of one colour, the layout units (4 x 4) are still mixed
    const big = setup(colony(3, 30, 2), 1280, 800);
    big.settle(3);
    expect(big.view.metrics.zoom).toBe(4);
    expect(mixedUnits(big, 2)).toBe(0);
    expect(mixedUnits(big, 4)).toBeGreaterThan(0.5);
  });

  it('keeps the on-screen size of the picture at every window: the zoom is the largest whole one in layout units', () => {
    expect(nestZoom(1280, 800, 320, 200)).toBe(4);
    expect(nestZoom(1920, 1080, 320, 200)).toBe(5); // odd: scene pixels of 2 and 3 device pixels alternate
    expect(nestZoom(640, 400, 320, 200)).toBe(2);
    expect(nestZoom(500, 300, 320, 200)).toBe(1); // the scene is shown at half its size (smoothed)
    expect(nestZoom(200, 120, 320, 200)).toBe(1); // too small: 1:1 in layout units, cut at the edges
    expect(nestZoom(640, 400, 720, 450)).toBeCloseTo(640 / 720, 6); // a grown scene is scaled down to fit
    expect(nestZoom(0, 0, 320, 200)).toBe(1);
  });

  const plan = (): NestLayout =>
    nestLayout({ seed: 5, queens: 2, pantries: 2, larvaeChambers: 1, loads: { ants: 40, pantry: [25, 10], larvae: [6] }, width: 320, height: 200 });

  it('paints a chamber as a patch of scene pixels: an opaque room inside the outline, a wall and an outline around it', () => {
    const l = plan();
    for (const ch of l.chambers) {
      const p = chamberPixels(ch, ch.rx, ch.ry, NO_TINT, l.tunnels);
      expect(p.rim.length).toBe(p.w * p.h * 4);
      expect(p.inner.length).toBe(p.w * p.h * 4);
      // the patch is NEST_FINE times the size of the chamber with its rim
      expect(p.w).toBeGreaterThan(ch.rx * 2 * NEST_FINE);
      expect(p.w).toBeLessThan((ch.rx * 2 * 1.6 + 8) * NEST_FINE);
      let room = 0;
      let wall = 0;
      let wrong = 0;
      const tones = new Set<number>();
      for (let j = 0; j < p.h; j++) {
        for (let i = 0; i < p.w; i++) {
          const o = (j * p.w + i) * 4;
          const lx = (p.x + i + 0.5) / NEST_FINE;
          const ly = (p.y + j + 0.5) / NEST_FINE;
          const inside = insideChamber(ch, lx, ly);
          // every pixel of the room is painted in `inner` and none of it in `rim`; outside the room only `rim` paints,
          // at most 2.3 layout units beyond the wall
          if (p.inner[o + 3] !== (inside ? 255 : 0)) wrong++;
          if (inside) {
            if (p.rim[o + 3] !== 0) wrong++;
            room++;
            tones.add((p.inner[o] << 16) | (p.inner[o + 1] << 8) | p.inner[o + 2]);
          } else if (p.rim[o + 3]) {
            if (p.rim[o + 3] !== 255 || !insideChamber(ch, lx, ly, 2.31)) wrong++;
            wall++;
          }
        }
      }
      expect(wrong, ch.id).toBe(0);
      expect(room).toBeGreaterThan(ch.rx * ch.ry * 2 * NEST_FINE * NEST_FINE);
      expect(wall).toBeGreaterThan(ch.rx * 8 * NEST_FINE);
      // a gradient with texture, not a few flat bands
      expect(tones.size).toBeGreaterThan(20);
      // deterministic
      expect(chamberPixels(ch, ch.rx, ch.ry, NO_TINT, l.tunnels).inner).toEqual(p.inner);
    }
  });

  it('paints the tunnels as a patch of scene pixels: a gallery, a wall around it, nothing above the ground line', () => {
    const l = plan();
    const mouth = l.entrance.y - MOUTH_RISE;
    const W = 320 * NEST_FINE;
    const H = 200 * NEST_FINE;
    const ground = groundLine(5, W);
    const b = tunnelBounds(l.tunnels, mouth);
    const x0 = Math.max(0, b.x);
    const y0 = Math.max(0, b.y);
    const p = tunnelPixels(l.tunnels, mouth, NO_TINT, ground, { x: x0, y: y0, w: Math.min(W, b.x + b.w) - x0, h: Math.min(H, b.y + b.h) - y0 });
    const at = (buf: Uint8ClampedArray, x: number, y: number): number => {
      const i = Math.floor(x * NEST_FINE) - p.x;
      const j = Math.floor(y * NEST_FINE) - p.y;
      return i < 0 || j < 0 || i >= p.w || j >= p.h ? 0 : buf[(j * p.w + i) * 4 + 3];
    };
    // every point of every tunnel below the ground lies in the gallery
    for (const t of l.tunnels) {
      for (const q of t.points) {
        if (q.y * NEST_FINE < ground[Math.floor(q.x * NEST_FINE)] + 2) continue;
        expect(at(p.inner, q.x, q.y), `${t.to} ${q.x},${q.y}`).toBe(255);
        expect(at(p.rim, q.x, q.y)).toBe(0);
      }
    }
    // the gallery is as wide as the tunnel (3..5 layout units) and has a wall on both sides
    // (measured across a vertical stretch of the shaft where no other tunnel is near)
    const shaft = l.tunnels[0];
    const q = shaft.points.find(
      (s, i) =>
        i > 1 &&
        i + 2 < shaft.points.length &&
        Math.abs(shaft.points[i + 2].x - shaft.points[i - 2].x) < 0.5 &&
        l.tunnels.every((t) => t === shaft || t.points.every((o) => Math.hypot(o.x - s.x, o.y - s.y) > 9)),
    )!;
    expect(q).toBeDefined();
    const row = Math.floor(q.y * NEST_FINE) - p.y;
    let run = 0;
    for (let i = 0; i < p.w; i++) if (p.inner[(row * p.w + i) * 4 + 3] && Math.abs(i + p.x - q.x * NEST_FINE) < 8) run++;
    expect(run).toBeGreaterThanOrEqual(3 * NEST_FINE - 1);
    expect(run).toBeLessThanOrEqual(5 * NEST_FINE + 1);
    expect(at(p.rim, q.x - 4, q.y)).toBe(255);
    expect(at(p.rim, q.x + 4, q.y)).toBe(255);
    // nothing is painted above the ground line: the shaft opens to the sky
    let above = 0;
    for (let j = 0; j < p.h; j++) {
      for (let i = 0; i < p.w; i++) {
        if (p.y + j < ground[p.x + i] && p.rim[(j * p.w + i) * 4 + 3] + p.inner[(j * p.w + i) * 4 + 3] > 0) above++;
      }
    }
    expect(above).toBe(0);
    // and the mouth is open: the gallery reaches the ground line at the entrance
    const ex = Math.floor(l.entrance.x * NEST_FINE);
    expect(p.inner[((ground[ex] - p.y) * p.w + ex - p.x) * 4 + 3]).toBe(255);
    // a part of the picture painted on its own is the same as that part of the whole (tunnels are repainted in parts)
    const part = tunnelPixels(l.tunnels, mouth, NO_TINT, ground, { x: p.x + 40, y: p.y + 60, w: 120, h: 90 });
    let differ = 0;
    for (let j = 0; j < part.h; j++) {
      for (let i = 0; i < part.w; i++) {
        const a = (j * part.w + i) * 4;
        const o = ((j + 60) * p.w + i + 40) * 4;
        for (let k = 0; k < 4; k++) if (part.rim[a + k] !== p.rim[o + k] || part.inner[a + k] !== p.inner[o + k]) differ++;
      }
    }
    expect(differ).toBe(0);
  });

  it('larva sprites are LARVA_SIZE scene pixels: a cream grub with an amber head that breathes and fattens', () => {
    expect(LARVA_SIZE).toBe(32);
    const ink = (v: number, f: number, g: number): number => {
      const r = larvaRaster(v, f, g);
      expect([r.w, r.h]).toEqual([LARVA_SIZE, LARVA_SIZE]);
      let n = 0;
      for (let i = 3; i < r.data.length; i += 4) if (r.data[i]) n++;
      return n;
    };
    for (let v = 0; v < LARVA_VARIANTS; v++) {
      // a plump body, well inside the sprite
      expect(ink(v, 0, 0)).toBeGreaterThan(110);
      expect(ink(v, 0, 0)).toBeLessThan(LARVA_SIZE * LARVA_SIZE * 0.4);
      // the second frame breathes in, a grown larva is bigger
      for (let f = 1; f < LARVA_FRAMES; f++) expect(ink(v, f, 0)).toBeGreaterThan(ink(v, 0, 0));
      for (let g = 1; g < LARVA_GROW; g++) expect(ink(v, 0, g)).toBeGreaterThan(ink(v, 0, g - 1));
      const r = larvaRaster(v, 0, LARVA_GROW - 1);
      let creamPx = 0;
      let amber = 0;
      let onEdge = 0;
      const tones = new Set<number>();
      for (let i = 0; i < r.data.length; i += 4) {
        if (!r.data[i + 3]) continue;
        const x = (i / 4) % LARVA_SIZE;
        const y = Math.floor(i / 4 / LARVA_SIZE);
        if (x === 0 || y === 0 || x === LARVA_SIZE - 1 || y === LARVA_SIZE - 1) onEdge++;
        tones.add((r.data[i] << 16) | (r.data[i + 1] << 8) | r.data[i + 2]);
        if (cream(r.data[i], r.data[i + 1], r.data[i + 2])) creamPx++;
        if (r.data[i] > 140 && r.data[i + 2] < 150 && r.data[i] - r.data[i + 2] > 70) amber++;
      }
      expect(creamPx).toBeGreaterThan(30);
      expect(amber).toBeGreaterThan(3);
      // shaded in several tones (sheen, body, creases, belly, head)
      expect(tones.size).toBeGreaterThanOrEqual(6);
      // even the biggest one keeps clear of the edge of the sprite
      expect(onEdge).toBe(0);
    }
  });

  it('the label font has a 6 x 10 glyph for every character of the labels, with the Czech accents above the letter', () => {
    expect([GLYPH_W, GLYPH_H]).toEqual([6, 10]);
    // 4 layout units per character less one gap, as nestLabels lays the plates out
    expect(textWidth('Spíž 1') / NEST_FINE).toBe(6 * 4 - 1);
    expect(textWidth('')).toBe(0);
    const text = 'Královna Larvy Spíž Houby 0123456789';
    const pad = 6;
    const step = 4 * NEST_FINE;
    const cv = createCanvas(textWidth(text) + 2 * pad, GLYPH_H + ACCENT_H + 2 * pad);
    const c = cv.getContext('2d');
    drawText(c as unknown as CanvasRenderingContext2D, text, pad, pad + ACCENT_H, '#ffffff');
    const d = c.getImageData(0, 0, cv.width, cv.height).data;
    const inkIn = (x0: number, y0: number, w: number, h: number): number => {
      let n = 0;
      for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) if (d[(y * cv.width + x) * 4 + 3] > 0) n++;
      return n;
    };
    [...text].forEach((ch, i) => {
      const x = pad + i * step;
      const cell = inkIn(x, pad + ACCENT_H, GLYPH_W, GLYPH_H);
      if (ch === ' ') expect(cell).toBe(0);
      else {
        // a legible glyph: enough ink, reaching the top and the bottom of the cell, never the gap to the next one
        expect(cell, ch).toBeGreaterThan(18);
        expect(inkIn(x, pad + ACCENT_H, GLYPH_W, 1), ch).toBeGreaterThan(0);
        expect(inkIn(x, pad + ACCENT_H + GLYPH_H - 1, GLYPH_W, 1), ch).toBeGreaterThan(0);
        if (i + 1 < text.length) expect(inkIn(x + GLYPH_W, 0, step - GLYPH_W, cv.height), ch).toBe(0);
      }
      // only the accented letters paint above the cap line, and they leave one row free above the letter
      const above = inkIn(x, pad, GLYPH_W, ACCENT_H);
      if ('áíž'.includes(ch)) {
        expect(above, ch).toBeGreaterThanOrEqual(5);
        expect(inkIn(x, pad + ACCENT_H - 1, GLYPH_W, 1), ch).toBe(0);
      } else expect(above, ch).toBe(0);
    });
    // every glyph is different
    const shapes = new Set<string>();
    const letters = [...new Set([...text.toUpperCase()].filter((ch) => ch !== ' '))];
    letters.forEach((ch) => {
      const i = [...text.toUpperCase()].indexOf(ch);
      let key = '';
      for (let y = 0; y < GLYPH_H + ACCENT_H; y++) for (let x = 0; x < GLYPH_W; x++) key += d[((pad + y) * cv.width + pad + i * step + x) * 4 + 3] > 0 ? '#' : '.';
      shapes.add(key);
    });
    expect(shapes.size).toBe(letters.length);
    // nothing outside the text box
    expect(inkIn(0, 0, cv.width, pad)).toBe(0);
    expect(inkIn(0, pad + ACCENT_H + GLYPH_H, cv.width, pad)).toBe(0);
  });

  it('draws the label plates at their layout position: a dark plate with light text, zoom device pixels per layout unit', () => {
    const t = setup(colony(1, 10), 1280, 800);
    t.settle(10);
    const m = t.view.metrics;
    const d = t.pixels();
    expect(t.view.labelPlatesShown.length).toBe(3);
    for (const p of t.view.labelPlatesShown) {
      let dark = 0;
      let light = 0;
      let n = 0;
      for (let y = m.oy + p.y * m.zoom; y < m.oy + (p.y + p.h) * m.zoom; y++) {
        for (let x = m.ox + p.x * m.zoom; x < m.ox + (p.x + p.w) * m.zoom; x++) {
          const i = (y * t.canvas.width + x) * 4;
          n++;
          if (d[i] < 60 && d[i + 1] < 45 && d[i + 2] < 35) dark++;
          else if (d[i] > 200 && d[i + 1] > 185 && d[i + 2] > 140) light++;
        }
      }
      expect(dark / n, p.text).toBeGreaterThan(0.45);
      expect(light / n, p.text).toBeGreaterThan(0.12);
      expect(light / n, p.text).toBeLessThan(0.5);
    }
  });
});

describe('UndergroundView robustness', () => {
  it('survives a 0-size canvas', () => {
    const t = setup(colony(1, 10), 0, 0);
    t.canvas.width = 0;
    expect(() => {
      t.view.resize();
      t.view.draw(0.016);
      t.view.draw(0.016);
    }).not.toThrow();
  });

  it('survives huge colonies, NaN stock and nonsense dt', () => {
    const w = colony(300, 1e9, 8);
    const t = setup(w);
    expect(() => t.settle(3)).not.toThrow();
    w.stock = NaN;
    w.totalDelivered = NaN;
    expect(() => {
      t.view.draw(NaN);
      t.view.draw(-5);
      t.view.draw(1e9);
      t.view.draw(Infinity);
    }).not.toThrow();
    const l = t.view.currentLayout!;
    for (const c of l.chambers) expect(Number.isFinite(c.rx + c.ry)).toBe(true);
  });

  it('survives a window smaller than the picture', () => {
    const t = setup(colony(1, 10), 200, 120);
    expect(t.view.metrics.zoom).toBe(1);
    expect(() => t.settle(2)).not.toThrow();
  });
});

describe('nestHud', () => {
  it('shows the four numbers, the hatch progress and the next queen', () => {
    const w = colony(7, 23.46, 2);
    w.totalDelivered = 130;
    w.hatchProgress = w.hatchInterval / 2;
    const h = nestHud(w);
    expect(h.line).toBe('Královny: 2 · Larvy: 4 · Zásoba: 23.5 · Mravenci: 7');
    expect(h.hatch).toBeCloseTo(0.5, 5);
    expect(h.wait).toBeNull();
    expect(h.nextQueen).toBe('Další královna za 70 jídla');
  });

  it('hides the progress and asks for food when the stock is below 5', () => {
    const w = colony(1, 4.9);
    const h = nestHud(w);
    expect(h.hatch).toBeNull();
    expect(h.wait).toBe('Královna čeká na potravu (5)');
  });

  it('hides the next-queen text at 8 queens', () => {
    const w = colony(1, 10, 8);
    expect(nestHud(w).nextQueen).toBeNull();
    expect(nestHud(colony(1, 10, 7)).nextQueen).toBe('Další královna za 100 jídla');
  });
});

describe('nestHud maxAnts', () => {
  it('uses the mode ant limit, not the sandbox constant', () => {
    const w = colony(3, 20);
    w.hatchProgress = w.hatchInterval / 2;
    w.mode = 'normal';
    while (w.ants.length < 300) w.spawnAnt();
    expect(nestHud(w).hatch).not.toBeNull(); // 300 is the sandbox cap only
    while (w.ants.length < w.maxAnts) w.spawnAnt();
    expect(nestHud(w).hatch).toBeNull();
    w.mode = 'sandbox';
    expect(nestHud(w).hatch).toBeNull();
  });
});
