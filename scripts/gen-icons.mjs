/**
 * Generates the مبدع (Mobdi) app icon without any image library:
 * a rounded square with a deep-blue → cyan gradient, a glowing download arrow,
 * a landing bar and a subtle top highlight. Outputs PNGs 16…512 and an .ico.
 *
 *   node scripts/gen-icons.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const MASTER = 1024;
const OUT_DIR = path.join(process.cwd(), 'public', 'icons');
const SIZES = [16, 24, 32, 48, 64, 128, 256, 512];

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function mix(color, target, amount) {
  return [
    lerp(color[0], target[0], amount),
    lerp(color[1], target[1], amount),
    lerp(color[2], target[2], amount),
  ];
}

function gradient(t) {
  const stops = [
    [0, [7, 26, 74]],
    [0.42, [16, 92, 204]],
    [0.72, [0, 196, 240]],
    [1, [0, 240, 255]],
  ];
  const clamped = Math.min(1, Math.max(0, t));
  for (let i = 0; i < stops.length - 1; i += 1) {
    const [p0, c0] = stops[i];
    const [p1, c1] = stops[i + 1];
    if (clamped >= p0 && clamped <= p1) {
      const local = (clamped - p0) / (p1 - p0 || 1);
      return [lerp(c0[0], c1[0], local), lerp(c0[1], c1[1], local), lerp(c0[2], c1[2], local)];
    }
  }
  return stops[stops.length - 1][1];
}

function insideArrow(u, v) {
  if (u >= 0.436 && u <= 0.564 && v >= 0.2 && v <= 0.5) return true;
  if (v >= 0.478 && v <= 0.762) {
    const k = (v - 0.478) / (0.762 - 0.478);
    const half = 0.222 * (1 - k) + 0.003;
    if (Math.abs(u - 0.5) <= half) return true;
  }
  if (v >= 0.792 && v <= 0.84 && Math.abs(u - 0.5) <= 0.15) return true;
  return false;
}

function renderMaster(size) {
  const pixels = new Float32Array(size * size * 4);
  const radius = 0.225;
  const samples = [
    [0.25, 0.25],
    [0.75, 0.25],
    [0.25, 0.75],
    [0.75, 0.75],
  ];

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let pr = 0;
      let pg = 0;
      let pb = 0;
      let pa = 0;

      for (const [ox, oy] of samples) {
        const u = (x + ox) / size;
        const v = (y + oy) / size;

        const qx = Math.abs(u - 0.5) - (0.5 - radius);
        const qy = Math.abs(v - 0.5) - (0.5 - radius);
        const distance =
          Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;
        if (distance > 0) continue;

        let color = gradient(u * 0.45 + v * 0.62);
        const highlight = Math.max(0, 1 - Math.hypot(u - 0.42, v - 0.08) / 0.72) * 0.24;
        color = mix(color, [255, 255, 255], highlight);

        // Inner rim glow just inside the rounded edge.
        if (distance > -0.014) {
          color = mix(color, [140, 250, 255], 0.35 * (-distance / 0.014));
        }

        let alpha = 1;

        if (insideArrow(u, v - 0.018)) {
          color = mix(color, [2, 18, 38], 0.4);
        }

        if (insideArrow(u, v)) {
          const shade = Math.max(0, Math.min(1, (v - 0.2) / 0.64));
          const white = mix([255, 255, 255], [214, 252, 255], shade * 0.55);
          color = mix(color, white, 0.97);
        }

        pr += color[0] * alpha;
        pg += color[1] * alpha;
        pb += color[2] * alpha;
        pa += alpha;
      }

      const normal = pa / (pr + pg + pb || 1);
      const index = (y * size + x) * 4;
      if (pa <= 0) {
        pixels[index] = 0;
        pixels[index + 1] = 0;
        pixels[index + 2] = 0;
        pixels[index + 3] = 0;
      } else {
        const scale = pa > 0 ? 1 / pa : 0;
        void normal;
        pixels[index] = pr * scale;
        pixels[index + 1] = pg * scale;
        pixels[index + 2] = pb * scale;
        pixels[index + 3] = Math.round((pa / samples.length) * 255);
      }
    }
  }
  return pixels;
}

function resize(src, srcSize, dstSize) {
  const out = new Float32Array(dstSize * dstSize * 4);
  const scale = srcSize / dstSize;
  for (let y = 0; y < dstSize; y += 1) {
    const sy0 = y * scale;
    const sy1 = sy0 + scale;
    for (let x = 0; x < dstSize; x += 1) {
      const sx0 = x * scale;
      const sx1 = sx0 + scale;
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let weight = 0;
      for (let sy = Math.floor(sy0); sy < Math.ceil(sy1); sy += 1) {
        const wy = Math.min(sy + 1, sy1) - Math.max(sy, sy0);
        if (wy <= 0) continue;
        for (let sx = Math.floor(sx0); sx < Math.ceil(sx1); sx += 1) {
          const wx = Math.min(sx + 1, sx1) - Math.max(sx, sx0);
          if (wx <= 0) continue;
          const w = wx * wy;
          const i = (sy * srcSize + sx) * 4;
          r += src[i] * w;
          g += src[i + 1] * w;
          b += src[i + 2] * w;
          a += src[i + 3] * w;
          weight += w;
        }
      }
      const o = (y * dstSize + x) * 4;
      out[o] = r / (weight || 1);
      out[o + 1] = g / (weight || 1);
      out[o + 2] = b / (weight || 1);
      out[o + 3] = a / (weight || 1);
    }
  }
  return out;
}

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

function encodePng(size, pixels) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y += 1) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x += 1) {
      const source = (y * size + x) * 4;
      const target = y * (size * 4 + 1) + 1 + x * 4;
      raw[target] = Math.round(pixels[source]);
      raw[target + 1] = Math.round(pixels[source + 1]);
      raw[target + 2] = Math.round(pixels[source + 2]);
      raw[target + 3] = Math.round(pixels[source + 3]);
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function buildIco(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);

  const directory = Buffer.alloc(16 * images.length);
  let offset = header.length + directory.length;

  images.forEach((image, index) => {
    const entry = index * 16;
    directory[entry] = image.size >= 256 ? 0 : image.size;
    directory[entry + 1] = image.size >= 256 ? 0 : image.size;
    directory[entry + 2] = 0;
    directory[entry + 3] = 0;
    directory.writeUInt16LE(1, entry + 4);
    directory.writeUInt16LE(32, entry + 6);
    directory.writeUInt32BE(0, entry + 8);
    directory.writeUInt32LE(image.data.length, entry + 8);
    directory.writeUInt32LE(offset, entry + 12);
    offset += image.data.length;
  });

  return Buffer.concat([header, directory, ...images.map((image) => image.data)]);
}

/**
 * Active-download tray badge: a filled dark disc, a bright progress ring in the
 * download's accent colour (amber → lime → emerald → cyan) and a pale download
 * arrow in the middle.  Visually distinct from the small cyan app tray glyph.
 */
