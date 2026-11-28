/**
 * Static sprites on the fine grid (FINE = 4 fine pixels per art pixel): the food that does not move, the motionless
 * variants of the prey, and the queen. Everything is painted with the rotated pixel painter of preyAnim.ts (lit domes
 * with a rim shadow and a specular shine, tapering limbs, flat shapes), light from the upper left, soft ground shadow
 * to the lower right. A sprite is anchored on the centre of its opaque bounding box, so an item sits centred on the
 * point the simulation puts it.
 */
import type { FoodKind } from '../sim/food';
import { dryBeetlePixels, FAT_CATERPILLAR_SIZE, fatCaterpillarPixels, flyPixels, flyShadowPixels, Pix, PREY_SIZE, ramp, restingBeetlePixels, type Deco, type Spec } from './preyAnim';
import { hash2, Raster, type SpriteGroup } from './raster';

export interface Sprite {
  /** Colour-grouped horizontal runs relative to the anchor (see Raster.toRuns). */
  groups: SpriteGroup[];
  /** The same picture as straight-alpha RGBA, size x size (row-major), with the anchor at the corner of pixel (ax, ay). */
  size: number;
  ax: number;
  ay: number;
  rgba: Uint8ClampedArray;
}

// part ids of the painter: what casts the ground shadow and what does not
const BODY = 1;
const THIN = 2;
const SOFT = 3;
const FLAT = 4;
const CASTS = 1 << BODY;

const newP = (n = PREY_SIZE): Pix => new Pix(1, 0, 0, 0, n, (n - 1) / 2);

function toSprite(rgba: Uint8ClampedArray, n = PREY_SIZE): Sprite {
  const R = new Raster(n, n);
  R.data.set(rgba);
  const b = R.solidBounds();
  return { groups: R.toRuns(), size: n, ax: Math.round((b.x0 + b.x1) / 2), ay: Math.round((b.y0 + b.y1) / 2), rgba };
}

