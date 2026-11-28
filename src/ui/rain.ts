/**
 * Rain overlay: thin translucent blue streaks that fall fast and slanted over the view (a canvas that ignores the pointer).
 * The streaks are one screen pixel wide, the size of one fine pixel of the art at the default zoom: a near layer of longer,
 * brighter streaks and a far layer of shorter, fainter and slower ones, so the rain has some depth.
 */
const DROPS = 240;
/** Every NEAR_EVERY-th drop belongs to the near layer. */
const NEAR_EVERY = 3;
const SPEED = 900; // px/s, mostly downward
const WIND = 160; // px/s sideways
const LEN = 0.035; // streak length as a share of the speed vector (s)

interface Drop {
  x: number;
  y: number;
  v: number; // speed factor, so the drops are not in lockstep
}

export interface Rain {
  /** Advances and draws the rain when `on`; clears and stops drawing when it is off. */
  update(dt: number, on: boolean): void;
}

export function createRain(root: HTMLElement): Rain {
  const canvas = document.createElement('canvas');
  canvas.className = 'rain';
  canvas.setAttribute('aria-hidden', 'true');
  root.appendChild(canvas);
  const ctx = canvas.getContext('2d');
  let w = 0;
  let h = 0;
  let dpr = 1;
  let drops: Drop[] = [];
  let drawn = false;

  const resize = (): void => {
    dpr = Math.min(2, window.devicePixelRatio || 1);
    w = window.innerWidth || 1;
    h = window.innerHeight || 1;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  resize();
  window.addEventListener('resize', resize);

  return {
    update(dt, on) {
      if (!ctx) return;
      if (!on) {
        if (drawn) {
          ctx.clearRect(0, 0, w, h);
          drawn = false;
          drops = [];
        }
        return;
      }
      if (drops.length === 0) {
        for (let i = 0; i < DROPS; i++) drops.push({ x: Math.random() * (w + 200), y: Math.random() * h, v: 0.8 + Math.random() * 0.5 });
      }
      ctx.clearRect(0, 0, w, h);
      ctx.lineCap = 'butt';
      // two passes: the far layer (thin as one device pixel, faint, short), then the near one (one CSS pixel, brighter)
      for (const near of [false, true]) {
        ctx.lineWidth = near ? 1 : Math.max(0.5, 1 / dpr);
        ctx.strokeStyle = near ? 'rgba(186, 214, 255, 0.5)' : 'rgba(160, 196, 250, 0.3)';
        ctx.beginPath();
        for (let i = 0; i < drops.length; i++) {
          if ((i % NEAR_EVERY === 0) !== near) continue;
          const d = drops[i];
          const f = near ? d.v : d.v * 0.72;
          const vx = -WIND * f;
          const vy = SPEED * f;
          const len = near ? LEN : LEN * 0.7;
          // start on a half pixel so a one-pixel line stays crisp where it is steep
          const x = Math.round(d.x) + 0.5;
          ctx.moveTo(x, d.y);
          ctx.lineTo(x + vx * len, d.y + vy * len);
          d.x += vx * dt;
          d.y += vy * dt;
          if (d.y > h) {
            d.y = -20 - Math.random() * 20;
            d.x = Math.random() * (w + 200);
          }
        }
        ctx.stroke();
      }
      // the head of each near streak is a brighter fleck, like a drop catching the light
      ctx.fillStyle = 'rgba(225, 238, 255, 0.55)';
      for (let i = 0; i < drops.length; i += NEAR_EVERY) {
        const d = drops[i];
        ctx.fillRect(Math.round(d.x - WIND * d.v * LEN), Math.round(d.y + SPEED * d.v * LEN) - 1, 1, 2);
      }
      drawn = true;
    },
  };
}
