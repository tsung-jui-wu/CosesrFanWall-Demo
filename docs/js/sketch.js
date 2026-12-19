// Draws the fan page's "your photo on the wall" sketch on a canvas. The grid and the placement
// come from hint.js (pure); this file only paints. Empty cells are the wall picture's rough
// colors, faded; the fan's own photos sit in their cells. The newest one can fly in.
import { meanRGB } from './hint.js';

const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const FLY_MS = 900, RING_MS = 700;
const POP = 1.35; // the fan's photos sit a little larger than a cell, like prints pinned on top
const TILE_EDGE = 96; // the saved thumbnail (a few KB): small enough to keep in localStorage

// From the photo being sent: a small square thumbnail (data URL, kept on this device only) and
// its mean color, which decides where it lands.
export async function makeTile(blob) {
  const bmp = await createImageBitmap(blob);
  try {
    const side = Math.min(bmp.width, bmp.height);
    const sx = (bmp.width - side) / 2, sy = (bmp.height - side) / 2;
    const c = document.createElement('canvas');
    c.width = c.height = TILE_EDGE;
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, sx, sy, side, side, 0, 0, TILE_EDGE, TILE_EDGE);
    const rgb = meanRGB(ctx.getImageData(0, 0, TILE_EDGE, TILE_EDGE).data);
    return { tile: c.toDataURL('image/jpeg', 0.7), rgb };
  } finally {
    bmp.close();
  }
}

export function loadTileImage(src) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

const token = (name, fallback) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

function parseColor(css) {
  const c = document.createElement('canvas').getContext('2d');
  c.fillStyle = css;
  const v = c.fillStyle; // normalized to #rrggbb or rgba(...)
  if (v.startsWith('#')) return [1, 3, 5].map((i) => parseInt(v.slice(i, i + 2), 16));
  return (v.match(/\d+(\.\d+)?/g) || [255, 255, 255]).slice(0, 3).map(Number);
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.roundRect ? ctx.roundRect(x, y, w, h, r) : ctx.rect(x, y, w, h);
}

const easeOut = (t) => 1 - (1 - t) ** 3;

// canvas: sized by CSS (width); its height follows the grid. grid: {cols, rows, colors|null}.
// tiles: [{img, cell}] in send order. fresh: index into tiles to fly in, or -1.
// Returns a function that stops a running animation.
export function drawSketch(canvas, grid, tiles, { fresh = -1 } = {}) {
  const { cols, rows, colors } = grid;
  const cssW = canvas.clientWidth || 300;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const W = Math.round(cssW * dpr), s = W / cols, H = Math.round(s * rows);
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');

  const paper = parseColor(token('--surface-1', '#ffffff'));
  const blank = token('--surface-2', '#f0f0f3');
  const ring = token('--blue', '#0066cc');
  const gap = Math.max(1, s * 0.1), r = s * 0.2;
  // Faded toward the page so the picture is a hint and the fan's photos stand out.
  const cellFill = (i) => {
    if (!colors) return blank;
    const m = (k) => Math.round(colors[i * 3 + k] * 0.55 + paper[k] * 0.45);
    return `rgb(${m(0)},${m(1)},${m(2)})`;
  };
  const cellRect = (i) => [(i % cols) * s, Math.floor(i / cols) * s];

  function drawTile(img, x, y, size, lift) {
    ctx.save();
    if (lift) {
      ctx.shadowColor = 'rgba(0,0,0,0.28)';
      ctx.shadowBlur = size * 0.35 * lift;
      ctx.shadowOffsetY = size * 0.08 * lift;
    }
    roundRect(ctx, x, y, size, size, r * (size / s));
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.shadowColor = 'transparent';
    const inset = Math.max(1, size * 0.06);
    roundRect(ctx, x + inset, y + inset, size - inset * 2, size - inset * 2, Math.max(0, r * (size / s) - inset));
    ctx.clip();
    if (img) ctx.drawImage(img, x + inset, y + inset, size - inset * 2, size - inset * 2);
    ctx.restore();
  }

  const placed = new Map(); // cell -> img (a later photo in a shared cell covers the earlier one)
  tiles.forEach((t, i) => { if (i !== fresh) placed.set(t.cell, t.img); });

  function frame(flyT, ringT) {
    ctx.clearRect(0, 0, W, H);
    for (let i = 0; i < cols * rows; i++) {
      const [x, y] = cellRect(i);
      roundRect(ctx, x + gap / 2, y + gap / 2, s - gap, s - gap, r);
      ctx.fillStyle = cellFill(i);
      ctx.fill();
    }
    const ts = s * POP, off = (ts - s) / 2;
    for (const [cell, img] of placed) {
      const [x, y] = cellRect(cell);
      drawTile(img, x - off, y - off, ts, 0.25);
    }
    if (fresh < 0) return;
    const { img, cell } = tiles[fresh];
    const [cx, cy] = cellRect(cell);
    const tx = cx - off, ty = cy - off;
    const e = easeOut(flyT);
    // From large in the middle of the sketch down into its cell.
    const startSize = Math.min(W, H) * 0.42;
    const size = startSize + (ts - startSize) * e;
    const x = (W - startSize) / 2 + (tx - (W - startSize) / 2) * e;
    const y = (H - startSize) / 2 + (ty - (H - startSize) / 2) * e;
    drawTile(img, x, y, size, 1 - 0.75 * e);
    if (ringT <= 0) return;
    // A pulse out from the tile, then a thin ring that stays on the newest photo.
    const lw = Math.max(2, s * 0.1), rr = r * POP;
    ctx.save();
    ctx.strokeStyle = ring;
    if (ringT < 1) {
      ctx.globalAlpha = 1 - ringT;
      ctx.lineWidth = lw;
      const grow = s * 1.1 * easeOut(ringT);
      roundRect(ctx, tx - grow / 2, ty - grow / 2, ts + grow, ts + grow, rr + grow / 2);
      ctx.stroke();
    }
    ctx.globalAlpha = Math.min(1, ringT * 2);
    ctx.lineWidth = lw;
    roundRect(ctx, tx - lw, ty - lw, ts + lw * 2, ts + lw * 2, rr + lw);
    ctx.stroke();
    ctx.restore();
  }

  if (fresh < 0 || reduceMotion.matches) {
    frame(1, 1);
    return () => {};
  }
  let raf = 0, start = 0;
  const step = (now) => {
    start ||= now;
    const t = now - start;
    frame(Math.min(1, t / FLY_MS), Math.max(0, (t - FLY_MS) / RING_MS));
    if (t < FLY_MS + RING_MS) raf = requestAnimationFrame(step);
  };
  frame(0, 0);
  raf = requestAnimationFrame(step);
  return () => { cancelAnimationFrame(raf); frame(1, 1); };
}
