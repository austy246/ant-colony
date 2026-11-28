import type { Terrain } from '../sim/terrain';
import { isAlive } from '../sim/food';
import type { Ant, World } from '../sim/world';
import type { Camera } from '../ui/camera';
import { NEST, SPIDER_WEB_R } from '../sim/constants';
import { bodyPos } from '../sim/spider';
import { ANT_FRAMES, antDirection } from './antArt';
import { BEETLE_FRAMES, BEETLE_STRIDE_ART_PX, CATERPILLAR_FRAMES, CATERPILLAR_STRIDE_ART_PX } from './preyAnim';
import { drawPreyItem, drawPuff, isFleeing, isHopping, isLiving, PreySprites } from './preySprites';
import { BushSprite, drawBush } from './bushArt';
import { drawBees, drawHive, HiveSprite } from './hiveArt';
import { beesSleep } from '../sim/hive';
import { drawRedNest, RedNestSprites } from './redNestArt';
import { drawSpider, drawWeb, SpiderSprite } from './spiderArt';
import { advanceStride, frameFor, type StrideState } from './stride';
import { drawSquirt } from './squirt';
import { ACID_RED_RGBA, ACID_RGBA, RED_RGBA, SELECTED_RGBA } from './antArt';
import { AntSprites, drawAnt, drawQueen, SUPER_MAJOR_SCALE } from './sprites';
import { FINE } from './fine';
import { TerrainTiles, type CanvasFactory, type CanvasLike } from './terrainRender';
import {
  buildHomeGlowCanvas,
  buildSurfaceOverlayCanvas,
  pheromoneAlpha,
  PHEROMONE_DARK,
  TERRAIN_DARK,
  RED_TRAIL_RGB,
  RED_WAR_TRAIL_RGB,
  WAR_TRAIL_RGB,
  TRAIL_RGB,
} from './views';

const defaultMake: CanvasFactory = (w, h) => {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
};

const byY = (p: Ant, q: Ant): number => p.y - q.y;

/** Ground tiles kept alive beyond the ones on screen (each at most 512 x 512 fine px, about 1 MB). */
const TILE_CAP = 48;
/** The first draw of a terrain paints up to this many visible tiles at once, whatever the time budget. */
const FIRST_SYNC = 24;
/** Flat soil shown for a moment where a ground tile is not painted yet. */
const SOIL = '#4a3524';
const PX = 1 / FINE;

