import { createCanvas } from '@napi-rs/canvas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STEP_S } from '../sim/constants';
import { Surface } from '../sim/terrain';
import { World } from '../sim/world';
import { Camera } from '../ui/camera';
import { ANT_RGBA } from './antArt';
import { Renderer } from './renderer';
import { FINE } from './fine';
import { renderTerrain, TERRAIN_TILE, type CanvasLike } from './terrainRender';

const make = (w: number, h: number): CanvasLike => createCanvas(w, h) as unknown as CanvasLike;

function setup(mode: 'sandbox' | 'normal' = 'sandbox') {
  const canvas = createCanvas(1, 1);
  Object.assign(canvas, { clientWidth: 640, clientHeight: 400 });
  const world = World.create(7, mode);
  const camera = new Camera(640, 400);
  camera.fitWorld(); // zoom 2, world centred: screen = (world - (160,100)) * 2 + (320,200)
  const r = new Renderer(canvas as unknown as HTMLCanvasElement, world, camera, make);
  const px = (wx: number, wy: number): [number, number, number] => {
    const s = camera.worldToScreen(wx, wy);
    const d = canvas.getContext('2d').getImageData(Math.floor(s.x), Math.floor(s.y), 1, 1).data;
    return [d[0], d[1], d[2]];
  };
  return { world, r, px, canvas, camera };
}

beforeEach(() => vi.stubGlobal('window', { devicePixelRatio: 1, innerWidth: 640, innerHeight: 400 }));
afterEach(() => vi.unstubAllGlobals());

describe('Renderer views', () => {
  it('pheromone view: deposited cell is bright blue, neighbour stays dark', () => {
    const { world, r, px } = setup();
    world.pher.deposit(200.5, 40.5, 5);
    r.setView('pheromone');
    r.draw();
    const hit = px(200.25, 40.25);
    const near = px(202.25, 40.25);
    expect(hit[2]).toBeGreaterThan(hit[0] + 40);
    expect(hit[0] + hit[1] + hit[2]).toBeGreaterThan(near[0] + near[1] + near[2] + 100);
    expect(Math.max(...near)).toBeLessThan(60);
  });

  it('pheromone view at fractional zoom: the lit cell is crisp and its neighbours stay dark', () => {
    const { world, r, canvas, camera } = setup();
    camera.zoom = 2.5;
    camera.x = 200;
    camera.y = 40;
    world.pher.deposit(200.5, 40.5, 5);
    r.setView('pheromone');
    r.draw();
    // The cell (200,40) spans screen x 320..322.5, y 200..202.5.
    const at = (sx: number, sy: number): number[] =>
      Array.from(canvas.getContext('2d').getImageData(sx, sy, 1, 1).data.slice(0, 3));
    const lit = at(320, 200);
    const bg = at(330, 200);
    expect(lit[2]).toBeGreaterThan(lit[0] + 40);
    expect(Math.max(...bg)).toBeLessThan(60);
    // No anti-aliased half-lit pixels: every pixel right of / below the cell is either fully lit or dark. The dark
    // side is the darkened fine-grid terrain, which is textured pixel by pixel, so it is "dark", not one flat colour.
    const dist = (a: number[], b: number[]): number => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
    const isDark = (p: number[]): boolean => Math.max(...p) < 60;
    for (const [sx, sy] of [[322, 200], [323, 200], [321, 202], [321, 203], [319, 200], [320, 199]]) {
      const p = at(sx, sy);
      expect(dist(p, lit) < 12 || isDark(p), `${sx},${sy}: ${p}`).toBe(true);
    }
    expect(isDark(at(323, 200))).toBe(true);
    expect(isDark(at(321, 203))).toBe(true);
  });

  it('terrain view: a stone cell is reddish', () => {
    const { world, r, px } = setup();
    const t = world.terrain;
    let i = t.surface.findIndex((s, k) => s === Surface.Stone && k % t.w > 60);
    expect(i).toBeGreaterThanOrEqual(0);
    r.setView('terrain');
    r.draw();
    const [red, green, blue] = px((i % t.w) + 0.25, Math.floor(i / t.w) + 0.25);
    expect(red).toBeGreaterThan(green + 50);
    expect(red).toBeGreaterThan(blue + 50);
  });

  it('normal view is unaffected by deposits', () => {
    const { world, r, px } = setup();
    r.draw();
    const before = px(200.25, 40.25);
    world.pher.deposit(200.5, 40.5, 5);
    r.draw();
    expect(px(200.25, 40.25)).toEqual(before);
  });
});

