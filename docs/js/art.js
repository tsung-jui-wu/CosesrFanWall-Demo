// Canvas drawing for the gallery wall and the constellation, shared by the stage (reveal.js) and
// Save image, so a saved picture matches what was on screen. Photos arrive as square canvases.
// Layouts come from the pure planners (polaroid.js, constellation.js), in width units.
import { PRINT_RATIO, PRINT_PHOTO } from './polaroid.js';
import { mulberry32, hashSeed } from './mosaic.js';

export const makeCanvas = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h });

// When prints are hung or stars light up, in ms, on the stage and in Save GIF: piece i arrives
// over `piece` ms from t0 + delay * spread.
export const ARRIVE = { t0: 400, wall: 3200, sky: 3800, piece: 900 };
export const easeOut = (p) => 1 - (1 - p) ** 3;

// Step-down halving through two reusable scratch canvases, so big reductions average pixels
// instead of aliasing (and we don't allocate a canvas per step per tile). Synchronous: callers that
// await between calls must not rely on the scratch canvases in between.
const scratch = [];
export function shrinkInto(dest, src, sx, sy, sw, sh, tw, th) {
  if (!scratch.length) scratch.push(makeCanvas(1, 1), makeCanvas(1, 1));
  let cur = src, cx = sx, cy = sy, cw = sw, ch = sh, flip = 0;
  while (cw / 2 >= tw && ch / 2 >= th) {
    const w = Math.round(cw / 2), h = Math.round(ch / 2);
    const s = scratch[(flip ^= 1)];
    if (s.width < w) s.width = w;
    if (s.height < h) s.height = h;
    const sctx = s.getContext('2d');
    sctx.clearRect(0, 0, w, h);
    sctx.drawImage(cur, cx, cy, cw, ch, 0, 0, w, h);
    cur = s; cx = 0; cy = 0; cw = w; ch = h;
  }
  const dctx = dest.getContext('2d');
  dctx.imageSmoothingQuality = 'high';
  dctx.clearRect(0, 0, tw, th);
  dctx.drawImage(cur, cx, cy, cw, ch, 0, 0, tw, th);
}

// Centered crop of a (w x h) image to the given aspect (width / height).
export function coverCrop(w, h, aspect) {
  if (w / h > aspect) { const cw = h * aspect; return [(w - cw) / 2, 0, cw, h]; }
  const ch = w / aspect;
  return [0, (h - ch) / 2, w, ch];
}

// Draws a pre-rendered piece centered at (x, y), turned by rot and scaled.
export function drawPiece(g, piece, x, y, rot = 0, scale = 1, alpha = 1) {
  if (alpha <= 0) return;
  const c = Math.cos(rot) * scale, s = Math.sin(rot) * scale;
  g.globalAlpha = alpha;
  g.setTransform(c, s, -s, c, x, y);
  g.drawImage(piece, -piece.width / 2, -piece.height / 2);
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalAlpha = 1;
}

// Fine grain, tiled: it keeps big dark gradients from banding and gives the wall a matte, plaster-like
// surface. Seeded, so a saved picture is the same every time.
let grainTile = null;
function grain(g, w, h, alpha) {
  if (!grainTile) {
    const n = 128;
    grainTile = makeCanvas(n, n);
    const tg = grainTile.getContext('2d');
    const img = tg.createImageData(n, n);
    let s = 0x2545f491;
    for (let i = 0; i < img.data.length; i += 4) {
      s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = (s >>> 0) & 255;
      img.data[i + 3] = 255;
    }
    tg.putImageData(img, 0, 0);
  }
  g.save();
  g.globalAlpha = alpha;
  g.globalCompositeOperation = 'overlay';
  g.fillStyle = g.createPattern(grainTile, 'repeat');
  g.fillRect(0, 0, w, h);
  g.restore();
}

// A soft pool of colored light over the whole canvas.
function glowAt(g, w, h, x, y, r, color) {
  const grad = g.createRadialGradient(x, y, 0, x, y, r);
  grad.addColorStop(0, color);
  grad.addColorStop(1, color.replace(/[\d.]+\)$/, '0)'));
  g.fillStyle = grad;
  g.fillRect(0, 0, w, h);
}

