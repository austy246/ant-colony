import type { FoodKind } from '../sim/food';
import { ANT_CENTER, ANT_DIRS, ANT_FRAMES, ANT_RGBA, ANT_SIZE, antPixels, MAJOR_ANT_CENTER, MAJOR_ANT_SIZE } from './antArt';
import { FINE } from './fine';
import { preySprite, queenSprite, type Sprite } from './preyArt';
import type { CanvasFactory, CanvasLike } from './terrainRender';

export type Ctx2D = CanvasRenderingContext2D;

export const SHADOW = 'rgba(10,6,3,.38)';

/** Snaps a world coordinate to the fine grid (1 / FINE of an art pixel), so sprites do not wobble while moving sub-pixel. */
const snap = (v: number): number => Math.round(v * FINE) / FINE;

const spriteCanvases = new WeakMap<Sprite, HTMLCanvasElement | null>();

/** The sprite prerendered into a canvas of its own (built once); null where no real canvas exists (node, jsdom). */
function spriteCanvas(spr: Sprite): HTMLCanvasElement | null {
  let cv = spriteCanvases.get(spr);
  if (cv !== undefined) return cv;
  cv = null;
  if (typeof document !== 'undefined' && typeof ImageData !== 'undefined') {
    try {
      const el = document.createElement('canvas');
      el.width = el.height = spr.size;
      const ctx = el.getContext('2d');
      if (ctx) {
        ctx.putImageData(new ImageData(new Uint8ClampedArray(spr.rgba), spr.size, spr.size), 0, 0);
        cv = el;
      }
    } catch {
      cv = null;
    }
  }
  spriteCanvases.set(spr, cv);
  return cv;
}

/** Draws a prebuilt fine-grid sprite as colour-grouped integer fillRects around the (snapped) world position. */
function blit(c: Ctx2D, spr: Sprite, x: number, y: number): void {
  const cv = spriteCanvas(spr);
  if (cv) {
    // one drawImage instead of hundreds of runs (a detailed sprite has about a thousand of them)
    if (c.imageSmoothingEnabled) c.imageSmoothingEnabled = false;
    c.drawImage(cv, snap(x) - spr.ax / FINE, snap(y) - spr.ay / FINE, spr.size / FINE, spr.size / FINE);
    return;
  }
  c.save();
  c.translate(snap(x), snap(y));
  c.scale(1 / FINE, 1 / FINE);
  for (const g of spr.groups) {
    c.fillStyle = g.style;
    const r = g.rects;
    for (let i = 0; i < r.length; i += 4) c.fillRect(r[i], r[i + 1], r[i + 2], r[i + 3]);
  }
  c.restore();
}

/**
 * Pre-rendered worker-ant sprites: every (carrying x frame x direction) variant, ANT_SIZE x ANT_SIZE fine pixels each,
 * built once (lazily, on first use) into small offscreen canvases through the injectable canvas factory.
 */
export class AntSprites {
  private cache: CanvasLike[] | null = null;
  private majorCache: CanvasLike[] | null = null;

  constructor(
    private make: CanvasFactory,
    private palette: readonly (readonly [number, number, number, number])[] = ANT_RGBA,
  ) {}

  private build(major: boolean): CanvasLike[] {
    const size = major ? MAJOR_ANT_SIZE : ANT_SIZE;
    const out: CanvasLike[] = [];
    for (const carrying of [false, true]) {
      for (let f = 0; f < ANT_FRAMES; f++) {
        for (let k = 0; k < ANT_DIRS; k++) {
          const cv = this.make(size, size);
          const ctx = cv.getContext('2d');
          if (ctx) {
            const img = ctx.createImageData(size, size);
            const px = antPixels(k, f, carrying, major);
            for (let i = 0; i < px.length; i++) {
              const [r, g, b, a] = this.palette[px[i]];
              img.data[i * 4] = r;
              img.data[i * 4 + 1] = g;
              img.data[i * 4 + 2] = b;
              img.data[i * 4 + 3] = a;
            }
            ctx.putImageData(img, 0, 0);
          }
          out.push(cv);
        }
      }
    }
    return out;
  }

  /** The sprite of a worker, or (major) of the larger soldier; the soldiers' set is built the first time one is asked for. */
  get(dir: number, frame: number, carrying: boolean, major = false): CanvasLike {
    const set = major ? (this.majorCache ??= this.build(true)) : (this.cache ??= this.build(false));
    return set[((carrying ? ANT_FRAMES : 0) + frame) * ANT_DIRS + dir];
  }
}

/** A super major is its major sprite drawn this many times larger (a whole number, so the pixels stay square). */
export const SUPER_MAJOR_SCALE = 2;

/**
 * Draws one pre-rendered ant with a single drawImage at the (snapped) world position, smoothing off; `scale` enlarges it around its centre,
 * `major` picks the larger soldier art instead of the worker's.
 */
export function drawAnt(c: Ctx2D, sprites: AntSprites, x: number, y: number, dir: number, frame: number, carrying: boolean, scale = 1, major = false): void {
  if (c.imageSmoothingEnabled) c.imageSmoothingEnabled = false;
  const side = major ? MAJOR_ANT_SIZE : ANT_SIZE;
  const size = (side / FINE) * scale;
  // the centre pixel keeps its place whatever the scale
  const off = (((major ? MAJOR_ANT_CENTER : ANT_CENTER) + 0.5) * scale - 0.5) / FINE;
  c.drawImage(sprites.get(dir, frame, carrying, major) as unknown as CanvasImageSource, snap(x) - off, snap(y) - off, size, size);
}

