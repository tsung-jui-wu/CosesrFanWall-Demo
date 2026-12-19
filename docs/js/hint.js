// The fan page's "your photo on the wall" sketch. Pure and DOM-free, so it runs in node --test
// and the server shares hintGrid with the browser.
//
// The sketch is a rough grid of colors from the wall's picture (no image, only one color per
// cell) with the fan's own photos placed where their color fits. It never shows anyone else's
// photos, and it looks the same whether 2 or 500 photos have arrived: nothing in it counts.
// Where a photo lands here is not where it lands in the real mosaic.
import { rgbToLab } from './mosaic.js';

export const HINT_LONG = 16; // cells along the picture's long side: a hint, not a preview
export const HINT_SHORT_MIN = 6;

// cols x rows for a picture of width x height.
export function hintGrid(width, height) {
  const w = Math.max(1, width), h = Math.max(1, height);
  const short = (n) => Math.max(HINT_SHORT_MIN, Math.min(HINT_LONG, Math.round((HINT_LONG * n) / Math.max(w, h))));
  return w >= h ? { cols: HINT_LONG, rows: short(h) } : { cols: short(w), rows: HINT_LONG };
}

// The grid a wall with no picture yet gets: portrait, like most photos of a person.
export const PLAIN_GRID = { cols: 12, rows: HINT_LONG };

// Hex string of cols*rows*3 bytes <-> Uint8Array. Returns null for anything malformed.
export function encodeColors(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
export function decodeColors(hex, cols, rows) {
  const n = cols * rows * 3;
  if (typeof hex !== 'string' || hex.length !== n * 2 || !/^[0-9a-f]*$/i.test(hex)) return null;
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

// Checks a server answer {cols, rows, colors} and returns {cols, rows, colors: Uint8Array},
// or the plain grid (colors null) for no picture or anything unexpected.
export function readHint(h) {
  const ok = (n) => Number.isInteger(n) && n >= 1 && n <= HINT_LONG;
  if (h && ok(h.cols) && ok(h.rows)) {
    const colors = decodeColors(h.colors, h.cols, h.rows);
    if (colors) return { cols: h.cols, rows: h.rows, colors };
  }
  return { ...PLAIN_GRID, colors: null };
}

// Mean color of RGBA pixels (transparent ones skipped). [r, g, b] 0..255, integers.
export function meanRGB(rgba) {
  let r = 0, g = 0, b = 0, n = 0;
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    if (rgba[i + 3] < 128) continue;
    r += rgba[i]; g += rgba[i + 1]; b += rgba[i + 2]; n++;
  }
  return n ? [Math.round(r / n), Math.round(g / n), Math.round(b / n)] : [128, 128, 128];
}

const isRGB = (c) => Array.isArray(c) && c.length === 3 && c.every((v) => Number.isFinite(v) && v >= 0 && v <= 255);

// Where each of the fan's photos sits, in the order they were sent: one cell index per entry
// of rgbs (row-major). Each photo takes the free cell whose color is nearest to its own, with a
// small pull toward the middle so the first ones land where the eye is. On the plain grid (no
// colors) photos fill from the middle out. Once every cell is taken, cells are shared again.
// Deterministic: the same photos always land in the same cells.
export function placeTiles({ cols, rows, colors }, rgbs) {
  const n = cols * rows;
  const cx = (cols - 1) / 2, cy = (rows - 1) / 2;
  const reach = Math.hypot(cx, cy) || 1;
  const center = new Float64Array(n); // 0 in the middle, 1 in a corner
  const cellLab = colors ? new Array(n) : null;
  for (let i = 0; i < n; i++) {
    const x = i % cols, y = Math.floor(i / cols);
    center[i] = Math.hypot(x - cx, y - cy) / reach;
    if (cellLab) cellLab[i] = rgbToLab(colors[i * 3], colors[i * 3 + 1], colors[i * 3 + 2]);
  }
  const taken = new Uint8Array(n);
  let free = n;
  return rgbs.map((rgb) => {
    if (!free) { taken.fill(0); free = n; }
    const lab = cellLab && isRGB(rgb) ? rgbToLab(rgb[0], rgb[1], rgb[2]) : null;
    let best = -1, bestCost = Infinity;
    for (let i = 0; i < n; i++) {
      if (taken[i]) continue;
      // ΔE76 runs 0 to ~100+; the middle pull is worth up to 12, enough to break near-ties.
      const dE = lab ? Math.hypot(lab[0] - cellLab[i][0], lab[1] - cellLab[i][1], lab[2] - cellLab[i][2]) : 0;
      const cost = dE + center[i] * (lab ? 12 : 100) + i * 1e-9;
      if (cost < bestCost) { bestCost = cost; best = i; }
    }
    taken[best] = 1;
    free--;
    return best;
  });
}
