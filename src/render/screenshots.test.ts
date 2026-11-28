// @ts-nocheck -- node-only helper (fs / process); skipped unless ANT_SHOTS is set, so it never runs in the normal suite.
/**
 * Reproducible screenshots from the real Renderer in node (no browser, no HTML toolbar):
 *   ANT_SHOTS=docs/design npx vitest run src/render/screenshots.test.ts
 * writes screenshot-normal.png and screenshot-pheromone.png (800 x 335, zoom 4) plus nest-zoom4.png (1200 x 800, zoom 4).
 * With ANT_SHOT_PROPS=1 it also writes close-ups (zoom 12, i.e. three screen pixels per fine pixel) of the ground
 * features and of the props: props-ground.png, props-bush.png, props-spider.png, props-nests.png, props-hive.png.
 * The world is seeded and stepped deterministically, so the output is the same on every run.
 */
import { createCanvas } from '@napi-rs/canvas';
import { mkdirSync, writeFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NEST, STEP_S } from '../sim/constants';
import { World } from '../sim/world';
import { Camera } from '../ui/camera';
import { Renderer, type View } from './renderer';
import type { CanvasLike } from './terrainRender';

const dir = process.env.ANT_SHOTS;
const props = !!process.env.ANT_SHOT_PROPS;
const make = (w: number, h: number): CanvasLike => createCanvas(w, h) as unknown as CanvasLike;

function frame(world: World, w: number, h: number, cx: number, cy: number, view: View, queen = false, zoom = 4) {
  const canvas = createCanvas(1, 1);
  Object.assign(canvas, { clientWidth: w, clientHeight: h });
  const camera = new Camera(w, h, world.terrain.w, world.terrain.h);
  camera.zoom = zoom;
  camera.x = cx;
  camera.y = cy;
  const r = new Renderer(canvas as unknown as HTMLCanvasElement, world, camera, make);
  r.setView(view);
  if (queen) r.setQueen({ visible: true, x: 40, y: 150, digProgress: 0 });
  r.draw();
  return canvas;
}

const shot = (world: World, w: number, h: number, cx: number, cy: number, view: View, queen = false, zoom = 4): Buffer =>
  frame(world, w, h, cx, cy, view, queen, zoom).toBuffer('image/png');

/** Several close-ups (each w x h screen px around a world point) side by side in rows of `cols`. */
function sheet(world: World, spots: [number, number][], w: number, h: number, cols: number, zoom = 12): Buffer {
  const rows = Math.ceil(spots.length / cols);
  const out = createCanvas(cols * w, rows * h);
  const g = out.getContext('2d');
  spots.forEach(([x, y], i) => g.drawImage(frame(world, w, h, x, y, 'normal', false, zoom), (i % cols) * w, Math.floor(i / cols) * h));
  return out.toBuffer('image/png');
}