function vignette(g, w, h, cy, from, to, alpha) {
  const d = Math.hypot(w, h);
  const v = g.createRadialGradient(w / 2, h * cy, d * from, w / 2, h * cy, d * to);
  v.addColorStop(0, 'rgba(0, 0, 0, 0)');
  v.addColorStop(1, `rgba(0, 0, 0, ${alpha})`);
  g.fillStyle = v;
  g.fillRect(0, 0, w, h);
}

// ---------- the wall ----------
// Low-frequency blotches: a tiny random canvas stretched over the wall, so it smooths into soft patches.
function mottle(g, w, h, across, rgb, alpha, rng) {
  const cw = Math.max(2, across), ch = Math.max(2, Math.round((across * h) / w));
  const m = makeCanvas(cw, ch);
  const mg = m.getContext('2d');
  const img = mg.createImageData(cw, ch);
  for (let i = 0; i < img.data.length; i += 4) {
    [img.data[i], img.data[i + 1], img.data[i + 2]] = rgb;
    img.data[i + 3] = Math.round(rng() * 255 * alpha);
  }
  mg.putImageData(img, 0, 0);
  g.save();
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';
  g.drawImage(m, 0, 0, w, h);
  g.restore();
}

// The wall textures. Each paints its surface over the whole canvas; light is added on top
// afterwards. s scales texture details with the canvas, so a phone and a saved picture look alike.
const WALLS = {
  // Warm limewash plaster: soft clouds of lighter and darker trowel marks.
  plaster: {
    frames: ['black', 'oak', 'white', 'walnut'],
    paint(g, w, h, s, rng) {
      g.fillStyle = '#1f1d1a';
      g.fillRect(0, 0, w, h);
      mottle(g, w, h, 18, [255, 236, 210], 0.07, rng);
      mottle(g, w, h, 70, [0, 0, 0], 0.18, rng);
      mottle(g, w, h, 160, [255, 240, 220], 0.05, rng);
    },
  },
  // Board-formed concrete: cool and mottled, with panel seams, tie holes and tiny pores.
  concrete: {
    frames: ['black', 'metal', 'white'],
    paint(g, w, h, s, rng) {
      g.fillStyle = '#2a2c2e';
      g.fillRect(0, 0, w, h);
      mottle(g, w, h, 14, [200, 210, 220], 0.08, rng);
      mottle(g, w, h, 50, [0, 0, 0], 0.22, rng);
      mottle(g, w, h, 140, [220, 225, 230], 0.06, rng);
      const panelW = 480 * s, panelH = 240 * s;
      g.fillStyle = 'rgba(0, 0, 0, 0.28)';
      for (let x = panelW; x < w; x += panelW) g.fillRect(x, 0, Math.max(1, s * 1.5), h);
      for (let y = panelH; y < h; y += panelH) g.fillRect(0, y, w, Math.max(1, s * 1.5));
      g.fillStyle = 'rgba(255, 255, 255, 0.05)';
      for (let x = panelW; x < w; x += panelW) g.fillRect(x + s * 1.5, 0, Math.max(0.5, s), h);
      for (let y = panelH; y < h; y += panelH) g.fillRect(0, y + s * 1.5, w, Math.max(0.5, s));
      // Tie holes: a neat pair near the corners of every panel.
      for (let x = 0; x < w + panelW; x += panelW) {
        for (let y = 0; y < h + panelH; y += panelH) {
          for (const [fx, fy] of [[0.15, 0.25], [0.85, 0.25], [0.15, 0.75], [0.85, 0.75]]) {
            const cx = x + fx * panelW, cy = y + fy * panelH, r = 5 * s;
            const hole = g.createRadialGradient(cx, cy - r * 0.3, 0, cx, cy, r);
            hole.addColorStop(0, 'rgba(0, 0, 0, 0.55)');
            hole.addColorStop(0.7, 'rgba(0, 0, 0, 0.35)');
            hole.addColorStop(1, 'rgba(0, 0, 0, 0)');
            g.fillStyle = hole;
            g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.fill();
          }
        }
      }
      const pores = Math.round((w * h) / (2200 * s * s));
      for (let i = 0; i < pores; i++) {
        const x = rng() * w, y = rng() * h, r = (0.6 + rng() * 1.4) * s;
        g.fillStyle = `rgba(0, 0, 0, ${0.2 + rng() * 0.3})`;
        g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
        g.fillStyle = 'rgba(255, 255, 255, 0.06)';
        g.beginPath(); g.arc(x, y + r * 0.6, r * 0.8, 0, Math.PI); g.fill();
      }
    },
  },
  // Old brick, low-lit: running bond, every brick its own shade, deep mortar joints.
  brick: {
    frames: ['black', 'oak', 'white'],
    paint(g, w, h, s, rng) {
      g.fillStyle = '#17110e';
      g.fillRect(0, 0, w, h);
      const bh = 34 * s, bw = bh * 2.9, joint = Math.max(1.5, 4 * s);
      for (let row = 0, y = 0; y < h; row++, y += bh) {
        for (let x = row % 2 ? -bw / 2 : 0; x < w; x += bw) {
          const l = 15 + rng() * 9, hue = 8 + rng() * 14, sat = 30 + rng() * 18;
          const bx = x + joint / 2, by = y + joint / 2, ww = bw - joint, hh = bh - joint;
          g.fillStyle = `hsl(${hue}, ${sat}%, ${l}%)`;
          g.fillRect(bx, by, ww, hh);
          const face = g.createLinearGradient(0, by, 0, by + hh); // lit from above: a bright top edge
          face.addColorStop(0, 'rgba(255, 220, 190, 0.1)');
          face.addColorStop(0.2, 'rgba(255, 220, 190, 0)');
          face.addColorStop(1, 'rgba(0, 0, 0, 0.22)');
          g.fillStyle = face;
          g.fillRect(bx, by, ww, hh);
          for (let k = 0; k < 6; k++) { // pits and chips
            g.fillStyle = rng() < 0.5 ? 'rgba(0, 0, 0, 0.25)' : 'rgba(255, 210, 180, 0.07)';
            g.fillRect(bx + rng() * ww, by + rng() * hh, (1 + rng() * 3) * s, (1 + rng() * 2) * s);
          }
        }
      }
      mottle(g, w, h, 24, [0, 0, 0], 0.25, rng);
    },
  },
  // Dark walnut panelling: vertical boards, each with its own wavy grain and the odd knot.
  wood: {
    frames: ['black', 'gilt', 'metal'],
    paint(g, w, h, s, rng) {
      const pw = 110 * s;
      for (let x = 0; x < w; x += pw) {
        const l = 9 + rng() * 5;
        g.fillStyle = `hsl(${22 + rng() * 8}, ${38 + rng() * 10}%, ${l}%)`;
        g.fillRect(x, 0, pw, h);
        g.save();
        g.beginPath(); g.rect(x, 0, pw, h); g.clip();
        const lines = Math.round(pw / (3.2 * s));
        for (let k = 0; k < lines; k++) {
          const gx = x + rng() * pw, amp = (2 + rng() * 6) * s, per = (120 + rng() * 260) * s, ph = rng() * 6.28;
          g.strokeStyle = rng() < 0.7 ? `rgba(0, 0, 0, ${0.12 + rng() * 0.2})` : `rgba(255, 210, 160, ${0.03 + rng() * 0.05})`;
          g.lineWidth = (0.5 + rng() * 1.2) * s;
          g.beginPath();
          for (let y = 0; y <= h; y += 12 * s) g.lineTo(gx + Math.sin(y / per + ph) * amp, y);
          g.stroke();
        }
        if (rng() < 0.5) { // a knot
          const kx = x + pw * (0.25 + rng() * 0.5), ky = rng() * h;
          for (let k = 4; k > 0; k--) {
            g.strokeStyle = `rgba(0, 0, 0, ${0.12 + k * 0.04})`;
            g.lineWidth = s;
            g.beginPath(); g.ellipse(kx, ky, k * 3 * s, k * 9 * s, 0, 0, Math.PI * 2); g.stroke();
          }
        }
        g.restore();
        g.fillStyle = 'rgba(0, 0, 0, 0.55)'; // the seam between boards
        g.fillRect(x, 0, Math.max(1, 2 * s), h);
        g.fillStyle = 'rgba(255, 220, 180, 0.05)';
        g.fillRect(x + Math.max(1, 2 * s), 0, Math.max(0.5, s), h);
      }
    },
  },
  // A museum's deep green fabric wall: fine linen weave.
  linen: {
    frames: ['gilt', 'walnut', 'black'],
    paint(g, w, h, s, rng) {
      g.fillStyle = '#15261f';
      g.fillRect(0, 0, w, h);
      const step = Math.max(2, 3.2 * s), lw = Math.max(0.5, step * 0.45);
      for (let y = 0; y < h; y += step) {
        g.fillStyle = rng() < 0.5 ? `rgba(255, 255, 255, ${0.015 + rng() * 0.03})` : `rgba(0, 0, 0, ${0.05 + rng() * 0.08})`;
        g.fillRect(0, y, w, lw);
      }
      for (let x = 0; x < w; x += step) {
        g.fillStyle = rng() < 0.5 ? `rgba(255, 255, 255, ${0.015 + rng() * 0.03})` : `rgba(0, 0, 0, ${0.05 + rng() * 0.08})`;
        g.fillRect(x, 0, lw, h);
      }
      mottle(g, w, h, 20, [120, 170, 140], 0.06, rng);
      mottle(g, w, h, 60, [0, 0, 0], 0.15, rng);
    },
  },
};

