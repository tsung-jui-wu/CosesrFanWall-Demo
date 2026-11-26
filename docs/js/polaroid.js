// Gallery wall planner (the 'polaroid' style). Pure and DOM-free, like mosaic.js: it decides where each
// framed print hangs and which photo it shows; reveal.js and art.js draw them. Also runs under `node --test`.
//
// A calm gallery hang: straight frames in even columns with even gutters, alternate columns dropped
// half a frame so the wall has rhythm without looking like a grid. The wall always looks full. How
// many prints hang depends only on the wall's shape and the column count, never on how many photos
// there are: with fewer photos than prints each photo hangs more than once, kept apart from its
// copies; with more, the reveal cycles through them a print at a time.
import { mulberry32, hashSeed } from './mosaic.js';

export const PRINT_RATIO = 1.06; // a frame's height / width: a square photo on a bottom-weighted mat
export const PRINT_PHOTO = 0.78; // the photo's side, as a share of the frame's width
export const PRINT_W = 0.86; // a frame's width, as a share of its column (the rest is the gutter)

// The walls a hang can go up on (art.js paints them and picks frames to suit). Each reveal gets one,
// fixed by its seed, so the same reveal is always on the same wall.
export const WALL_THEMES = ['plaster', 'concrete', 'brick', 'wood', 'linen'];
export const wallThemeFor = (seed) => WALL_THEMES[Math.floor(mulberry32(hashSeed(seed) ^ 0x3a11)() * WALL_THEMES.length)];

function shuffle(arr, rng) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// aspect: width / height of the wall; cols: prints across; photos: how many photos to hang (at least 1);
// noteSpots: how many places to pin notes. Everything is in wall-width units: x runs 0..1 across and
// y 0..height down, where height = 1 / aspect.
// Returns { height, prints: [{ x, y, w, rot, photo, delay, look }], notes: [{ x, y, rot }], wall }. (x, y) is a
// print's center and w its width; prints never overlap. delay (0..1) orders the intro: a slow sweep
// across the wall from the top left.
export function planWall({ aspect, cols, photos, seed = 1, noteSpots = 0 }) {
  if (!(aspect > 0) || !Number.isInteger(cols) || cols < 1) throw new Error('planWall: needs aspect > 0 and whole cols >= 1');
  if (!Number.isInteger(photos) || photos < 1) throw new Error('planWall: needs at least one photo');
  const rng = mulberry32(hashSeed(seed) ^ 0x5eed1e);
  const height = 1 / aspect;
  const cw = 1 / cols, w = cw * PRINT_W, gutter = cw - w;
  const half = (w * PRINT_RATIO) / 2;
  const rowH = 2 * half + gutter;
  const rows = Math.ceil(height / rowH) + 2;
  // Centered on the wall; the hang runs past the top and bottom, where the screen cuts it off.
  const y0 = (height - (rows - 1) * rowH) / 2;
  const drift = (rng() - 0.5) * 0.3 * rowH; // each reveal's hang sits a little differently

  const prints = [];
  for (let c = 0; c < cols; c++) {
    const drop = (c % 2 ? 0.5 : 0) * rowH + drift;
    for (let r = -1; r < rows; r++) {
      const y = y0 + r * rowH + drop;
      if (y + half <= 0 || y - half >= height) continue; // entirely off the wall
      prints.push({ x: (c + 0.5) * cw, y, w, rot: 0, photo: 0, delay: 0 });
    }
  }
  assignPhotos(prints, photos, cw, rng);
  // The intro sweeps diagonally across the wall, with a little jitter so it doesn't feel mechanical.
  const key = prints.map((p) => p.x + (p.y / height) * 0.6 + rng() * 0.12);
  const order = prints.map((_, i) => i).sort((a, b) => key[a] - key[b]);
  order.forEach((p, i) => { prints[p].delay = order.length > 1 ? i / (order.length - 1) : 0; });

  // Notes hang over the prints like placards, spread out: two across at most, a short last row centered.
  const notes = [];
  const across = Math.min(noteSpots, 2), down = Math.ceil(noteSpots / Math.max(across, 1));
  for (let i = 0; i < noteSpots; i++) {
    const c = i % across, r = Math.floor(i / across);
    const inRow = Math.min(across, noteSpots - r * across);
    notes.push({
      x: (c + 0.5 + (across - inRow) / 2) / across + (rng() - 0.5) * 0.08,
      y: ((r + 0.5) / down) * height + (rng() - 0.5) * 0.06 * height,
      rot: (rng() - 0.5) * 0.02, // very nearly straight
    });
  }
  // Which frame each print gets, as 0..1; art.js maps it onto the wall's frames.
  for (const p of prints) p.look = rng();
  return { height, prints, notes, wall: wallThemeFor(seed) };
}

// With at least as many photos as prints, every print shows a different photo. With fewer, each photo
// is used about equally often, and never on two neighboring prints when that can be avoided.
function assignPhotos(prints, photos, cw, rng) {
  if (photos >= prints.length) {
    prints.forEach((p, i) => { p.photo = i; });
    return;
  }
  const usage = new Uint32Array(photos);
  const near = (a, b) => Math.hypot(a.x - b.x, a.y - b.y) < cw * 1.6;
  const done = [];
  for (const i of shuffle(prints.map((_, k) => k), rng)) {
    const p = prints[i];
    const nextTo = new Set(done.filter((q) => near(p, q)).map((q) => q.photo));
    let best = 0, bestKey = Infinity;
    for (let f = 0; f < photos; f++) {
      const key = (nextTo.has(f) ? 1000 : 0) + usage[f] + rng() * 0.5;
      if (key < bestKey) { best = f; bestKey = key; }
    }
    p.photo = best;
    usage[best]++;
    done.push(p);
  }
}