describe('Renderer queen', () => {
  const Q = { x: 100, y: 100, digProgress: 0 };

  it('visible queen paints dark body pixels; invisible paints nothing extra', () => {
    const { r, px } = setup();
    r.draw();
    const before = px(Q.x, Q.y);
    r.setQueen({ visible: false, ...Q });
    r.draw();
    expect(px(Q.x, Q.y)).toEqual(before);
    r.setQueen(null);
    r.draw();
    expect(px(Q.x, Q.y)).toEqual(before);
    r.setQueen({ visible: true, ...Q });
    r.draw();
    const after = px(Q.x, Q.y);
    expect(after).not.toEqual(before);
    expect(Math.max(...after)).toBeLessThan(70);
    expect(after[0] - after[2]).toBeLessThan(30);
  });

  it('digging grows a dark hole around the queen', () => {
    const { r, px } = setup();
    r.setQueen({ visible: true, x: 100, y: 100, digProgress: 0 });
    r.draw();
    const small = px(100 + 7, 100 + 3);
    r.setQueen({ visible: true, x: 100, y: 100, digProgress: 0.9 });
    r.draw();
    const big = px(100 + 7, 100 + 3);
    expect(Math.max(...big)).toBeLessThan(40);
    expect(big[0] + big[1] + big[2]).toBeLessThan(small[0] + small[1] + small[2]);
  });
});