function renderDownloadTray(size, progress) {
  const pixels = new Float32Array(size * size * 4);
  const samples = [
    [0.25, 0.25],
    [0.75, 0.25],
    [0.25, 0.75],
    [0.75, 0.75],
  ];
  const clamped = Math.min(1, Math.max(0, progress));
  const accent = clamped < 0.25
    ? [255, 193, 7]
    : clamped < 0.5
      ? [255, 152, 0]
      : clamped < 0.75
        ? [158, 255, 46]
        : [0, 230, 118];
  const ringStart = -Math.PI / 2;
  const ringEnd = ringStart + Math.PI * 2 * clamped;

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let pr = 0;
      let pg = 0;
      let pb = 0;
      let pa = 0;

      for (const [ox, oy] of samples) {
        const u = (x + ox) / size;
        const v = (y + oy) / size;
        const dx = u - 0.5;
        const dy = v - 0.5;
        const radius = Math.hypot(dx, dy);
        if (radius > 0.5) continue;

        // Filled disc keeps the badge readable on light and dark taskbars.
        let color = mix([10, 16, 32], [24, 40, 68], Math.max(0, 1 - radius * 2));

        // Track ring.
        if (radius >= 0.36 && radius <= 0.47) color = mix(color, [66, 88, 128], 0.85);

        // Perpendicular progress arc.
        if (radius >= 0.36 && radius <= 0.47 && clamped > 0) {
          let angle = Math.atan2(dy, dx);
          if (angle < ringStart) angle += Math.PI * 2;
          if (angle <= ringEnd) color = mix(color, accent, 0.97);
        }

        // Download arrow in the middle.
        const au = (u - 0.5) / 0.34 + 0.5;
        const av = (v - 0.5) / 0.34 + 0.5;
        if (Math.abs(au - 0.5) <= 0.1 && av >= 0.1 && av <= 0.56) color = mix(color, [235, 252, 255], 0.95);
        if (av >= 0.46 && av <= 0.78) {
          const k = (av - 0.46) / 0.32;
          if (Math.abs(au - 0.5) <= 0.31 * (1 - k) + 0.02) color = mix(color, [235, 252, 255], 0.95);
        }

        // Thin bright rim so the badge separates from the taskbar background.
        if (radius > 0.44) color = mix(color, [190, 235, 255], 0.5 * ((radius - 0.44) / 0.06));

        pr += color[0];
        pg += color[1];
        pb += color[2];
        pa += 1;
      }

      if (pa <= 0) continue;
      const index = (y * size + x) * 4;
      pixels[index] = pr / pa;
      pixels[index + 1] = pg / pa;
      pixels[index + 2] = pb / pa;
      pixels[index + 3] = Math.round((pa / samples.length) * 255);
    }
  }
  return pixels;
}