describe.skipIf(!dir)('screenshots', () => {
  beforeEach(() => vi.stubGlobal('window', { devicePixelRatio: 1, innerWidth: 800, innerHeight: 335 }));
  afterEach(() => vi.unstubAllGlobals());

  it('writes the PNGs', () => {
    mkdirSync(dir, { recursive: true });
    const world = World.create(5);
    world.placeFood('beetle', 100, 105);
    world.placeFood('caterpillar', 118, 128);
    world.placeFood('fly', 84, 98);
    world.placeFood('berry', 120, 150);
    world.placeFood('mushroom', 70, 160);
    world.placeFood('carrion', 90, 178);
    for (let i = 0; i < 14; i++) world.spawnAnt();
    for (let i = 0; i < 120; i++) world.step(0.1);
    // fresh food on top of what the ants have already started to carry away
    world.placeFood('beetle', 104, 142);
    world.placeFood('berry', 128, 136);
    world.placeFood('fly', 92, 126);
    world.placeFood('mushroom', 138, 118);
    world.placeFood('carrion', 112, 168);
    world.placeFood('caterpillar', 70, 130);
    for (let i = 0; i < 20; i++) world.step(0.1);
    expect(world.ants.length).toBeGreaterThan(5);
    // a few ants on the food and on the way back, so every sprite meets an ant in the picture
    world.ants.slice(0, 10).forEach((a, i) => {
      a.x = 60 + (i % 5) * 17 + (i >= 5 ? 6 : 0);
      a.y = 118 + Math.floor(i / 5) * 24 + (i % 3) * 3;
      a.heading = i % 2 ? 0.4 : Math.PI - 0.3;
      a.carry = i % 3 === 0 ? 1 : 0;
    });
    writeFileSync(`${dir}/screenshot-normal.png`, shot(world, 800, 335, 100, 138, 'normal'));
    writeFileSync(`${dir}/screenshot-pheromone.png`, shot(world, 800, 335, 100, 138, 'pheromone'));
    writeFileSync(`${dir}/nest-zoom4.png`, shot(world, 1200, 800, 150, 100, 'normal'));
  });

  it.skipIf(!props)('writes the close-ups of the ground features and the props', () => {
    mkdirSync(dir, { recursive: true });
    const empty = (): World => {
      const w = World.create(5);
      w.food.length = 0;
      w.ants.length = 0;
      return w;
    };
    // ground: the biggest stone, the thickest twig's cut end, a moss cushion, a leaf, a tuft of grass, needles, the crater
    const ground = empty();
    const fs = ground.terrain.features;
    const pick = (k: string, n = 0) => fs.filter((f) => f.kind === k)[n];
    const stone = fs.filter((f) => f.kind === 'stone').sort((a, b) => b.rx - a.rx)[0];
    const twig = fs.filter((f) => f.kind === 'twig').sort((a, b) => b.t - a.t)[0];
    const spots: [number, number][] = [
      [stone.x, stone.y],
      [twig.x1, twig.y1],
      [pick('moss', 2).x, pick('moss', 2).y],
      [pick('leaf', 2).x, pick('leaf', 2).y],
      [pick('grass', 2).x, pick('grass', 2).y],
      [pick('needle', 2).x, pick('needle', 2).y],
      [NEST.x, NEST.y],
      [200, 60],
    ];
    writeFileSync(`${dir}/props-ground.png`, sheet(ground, spots, 560, 420, 4));

    // the bush with all its aphids: the whole bush at zoom 2, then two close-ups
    const bw = empty();
    bw.growMapTo(6);
    bw.bush = { x: 330, y: 220, aphids: 15, dropT: 0 };
    const bush = createCanvas(1700, 760);
    const bg = bush.getContext('2d');
    bg.drawImage(frame(bw, 760, 760, 330, 235, 'normal', false, 2), 0, 0);
    bg.drawImage(frame(bw, 940, 380, 300, 150, 'normal', false, 4), 760, 0);
    bg.drawImage(frame(bw, 940, 380, 362, 300, 'normal', false, 12), 760, 380);
    writeFileSync(`${dir}/props-bush.png`, bush.toBuffer('image/png'));

    // the spider on its web (default zoom and close up)
    const sw = World.create(5, 'normal');
    sw.step(STEP_S);
    sw.food.length = 0;
    const sp = sw.spider;
    const spider = createCanvas(1400, 560);
    const sg = spider.getContext('2d');
    sg.drawImage(frame(sw, 560, 560, sp.x, sp.y, 'normal', false, 4), 0, 0);
    sg.drawImage(frame(sw, 840, 560, sp.x, sp.y, 'normal', false, 12), 560, 0);
    writeFileSync(`${dir}/props-spider.png`, spider.toBuffer('image/png'));

    // the red nest, the same nest taken by the colony, the tunnel mounds to a satellite nest, an acid squirt
    const nw = empty();
    nw.redNest = { x: 150, y: 60, owner: 'red', trickleT: 0 };
    nw.satellite = { x: 230, y: 130 };
    nw.milestones.add(500);
    const a = nw.spawnAnt();
    Object.assign(a, { x: 190, y: 60, heading: 0, sprayT: 0.12, sprayTo: { x: 204, y: 60 } });
    const b = nw.spawnAnt();
    Object.assign(b, { x: 204, y: 60, heading: Math.PI });
    writeFileSync(`${dir}/props-nests.png`, sheet(nw, [[150, 60], [230, 130], [197, 60], [150, 138]], 560, 420, 4));

    // the hive with its bees awake
    const hw = empty();
    hw.hive = { x: 200, y: 110, honeyT: 0 };
    hw.bees = Array.from({ length: 8 }, (_, i) => ({ id: i, x: 172 + i * 8, y: 86 + ((i * 7) % 5) * 7, heading: i % 2 ? 0 : Math.PI, stingCd: 0 }));
    const hive = createCanvas(1400, 600);
    const hg = hive.getContext('2d');
    hg.drawImage(frame(hw, 500, 600, 200, 100, 'normal', false, 4), 0, 0);
    hg.drawImage(frame(hw, 900, 600, 200, 96, 'normal', false, 12), 500, 0);
    writeFileSync(`${dir}/props-hive.png`, hive.toBuffer('image/png'));
  });
});