describe('Renderer fine-grid terrain', () => {
  function fineSetup(zoom: number, camX: number, camY: number) {
    const made: CanvasLike[] = [];
    const rec = (w: number, h: number): CanvasLike => {
      const c = make(w, h);
      made.push(c);
      return c;
    };
    const canvas = createCanvas(1, 1);
    Object.assign(canvas, { clientWidth: 640, clientHeight: 400 });
    const world = World.create(7);
    const camera = new Camera(640, 400);
    camera.zoom = zoom;
    camera.x = camX;
    camera.y = camY;
    const r = new Renderer(canvas as unknown as HTMLCanvasElement, world, camera, rec);
    const screen = (sx: number, sy: number): number[] =>
      Array.from(canvas.getContext('2d').getImageData(sx, sy, 1, 1).data.slice(0, 3));
    return { world, r, made, screen, camera };
  }
  const terrainPx = (c: CanvasLike, fx: number, fy: number): number[] =>
    Array.from(c.getContext('2d')!.getImageData(fx, fy, 1, 1).data.slice(0, 3));

  it('the fine grid is four times the art grid and the ground comes in tiles of 512 fine px', () => {
    expect(FINE).toBe(4);
    expect(TERRAIN_TILE).toBe(512);
  });

  it('draws the ground from lazily painted tiles: at zoom 4 every screen pixel is one fine pixel of the terrain', () => {
    const { r, made, screen, world } = fineSetup(4, 100, 100);
    r.draw();
    // the view (fine 80..720 x 200..600) touches four of the six tiles of the 1280 x 800 ground: only those are painted
    const tiles = made.filter((c) => c.width === TERRAIN_TILE && (c.height === TERRAIN_TILE || c.height === 800 - TERRAIN_TILE));
    expect(tiles.length, 'ground tiles created through the injected factory').toBe(4);
    expect(made.some((c) => c.width === 1280 && c.height === 800), 'no whole-map canvas').toBe(false);
    // inside the vignette's clear radius the output is the terrain, pixel for pixel: screen (sx, sy) = fine (sx + 80, sy + 200);
    // screen x 431 | 432 is the seam between two tiles (fine x 511 | 512)
    const t = renderTerrain(world.terrain, make);
    for (const [sx, sy] of [[320, 200], [300, 190], [341, 217], [250, 160], [400, 240], [431, 200], [432, 200], [433, 231]]) {
      expect(screen(sx, sy), `${sx},${sy}`).toEqual(terrainPx(t, sx + 80, sy + 200));
    }
  });

  it('at zoom 8 one fine terrain pixel is a crisp 2x2 block of screen pixels', () => {
    const { r, screen, world } = fineSetup(8, 100, 100);
    r.draw();
    const t = renderTerrain(world.terrain, make);
    // screen (320,200) = world (100,100) = fine (400,400); screen = 320 + (fine/4 - 100) * 8
    const probes: [number, number][] = [[400, 400], [403, 398], [390, 407], [411, 393], [396, 404]];
    for (const [fx, fy] of probes) {
      const sx = 320 + (fx / 4 - 100) * 8;
      const sy = 200 + (fy / 4 - 100) * 8;
      const want = terrainPx(t, fx, fy);
      for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
        expect(screen(sx + dx, sy + dy), `fine ${fx},${fy} +${dx},${dy}`).toEqual(want);
      }
    }
  });

  it('at a fractional zoom the tiles join without a seam: every pixel across a tile border is ground', () => {
    const { r, screen } = fineSetup(2.5, 128, 100); // the border between the first two tiles (world x 128) is mid-screen
    r.draw();
    for (let sx = 316; sx <= 324; sx++) {
      for (const sy of [150, 200, 250]) {
        const [red, green, blue] = screen(sx, sy);
        // soil is brown (r > g > b) and never as dark as the backdrop behind the map (#1a120b)
        expect(red > blue && red + green + blue > 80, `${sx},${sy}: ${red},${green},${blue}`).toBe(true);
      }
    }
  });

  it('after the first draw, tiles that come into view are painted within the time budget: at least one per draw', () => {
    const { r, made, camera, screen } = fineSetup(4, 60, 100); // fine x 0..560: the two left tiles of each row
    const tiles = (): number => made.filter((c) => c.width === TERRAIN_TILE || c.width === 1280 - 2 * TERRAIN_TILE).length;
    r.terrainBudgetMs = 0;
    r.draw();
    expect(tiles()).toBe(4); // the first draw paints everything in view, whatever the budget
    camera.x = 250; // fine x 680..1320: the right column (two tiles) comes into view at once
    r.draw();
    expect(tiles()).toBe(5);
    // the tile still missing (the lower one: the upper is nearer the screen centre) shows flat soil for this one draw:
    // screen (344.., 312..) is its corner, and a 12 x 12 patch there has only the few tones the vignette dither makes
    const tones = (): number => {
      const seen = new Set<string>();
      for (let y = 320; y < 332; y++) for (let x = 352; x < 364; x++) seen.add(screen(x, y).join());
      return seen.size;
    };
    expect(tones()).toBeLessThanOrEqual(3);
    r.draw();
    expect(tiles()).toBe(6);
    expect(tones()).toBeGreaterThan(6); // now it is textured ground
    r.draw();
    expect(tiles()).toBe(6);
  });

  it('paints one more tile ahead per draw until the neighbours of the view are there, then nothing more', () => {
    const { r, made } = fineSetup(4, 100, 100);
    const tiles = (): number => made.filter((c) => c.width === TERRAIN_TILE || c.width === 1280 - 2 * TERRAIN_TILE).length;
    r.draw();
    expect(tiles()).toBe(4);
    r.draw();
    expect(tiles()).toBe(5);
    r.draw();
    expect(tiles()).toBe(6); // the whole base map
    r.draw();
    r.draw();
    expect(tiles()).toBe(6);
  });
});

describe('Renderer draw order', () => {
  const food = (kind: 'berry', x: number, y: number) => ({ id: 99, kind, x, y, piecesLeft: 1 });

  it('food is drawn above the terrain, the queen above food, ants above both', () => {
    const { world, r, px } = setup();
    world.food.push(food('berry', 150, 100));
    r.draw();
    const onBerry = px(150.5, 100.5);
    expect(onBerry[0]).toBeGreaterThan(onBerry[1] + 60); // red berry, not ground
    r.setQueen({ visible: true, x: 150, y: 100, digProgress: 0 });
    r.draw();
    const withQueen = px(150.5, 100.5);
    expect(Math.max(...withQueen)).toBeLessThan(80); // black queen body hides the berry
    r.setQueen(null);
    const a = world.spawnAnt();
    a.x = 150;
    a.y = 100;
    a.heading = 0;
    r.draw();
    // somewhere inside the ant footprint a black ant pixel hides the berry
    let black = 0;
    for (let dx = -3; dx <= 3; dx += 0.5) {
      const p = px(150 + dx + 0.25, 100.25);
      if (Math.max(...p) < 80) black++;
    }
    expect(black).toBeGreaterThan(2);
  });

  it('pheromone and terrain overlays still line up with the terrain: darkening covers the whole world rectangle', () => {
    const { r, px } = setup();
    r.setView('pheromone');
    r.draw();
    // far corners of the world rectangle (inside the screen at fit zoom) are darkened like the middle
    for (const [wx, wy] of [[2, 2], [158, 98], [300, 190], [20, 180]]) {
      expect(Math.max(...px(wx, wy)), `${wx},${wy}`).toBeLessThan(60);
    }
    r.setView('terrain');
    r.draw();
    for (const [wx, wy] of [[2, 2], [300, 190]]) {
      expect(Math.max(...px(wx, wy)), `${wx},${wy}`).toBeLessThan(80);
    }
  });
});