// Which frame a print gets on a given wall: mostly the wall's first frame, some of the others.
export function frameFor(theme, look = 0) {
  const f = (WALLS[theme] ?? WALLS.plaster).frames;
  const at = [0.5, 0.75, 0.92];
  const i = at.findIndex((a) => look < a);
  return f[Math.min(i < 0 ? 3 : i, f.length - 1)];
}

// A gallery wall after hours: its texture, washed with light from above, a row of soft spotlight
// pools along the top of the hang (one per column, at y = top), and falling off into the corners.
export function paintWall(g, w, h, { theme = 'plaster', cols = 5, top = 0 } = {}) {
  const s = Math.max(w, h) / 1600;
  const rng = mulberry32(hashSeed(`wall:${theme}`));
  (WALLS[theme] ?? WALLS.plaster).paint(g, w, h, s, rng);
  const wash = g.createLinearGradient(0, 0, 0, h);
  wash.addColorStop(0, 'rgba(255, 244, 226, 0.085)');
  wash.addColorStop(0.5, 'rgba(255, 244, 226, 0.025)');
  wash.addColorStop(1, 'rgba(255, 244, 226, 0)');
  g.fillStyle = wash;
  g.fillRect(0, 0, w, h);
  glowAt(g, w, h, w * 0.5, h * 0.3, Math.hypot(w, h) * 0.55, 'rgba(255, 236, 210, 0.06)');
  // Track lights: a soft scallop of light falling down the wall over each column.
  const cw = w / cols;
  for (let c = 0; c < cols; c++) {
    g.save();
    g.translate((c + 0.5) * cw, top - cw * 0.1);
    g.scale(1, 2.4);
    const r = cw * 0.62;
    const pool = g.createRadialGradient(0, 0, 0, 0, 0, r);
    pool.addColorStop(0, 'rgba(255, 238, 212, 0.13)');
    pool.addColorStop(0.5, 'rgba(255, 238, 212, 0.05)');
    pool.addColorStop(1, 'rgba(255, 238, 212, 0)');
    g.fillStyle = pool;
    g.fillRect(-r, -r, 2 * r, 2 * r);
    g.restore();
  }
  vignette(g, w, h, 0.45, 0.25, 0.62, 0.5);
  grain(g, w, h, 0.05);
}