const clamp01 = (p: number): number => (Number.isFinite(p) ? Math.min(1, Math.max(0, p)) : 0);

/** Radii of the hole the queen digs; starts at the nest crater's hole (7 x 3.6) and widens. */
export function queenHoleRadii(digProgress: number): { rx: number; ry: number } {
  const p = clamp01(digProgress);
  return { rx: 7 + 4 * p, ry: 3.6 + 2 * p };
}

const CRUMB_COLORS = ['#8d7152', '#6b5238', '#5a432c', '#7d6244'];
const CRUMB_COUNT = 7;

/** Deterministic dirt crumbs flung out of the hole (offsets from the nest); empty unless 0 < p < 1. */
export function queenCrumbs(digProgress: number): { dx: number; dy: number; color: string }[] {
  if (!Number.isFinite(digProgress) || digProgress <= 0 || digProgress >= 1) return [];
  const out: { dx: number; dy: number; color: string }[] = [];
  for (let i = 0; i < CRUMB_COUNT; i++) {
    // Each crumb loops through its own flight (phase 0..1): out and up, then back down.
    const phase = (digProgress * 5 + i / CRUMB_COUNT) % 1;
    const dir = (i % 2 === 0 ? 1 : -1) * (1 + (i % 3) * 0.6);
    const dx = dir * 4 + dir * phase * 8;
    const dy = -2 - Math.sin(phase * Math.PI) * (5 + (i % 3) * 2) + phase * 4;
    out.push({ dx, dy, color: CRUMB_COLORS[i % CRUMB_COLORS.length] });
  }
  return out;
}

/**
 * Queen: about 3x the worker, all black with subtle highlights, facing right, on the fine grid.
 * Drawn in world coordinates; the dig hole and flying crumbs are sized in art pixels and drawn on the fine grid as well.
 */
export function drawQueen(c: Ctx2D, x: number, y: number, digProgress: number): void {
  c.save();
  c.translate(snap(x), snap(y));
  c.scale(1 / FINE, 1 / FINE);
  if (digProgress > 0) {
    const { rx, ry } = queenHoleRadii(digProgress);
    hole(c, rx * FINE, ry * FINE);
  }
  c.restore();
  blit(c, queenSprite(), x, y);
  const crumbs = queenCrumbs(digProgress);
  if (crumbs.length > 0) {
    c.save();
    c.translate(snap(x), snap(y));
    c.scale(1 / FINE, 1 / FINE);
    for (const k of crumbs) crumb(c, Math.round(k.dx * FINE), Math.round(k.dy * FINE), k.color);
    c.restore();
  }
}

/** Side of a flying dirt crumb in fine pixels (one art pixel). */
const CRUMB_SIDE = FINE;

/** One dirt crumb (fine px units, top-left corner): a little clod with its corners knocked off, lit from the upper left. */
function crumb(c: Ctx2D, x: number, y: number, color: string): void {
  const s = CRUMB_SIDE;
  c.fillStyle = color;
  if (s < 3) {
    c.fillRect(x, y, s, s);
    return;
  }
  c.fillRect(x + 1, y, s - 2, s);
  c.fillRect(x, y + 1, s, s - 2);
  c.fillStyle = 'rgba(255,236,200,.28)';
  c.fillRect(x + 1, y + 1, 1, 1);
  c.fillStyle = 'rgba(0,0,0,.3)';
  c.fillRect(x + 1, y + s - 1, s - 2, 1);
  c.fillRect(x + s - 1, y + 1, 1, s - 2);
}

/**
 * [x scale, y scale, x add, y add, y shift, colour] of the dig hole's concentric layers; the adds and the shift are in art
 * pixels (module constant: no per-frame allocation). From the outside in: a faint ring of disturbed soil, the trodden rim,
 * the lip, then the shaft going to black - its darkest part sits a little towards the light, under the near wall.
 */
const HOLE_LAYERS: readonly (readonly [number, number, number, number, number, string])[] = [
  [1, 1, 1.75, 1.25, 0, 'rgba(30,19,10,.3)'],
  [1, 1, 1, 0.75, 0, '#3a2a1b'],
  [1, 1, 0.25, 0.25, 0, '#2a1c11'],
  [1, 1, 0, 0, 0, '#1b110a'],
  [0.82, 0.8, 0, 0, -0.1, '#0e0805'],
  [0.55, 0.52, 0, 0, -0.25, '#050302'],
];

/** Dark dig hole (fine px units, centred on the origin): scanline ellipses, rim to black. */
function hole(c: Ctx2D, rx: number, ry: number): void {
  for (const [sx, sy, ax, ay, shift, col] of HOLE_LAYERS) {
    const lx = rx * sx + ax * FINE;
    const ly = ry * sy + ay * FINE;
    const oy = Math.round(shift * FINE);
    c.fillStyle = col;
    for (let dy = -Math.ceil(ly); dy < Math.ceil(ly); dy++) {
      const ny = (dy + 0.5) / ly;
      if (Math.abs(ny) > 1) continue;
      const half = Math.round(lx * Math.sqrt(1 - ny * ny));
      if (half > 0) c.fillRect(-half, dy + oy, half * 2, 1);
    }
  }
}

export function drawFood(c: Ctx2D, kind: FoodKind, x: number, y: number): void {
  blit(c, preySprite(kind), x, y);
}