const master = renderMaster(MASTER);
fs.mkdirSync(OUT_DIR, { recursive: true });

const rendered = [];
for (const size of SIZES) {
  const pixels = resize(master, MASTER, size);
  const data = encodePng(size, pixels);
  fs.writeFileSync(path.join(OUT_DIR, `mobdi-${size}.png`), data);
  rendered.push({ size, data });
}

fs.copyFileSync(path.join(OUT_DIR, 'mobdi-512.png'), path.join(OUT_DIR, 'mobdi.png'));
fs.writeFileSync(path.join(OUT_DIR, 'app.ico'), buildIco(rendered.filter((image) => image.size <= 256)));

// The notification-area icon is the app icon itself: one shape everywhere. It is
// rendered analytically at each tray size (not scaled down from 1024) so the
// arrow and its landing bar stay crisp in the taskbar.
const TRAY_SIZES = [16, 20, 24, 32, 48];
const trayRendered = [];
for (const size of TRAY_SIZES) {
  const data = encodePng(size, renderMaster(size));
  fs.writeFileSync(path.join(OUT_DIR, `tray-${size}.png`), data);
  trayRendered.push({ size, data });
}
fs.writeFileSync(path.join(OUT_DIR, 'tray.ico'), buildIco(trayRendered));

// Per-download tray badges: one PNG per 10% progress bucket (0 … 100).
const DOWNLOAD_TRAY_SIZE = 32;
for (let bucket = 0; bucket <= 10; bucket += 1) {
  const data = encodePng(DOWNLOAD_TRAY_SIZE, renderDownloadTray(DOWNLOAD_TRAY_SIZE, bucket / 10));
  fs.writeFileSync(path.join(OUT_DIR, `tray-download-${bucket * 10}.png`), data);
}

console.log(
  `[mobdi] icons written to ${path.relative(process.cwd(), OUT_DIR)} (${SIZES.join(', ')} + app.ico, ${TRAY_SIZES.join(', ')} + tray.ico, download badges 0…100)`,
);