// Frame mouldings. f: the moulding's width as a share of the frame's width. profile: colors across
// the moulding from its outer edge in. grain: wood grain color; brushed: fine metal lines; mat: the
// mat inside ('white', or 'linen' behind gilt).
const FRAMES = {
  black: { f: 0.045, profile: ['#34322f', '#1a1917', '#0e0d0c'] },
  white: { f: 0.045, profile: ['#fbfaf6', '#ebe8e1', '#d4d0c7'] },
  oak: { f: 0.065, profile: ['#b89262', '#a07a4b', '#7e5d36'], grain: 'rgba(80, 50, 20, 0.35)' },
  walnut: { f: 0.065, profile: ['#5d402a', '#46301f', '#2f2015'], grain: 'rgba(15, 8, 3, 0.45)' },
  metal: { f: 0.03, profile: ['#e2e5e8', '#a9adb2', '#7d8187'], brushed: true },
  gilt: {
    f: 0.092, mat: 'linen',
    profile: ['#5a3f14', '#d9b35c', '#8a6424', '#f4dc94', '#b38a3a', '#6b4b18', '#e6c776', '#4a3410'],
  },
};

// The four sides of a frame as mitred trapezoids: [path corners, the moulding's inward direction,
// and how the light from above falls on it].
function frameSides(x, y, w, h, f) {
  return [
    [[[x, y], [x + w, y], [x + w - f, y + f], [x + f, y + f]], [0, 1], 'rgba(255, 255, 255, 0.14)'],
    [[[x + w, y], [x + w, y + h], [x + w - f, y + h - f], [x + w - f, y + f]], [-1, 0], 'rgba(0, 0, 0, 0.14)'],
    [[[x, y + h], [x + w, y + h], [x + w - f, y + h - f], [x + f, y + h - f]], [0, -1], 'rgba(0, 0, 0, 0.3)'],
    [[[x, y], [x, y + h], [x + f, y + h - f], [x + f, y + f]], [1, 0], 'rgba(255, 255, 255, 0.05)'],
  ];
}