describe('Renderer worker ants (rotation, walking, cache)', () => {
  function antSetup() {
    const made: CanvasLike[] = [];
    const rec = (w: number, h: number): CanvasLike => {
      const c = make(w, h);
      made.push(c);
      return c;
    };
    const canvas = createCanvas(1, 1);
    Object.assign(canvas, { clientWidth: 640, clientHeight: 400 });
    const world = World.create(7);
    const camera = new Camera(640, 400);
    camera.zoom = 4;
    camera.x = 100;
    camera.y = 100;
    const r = new Renderer(canvas as unknown as HTMLCanvasElement, world, camera, rec);
    // the screen area around world (100, 100): 40 x 40 art px at zoom 4 would be 160 px; sample the 40x40 screen px core
    const snap = (): number[] => Array.from(canvas.getContext('2d').getImageData(300, 180, 40, 40).data);
    const ant = world.spawnAnt();
    ant.x = 100;
    ant.y = 100;
    ant.heading = 0;
    return { r, world, ant, made, snap, camera };
  }

  it('an ant heading down (pi/2) is drawn differently from one heading right (0)', () => {
    const { r, ant, snap } = antSetup();
    ant.heading = 0;
    r.draw();
    const right = snap();
    ant.heading = Math.PI / 2;
    r.draw();
    const down = snap();
    expect(down).not.toEqual(right);
    ant.heading = Math.PI;
    r.draw();
    expect(snap()).not.toEqual(right);
  });

  it('a standing ant keeps its frame; a walking ant animates', () => {
    const { r, ant, snap } = antSetup();
    r.draw();
    const first = snap();
    for (let i = 0; i < 5; i++) r.draw();
    expect(snap()).toEqual(first);
    expect(ant.x).toBe(100);
    const { r: r2, ant: a2, snap: s2 } = antSetup();
    r2.draw();
    const f0 = s2();
    a2.x += 0.75; // quarter stride = next frame (then snap back to the same pixel grid)
    r2.draw();
    a2.x -= 0.75;
    r2.draw(); // moving back advances the phase again by another quarter
    expect(s2()).not.toEqual(f0);
  });

  it('prunes stride state of ants that are gone, and builds the sprite cache only once per Renderer', () => {
    const { r, world, ant, made } = antSetup();
    const extra = world.spawnAnt();
    extra.x = 120;
    extra.y = 110;
    // ground tiles are painted ahead on the next draws (see 'Renderer fine-grid terrain'); they are not sprites
    const sprites = (): number => made.filter((c) => c.width < 200 && c.height < 200).length;
    r.draw();
    const afterFirst = sprites();
    expect(afterFirst).toBeGreaterThan(0);
    expect((r as unknown as { strides: Map<number, unknown> }).strides.size).toBe(2);
    r.draw();
    r.draw();
    expect(sprites()).toBe(afterFirst);
    world.ants.splice(world.ants.indexOf(extra), 1);
    r.draw();
    const strides = (r as unknown as { strides: Map<number, unknown> }).strides;
    expect(strides.size).toBe(1);
    expect(strides.has(ant.id)).toBe(true);
    expect(sprites()).toBe(afterFirst);
  });
});

