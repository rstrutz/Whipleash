import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import zlib from 'node:zlib';

const ROOT_DIR = process.cwd();
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const LOGO_MARK_SVG = path.join(PUBLIC_DIR, 'logo-mark.svg');

const BG_DARK = [14, 14, 17, 255]; // #0E0E11
const AMBER = [245, 158, 11, 255]; // #F59E0B

/**
 * Parses straight-line SVG path polygons (`M`, `H`, `V`, `L`, `Z`) from `public/logo-mark.svg`
 * so all static icons derive deterministically from the single LED-free Variant B SVG master.
 */
function parseLogoMarkPolygons(svgSource) {
  const pathRegex = /<path[^>]*\sd="([^"]+)"[^>]*>/gi;
  const polygons = [];
  let match;

  while ((match = pathRegex.exec(svgSource)) !== null) {
    const d = match[1];
    const tokens = d.match(/[A-Za-z]|-?\d*\.?\d+/g) ?? [];
    const pts = [];
    let cmd = '';
    let cx = 0;
    let cy = 0;
    let i = 0;

    while (i < tokens.length) {
      const tok = tokens[i];
      if (/^[A-Za-z]$/.test(tok)) {
        cmd = tok;
        i += 1;
        if (cmd === 'Z' || cmd === 'z') continue;
      }

      if (cmd === 'M' || cmd === 'L') {
        cx = Number(tokens[i]);
        cy = Number(tokens[i + 1]);
        pts.push([cx, cy]);
        i += 2;
        if (cmd === 'M') cmd = 'L';
      } else if (cmd === 'H') {
        cx = Number(tokens[i]);
        pts.push([cx, cy]);
        i += 1;
      } else if (cmd === 'V') {
        cy = Number(tokens[i]);
        pts.push([cx, cy]);
        i += 1;
      } else {
        i += 1;
      }
    }

    if (pts.length >= 3) {
      polygons.push(pts);
    }
  }

  if (polygons.length === 0) {
    throw new Error(`Could not parse Variant B polygons from ${LOGO_MARK_SVG}`);
  }
  return polygons;
}

function pointInPolygon(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const yi = poly[i][1];
    const xj = poly[j][0];
    const yj = poly[j][1];
    const intersect =
      yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointInRoundedRect(x, y, size, radius) {
  if (radius <= 0) return true;
  const r = Math.min(radius, size / 2);
  if (x >= r && x <= size - r) return true;
  if (y >= r && y <= size - r) return true;

  const cx = x < r ? r : size - r;
  const cy = y < r ? r : size - r;
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= r * r;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePngRgba(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc(height * (1 + stride));
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (1 + stride);
    raw[rowStart] = 0; // filter: None
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlib.deflateSync(raw, { level: 9 });
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', idat),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Renders a 4x4 supersampled antialiased LED-free Variant B icon PNG.
 *
 * @param {object} opts
 * @param {number} opts.size Output width/height in pixels
 * @param {number} opts.markScaleFraction Fraction of icon width occupied by the 64x64 viewBox (e.g. 0.75 for any, 0.65 for maskable safe zone)
 * @param {number} opts.cornerRadius Corner radius in pixels (0 for full-bleed maskable / apple-touch-icon)
 * @param {Array<Array<[number, number]>>} opts.polygons Parsed SVG polygons in 0..64 coordinate space
 */
function renderIconPng({ size, markScaleFraction, cornerRadius, polygons }) {
  const rgba = Buffer.alloc(size * size * 4);
  const ss = 4; // 4x4 supersampling (16 samples per pixel)
  const samples = ss * ss;

  const boxSize = size * markScaleFraction;
  const offset = (size - boxSize) / 2;
  const invScale = 64 / boxSize;

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let bgHits = 0;
      let fgHits = 0;

      for (let sy = 0; sy < ss; sy += 1) {
        const py = y + (sy + 0.5) / ss;
        const my = (py - offset) * invScale;
        const inMyBounds = my >= 13 && my <= 51;

        for (let sx = 0; sx < ss; sx += 1) {
          const px = x + (sx + 0.5) / ss;
          if (!pointInRoundedRect(px, py, size, cornerRadius)) {
            continue;
          }
          bgHits += 1;

          if (inMyBounds) {
            const mx = (px - offset) * invScale;
            if (mx >= 6 && mx <= 58) {
              for (let p = 0; p < polygons.length; p += 1) {
                if (pointInPolygon(mx, my, polygons[p])) {
                  fgHits += 1;
                  break;
                }
              }
            }
          }
        }
      }

      const idx = (y * size + x) * 4;
      if (bgHits === 0) {
        rgba[idx] = 0;
        rgba[idx + 1] = 0;
        rgba[idx + 2] = 0;
        rgba[idx + 3] = 0;
      } else {
        const fgFrac = fgHits / bgHits;
        const alpha = Math.round((bgHits / samples) * 255);
        rgba[idx] = Math.round(BG_DARK[0] * (1 - fgFrac) + AMBER[0] * fgFrac);
        rgba[idx + 1] = Math.round(BG_DARK[1] * (1 - fgFrac) + AMBER[1] * fgFrac);
        rgba[idx + 2] = Math.round(BG_DARK[2] * (1 - fgFrac) + AMBER[2] * fgFrac);
        rgba[idx + 3] = alpha;
      }
    }
  }

  return encodePngRgba(size, size, rgba);
}

function main() {
  if (!fs.existsSync(LOGO_MARK_SVG)) {
    console.error(`[generate:icons] Missing LED-free master SVG at ${LOGO_MARK_SVG}`);
    process.exit(1);
  }

  const svgSource = fs.readFileSync(LOGO_MARK_SVG, 'utf8');
  const polygons = parseLogoMarkPolygons(svgSource);

  const targets = [
    {
      file: 'apple-touch-icon.png',
      size: 180,
      markScaleFraction: 0.74,
      cornerRadius: 0, // iOS applies its own squircle mask
    },
    {
      file: 'pwa-192x192.png',
      size: 192,
      markScaleFraction: 0.75,
      cornerRadius: 42,
    },
    {
      file: 'pwa-512x512.png',
      size: 512,
      markScaleFraction: 0.75,
      cornerRadius: 112,
    },
    {
      file: 'pwa-maskable-512x512.png',
      size: 512,
      markScaleFraction: 0.64, // ~65% safe zone on full-bleed dark studio canvas
      cornerRadius: 0,
    },
  ];

  for (const target of targets) {
    const outPath = path.join(PUBLIC_DIR, target.file);
    const png = renderIconPng({ ...target, polygons });
    fs.writeFileSync(outPath, png);
    console.log(
      `[generate:icons] Wrote public/${target.file} (${target.size}x${target.size}, ${png.length} bytes)`,
    );
  }
}

main();