function paintFrame(g, x, y, w, h, style, rng) {
  const spec = FRAMES[style] ?? FRAMES.black;
  const f = Math.max(1.5, w * spec.f);
  for (const [pts, [nx, ny], light] of frameSides(x, y, w, h, f)) {
    g.save();
    g.beginPath();
    pts.forEach(([px, py], i) => (i ? g.lineTo(px, py) : g.moveTo(px, py)));
    g.closePath();
    g.clip();
    // The moulding's profile, from the outer edge in.
    const [ox, oy] = pts[0];
    const ex = nx ? ox + nx * f : 0, ey = ny ? oy + ny * f : 0;
    const prof = g.createLinearGradient(nx ? ox : 0, ny ? oy : 0, nx ? ex : 0, ny ? ey : 0);
    spec.profile.forEach((col, i) => prof.addColorStop(i / (spec.profile.length - 1), col));
    g.fillStyle = prof;
    g.fillRect(x, y, w, h);
    if (spec.grain || spec.brushed) {
      // Lines along the side: wavy grain in wood, fine straight brushing in metal.
      const along = ny ? 'x' : 'y';
      const n = spec.brushed ? Math.round(f * 1.2) : Math.max(3, Math.round(f / 1.6));
      for (let k = 0; k < n; k++) {
        const off = rng() * f, amp = spec.brushed ? 0 : rng() * f * 0.08, per = 20 + rng() * 60, ph = rng() * 6.28;
        g.strokeStyle = spec.brushed ? `rgba(${rng() < 0.5 ? '255,255,255' : '0,0,0'}, ${0.06 + rng() * 0.08})` : spec.grain;
        g.lineWidth = spec.brushed ? 0.5 : 0.5 + rng() * 0.8;
        g.beginPath();
        if (along === 'x') {
          const by = ny > 0 ? y + off : y + h - off;
          for (let px = x; px <= x + w; px += 6) g.lineTo(px, by + Math.sin(px / per + ph) * amp);
        } else {
          const bx = nx > 0 ? x + off : x + w - off;
          for (let py = y; py <= y + h; py += 6) g.lineTo(bx + Math.sin(py / per + ph) * amp, py);
        }
        g.stroke();
      }
    }
    g.fillStyle = light; // lit from above: bright top, dark bottom
    g.fillRect(x, y, w, h);
    g.restore();
  }
  // A crisp outer edge and a dark rabbet where the moulding meets the mat.
  g.strokeStyle = 'rgba(0, 0, 0, 0.45)';
  g.lineWidth = Math.max(0.75, w * 0.002);
  g.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  g.strokeStyle = 'rgba(0, 0, 0, 0.35)';
  g.strokeRect(x + f, y + f, w - 2 * f, h - 2 * f);
  return f;
}