/** `top` blended over `under` (two straight-alpha RGBA grids of the same size). */
function over(under: Uint8ClampedArray, top: Uint8ClampedArray): Uint8ClampedArray {
  const out = new Uint8ClampedArray(under);
  for (let i = 0; i < out.length; i += 4) {
    const ta = top[i + 3] / 255;
    if (ta === 0) continue;
    const ua = out[i + 3] / 255;
    const oa = ta + ua * (1 - ta);
    for (let k = 0; k < 3; k++) out[i + k] = (top[i + k] * ta + out[i + k] * ua * (1 - ta)) / oa;
    out[i + 3] = oa * 255;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// The prey that can also lie still: the same models as the living ones (preyAnim.ts) in a resting pose.
// ---------------------------------------------------------------------------------------------------------------------

/** Beetle: shiny green-black ground beetle standing still, facing right. */
const buildBeetle = (): Sprite => toSprite(restingBeetlePixels());

/** Caterpillar: a fat, well-fed one; seven green segments, brown head, facing left. */
const buildCaterpillar = (): Sprite => toSprite(fatCaterpillarPixels(), FAT_CATERPILLAR_SIZE);

/** Fly: red-eyed grey fly with its wings folded, on its shadow, facing right. */
const buildFly = (): Sprite => toSprite(over(flyShadowPixels(), flyPixels(0, 0)));

/** Carrion: a dead, dried-out beetle lying on its back with curled legs, grey-brown, head to the right. */
const buildCarrion = (): Sprite => toSprite(dryBeetlePixels());

// ---------------------------------------------------------------------------------------------------------------------
// Leaves (the food leaf and the one behind the berries): a pointed blade with a midrib, slanted veins and a toothed edge.
// ---------------------------------------------------------------------------------------------------------------------
interface LeafColours {
  dark: string;
  lit: string;
  shine: string;
  rib: string;
  vein: string;
  edge: string;
}

/** Half width of a leaf blade along its length (0 at both ends, widest a little before the middle), 1 = the widest place. */
const leafHalf = (s: number): number => 1 - Math.pow(Math.abs(2 * Math.pow(s, 0.85) - 1), 1.8);

function paintLeaf(p: Pix, bx: number, by: number, ang: number, L: number, W: number, id: number, c: LeafColours): void {
  // the half of the blade whose side of the midrib faces the light is the lighter one
  const lit = Math.sin(ang) * 0.5 - Math.cos(ang) * 0.62 > 0 ? 1 : -1;
  p.shape(
    bx,
    by,
    ang,
    L,
    (s) => W * leafHalf(s),
    (u, v, hw): Deco | undefined => {
      const e = hw - Math.abs(v);
      if (e < 1.3 && u > 4 && u < L - 3 && Math.floor(u / 2) % 2 === 0) return undefined; // the teeth of the edge
      if (Math.abs(v) < 0.7) return [c.rib];
      if (e < 1.1) return [c.edge];
      const w = u - Math.abs(v) * 1.1; // the side veins run outwards and towards the tip
      if (((w % 5.5) + 5.5) % 5.5 < 0.9 && u > 3) return [c.vein];
      const up = v * lit > 0;
      if (up && Math.abs(v) > hw * 0.3 && Math.abs(v) < hw * 0.58 && u > L * 0.25 && u < L * 0.8) return [c.shine];
      return [up ? c.lit : c.dark];
    },
    id,
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Berry: a cluster of seven glossy red berries (each with a highlight and its little dark calyx) on a toothed leaf.
// ---------------------------------------------------------------------------------------------------------------------
const BERRY_PTS: readonly (readonly [number, number])[] = [
  [0, 0],
  [12, -4],
  [-12, -4],
  [4, 12],
  [-8, 12],
  [16, 8],
  [0, -12],
];
/** Where the calyx sits on each berry (they are turned every which way). */
const CALYX: readonly (readonly [number, number])[] = [
  [3, 2],
  [-2, 3],
  [2, -1],
  [-1, 3],
  [3, 3],
  [1, 2],
  [-3, 1],
];
const BERRY = ramp(['#3e0810', '#5a0c18', '#74101f', '#8a1226', '#a81830', '#c22240', '#d83a52', '#e8566c']);
const BERRY_SPEC: Spec = [
  [0.95, '#f39aa8', 0.8],
  [0.982, '#fff0f2'],
];
const BERRY_LEAF: LeafColours = { dark: '#3d6023', lit: '#4f7a2e', shine: '#5c8a38', rib: '#8ab060', vein: '#68964a', edge: '#2b4a18' };

function buildBerry(): Sprite {
  const p = newP();
  paintLeaf(p, -4, -8, Math.PI + 0.62, 29, 7.8, FLAT, BERRY_LEAF);
  p.limb(
    [
      [-6, -9],
      [1, -3],
    ],
    [1.6, 1.6],
    '#2b4a18',
    THIN,
    '#4f7a2e',
  );
  const order = BERRY_PTS.map((q, i) => [q[0], q[1], i] as const).sort((a, b) => a[1] - b[1]);
  for (const [bx, by, i] of order) {
    // the shade a berry throws on the ones behind it
    p.blob(bx + 1.5, by + 2.5, 8.9, 8.9, ramp(['#28000a']), { id: SOFT, alpha: 0.42 });
    p.blob(bx, by, 8.4, 8.4, BERRY, {
      id: BODY,
      rim: 0.42,
      bias: 0.02,
      spec: BERRY_SPEC,
      deco: (_mx, _my, _ox, _oy, nx, ny) => {
        const k = nx * 0.62 + ny * 0.78; // light bounced back from the ground into the shaded side
        return k > 0.7 && k < 0.9 ? ['#c8405a', 0.4] : undefined;
      },
    });
    const [cx, cy] = [bx + CALYX[i][0], by + CALYX[i][1]];
    p.put(cx, cy, '#3a0810', 1, BODY, BODY);
    for (const [ox, oy] of [
      [-1, -1],
      [1, -1],
      [-1, 1],
      [1, 1],
    ]) {
      p.put(cx + ox, cy + oy, '#3a0810', 0.5, BODY, BODY);
    }
  }
  p.shadow(4, 6, CASTS);
  return toSprite(p.d);
}

// ---------------------------------------------------------------------------------------------------------------------
// Mushroom: a brown, warty cap seen a little from below (cream gills running from the stem to the rim), a pale stem with
// a ring, crumbs of soil at its foot.
// ---------------------------------------------------------------------------------------------------------------------
const CAP = ramp(['#3a200c', '#4a2a12', '#5c361a', '#6b4222', '#7c4e28', '#8a5a2c', '#a06a34', '#b0773a', '#c48c4c', '#d6a264']);
const CAP_SPEC: Spec = [
  [0.972, '#e2b278', 0.6],
  [0.99, '#f2d8a8', 0.9],
];
const WART = ramp(['#b89c70', '#d8c49c', '#f0e0c0', '#fffaf0']);
const STEM = ['#8a7a5e', '#a8987a', '#c4b594', '#dccfae', '#eadfc3', '#f6edd6', '#fff8e6'];

function buildMushroom(): Sprite {
  const p = newP();
  const RIM_Y = 3;
  // the dome of the cap (only what is above the rim)
  p.blob(0, RIM_Y, 25, 22, CAP, { id: BODY, seed: 52, jitter: 0.04, rim: 0.3, bias: 0.02, spec: CAP_SPEC, clip: (_mx, my) => my <= RIM_Y });
  // warts: pale flecks, flatter towards the edge of the dome
  for (const [wx, wy, r] of [
    [-9, -9, 3.2],
    [2, -13.5, 2.5],
    [11, -8, 3],
    [18, -1.5, 2.2],
    [-18, -3, 2.3],
    [1, -5, 2.4],
    [-7, -1, 1.7],
    [9, 0, 1.6],
    [-13, -13, 1.5],
  ] as const) {
    p.blob(wx, wy, r, r * 0.74, WART, { id: BODY, rim: 0.5 });
  }
  // the underside: gills radiating from the stem, darker under the far half of the cap, the rolled rim in front
  p.blob(0, RIM_Y, 25, 6.6, ramp(['#b39a66']), {
    id: BODY,
    deco: (_mx, _my, _ox, _oy, nx, ny) => {
      const rr = nx * nx + ny * ny;
      if (rr > 0.8) return [ny < -0.2 ? '#4a2a12' : nx > 0.45 ? '#5c361a' : nx < -0.5 ? '#a06a34' : '#7c4e28'];
      const gill = Math.floor(((Math.atan2(ny, nx) + Math.PI) / Math.PI) * 23) & 1;
      if (ny < -0.05) return [gill ? '#a48c5e' : '#85704a'];
      if (nx > 0.3) return [gill ? '#c2ae80' : '#9c8454'];
      return [gill ? '#e3d3a8' : '#b79c68'];
    },
  });
  // the stem: a column lit from the left, shaded under the cap, with a ragged ring and fine fibres
  p.shape(
    0,
    RIM_Y - 0.5,
    Math.PI / 2,
    20,
    (s) => (5 + 1.9 * s * s) * (s > 0.86 ? Math.sqrt(1 - ((s - 0.86) / 0.14) ** 2 * 0.7) : 1),
    (u, v, hw): Deco | undefined => {
      const x = -v / hw; // -1 = left edge, 1 = right edge
      let k = Math.floor((1 - Math.abs(x + 0.35) / 1.35) * 7);
      if (u < 3.5) k -= 2;
      const ring = u > 5 && (u < 7.2 || (u < 8.4 && (Math.round(v) & 1) === 0));
      if (ring) k += 2;
      else if (u >= 7.2 && u < 9.4) k -= 1;
      else if (hash2(Math.round(v), 0, 5) < 0.3 && u > 9) k -= 1;
      return [STEM[Math.max(0, Math.min(6, k))]];
    },
    BODY,
  );
  // crumbs of soil at the foot
  for (const [sx, sy] of [
    [-9, 20],
    [-6, 22],
    [7, 21],
    [4, 23],
    [11, 19],
    [-3, 23],
  ]) {
    p.put(sx, sy, '#5a432c', 1, THIN);
    p.put(sx + 1, sy, '#3e2c1d', 1, THIN);
    p.put(sx, sy + 1, '#3e2c1d', 1, THIN);
  }
  p.shadow(4, 6, CASTS);
  return toSprite(p.d);
}

// ---------------------------------------------------------------------------------------------------------------------
// Sugar: a white lump (lit top, front face, shaded right side) of sparkling crystals, with a few loose grains beside it.
// ---------------------------------------------------------------------------------------------------------------------
function buildSugar(): Sprite {
  const p = newP();
  const D = 5; // depth of the lump in pixels
  const face = (x: number, y: number, base: string, lightC: string, darkC: string, seed: number): void => {
    // crystal facets: little flat flecks, lighter and darker than the face they sit in
    const h = hash2(x >> 1, y, seed);
    const g = hash2(x, y >> 1, seed + 7);
    p.put(x, y, h < 0.16 ? lightC : g < 0.16 ? darkC : base, 1, BODY);
  };
  // front face 16 x 16, with a lit upper edge and a shaded lower one
  for (let y = -6; y <= 9; y++) {
    for (let x = -10; x <= 5; x++) {
      if ((x === -10 || x === 5) && y === 9) continue; // worn corners
      if (y === -6) p.put(x, y, '#ffffff', 1, BODY);
      else if (y === 9) p.put(x, y, '#c4bead', 1, BODY);
      else if (x === -10) p.put(x, y, '#f4f1e8', 1, BODY);
      else face(x, y, '#e7e3d7', '#f7f5ee', '#d6d1c2', 3);
    }
  }
  // top face (sheared to the right) and the right side (sheared upwards)
  for (let j = 1; j <= D; j++) {
    for (let x = -10 + j; x <= 5 + j; x++) {
      if (j === D && x === -10 + D) continue;
      face(x, -6 - j, j === D ? '#f3f0e8' : '#fdfcf8', '#ffffff', '#efece2', 11);
    }
    for (let y = -6 - j + 1; y <= 9 - j; y++) {
      if (j === D && y === 9 - D) continue;
      face(5 + j, y, j === D ? '#a39c88' : y === -6 - j + 1 ? '#d6d0c0' : '#bdb6a3', '#cfc9b8', '#aba48f', 17);
    }
  }
  // a glint on the front face
  for (const [gx, gy] of [
    [-7, -3],
    [-6, -3],
    [-7, -2],
    [-8, -3],
    [-7, -4],
  ]) {
    p.put(gx, gy, '#ffffff', 1, BODY);
  }
  // loose grains
  for (const [gx, gy] of [
    [-15, 10],
    [-12, 12],
    [12, 11],
    [-5, 12],
  ]) {
    p.put(gx, gy, '#ffffff', 1, BODY);
    p.put(gx + 1, gy, '#e6e2d6', 1, BODY);
    p.put(gx, gy + 1, '#d2ccbb', 1, BODY);
    p.put(gx + 1, gy + 1, '#bdb6a3', 1, BODY);
  }
  p.shadow(4, 4, CASTS);
  return toSprite(p.d);
}

// ---------------------------------------------------------------------------------------------------------------------
// Leaf: a green leaf with a pale midrib, side veins, a toothed darker rim and a short stalk, lying slightly tilted.
// (Drawn smaller as it is eaten, see drawPreyItem.)
// ---------------------------------------------------------------------------------------------------------------------
const FOOD_LEAF: LeafColours = { dark: '#3f7a2c', lit: '#4f8e36', shine: '#62a444', rib: '#b3c96a', vein: '#84ba5c', edge: '#2f5a22' };

function buildLeaf(): Sprite {
  const p = newP();
  const ang = -0.4;
  const bx = -27 * Math.cos(ang);
  const by = -27 * Math.sin(ang);
  p.limb(
    [
      [bx - 4.5, by + 2.6],
      [bx + 2, by - 0.6],
    ],
    [1.8, 1.8],
    '#6f8a3a',
    BODY,
    '#b3c96a',
  );
  paintLeaf(p, bx, by, ang, 55, 15.5, BODY, FOOD_LEAF);
  p.shadow(3, 4, CASTS);
  return toSprite(p.d);
}

// ---------------------------------------------------------------------------------------------------------------------
// Honeydew: a glossy amber droplet with the light glowing through its far side, and a tiny one beside it.
// ---------------------------------------------------------------------------------------------------------------------
const AMBER = ramp(['#6a420c', '#8a5a14', '#a06e1a', '#b3801f', '#c8942c', '#d8a63a', '#e6b84c', '#f0c860', '#f8dc88']);
const AMBER_SPEC: Spec = [
  [0.95, '#fdf0c0', 0.85],
  [0.98, '#ffffff'],
];
const glow =
  (col: string, alpha: number) =>
  (_mx: number, _my: number, _ox: number, _oy: number, nx: number, ny: number): Deco | undefined => {
    const k = nx * 0.62 + ny * 0.78;
    const rr = nx * nx + ny * ny;
    return k > 0.42 && rr > 0.34 && rr < 0.8 ? [col, alpha] : undefined;
  };

function buildHoneydew(): Sprite {
  const p = newP();
  p.blob(0, 0, 12, 10, AMBER, { id: BODY, rim: 0.3, bias: -0.04, spec: AMBER_SPEC, deco: glow('#fbe6a0', 0.5) });
  p.blob(14.5, 7.5, 3, 2.6, AMBER, { id: BODY, rim: 0.3, spec: [[0.95, '#ffffff']] });
  p.shadow(3, 4, CASTS);
  // the light the drop gathers falls into its own shadow
  for (const [gx, gy, a] of [
    [9, 10, 0.4],
    [10, 10, 0.3],
    [9, 11, 0.3],
    [8, 11, 0.2],
  ] as const) {
    p.put(gx, gy, '#f0c860', a, SOFT);
  }
  return toSprite(p.d);
}

// ---------------------------------------------------------------------------------------------------------------------
// Honey: a piece of honeycomb (golden six-sided cells, some capped with pale wax) with honey running over it.
// ---------------------------------------------------------------------------------------------------------------------
const COMB = ramp(['#7a4a0c', '#93600e', '#a8700f', '#bd8516', '#d19a1c', '#e0ab28', '#eebb34', '#f7ca46', '#ffd95a']);
const HONEY = ramp(['#8a5208', '#a8680a', '#c4820e', '#dc9c14', '#eeb420', '#f8c838', '#ffdc60']);

/** Six-sided cell under (x, y) for cells of circumradius R: [distance from the cell centre 0..1 (1 = on the wall), column, row]. */
function hexCell(x: number, y: number, R: number): [number, number, number] {
  const qf = ((Math.sqrt(3) / 3) * x - y / 3) / R;
  const rf = ((2 / 3) * y) / R;
  let q = Math.round(qf);
  let r = Math.round(rf);
  const s = Math.round(-qf - rf);
  const dq = Math.abs(q - qf);
  const dr = Math.abs(r - rf);
  const ds = Math.abs(s + qf + rf);
  if (dq > dr && dq > ds) q = -r - s;
  else if (dr > ds) r = -q - s;
  const dx = Math.abs(x - R * Math.sqrt(3) * (q + r / 2));
  const dy = Math.abs(y - R * 1.5 * r);
  return [Math.max(dx, dx * 0.5 + dy * 0.866) / (R * 0.866), q, r];
}

function buildHoney(): Sprite {
  const p = newP();
  p.blob(0, 2, 18, 12, COMB, {
    id: BODY,
    rim: 0.35,
    bias: -0.02,
    deco: (mx, my) => {
      const [d, q, r] = hexCell(mx + 1, my - 1, 3.9);
      if (d > 0.76) return ['#f2c860', 0.75]; // wax walls
      const capped = hash2(q, r, 4) < 0.28;
      if (capped) return [d > 0.5 ? '#e8cf8a' : '#f6e4ae'];
      // an open cell: dark where the wall shades the honey inside, a glint in the lower right
      const [dl] = hexCell(mx + 2.2, my + 0.2, 3.9);
      if (dl > 0.76) return ['#5e3606', 0.75];
      return d < 0.3 ? ['#ffe27a', 0.45] : ['#8a5208', 0.3];
    },
  });
  // honey welling over the top and running down the side
  p.limb(
    [
      [-1, -5],
      [8, -1],
      [11, 5.5],
    ],
    [5, 4, 3],
    '#dc9c14',
    BODY,
    '#f8c838',
  );
  p.blob(-3.5, -5, 6.4, 4.8, HONEY, { id: BODY, rim: 0.3, spec: AMBER_SPEC, deco: glow('#ffdc60', 0.45) });
  p.blob(11.5, 7, 3, 3.6, HONEY, { id: BODY, rim: 0.3, spec: [[0.95, '#fff6d0']] });
  p.shadow(4, 5, CASTS);
  return toSprite(p.d);
}

// ---------------------------------------------------------------------------------------------------------------------
// Dead ants (red and black): a small body lying on its side, head to the left, the six legs drawn up and curled, the
// feelers limp.
// ---------------------------------------------------------------------------------------------------------------------
interface AntColours {
  gaster: string[];
  thorax: string[];
  head: string[];
  leg: string;
  legLit: string;
  band: string;
  shine: string;
  eye: string;
}

const RED_ANT: AntColours = {
  gaster: ['#300804', '#420c06', '#56100a', '#6e140c', '#861a10', '#9c2414'],
  thorax: ['#4a0e08', '#62140a', '#7a1a0e', '#9a2614', '#b8321c', '#cc4628', '#da5c3a'],
  head: ['#3e0c06', '#56100a', '#6e160c', '#8a1c10', '#a82a18', '#be3c22'],
  leg: '#4a0c08',
  legLit: '#8a2414',
  band: '#2a0603',
  shine: '#f0a888',
  eye: '#1a0604',
};

const BLACK_ANT: AntColours = {
  gaster: ['#0b0806', '#120d09', '#1a1410', '#241a12', '#2e2218', '#3a2c20'],
  thorax: ['#0b0806', '#0e0a07', '#1a1410', '#241a12', '#30241a', '#3e3024', '#4e3d2e'],
  head: ['#0b0806', '#120d09', '#1a1410', '#241a12', '#30241a', '#3e3024'],
  leg: '#0e0a07',
  legLit: '#30241a',
  band: '#050302',
  shine: '#9a9382',
  eye: '#020101',
};

function buildDeadAnt(c: AntColours): Sprite {
  const p = newP();
  // the legs of the far side (a shade darker), then the body, then the near legs over the belly
  const leg = (hx: number, k: number, far: boolean): void => {
    if (far) {
      p.stroke([[hx + 2, 2.5], [hx + k * 2.5 + 3.5, 8]], c.band, THIN);
      return;
    }
    const knee: [number, number] = [hx + k * 4, 9.4];
    p.limb([[hx, 2.5], knee], [2.2, 1.6], c.leg, THIN, c.legLit);
    p.stroke([knee, [knee[0] - 2.5 - k, knee[1] + 1.2], [knee[0] - 3.5 - k * 2, knee[1] - 1.6]], c.leg, THIN);
  };
  for (const [hx, k] of [
    [-5.5, -1],
    [-2, 0],
    [1.5, 1],
  ] as const) {
    leg(hx, k, true);
  }
  // limp feelers
  p.stroke(
    [
      [-13.5, -1.5],
      [-17, -5],
      [-20.5, -2.5],
      [-21, 0],
    ],
    c.leg,
    THIN,
  );
  p.stroke(
    [
      [-14, 1],
      [-18, 2.5],
      [-19.5, 5.5],
    ],
    c.leg,
    THIN,
  );
  p.blob(11, 1, 7.6, 5.6, ramp(c.gaster), {
    id: BODY,
    rim: 0.35,
    spec: [[0.975, c.shine, 0.7]],
    deco: (mx, _my, _ox, _oy, _nx, ny) => {
      for (const b of [8, 12, 15.5]) if (Math.abs(mx - (b + 1.2 * ny * ny)) < 0.6) return [c.band, 0.7];
      return undefined;
    },
  });
  p.blob(3.6, 1.6, 2, 2.4, ramp(c.thorax), { id: BODY, rim: 0.4, bias: -0.1 }); // the waist node
  p.blob(-2, 0, 6.2, 4.4, ramp(c.thorax), { id: BODY, rim: 0.35, spec: [[0.975, c.shine, 0.75]] });
  p.blob(-10.8, 0.4, 4.9, 4.4, ramp(c.head), { id: BODY, rim: 0.35, spec: [[0.98, c.shine, 0.7]] });
  p.put(-13, 0, c.eye, 1, BODY, BODY);
  p.put(-12, 0, c.eye, 1, BODY, BODY);
  p.put(-13, -1, c.shine, 0.8, BODY, BODY);
  p.stroke(
    [
      [-15, 2],
      [-16.5, 3.5],
    ],
    c.band,
    THIN,
  );
  for (const [hx, k] of [
    [-5.5, -1],
    [-2, 0],
    [1.5, 1],
  ] as const) {
    leg(hx, k, false);
  }
  p.shadow(3, 4, CASTS);
  return toSprite(p.d);
}

const BUILDERS: Record<FoodKind, () => Sprite> = {
  beetle: buildBeetle,
  caterpillar: buildCaterpillar,
  fly: buildFly,
  carrion: buildCarrion,
  berry: buildBerry,
  mushroom: buildMushroom,
  sugar: buildSugar,
  leaf: buildLeaf,
  honeydew: buildHoneydew,
  redant: () => buildDeadAnt(RED_ANT),
  blackant: () => buildDeadAnt(BLACK_ANT),
  honey: buildHoney,
};

const cache = new Map<FoodKind, Sprite>();

/** Prey sprite on the fine grid (built once, then drawn as colour-grouped fillRects). */
export function preySprite(kind: FoodKind): Sprite {
  let s = cache.get(kind);
  if (!s) {
    s = BUILDERS[kind]();
    cache.set(kind, s);
  }
  return s;
}

// ---------------------------------------------------------------------------------------------------------------------
// Queen: about 3x the worker (100 x 54 fine px), fully black with subtle highlights, facing right. Banded gaster with a
// sheen, waist node, thorax with the scars of the shed wings, head with eyes, three ocelli, toothed mandibles and elbowed
// feelers, six jointed legs.
// ---------------------------------------------------------------------------------------------------------------------
const QUEEN_SIZE = 129;
const QUEEN = ramp(['#070504', '#0b0806', '#0e0a07', '#14100c', '#1a1410', '#1f1711', '#241a12', '#2c2118', '#342619', '#3a2c20']);
const QUEEN_SPEC: Spec = [
  [0.945, '#463628'],
  [0.97, '#574536'],
  [0.989, '#6a5a48'],
];
const QUEEN_EYE = ramp(['#040404', '#0a0b0e', '#16181e', '#262830']);
const Q_LEG = '#120d09';
const Q_LEG_LIT = '#342619';
const Q_LINE = '#040302';

function buildQueen(): Sprite {
  const p = newP(QUEEN_SIZE);
  // six jointed legs: thick femur, thinner tibia, a beaded tarsus with a claw
  const legs: readonly (readonly [number, number, number, number, number, number, number, number])[] = [
    [17, 8, 25, 18, 35, 22.5, 41, 25.5],
    [10, 9, 11.5, 19.5, 8, 24.5, 5.5, 27],
    [3, 8, -7, 18, -19, 23, -26, 25.5],
  ];
  for (const s of [-1, 1]) {
    for (const [hx, hy, kx, ky, ax, ay, tx, ty] of legs) {
      p.limb(
        [
          [hx, s * hy],
          [kx, s * ky],
          [ax, s * ay],
        ],
        [3.6, 2.8, 1.6],
        Q_LEG,
        THIN,
        Q_LEG_LIT,
      );
      p.stroke(
        [
          [ax, s * ay],
          [tx, s * ty],
        ],
        Q_LEG,
        THIN,
        1,
        -1,
        [Q_LEG_LIT, 2],
      );
      p.put(Math.round(kx), Math.round(s * ky), '#4e3d2e', 1, THIN);
    }
  }
  // feelers: a long scape, then the elbow and the beaded whip with a slightly thicker tip
  for (const s of [-1, 1]) {
    p.limb(
      [
        [38, s * 5.5],
        [46, s * 15.5],
      ],
      [2, 1.8],
      Q_LEG,
      THIN,
      Q_LEG_LIT,
    );
    p.limb(
      [
        [46, s * 15.5],
        [52, s * 17],
        [57, s * 14.5],
      ],
      [1.6, 1.8, 2.2],
      Q_LEG,
      THIN,
    );
    p.stroke(
      [
        [47, s * 15.7],
        [52, s * 17],
        [57, s * 14.5],
      ],
      Q_LEG,
      THIN,
      1,
      -1,
      [Q_LEG_LIT, 2],
    );
    // mandibles: broad, toothed on the inner edge
    p.limb(
      [
        [40, s * 4.4],
        [47.5, s * 1.3],
      ],
      [5.2, 1.6],
      '#120c08',
      BODY,
      '#3a2c20',
    );
  }
  p.stroke(
    [
      [42, 0],
      [48, 0],
    ],
    Q_LINE,
    BODY,
  );
  // gaster: four overlapping plates, each with a dark seam and a pale fringe, fine hairs and a sheen
  p.blob(-24, 0, 20.4, 15.2, QUEEN, {
    id: BODY,
    seed: 61,
    jitter: 0.03,
    rim: 0.3,
    bias: -0.06,
    spec: QUEEN_SPEC,
    deco: (mx, my, _ox, _oy, _nx, ny) => {
      for (const b of [-36.5, -28.5, -20, -11.5]) {
        const d = mx - (b - 3 * ny * ny);
        if (Math.abs(d) < 0.75) return [Q_LINE, 0.9];
        if (d > 0.75 && d < 1.9) return ['#5a4836', 0.38];
      }
      if (hash2(Math.round(mx), Math.round(my), 9) < 0.02) return ['#6a5a48', 0.4];
      return undefined;
    },
  });
  // the waist: a stalk and its node
  p.limb(
    [
      [-6, 0],
      [1, 0],
    ],
    [3.4, 3.4],
    '#0e0a07',
    BODY,
    '#241a12',
  );
  p.blob(-2.6, 0, 3.3, 4.8, QUEEN, { id: BODY, rim: 0.4, bias: -0.04, spec: [[0.975, '#574536']] });
  // thorax: collar, the big back plate with its furrows and the scars where the wings sat, the scutellum behind
  p.blob(22, 0, 5.6, 8.2, QUEEN, { id: BODY, rim: 0.4, bias: -0.1 });
  p.blob(11, 0, 13.2, 10.8, QUEEN, {
    id: BODY,
    seed: 62,
    jitter: 0.03,
    rim: 0.32,
    bias: -0.05,
    spec: QUEEN_SPEC,
    deco: (mx, my) => {
      const ay = Math.abs(my);
      for (const [sx, sy] of [
        [10.5, 8.6],
        [5, 8],
      ]) {
        const e = ((mx - sx) / 2.4) ** 2 + ((ay - sy) / 1.4) ** 2;
        if (e < 0.3) return ['#0b0806'];
        if (e < 1) return ['#5f4d3b'];
      }
      if (mx > 6 && mx < 17 && Math.abs(ay - (5 - (mx - 6) * 0.18)) < 0.55) return [Q_LINE, 0.45];
      return undefined;
    },
  });
  p.blob(1.6, 0, 4.4, 6.6, QUEEN, { id: BODY, rim: 0.45, bias: 0.02, spec: [[0.972, '#574536']] });
  // head: eyes bulging at the sides, ocelli, a furrow down the forehead, the lighter shield above the mandibles
  for (const s of [-1, 1]) p.blob(33.5, s * 8.1, 3.4, 2.6, QUEEN_EYE, { id: BODY, spec: [[0.97, '#6a6a70']] });
  p.blob(32, 0, 10, 9.4, QUEEN, {
    id: BODY,
    seed: 63,
    jitter: 0.03,
    rim: 0.32,
    bias: -0.04,
    spec: QUEEN_SPEC,
    deco: (mx, my, _ox, _oy, nx) => {
      const ay = Math.abs(my);
      if (mx > 28.5 && mx < 36 && ay < 0.55) return [Q_LINE, 0.4];
      if (nx > 0.66 && ay < 5 - (nx - 0.66) * 8) return ['#4e3d2e', 0.3];
      return undefined;
    },
  });
  for (const [ox, oy] of [
    [27, 0],
    [25, -2],
    [25, 2],
  ]) {
    p.put(ox, oy, '#6a5a48', 1, BODY, BODY);
  }
  p.shadow(4, 5, CASTS);
  return toSprite(p.d, QUEEN_SIZE);
}

let queen: Sprite | null = null;
export function queenSprite(): Sprite {
  queen ??= buildQueen();
  return queen;
}
