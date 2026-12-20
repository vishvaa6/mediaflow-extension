import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

// Precomputed IEEE 802.3 CRC32 lookup table for PNG chunk integrity
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[n] = c >>> 0;
}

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
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePngRgba(width, height, rgba) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type: RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter type None
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

// Signed distance to axis-aligned rounded rectangle centered at (cx, cy)
// with half-extents (hx, hy) and corner radius r (in 128x128 design units).
function sdRoundedRect(x, y, cx, cy, hx, hy, r) {
  const qx = Math.abs(x - cx) - (hx - r);
  const qy = Math.abs(y - cy) - (hy - r);
  const ox = Math.max(qx, 0);
  const oy = Math.max(qy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - r;
}

// 2D cross product (b - a) x (p - a)
function edgeCross(ax, ay, bx, by, px, py) {
  return (bx - ax) * (py - ay) - (by - ay) * (px - ax);
}

// Exact point-in-triangle test (handles either winding)
function pointInTriangle(px, py, ax, ay, bx, by, cx, cy) {
  const d1 = edgeCross(ax, ay, bx, by, px, py);
  const d2 = edgeCross(bx, by, cx, cy, px, py);
  const d3 = edgeCross(cx, cy, ax, ay, px, py);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

// Evaluate icon RGBA [0..255] at design coordinate (u, v) in [0, 128] x [0, 128]
function sampleIcon(u, v) {
  // 1. Smoked-obsidian rounded squircle: x=4..124, y=4..124, rx=28
  const dSquircle = sdRoundedRect(u, v, 64, 64, 60, 60, 28);
  if (dSquircle > 0) {
    return [0, 0, 0, 0];
  }

  // Background linear gradient (16, 8) -> (112, 120): #1c1c24 -> #141419
  const gx = 112 - 16;
  const gy = 120 - 8;
  const gLenSq = gx * gx + gy * gy;
  const gt = clamp01(((u - 16) * gx + (v - 8) * gy) / gLenSq);
  let r = lerp(0x1c, 0x14, gt);
  let g = lerp(0x1c, 0x14, gt);
  let b = lerp(0x24, 0x19, gt);

  // Crisp subtle #2e2e3a specular rim (2.5 design units thick along inner perimeter)
  if (dSquircle >= -2.5) {
    r = 0x2e;
    g = 0x2e;
    b = 0x3a;
  }

  // 2. Faceted silver & Obsidian amethyst geometric play-arrow
  // Vertices: A=(40,31), B=(40,97), C=(96,64), P=(56,64)
  if (pointInTriangle(u, v, 40, 31, 96, 64, 40, 97)) {
    if (pointInTriangle(u, v, 40, 31, 96, 64, 56, 64)) {
      // Top silver facet: #f0f0f4 -> #e4e4e7 along (40,31) -> (96,64)
      const tx = 96 - 40;
      const ty = 64 - 31;
      const t = clamp01(((u - 40) * tx + (v - 31) * ty) / (tx * tx + ty * ty));
      r = lerp(0xf0, 0xe4, t);
      g = lerp(0xf0, 0xe4, t);
      b = lerp(0xf4, 0xe7, t);
    } else if (pointInTriangle(u, v, 56, 64, 96, 64, 40, 97)) {
      // Bottom Obsidian amethyst facet: #6858e6 -> #7c6df2 along (40,97) -> (96,64)
      const tx = 96 - 40;
      const ty = 64 - 97;
      const t = clamp01(((u - 40) * tx + (v - 97) * ty) / (tx * tx + ty * ty));
      r = lerp(0x68, 0x7c, t);
      g = lerp(0x58, 0x6d, t);
      b = lerp(0xe6, 0xf2, t);
    } else {
      // Left brushed silver facet: #b4b4c2
      r = 0xb4;
      g = 0xb4;
      b = 0xc2;
    }
  }

  return [r, g, b, 255];
}

// 4x4 supersampled anti-aliased rasterizer (16 subpixel samples per pixel)
function rasterizeIcon(size) {
  const SS = 4;
  const invSamples = 1 / (SS * SS);
  const rgba = Buffer.alloc(size * size * 4);
  const scale = 128 / size;

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let accR = 0;
      let accG = 0;
      let accB = 0;
      let accA = 0;

      for (let sy = 0; sy < SS; sy += 1) {
        const v = (y + (sy + 0.5) / SS) * scale;
        for (let sx = 0; sx < SS; sx += 1) {
          const u = (x + (sx + 0.5) / SS) * scale;
          const [sr, sg, sb, sa] = sampleIcon(u, v);
          if (sa > 0) {
            const alpha = sa / 255;
            accR += sr * alpha;
            accG += sg * alpha;
            accB += sb * alpha;
            accA += alpha;
          }
        }
      }

      const outIdx = (y * size + x) * 4;
      const outA = accA * invSamples;
      if (outA > 0) {
        rgba[outIdx] = Math.round(accR / accA);
        rgba[outIdx + 1] = Math.round(accG / accA);
        rgba[outIdx + 2] = Math.round(accB / accA);
        rgba[outIdx + 3] = Math.round(outA * 255);
      } else {
        rgba[outIdx] = 0;
        rgba[outIdx + 1] = 0;
        rgba[outIdx + 2] = 0;
        rgba[outIdx + 3] = 0;
      }
    }
  }

  return encodePngRgba(size, size, rgba);
}

const TARGETS = [
  { size: 34, filename: 'icon-34.png' },
  { size: 128, filename: 'icon-128.png' },
];

for (const { size, filename } of TARGETS) {
  const outPath = path.join(ROOT_DIR, filename);
  const png = rasterizeIcon(size);
  fs.writeFileSync(outPath, png);
  console.log(`Generated ${filename} (${size}x${size}, ${png.length} bytes)`);
}