// One framed print, upright, with room around it for its shadow: a moulding (FRAMES), a bottom-weighted
// mat with a bevelled window, and the photo. Lit from above, so the shadow falls below it.
// wPx is the frame's width in pixels.
export function printPiece(photo, wPx, style = 'black') {
  const w = Math.max(8, Math.round(wPx)), h = Math.round(w * PRINT_RATIO);
  const pad = Math.ceil(w * 0.2);
  const c = makeCanvas(w + 2 * pad, h + 2 * pad);
  const g = c.getContext('2d');
  const x = pad, y = pad;
  // Two shadows: a soft one cast down onto the wall, and a tight one where the frame meets it.
  g.save();
  g.fillStyle = '#000000';
  g.shadowColor = 'rgba(0, 0, 0, 0.55)';
  g.shadowBlur = w * 0.11;
  g.shadowOffsetY = w * 0.06;
  g.fillRect(x + w * 0.04, y + w * 0.04, w - w * 0.08, h - w * 0.04);
  g.shadowColor = 'rgba(0, 0, 0, 0.6)';
  g.shadowBlur = Math.max(1, w * 0.016);
  g.shadowOffsetY = Math.max(0.5, w * 0.007);
  g.fillRect(x, y, w, h);
  g.restore();
  const rng = mulberry32(hashSeed(`frame:${style}:${w}`));
  const f = paintFrame(g, x, y, w, h, style, rng);
  // The mat (linen inside gilt), with the moulding's lip shading its top and left edges.
  const linen = FRAMES[style]?.mat === 'linen';
  const mx = x + f, my = y + f, mw = w - 2 * f, mh = h - 2 * f;
  const mat = g.createLinearGradient(0, my, 0, my + mh);
  mat.addColorStop(0, linen ? '#ddd5c2' : '#f6f4ef');
  mat.addColorStop(1, linen ? '#cec5b0' : '#eae7e0');
  g.fillStyle = mat;
  g.fillRect(mx, my, mw, mh);
  if (linen) {
    const step = Math.max(1.5, w * 0.008);
    for (let k = 0; k < mw; k += step) { g.fillStyle = `rgba(90, 70, 40, ${0.03 + rng() * 0.05})`; g.fillRect(mx + k, my, step * 0.45, mh); }
    for (let k = 0; k < mh; k += step) { g.fillStyle = `rgba(90, 70, 40, ${0.03 + rng() * 0.05})`; g.fillRect(mx, my + k, mw, step * 0.45); }
  }
  const lip = Math.max(w * 0.03, f * 0.6);
  const top = g.createLinearGradient(0, my, 0, my + lip);
  top.addColorStop(0, 'rgba(0, 0, 0, 0.16)');
  top.addColorStop(1, 'rgba(0, 0, 0, 0)');
  g.fillStyle = top;
  g.fillRect(mx, my, mw, lip);
  const left = g.createLinearGradient(mx, 0, mx + lip * 0.6, 0);
  left.addColorStop(0, 'rgba(0, 0, 0, 0.08)');
  left.addColorStop(1, 'rgba(0, 0, 0, 0)');
  g.fillStyle = left;
  g.fillRect(mx, my, lip * 0.6, mh);
  // The window: a bright bevel around the photo, then the photo with a hairline edge.
  const side = w * PRINT_PHOTO, inset = (w - side) / 2;
  const px = x + inset, py = y + inset, bev = Math.max(1, w * 0.007);
  g.fillStyle = 'rgba(0, 0, 0, 0.07)';
  g.fillRect(px - bev - 0.75, py - bev - 0.75, side + 2 * bev + 1.5, side + 2 * bev + 1.5);
  g.fillStyle = '#fffefb';
  g.fillRect(px - bev, py - bev, side + 2 * bev, side + 2 * bev);
  g.imageSmoothingQuality = 'high';
  g.drawImage(photo, px, py, side, side);
  g.strokeStyle = 'rgba(0, 0, 0, 0.18)';
  g.lineWidth = Math.max(0.75, w * 0.002);
  g.strokeRect(px, py, side, side);
  return c;
}

// ---------- the sky ----------
// Deep night: near-black overhead deepening to indigo, with faint nebula light and dark corners.
export function paintSky(g, w, h) {
  const sky = g.createLinearGradient(0, 0, 0, h);
  sky.addColorStop(0, '#020309');
  sky.addColorStop(0.55, '#070b1d');
  sky.addColorStop(1, '#120e2c');
  g.fillStyle = sky;
  g.fillRect(0, 0, w, h);
  const d = Math.max(w, h);
  glowAt(g, w, h, w * 0.18, h * 0.3, d * 0.55, 'rgba(96, 78, 210, 0.13)');
  glowAt(g, w, h, w * 0.86, h * 0.72, d * 0.5, 'rgba(40, 128, 200, 0.1)');
  glowAt(g, w, h, w * 0.62, h * 0.08, d * 0.35, 'rgba(176, 90, 190, 0.07)');
  vignette(g, w, h, 0.5, 0.3, 0.6, 0.45);
  grain(g, w, h, 0.025);
}

