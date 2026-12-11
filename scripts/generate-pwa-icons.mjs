#!/usr/bin/env node
/**
 * TornScope PWA/app icon generator (2.13.3).
 *
 * Regenerates every app icon from one vector description so the favicon,
 * installed-PWA icons, Apple touch icon, notification icon and push badge
 * can never drift into different brandings again. Pure Node (zlib only,
 * no image dependencies): shapes are evaluated per-pixel at 4× supersample
 * and box-downscaled, then encoded as PNG by hand.
 *
 * Artwork (2.13 editorial identity — replaces the legacy cyan crosshair):
 *  - app icon: opaque Dark Ink (#16130f) field, a restrained GOLD editorial
 *    "T" column monogram (top bar, stem, foot) over a thin cream rule,
 *    with a fine gold keyline on larger sizes. Recognizable without text,
 *    clear at 16px, no crosshair/spikes/dots.
 *  - maskable: same glyph scaled into the center safe zone (80% circle).
 *  - notification icon: cream bell + gold clapper on ink.
 *  - push badge: white bell silhouette on transparency (Android badge
 *    contract: alpha shape only).
 *
 * Run:  node scripts/generate-pwa-icons.mjs
 * (Re-run after any artwork change; the outputs are committed binaries.)
 */
import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = (rel) => join(root, rel);

/* ------------------------------------------------------------------ */
/* Palette (matches apps/web/src/app.css editorial tokens)             */
/* ------------------------------------------------------------------ */
const INK = [0x16, 0x13, 0x0f]; // --ds-bg
const GOLD = [0xc9, 0xa2, 0x4b]; // --ds-rule
const CREAM = [0xf0, 0xe9, 0xda]; // --ds-fg
const WHITE = [255, 255, 255];