const now = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** Small deterministic hash -> 0..1 for the scatter of crumbs on the tunnel mounds. */
function crumb(i: number, k: number): number {
  let h = (Math.imul(i + 1, 0x9e3779b1) ^ Math.imul(k + 7, 0x85ebca6b)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0;
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

export interface QueenState {
  visible: boolean;
  x: number;
  y: number;
  digProgress: number;
}

export type View = 'normal' | 'pheromone' | 'terrain';

export class Renderer {
  private ctx: CanvasRenderingContext2D;
  private view: View = 'normal';
  /** The ground, painted lazily tile by tile (only what has been on screen, the least recently seen tiles are dropped). */
  private tiles: TerrainTiles | null = null;
  /**
   * Time (ms) one draw may spend painting ground tiles that come into view; at least one is painted per draw and the
   * rest show flat soil until their turn. The first draw of a terrain paints what is on screen at once (up to FIRST_SYNC tiles).
   */
  terrainBudgetMs = 10;
  private dpr = 1;
  private cssW = 1;
  private cssH = 1;
  /** Ordered-dither vignette (one dither cell = one fine pixel on screen), rebuilt when the size or the zoom changes. */
  private vignette: CanvasLike | null = null;
  private vignetteKey = '';
  private sorted: Ant[] = [];
  private glowCanvas: CanvasLike | null = null;
  /** Map size (art pixels) the glow and trail canvases were built for; they are rebuilt when the map grows. */
  private viewCanvasW = 0;
  private viewCanvasH = 0;
  private overlayCanvas: CanvasLike | null = null;
  private overlayRef: Terrain | null = null;
  private queen: QueenState | null = null;
  /** Offscreen map-sized canvas + reused pixel buffer for the pheromone trail (one pixel per cell). */
  private trailCanvas: CanvasLike | null = null;
  private trailImage: ImageData | null = null;
  private antSprites: AntSprites | null = null;
  private redSprites: AntSprites | null = null;
  private selectedSprites: AntSprites | null = null;
  private acidSprites: AntSprites | null = null;
  private acidRedSprites: AntSprites | null = null;
  private bushSprite: BushSprite | null = null;
  private hiveSprite: HiveSprite | null = null;
  private nestSprites: RedNestSprites | null = null;
  private spiderSprite: SpiderSprite | null = null;
  /** Walking-animation state per ant id; entries of ants that are gone are pruned by generation. */
  private strides = new Map<number, StrideState>();
  private strideGen = 0;
  /** Living-prey sprites, the beetles' walking state (by food id, pruned by generation) and the dust puffs of killed ants. */
  private preySprites: PreySprites | null = null;
  private foodStrides = new Map<number, StrideState>();
  private foodGen = 0;
  private lastKilled = -1;
  private puffs: { x: number; y: number; t0: number }[] = [];

  constructor(
    private canvas: HTMLCanvasElement,
    private world: World,
    private camera: Camera,
    private make: CanvasFactory = defaultMake,
  ) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2d context unavailable');
    this.ctx = ctx;
    this.resize();
  }

  setView(v: View): void {
    this.view = v;
  }

  /** Intro queen (drawn above terrain/food, below ants); null or invisible = nothing. */
  setQueen(q: QueenState | null): void {
    this.queen = q;
  }

  getView(): View {
    return this.view;
  }

  /** Syncs the backing store to CSS size x devicePixelRatio and informs the camera (CSS pixels). */
  resize(): void {
    this.dpr = window.devicePixelRatio || 1;
    this.cssW = Math.max(1, this.canvas.clientWidth || window.innerWidth);
    this.cssH = Math.max(1, this.canvas.clientHeight || window.innerHeight);
    this.canvas.width = Math.round(this.cssW * this.dpr);
    this.canvas.height = Math.round(this.cssH * this.dpr);
    this.vignette = null;
    this.camera.resize(this.cssW, this.cssH);
  }

  draw(): void {
    const c = this.ctx;
    const { zoom } = this.camera;
    const w = this.canvas.width;
    const h = this.canvas.height;

    c.setTransform(1, 0, 0, 1, 0, 0);
    c.fillStyle = '#1a120b';
    c.fillRect(0, 0, w, h);
    c.imageSmoothingEnabled = false;

    // The ground is on the fine grid (terrain.w*FINE x terrain.h*FINE); with smoothing off one fine pixel is a quarter
    // of an art pixel, the same pixel size as the ants and sprites.
    this.drawGround(c);

    // CSS px -> device px, then camera.
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    c.translate(this.cssW / 2 - this.camera.x * zoom, this.cssH / 2 - this.camera.y * zoom);
    c.scale(zoom, zoom);
    c.imageSmoothingEnabled = false;

    if (this.view === 'pheromone') this.drawPheromoneView(c);
    else if (this.view === 'terrain') this.drawTerrainView(c);
    else {
      // the bush lies on the ground under the food (the aphids' drops of honeydew hang on it) and the ants
      const redNest = this.world.redNest;
      if (redNest) drawRedNest(c, redNest, this.world.time, (this.nestSprites ??= new RedNestSprites(this.make)));
      const sat = this.world.satellite;
      if (sat) {
        // the super colony's tunnel: a line of dark mounds of earth between the two nests
        if (this.world.milestones.has(500)) {
          const len = Math.hypot(sat.x - NEST.x, sat.y - NEST.y);
          const steps = Math.floor(len / 6);
          for (let i = 1; i < steps; i++) {
            const f = i / steps;
            drawTunnelMound(c, NEST.x + (sat.x - NEST.x) * f, NEST.y + (sat.y - NEST.y) * f, i);
          }
        }
        drawRedNest(c, { x: sat.x, y: sat.y, owner: 'black', trickleT: 0 }, this.world.time, (this.nestSprites ??= new RedNestSprites(this.make)));
      }
      const bush = this.world.bush;
      if (bush) drawBush(c, bush, this.world.time, (this.bushSprite ??= new BushSprite(this.make)));
      const hive = this.world.hive;
      if (hive) drawHive(c, hive, (this.hiveSprite ??= new HiveSprite(this.make)));
      this.drawFoodLayer(c);
      const q = this.queen;
      if (q?.visible) drawQueen(c, q.x, q.y, q.digProgress);
      // The spider's web lies on the ground under the ants; the spider sits on it, also under the ants.
      const sp = this.world.spider;
      const halfW = this.cssW / 2 / zoom + SPIDER_WEB_R;
      const halfH = this.cssH / 2 / zoom + SPIDER_WEB_R;
      if (sp?.alive && Math.abs(sp.x - this.camera.x) <= halfW && Math.abs(sp.y - this.camera.y) <= halfH) {
        drawWeb(c, sp.x, sp.y, SPIDER_WEB_R, this.world.time);
        drawSpider(c, bodyPos(sp).x, bodyPos(sp).y, (this.spiderSprite ??= new SpiderSprite(this.make)));
      }

      const ants = this.sorted;
      ants.length = 0;
      for (const a of this.world.ants) {
        // an ant underground is not on the surface; it has no stride entry either, so it comes out with a fresh gait
        if (a.state === 'nest') this.strides.delete(a.id);
        else ants.push(a);
      }
      ants.sort(byY);
      const sprites = (this.antSprites ??= new AntSprites(this.make));
      const gen = ++this.strideGen;
      for (const a of ants) {
        const st = advanceStride(this.strides.get(a.id), a.x, a.y);
        st.gen = gen;
        this.strides.set(a.id, st);
        const spr = a.acidT !== undefined
          ? (this.acidSprites ??= new AntSprites(this.make, ACID_RGBA))
          : a.id === this.world.selectedAntId
            ? (this.selectedSprites ??= new AntSprites(this.make, SELECTED_RGBA))
            : sprites;
        drawAnt(c, spr, a.x, a.y, antDirection(a.heading), frameFor(st.phase, ANT_FRAMES), a.carry > 0 || a.carryLeaf !== undefined, a.superMajor ? SUPER_MAJOR_SCALE : 1, a.major === true);
      }
      for (const a of ants) if (a.sprayT !== undefined) drawSquirt(c, a);
      const reds = this.world.reds;
      if (reds.length > 0) {
        // red raiders: the same ant art in red, a simple time-driven gait (they are not tracked by the stride state)
        const rs = (this.redSprites ??= new AntSprites(this.make, RED_RGBA));
        for (const r of reds) {
          drawAnt(c, r.acidT !== undefined ? (this.acidRedSprites ??= new AntSprites(this.make, ACID_RED_RGBA)) : rs, r.x, r.y, antDirection(r.heading), r.fightT !== undefined || r.sprayT !== undefined || r.gnawT !== undefined ? 0 : Math.floor(this.world.time * 8 + r.id) % ANT_FRAMES, (r.carry ?? 0) > 0);
          if (r.sprayT !== undefined) drawSquirt(c, r);
        }
      }
      if (this.strides.size > ants.length) {
        const kills = this.lastKilled >= 0 ? this.world.antsKilled - this.lastKilled : 0;
        for (const [id, st] of this.strides) {
          if (st.gen === gen) continue;
          this.strides.delete(id);
          if (kills > 0) this.puffIfKilled(st.x, st.y);
        }
      }
      if (this.world.hive) drawBees(c, this.world.bees, this.world.time, beesSleep(this.world.season, this.world.raining));
      this.drawPuffs(c);
    }
    this.lastKilled = this.world.antsKilled;

    // Map rim: a stepped dark frame with a lit inner edge, so the edge of the world reads as a deliberate border.
    this.drawRim(c);

    // Vignette in screen space.
    c.setTransform(1, 0, 0, 1, 0, 0);
    const block = Math.max(1, Math.round((zoom * this.dpr) / FINE));
    const key = `${w}x${h}@${block}`;
    if (!this.vignette || this.vignetteKey !== key) {
      this.vignette = buildDitherVignette(this.make, Math.ceil(w / block), Math.ceil(h / block));
      this.vignetteKey = key;
    }
    c.imageSmoothingEnabled = false;
    const vw = Math.ceil(w / block) * block;
    const vh = Math.ceil(h / block) * block;
    c.drawImage(this.vignette as unknown as CanvasImageSource, 0, 0, vw, vh);
  }

  /**
   * Draws the visible ground tiles in device pixels (tile edges rounded to whole pixels, so neighbours never leave a
   * seam at fractional zoom). Tiles that are not painted yet are painted nearest the screen centre first, within
   * terrainBudgetMs; when nothing is missing, one tile of the ring just outside the view is painted ahead per draw so
   * panning rarely has to wait.
   */
  private drawGround(c: CanvasRenderingContext2D): void {
    const terrain = this.world.terrain;
    const tiles = (this.tiles ??= new TerrainTiles(this.make));
    tiles.setTerrain(terrain); // map growth keeps the tiles already painted (nothing on screen changes)
    tiles.frame++;
    const { zoom } = this.camera;
    const k = (zoom * this.dpr) / FINE; // device px per fine px
    const ox = (this.cssW / 2 - this.camera.x * zoom) * this.dpr; // device position of the map's corner
    const oy = (this.cssH / 2 - this.camera.y * zoom) * this.dpr;
    const size = tiles.size;
    const cols = tiles.cols;
    const rows = tiles.rows;
    const tx0 = Math.max(0, Math.floor(-ox / k / size));
    const tx1 = Math.min(cols - 1, Math.floor((this.canvas.width - ox) / k / size));
    const ty0 = Math.max(0, Math.floor(-oy / k / size));
    const ty1 = Math.min(rows - 1, Math.floor((this.canvas.height - oy) / k / size));
    if (tx1 < tx0 || ty1 < ty0) return;

    const missing: { tx: number; ty: number; d: number }[] = [];
    const mx = (this.canvas.width / 2 - ox) / k / size - 0.5;
    const my = (this.canvas.height / 2 - oy) / k / size - 0.5;
    const first = tiles.count === 0;
    for (let ty = ty0; ty <= ty1; ty++) {
      for (let tx = tx0; tx <= tx1; tx++) if (!tiles.peek(tx, ty)) missing.push({ tx, ty, d: Math.hypot(tx - mx, ty - my) });
    }
    missing.sort((p, q) => p.d - q.d);
    const t0 = now();
    let painted = 0;
    for (const m of missing) {
      if ((!first || painted >= FIRST_SYNC) && painted > 0 && now() - t0 >= this.terrainBudgetMs) break;
      tiles.get(m.tx, m.ty);
      painted++;
    }

    c.setTransform(1, 0, 0, 1, 0, 0);
    c.imageSmoothingEnabled = false;
    const fw = terrain.w * FINE;
    const fh = terrain.h * FINE;
    for (let ty = ty0; ty <= ty1; ty++) {
      const y0 = Math.round(oy + ty * size * k);
      const y1 = Math.round(oy + Math.min(fh, (ty + 1) * size) * k);
      for (let tx = tx0; tx <= tx1; tx++) {
        const x0 = Math.round(ox + tx * size * k);
        const x1 = Math.round(ox + Math.min(fw, (tx + 1) * size) * k);
        const tile = tiles.peek(tx, ty);
        if (tile) c.drawImage(tile as unknown as CanvasImageSource, x0, y0, x1 - x0, y1 - y0);
        else {
          c.fillStyle = SOIL;
          c.fillRect(x0, y0, x1 - x0, y1 - y0);
        }
      }
    }

    const ring = 2 * (tx1 - tx0 + ty1 - ty0 + 4);
    if (painted === 0 && tiles.count < TILE_CAP) {
      ahead: for (let ty = Math.max(0, ty0 - 1); ty <= Math.min(rows - 1, ty1 + 1); ty++) {
        for (let tx = Math.max(0, tx0 - 1); tx <= Math.min(cols - 1, tx1 + 1); tx++) {
          if (tiles.peek(tx, ty)) continue;
          tiles.get(tx, ty);
          break ahead;
        }
      }
    }
    tiles.trim(Math.max(TILE_CAP, (tx1 - tx0 + 1) * (ty1 - ty0 + 1) + ring));
  }

  private drawRim(c: CanvasRenderingContext2D): void {
    const { zoom } = this.camera;
    const t = this.world.terrain;
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    c.translate(this.cssW / 2 - this.camera.x * zoom, this.cssH / 2 - this.camera.y * zoom);
    c.scale(zoom, zoom);
    const band = (x: number, y: number, w: number, h: number, col: string): void => {
      c.fillStyle = col;
      c.fillRect(x, y, w, h);
    };
    // 3 art px of shadow outside, stepping darker towards the ground in half art pixels, then a lit line (half an art
    // pixel bright, half an art pixel fainter) just inside the ground.
    for (const [o, col] of [[3, 'rgba(8,5,2,.14)'], [2.5, 'rgba(8,5,2,.16)'], [2, 'rgba(8,5,2,.2)'], [1.5, 'rgba(8,5,2,.25)'], [1, 'rgba(8,5,2,.4)'], [0.5, 'rgba(8,5,2,.55)']] as const) {
      band(-o, -o, t.w + 2 * o, o, col);
      band(-o, t.h, t.w + 2 * o, o, col);
      band(-o, 0, o, t.h, col);
      band(t.w, 0, o, t.h, col);
    }
    c.fillStyle = 'rgba(160,125,80,.26)';
    c.fillRect(0, 0, t.w, 1);
    c.fillRect(0, 0, 1, t.h);
    c.fillRect(0, 0, t.w, 0.5);
    c.fillRect(0, 0, 0.5, t.h);
    c.fillStyle = 'rgba(8,5,2,.24)';
    c.fillRect(0, t.h - 1, t.w, 1);
    c.fillRect(t.w - 1, 0, 1, t.h);
    c.fillRect(0, t.h - 0.5, t.w, 0.5);
    c.fillRect(t.w - 0.5, 0, 0.5, t.h);
  }

  /** Food, living prey and corpses; a hopping fly is drawn last so it is never hidden by other food. */
  private drawFoodLayer(c: CanvasRenderingContext2D): void {
    const spr = (this.preySprites ??= new PreySprites(this.make));
    const food = this.world.food;
    const time = this.world.time;
    const gen = ++this.foodGen;
    let hopping = false;
    let beetles = 0;
    for (const f of food) {
      if (isHopping(f)) {
        hopping = true;
        continue;
      }
      let frame = 0;
      if (isLiving(f) && (f.kind === 'beetle' || f.kind === 'caterpillar')) {
        // distance-driven animation: a beetle's legs, a caterpillar's body wave (twice as fast per distance while it flees)
        const cat = f.kind === 'caterpillar';
        const stride = cat ? (isFleeing(f) ? CATERPILLAR_STRIDE_ART_PX / 2 : CATERPILLAR_STRIDE_ART_PX) : BEETLE_STRIDE_ART_PX;
        const st = advanceStride(this.foodStrides.get(f.id), f.x, f.y, stride);
        st.gen = gen;
        this.foodStrides.set(f.id, st);
        frame = frameFor(st.phase, cat ? CATERPILLAR_FRAMES : BEETLE_FRAMES);
        beetles++;
      }
      drawPreyItem(c, spr, f, frame, time);
    }
    if (hopping) for (const f of food) if (isHopping(f)) drawPreyItem(c, spr, f, 0, time);
    if (this.foodStrides.size > beetles) {
      for (const [id, st] of this.foodStrides) if (st.gen !== gen) this.foodStrides.delete(id);
    }
  }

  /** An ant that vanished right next to a living beetle on a draw where the kill counter went up: a little dust where it stood. */
  private puffIfKilled(x: number, y: number): void {
    for (const f of this.world.food) {
      if (isAlive(f) && f.kind === 'beetle' && Math.hypot(f.x - x, f.y - y) <= 14) {
        this.puffs.push({ x, y, t0: this.world.time });
        return;
      }
    }
  }

  private drawPuffs(c: CanvasRenderingContext2D): void {
    const now = this.world.time;
    for (let i = this.puffs.length - 1; i >= 0; i--) {
      const p = this.puffs[i];
      const age = now - p.t0;
      if (age < 0 || age >= 0.4) this.puffs.splice(i, 1);
      else drawPuff(c, p.x, p.y, age);
    }
  }

  private drawPheromoneView(c: CanvasRenderingContext2D): void {
    const { w, h, data } = this.world.pher; // replaced by a bigger instance when the map grows: read it fresh
    if (this.viewCanvasW !== w || this.viewCanvasH !== h) {
      this.viewCanvasW = w;
      this.viewCanvasH = h;
      this.glowCanvas = null;
      this.trailCanvas = null;
      this.trailImage = null;
    }
    c.fillStyle = PHEROMONE_DARK;
    c.fillRect(0, 0, w, h);
    this.glowCanvas ??= buildHomeGlowCanvas(this.make, w, h);
    c.drawImage(this.glowCanvas as unknown as CanvasImageSource, 0, 0);

    // Trail: only cells inside the visible world rectangle, one art pixel each.
    const { zoom, x: camX, y: camY } = this.camera;
    const halfW = this.cssW / 2 / zoom;
    const halfH = this.cssH / 2 / zoom;
    const x0 = Math.max(0, Math.floor(camX - halfW));
    const x1 = Math.min(w - 1, Math.ceil(camX + halfW));
    const y0 = Math.max(0, Math.floor(camY - halfH));
    const y1 = Math.min(h - 1, Math.ceil(camY + halfH));
    if (!this.trailCanvas) {
      this.trailCanvas = this.make(w, h);
      this.trailImage = null;
    }
    const tc = this.trailCanvas.getContext('2d');
    if (tc) {
      this.trailImage ??= tc.createImageData(w, h);
      const buf = this.trailImage.data;
      const redData = this.world.redPher.w === w && this.world.redPher.h === h && this.world.reds.length > 0 ? this.world.redPher.data : null;
      const sameSize = (f: { w: number; h: number }): boolean => f.w === w && f.h === h;
      const warData = this.world.warT > 0 && sameSize(this.world.warPher) ? this.world.warPher.data : null;
      const redWarData = this.world.redWarT > 0 && sameSize(this.world.redWarPher) ? this.world.redWarPher.data : null;
      buf.fill(0);
      for (let y = y0; y <= y1; y++) {
        const row = y * w;
        for (let x = x0; x <= x1; x++) {
          const a = pheromoneAlpha(data[row + x]);
          const ra = redData ? pheromoneAlpha(redData[row + x]) : 0;
          const wa = warData ? pheromoneAlpha(warData[row + x]) : 0;
          const rwa = redWarData ? pheromoneAlpha(redWarData[row + x]) : 0;
          if (a === 0 && ra === 0 && wa === 0 && rwa === 0) continue;
          const o = (row + x) * 4;
          // the strongest of the four is drawn: food trail (blue), red food trail (red), black war (orange), red war (violet)
          let rgb: readonly [number, number, number] = TRAIL_RGB;
          let v = a;
          if (ra > v) { rgb = RED_TRAIL_RGB; v = ra; }
          if (wa > v) { rgb = WAR_TRAIL_RGB; v = wa; }
          if (rwa > v) { rgb = RED_WAR_TRAIL_RGB; v = rwa; }
          buf[o] = rgb[0];
          buf[o + 1] = rgb[1];
          buf[o + 2] = rgb[2];
          buf[o + 3] = Math.round(v * 255);
        }
      }
      tc.putImageData(this.trailImage, 0, 0);
      c.imageSmoothingEnabled = false;
      c.drawImage(this.trailCanvas as unknown as CanvasImageSource, 0, 0);
    }

    for (const f of this.world.food) {
      const fx = Math.round(f.x);
      const fy = Math.round(f.y);
      c.fillStyle = 'rgba(127,209,255,.18)';
      c.beginPath();
      c.arc(fx, fy, 5, 0, Math.PI * 2);
      c.fill();
      c.fillStyle = '#d8f3ff';
      c.fillRect(fx - 1, fy - 1, 3, 3);
    }

    c.fillStyle = '#ff6a50';
    for (const r of this.world.reds) {
      const rx = Math.round(r.x);
      const ry = Math.round(r.y);
      c.fillRect(rx - 1, ry, 3, 1);
      c.fillRect(rx, ry - 1, 1, 3);
    }
    c.fillStyle = '#ffffff';
    for (const a of this.world.ants) {
      if (a.state === 'nest') continue;
      const ax = Math.round(a.x);
      const ay = Math.round(a.y);
      c.fillRect(ax - 1, ay, 3, 1);
      c.fillRect(ax, ay - 1, 1, 3);
    }
  }

  private drawTerrainView(c: CanvasRenderingContext2D): void {
    c.fillStyle = TERRAIN_DARK;
    c.fillRect(0, 0, this.world.terrain.w, this.world.terrain.h);
    if (this.overlayRef !== this.world.terrain || !this.overlayCanvas) {
      this.overlayRef = this.world.terrain;
      this.overlayCanvas = buildSurfaceOverlayCanvas(this.world.terrain, this.make);
    }
    c.globalAlpha = 0.8;
    c.drawImage(this.overlayCanvas as unknown as CanvasImageSource, 0, 0);
    c.globalAlpha = 1;

    c.fillStyle = 'rgba(127,209,255,.9)';
    for (const a of this.world.ants) if (a.state !== 'nest') c.fillRect(Math.round(a.x), Math.round(a.y), 1, 1);
  }
}

/**
 * One mound of the super colony's tunnel (3 x 2 art px, drawn on the fine grid): a rounded heap of dug-out earth with
 * a few lit crumbs on its upper left, a shaded foot and a dark air hole. `i` varies the crumbs from mound to mound.
 */
function drawTunnelMound(c: CanvasRenderingContext2D, x: number, y: number, i: number): void {
  const px = Math.round(x * FINE) / FINE;
  const py = Math.round(y * FINE) / FINE;
  c.fillStyle = 'rgba(10,6,3,.3)';
  c.fillRect(px - 1.25, py + 0.75, 3, 0.5);
  c.fillRect(px + 1.5, py - 0.25, 0.25, 1);
  c.fillStyle = 'rgba(70,52,36,.85)';
  c.fillRect(px - 1.5, py - 0.5, 3, 1);
  c.fillRect(px - 1.25, py - 0.75, 2.5, 1.5);
  c.fillRect(px - 0.75, py - 1, 1.5, 2);
  c.fillStyle = 'rgba(46,33,22,.9)'; // shaded foot
  c.fillRect(px - 0.75, py + 0.75, 1.75, PX);
  c.fillRect(px + 0.75, py + 0.5, 0.5, PX);
  c.fillRect(px + 1.25, py, PX, 0.5);
  c.fillStyle = 'rgba(125,98,68,.8)'; // lit shoulder towards the light
  c.fillRect(px - 0.75, py - 1, 1, PX);
  c.fillRect(px - 1.25, py - 0.75, 0.75, PX);
  c.fillRect(px - 1.5, py - 0.5, PX, 0.5);
  c.fillStyle = '#8d7152'; // lit crumbs
  for (let n = 0; n < 4; n++) {
    const cx = Math.floor((-1.25 + crumb(i, n) * 1.5) * FINE) / FINE;
    const cy = Math.floor((-0.9 + crumb(i, n + 9) * 0.6) * FINE) / FINE;
    c.fillRect(px + cx, py + cy, PX, PX);
  }
  c.fillStyle = '#5f4a33';
  for (let n = 0; n < 3; n++) {
    const cx = Math.floor((-1 + crumb(i, n + 20) * 2) * FINE) / FINE;
    const cy = Math.floor((-0.5 + crumb(i, n + 29) * 1) * FINE) / FINE;
    c.fillRect(px + cx, py + cy, PX, PX);
  }
  c.fillStyle = '#14100c';
  c.fillRect(px - 0.5, py - 0.25, 1, 0.5);
  c.fillRect(px - 0.25, py - 0.5, 0.5, 1);
  c.fillStyle = '#2a1c11';
  c.fillRect(px - 0.25, py - 0.5, 0.5, PX);
}

const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

/** w x h canvas of a dark vignette built from three alpha levels, ordered-dithered with a 4x4 Bayer matrix (clear centre). */
function buildDitherVignette(make: CanvasFactory, w: number, h: number): CanvasLike {
  const cv = make(w, h);
  const g = cv.getContext('2d');
  if (!g) return cv;
  const img = g.createImageData(w, h);
  const d = img.data;
  const LEVELS = [0, 0.16, 0.3, 0.45];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const nx = (x + 0.5 - w / 2) / (w / 2);
      const ny = (y + 0.5 - h / 2) / (h / 2);
      const r = Math.hypot(nx, ny);
      const t = Math.max(0, Math.min(1, (r - 0.55) / 0.95));
      const f = t * (LEVELS.length - 1);
      const lo = Math.floor(f);
      const frac = f - lo;
      const lvl = frac > (BAYER4[(y & 3) * 4 + (x & 3)] + 0.5) / 16 ? lo + 1 : lo;
      const i = (y * w + x) * 4;
      d[i] = 8;
      d[i + 1] = 5;
      d[i + 2] = 2;
      d[i + 3] = Math.round(LEVELS[Math.min(LEVELS.length - 1, lvl)] * 255);
    }
  }
  g.putImageData(img, 0, 0);
  return cv;
}