// The background stars, stretched over the whole w x h canvas: fine points of cool, white and warm
// light, the brightest few with a soft glint. They twinkle unless `still`.
const DUST_TINT = ['#c9d6ff', '#ffffff', '#ffe8d2'];
export function paintDust(g, dust, planHeight, w, h, t, still, fade = 1) {
  for (const d of dust) {
    const twinkle = still ? 1 : 0.55 + 0.45 * Math.sin(t / 900 + d.phase);
    const a = d.alpha * twinkle * fade;
    if (a <= 0.01) continue;
    const x = d.x * w, y = (d.y / planHeight) * h, r = Math.max(0.5, d.size * w * 0.5);
    g.fillStyle = DUST_TINT[Math.floor(d.phase) % 3];
    if (d.alpha > 0.85) {
      // A glint: a faint halo and two thin rays.
      g.globalAlpha = a * 0.12;
      g.beginPath();
      g.arc(x, y, r * 5, 0, Math.PI * 2);
      g.fill();
      g.globalAlpha = a * 0.5;
      const ray = r * 7, th = Math.max(0.4, r * 0.3);
      g.fillRect(x - ray, y - th / 2, ray * 2, th);
      g.fillRect(x - th / 2, y - ray, th, ray * 2);
    }
    g.globalAlpha = a;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
  }
  g.globalAlpha = 1;
}

// How far short of a star's center its lines stop, as a share of its radius: just past its orbit ring.
export const LINK_GAP = 1.38;

// A constellation line between two stars, drawn `p` (0..1) of the way: a hairline that stops short
// of each star (by ra and rb) instead of running under the photos.
export function paintLink(g, ax, ay, bx, by, p, width, ra = 0, rb = 0) {
  const d = Math.hypot(bx - ax, by - ay);
  if (p <= 0 || d <= ra + rb) return;
  const ux = (bx - ax) / d, uy = (by - ay) / d;
  const sx = ax + ux * ra, sy = ay + uy * ra, len = (d - ra - rb) * p;
  g.strokeStyle = 'rgba(206, 218, 255, 0.3)';
  g.lineWidth = width;
  g.lineCap = 'round';
  g.beginPath();
  g.moveTo(sx, sy);
  g.lineTo(sx + ux * len, sy + uy * len);
  g.stroke();
}

// One photo star: a tight glow, a faint orbit ring, and the photo in a circle of radius rPx with a
// fine bright rim.
export function starPiece(photo, rPx) {
  const r = Math.max(4, Math.round(rPx)), glow = Math.round(r * 1.9);
  const c = makeCanvas(glow * 2, glow * 2);
  const g = c.getContext('2d');
  const halo = g.createRadialGradient(glow, glow, r * 0.95, glow, glow, glow);
  halo.addColorStop(0, 'rgba(176, 196, 255, 0.34)');
  halo.addColorStop(0.3, 'rgba(176, 196, 255, 0.1)');
  halo.addColorStop(1, 'rgba(176, 196, 255, 0)');
  g.fillStyle = halo;
  g.fillRect(0, 0, glow * 2, glow * 2);
  g.strokeStyle = 'rgba(214, 224, 255, 0.22)';
  g.lineWidth = Math.max(0.75, r * 0.014);
  g.beginPath();
  g.arc(glow, glow, r * 1.24, 0, Math.PI * 2);
  g.stroke();
  g.save();
  g.beginPath();
  g.arc(glow, glow, r, 0, Math.PI * 2);
  g.clip();
  g.imageSmoothingQuality = 'high';
  g.drawImage(photo, glow - r, glow - r, r * 2, r * 2);
  // A little depth at the rim, like a lens.
  const edge = g.createRadialGradient(glow, glow, r * 0.72, glow, glow, r);
  edge.addColorStop(0, 'rgba(0, 0, 0, 0)');
  edge.addColorStop(1, 'rgba(0, 0, 0, 0.28)');
  g.fillStyle = edge;
  g.fillRect(glow - r, glow - r, r * 2, r * 2);
  g.restore();
  g.strokeStyle = 'rgba(255, 255, 255, 0.92)';
  g.lineWidth = Math.max(1, r * 0.032);
  g.beginPath();
  g.arc(glow, glow, r, 0, Math.PI * 2);
  g.stroke();
  return c;
}