/* ------------------------------------------------------------------ */
/* Tiny PNG encoder (RGBA8, filter-none rows, zlib IDAT)               */
/* ------------------------------------------------------------------ */
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodePng(rgba, size) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  const raw = Buffer.alloc(size * (1 + size * 4));
  for (let y = 0; y < size; y++) {
    const rowStart = y * (1 + size * 4);
    raw[rowStart] = 0; // filter: none
    rgba.copy(raw, rowStart + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** ICO container holding PNG entries (the modern, valid form). */
function encodeIco(entries) {
  // entries: [{ size, png }]
  const header = Buffer.alloc(6 + entries.length * 16);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(entries.length, 4);
  let offset = header.length;
  const bodies = [];
  entries.forEach((e, i) => {
    const at = 6 + i * 16;
    const dim = e.size >= 256 ? 0 : e.size;
    header[at] = dim;
    header[at + 1] = dim;
    header[at + 2] = 0; // palette
    header[at + 3] = 0; // reserved
    header.writeUInt16LE(1, at + 4); // planes
    header.writeUInt16LE(32, at + 6); // bpp
    header.writeUInt32LE(e.png.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += e.png.length;
    bodies.push(e.png);
  });
  return Buffer.concat([header, ...bodies]);
}

/* ------------------------------------------------------------------ */
/* Shape predicates (normalized 0..1 coordinates)                      */
/* ------------------------------------------------------------------ */
const inRect = (x, y, [x0, y0, x1, y1]) => x >= x0 && x <= x1 && y >= y0 && y <= y1;
const inCircle = (x, y, [cx, cy, r]) => (x - cx) ** 2 + (y - cy) ** 2 <= r * r;

function inPoly(x, y, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function inRoundRect(x, y, [x0, y0, x1, y1, r]) {
  if (!inRect(x, y, [x0, y0, x1, y1])) return false;
  const cx = Math.min(Math.max(x, x0 + r), x1 - r);
  const cy = Math.min(Math.max(y, y0 + r), y1 - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}

/**
 * Render a shape classifier at `size`, 4× supersampled + box downscale.
 * `classify(x, y)` returns [r, g, b, a] (0..255) for a sample point.
 */
function render(size, classify) {
  const SS = 4;
  const big = size * SS;
  const acc = new Float32Array(size * size * 4);
  for (let by = 0; by < big; by++) {
    const y = (by + 0.5) / big;
    const oy = Math.floor(by / SS);
    for (let bx = 0; bx < big; bx++) {
      const x = (bx + 0.5) / big;
      const ox = Math.floor(bx / SS);
      const [r, g, b, a] = classify(x, y);
      const i = (oy * size + ox) * 4;
      acc[i] += r; acc[i + 1] += g; acc[i + 2] += b; acc[i + 3] += a;
    }
  }
  const rgba = Buffer.alloc(size * size * 4);
  const n = SS * SS;
  for (let i = 0; i < size * size * 4; i++) rgba[i] = Math.round(acc[i] / n);
  return rgba;
}

/* ------------------------------------------------------------------ */
/* Artwork                                                             */
/* ------------------------------------------------------------------ */

/**
 * App icon classifier factory. `scale` shrinks the glyph around the
 * center (maskable safe zone); `keyline` draws the fine inset border.
 */
function appIcon({ scale = 1, keyline = true } = {}) {
  const glyph = (x, y) => {
    // Re-map around center for maskable padding.
    const gx = 0.5 + (x - 0.5) / scale;
    const gy = 0.5 + (y - 0.5) / scale;
    // Editorial "T" column: top bar, stem, foot.
    if (inRect(gx, gy, [0.24, 0.27, 0.76, 0.365])) return GOLD;
    if (inRect(gx, gy, [0.452, 0.27, 0.548, 0.69])) return GOLD;
    if (inRect(gx, gy, [0.395, 0.655, 0.605, 0.69])) return GOLD;
    // Thin cream rule beneath — the editorial underline.
    if (inRect(gx, gy, [0.31, 0.752, 0.69, 0.784])) return CREAM;
    return null;
  };
  return (x, y) => {
    // Fine gold keyline inset (alpha-blended into the ink field).
    if (keyline) {
      const m = 0.07;
      const t = 0.011;
      const onLine =
        (inRect(x, y, [m, m, 1 - m, m + t]) || inRect(x, y, [m, 1 - m - t, 1 - m, 1 - m]) ||
         inRect(x, y, [m, m, m + t, 1 - m]) || inRect(x, y, [1 - m - t, m, 1 - m, 1 - m]));
      if (onLine) {
        const c = glyph(x, y) ?? INK;
        return [c[0] * 0.35 + GOLD[0] * 0.65, c[1] * 0.35 + GOLD[1] * 0.65, c[2] * 0.35 + GOLD[2] * 0.65, 255].map(Math.round);
      }
    }
    const c = glyph(x, y);
    return c ? [...c, 255] : [...INK, 255];
  };
}

/** Notification bell classifier. `badge` = white silhouette on transparency. */
function bellIcon({ badge = false } = {}) {
  const BODY = [
    [0.335, 0.44], [0.665, 0.44], [0.705, 0.615], [0.295, 0.615],
  ];
  const bellAt = (x, y) =>
    inCircle(x, y, [0.5, 0.315, 0.042]) || // knob
    inCircle(x, y, [0.5, 0.46, 0.185]) || // dome
    inPoly(x, y, BODY) || // body flare
    inRoundRect(x, y, [0.28, 0.60, 0.72, 0.655, 0.027]); // skirt
  const clapperAt = (x, y) => inCircle(x, y, [0.5, 0.715, 0.052]);
  return (x, y) => {
    if (badge) {
      return bellAt(x, y) || clapperAt(x, y) ? [...WHITE, 255] : [255, 255, 255, 0];
    }
    if (clapperAt(x, y) || inCircle(x, y, [0.5, 0.315, 0.042])) return [...GOLD, 255];
    if (bellAt(x, y)) return [...CREAM, 255];
    return [...INK, 255];
  };
}

/* ------------------------------------------------------------------ */
/* Generate                                                            */
/* ------------------------------------------------------------------ */
const written = [];
function save(rel, png) {
  mkdirSync(dirname(out(rel)), { recursive: true });
  writeFileSync(out(rel), png);
  written.push(`${rel} (${png.length} B)`);
}

const appPng = (size, opts) => encodePng(render(size, appIcon(opts)), size);
const bellPng = (size, opts) => encodePng(render(size, bellIcon(opts)), size);

// App icons (opaque ink field; keyline only where it survives — ≥96px).
const app16 = appPng(16, { keyline: false });
const app32 = appPng(32, { keyline: false });
save("apps/web/static/favicon.png", app16);
save("apps/web/static/favicon.ico", encodeIco([
  { size: 16, png: app16 },
  { size: 32, png: app32 },
]));
for (const size of [32, 48, 96]) save(`apps/web/static/icons/tornscope-${size}.png`, appPng(size, { keyline: size >= 96 }));
save("apps/web/static/icons/tornscope-180.png", appPng(180, {}));
save("apps/web/static/icons/tornscope-192.png", appPng(192, {}));
save("apps/web/static/icons/tornscope-512.png", appPng(512, {}));
// Maskable: glyph inside the center safe zone, no keyline.
save("apps/web/static/icons/tornscope-512-maskable.png", appPng(512, { scale: 0.8, keyline: false }));

// Notification icon + Android badge (refs: sw.js, push payloads, settings).
save("apps/web/static/icons/tornscope-notifications-192.png", bellPng(192, {}));
save("apps/web/static/icons/tornscope-notifications-512.png", bellPng(512, {}));
save("apps/web/static/icons/tornscope-badge-monochrome.png", bellPng(300, { badge: true }));

console.log("generated:");
for (const line of written) console.log(`  ${line}`);