describe('Renderer follows the map size', () => {
  function growSetup() {
    const made: CanvasLike[] = [];
    const rec = (w: number, h: number): CanvasLike => {
      const c = make(w, h);
      made.push(c);
      return c;
    };
    const canvas = createCanvas(1, 1);
    Object.assign(canvas, { clientWidth: 640, clientHeight: 400 });
    const world = World.create(7);
    const camera = new Camera(640, 400);
    const r = new Renderer(canvas as unknown as HTMLCanvasElement, world, camera, rec);
    return { world, r, made, camera, canvas };
  }
  const sized = (made: CanvasLike[], w: number, h: number): CanvasLike[] =>
    made.filter((c) => (c as unknown as { width: number }).width === w && (c as unknown as { height: number }).height === h);

  /** The whole base map on a 640 x 400 screen: zoom 2, so one screen pixel is 2 x 2 fine pixels and all six tiles are in view. */
  function wholeMap() {
    const s = growSetup();
    s.camera.zoom = 2;
    s.camera.x = 160;
    s.camera.y = 100;
    s.r.terrainBudgetMs = Infinity; // paint every tile that comes into view at once (the default spreads them over draws)
    return s;
  }

  it('keeps the ground tiles of the old map when the map grows and paints only the tiles the new ground touches', () => {
    const { world, r, made } = wholeMap();
    r.draw();
    // 1280 x 800 fine px = 3 x 2 tiles: 512 512 256 wide, 512 288 high
    expect(sized(made, 512, 512).length).toBe(2);
    expect(sized(made, 256, 512).length).toBe(1);
    expect(sized(made, 512, 288).length).toBe(2);
    expect(sized(made, 256, 288).length).toBe(1);
    const before = made.length;
    world.growMapTo(1);
    r.draw();
    // 1520 x 952: 512 512 496 wide, 512 440 high. The two full tiles lie wholly in the old map and stay; the four on the
    // old edge are made again (their old pixels copied, see the next test).
    const { w, h } = world.terrain;
    expect([w * FINE, h * FINE]).toEqual([1520, 952]);
    expect(sized(made, 512, 512).length).toBe(2);
    expect(sized(made, 496, 512).length).toBe(1);
    expect(sized(made, 512, 440).length).toBe(2);
    expect(sized(made, 496, 440).length).toBe(1);
    expect(made.length).toBe(before + 4);
    r.draw();
    r.draw();
    expect(made.length).toBe(before + 4);
  });

  it('on growth the ground already on screen stays pixel-identical and equals a from-scratch render', () => {
    const { world, r, made, canvas } = wholeMap();
    r.draw();
    const px = (c: CanvasLike, w = c.width, h = c.height) => c.getContext('2d')!.getImageData(0, 0, w, h).data;
    const same = (a: Uint8ClampedArray, b: Uint8ClampedArray): boolean => a.length === b.length && a.every((v, i) => v === b[i]);
    const crop = (c: CanvasLike, x: number, y: number, w: number, h: number) => c.getContext('2d')!.getImageData(x, y, w, h).data;
    const base = renderTerrain(world.terrain, make);
    const inner = sized(made, 512, 512).find((c) => same(px(c), crop(base, 0, 0, 512, 512)))!; // tile (0, 0)
    const edge = sized(made, 256, 512)[0]; // tile (2, 0): cut by the right edge of the base map
    expect(inner, 'tile (0, 0) shows the first 512 x 512 fine px of the terrain').toBeDefined();
    expect(same(px(edge), crop(base, 1024, 0, 256, 512))).toBe(true);
    // mark both: after the growth the marks must still be there (the old ground is kept / copied, not painted again)
    for (const c of [inner, edge]) {
      const g = c.getContext('2d')!;
      g.fillStyle = '#ff00ff';
      g.fillRect(10, 10, 2, 2);
    }
    const oldInner = px(inner);
    const oldEdge = px(edge);
    world.growMapTo(1);
    r.draw();
    expect(sized(made, 512, 512).length, 'the inner tile is not made again').toBe(2);
    expect(same(px(inner), oldInner), 'inner tile untouched').toBe(true);
    const grown = sized(made, 496, 512)[0]; // tile (2, 0) again, now reaching into the new strip
    expect(same(px(grown, 256, 512), oldEdge), 'old part of the edge tile copied unchanged').toBe(true);
    // the new strip is what a from-scratch render of the grown terrain shows there
    const fresh = renderTerrain(world.terrain, make);
    expect(same(crop(grown, 256, 0, 240, 512), crop(fresh, 1280, 0, 240, 512)), 'new strip equals a fresh render').toBe(true);
    const below = sized(made, 512, 440)[0];
    expect(same(crop(below, 0, 288, 512, 152), crop(fresh, 0, 800, 512, 152)) || same(crop(below, 0, 288, 512, 152), crop(fresh, 512, 800, 512, 152))).toBe(true);
    // and the screen shows the kept tile: screen pixel (5, 5) = fine (10..11, 10..11) is the magenta mark (under the vignette)
    const d = canvas.getContext('2d').getImageData(5, 5, 1, 1).data;
    expect(d[0]).toBeGreaterThan(d[1] + 20);
    expect(d[2]).toBeGreaterThan(d[1] + 20);
  });

  it('trail canvas, glow and overlay have the size of the map and are rebuilt on growth', () => {
    const { world, r, made } = growSetup();
    r.setView('pheromone');
    r.draw();
    expect(sized(made, 320, 200).length).toBe(2); // glow + trail
    world.growMapTo(1);
    world.pher.deposit(world.terrain.w - 2.5, world.terrain.h - 2.5, 5);
    r.draw();
    const { w, h } = world.terrain;
    expect(sized(made, w, h).length).toBe(2);
    r.setView('terrain');
    r.draw();
    expect(sized(made, w, h).length).toBe(3);
    world.growMapTo(2);
    r.draw();
    expect(sized(made, world.terrain.w, world.terrain.h).length).toBe(1);
  });

  it('pheromone deposited in the new area is drawn', () => {
    const canvas = createCanvas(1, 1);
    Object.assign(canvas, { clientWidth: 640, clientHeight: 400 });
    const world = World.create(7);
    const camera = new Camera(640, 400);
    const r = new Renderer(canvas as unknown as HTMLCanvasElement, world, camera, make);
    world.growMapTo(1);
    camera.setWorldSize(world.terrain.w, world.terrain.h);
    camera.zoom = 4;
    camera.x = 350;
    camera.y = 210;
    camera.clamp();
    world.pher.deposit(350.5, 210.5, 5);
    r.setView('pheromone');
    r.draw();
    const s = camera.worldToScreen(350.25, 210.25);
    const d = canvas.getContext('2d').getImageData(Math.floor(s.x), Math.floor(s.y), 1, 1).data;
    expect(d[2]).toBeGreaterThan(d[0] + 40);
  });
});

describe('Renderer spider and web', () => {
  const dark = (p: number[]) => Math.max(...p) < 40; // the spider body (at most #261d16), darker than the ground (>= #352517)

  /** The spider in the middle of the screen at zoom 4 (one screen pixel = one fine pixel, no vignette there). */
  function spiderSetup() {
    const s = setup('normal');
    s.world.step(STEP_S); // creates the spider
    const sp = s.world.spider!;
    s.camera.zoom = 4;
    s.camera.x = sp.x;
    s.camera.y = sp.y;
    return { ...s, sp };
  }
  const all = (canvas: { getContext(t: '2d'): any; width: number; height: number }) =>
    Array.from(canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data as Uint8ClampedArray);

  const kill = (sp: { alive: boolean; respawnT: number }) => {
    sp.alive = false;
    sp.respawnT = 100;
  };
  const px4 = (canvas: { getContext(t: '2d'): any; width: number; height: number }) => {
    const d = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data as Uint8ClampedArray;
    return (sx: number, sy: number): number[] => Array.from(d.slice((sy * canvas.width + sx) * 4, (sy * canvas.width + sx) * 4 + 3));
  };
  /** Screen pixels (not part of the spider body) that a living spider's web changes, found by diffing against a dead-spider render. */
  function webPixels() {
    const live = spiderSetup();
    live.r.draw();
    const a = all(live.canvas);
    const dead = spiderSetup();
    kill(dead.sp);
    dead.r.draw();
    const b = all(dead.canvas);
    const c = live.camera.worldToScreen(live.sp.x, live.sp.y);
    const out: { sx: number; sy: number }[] = [];
    const W = live.canvas.width;
    for (let i = 0; i < a.length; i += 4) {
      if (a[i] === b[i] && a[i + 1] === b[i + 1] && a[i + 2] === b[i + 2]) continue;
      const sx = (i / 4) % W;
      const sy = Math.floor(i / 4 / W);
      if (Math.hypot(sx - c.x, sy - c.y) > 44) out.push({ sx, sy }); // beyond the spider's own body and legs (~32 screen px)
    }
    return { out, a, b };
  }

  it('draws the spider body and the web around it while it lives', () => {
    const { r, px, sp, world } = spiderSetup();
    expect(sp.alive).toBe(true);
    r.draw();
    expect(dark(px(sp.x + 0.25, sp.y + 0.25))).toBe(true);
    kill(sp);
    r.draw();
    expect(dark(px(sp.x + 0.25, sp.y + 0.25))).toBe(false);
    expect(world.spider!.alive).toBe(false);
    // the web: hundreds of screen pixels away from the body differ between the alive and the dead render
    expect(webPixels().out.length).toBeGreaterThan(300);
  });

  it('renderer draws no spider when it is dead', () => {
    const dead = spiderSetup();
    kill(dead.sp);
    dead.r.draw();
    expect(dark(dead.px(dead.sp.x + 0.25, dead.sp.y + 0.25))).toBe(false);
    // a dead spider leaves exactly the render of a world that never had one
    const none = spiderSetup();
    none.world.spider = null;
    none.r.draw();
    expect(all(none.canvas)).toEqual(all(dead.canvas));
  });

  it('a sandbox world has a spider in the lower right corner and draws it', () => {
    const sb = setup();
    expect(sb.world.spider).toBeNull();
    sb.world.step(STEP_S);
    expect(sb.world.spider?.corner).toBe(1);
    sb.r.draw();
    // the render differs from that of an identical world without a spider
    const twin = setup();
    twin.world.noSpider = true;
    twin.world.step(STEP_S);
    twin.r.draw();
    expect(all(sb.canvas)).not.toEqual(all(twin.canvas));
  });

  it('draws nothing in the pheromone and terrain views', () => {
    for (const view of ['pheromone', 'terrain'] as const) {
      const live = spiderSetup();
      live.r.setView(view);
      live.r.draw();
      const a = all(live.canvas);
      const dead = spiderSetup();
      dead.sp.alive = false;
      dead.sp.respawnT = 100;
      dead.r.setView(view);
      dead.r.draw();
      expect(all(dead.canvas), view).toEqual(a);
    }
  });

  it('renderer draws the web before the ants', () => {
    // find a real thread pixel, then stand an ant on it: the ant's opaque pixels must stay as they are (web under the ant)
    const { out } = webPixels();
    const t = out.find((p) => p.sx > 380 && p.sx < 470 && p.sy > 120 && p.sy < 280) ?? out[0]; // inside the vignette's clear middle
    const antColours = new Set(ANT_RGBA.filter((c) => c[3] === 255).map((c) => c.slice(0, 3).join()));
    const place = (kill_: boolean) => {
      const s = spiderSetup();
      if (kill_) kill(s.sp);
      const a = s.world.spawnAnt();
      const w = { x: (t.sx - 320) / 4 + s.sp.x, y: (t.sy - 200) / 4 + s.sp.y };
      a.x = w.x;
      a.y = w.y;
      a.heading = 0;
      a.state = 'wander';
      s.r.draw();
      return px4(s.canvas);
    };
    const withWeb = place(false);
    const noWeb = place(true);
    let overlap = 0;
    const live = spiderSetup();
    live.r.draw();
    const webOnly = px4(live.canvas);
    const deadOnly = (() => {
      const d = spiderSetup();
      kill(d.sp);
      d.r.draw();
      return px4(d.canvas);
    })();
    for (let dy = -28; dy <= 28; dy++) {
      for (let dx = -32; dx <= 32; dx++) {
        const x = t.sx + dx;
        const y = t.sy + dy;
        const ant = noWeb(x, y);
        const isWeb = webOnly(x, y).join() !== deadOnly(x, y).join();
        if (antColours.has(ant.join()) && ant.join() !== deadOnly(x, y).join() && isWeb) {
          overlap++; // an opaque pixel of the ant where a web thread lies
          expect(withWeb(x, y), `${x},${y}`).toEqual(ant);
        }
      }
    }
    expect(overlap).toBeGreaterThan(0);
  });
});
