/**
 * Generates the مبدع (Mobdi) icon set from the artwork in `docs/icon-source.webp`:
 * the mark is keyed off its flat white backdrop, trimmed and scaled to every
 * icon size, then packed into `app.ico` and `tray.ico` — no image library
 * needed, FFmpeg (already a dependency) decodes the WebP.
 *
 *   node scripts/gen-icons.mjs
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const ROOT = process.cwd();
const FFMPEG = path.join(ROOT, 'node_modules', 'ffmpeg-static', 'ffmpeg.exe');
const SOURCE = path.join(ROOT, 'docs', 'icon-source.webp');
const DOWNLOAD_SOURCE = path.join(ROOT, 'docs', 'tray-download-source.webp');
const DOWNLOAD_FRAMES = 6;
const OUT_DIR = path.join(ROOT, 'public', 'icons');
const SIZES = [16, 24, 32, 48, 64, 128, 256, 512];
const TRAY_SIZES = [16, 20, 24, 32, 48];

/** Decodes the source artwork to straight RGBA plus its pixel dimensions. */
function decode(file) {
  const result = spawnSync(
    FFMPEG,
    ['-v', 'info', '-i', file, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'],
    { maxBuffer: 1024 * 1024 * 1024 },
  );
  const size = /,\s(\d{2,5})x(\d{2,5})/.exec(result.stderr.toString());
  if (!size) throw new Error('cannot determine the artwork size');
  const width = Number(size[1]);
  const height = Number(size[2]);
  const raw = result.stdout;
  if (raw.length !== width * height * 4) throw new Error('unexpected artwork payload');
  return { raw, width, height };
}

/**
 * The artwork sits on a flat pure-white backdrop. Everything reachable from the
 * border through near-white pixels is background; the soft pixels left along
 * that edge get a partial alpha (measured against the nearby solid colour) and
 * their colour un-blended from white, so the mark keeps clean anti-aliased
 * edges on dark and light backgrounds alike.
 */
function keyWhite(raw, width, height) {
  const total = width * height;
  const background = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const nearWhite = (index) => {
    const i = index * 4;
    return raw[i] >= 200 && raw[i + 1] >= 200 && raw[i + 2] >= 200;
  };
  const push = (index) => {
    if (background[index] || !nearWhite(index)) return;
    background[index] = 1;
    queue[tail++] = index;
  };

  for (let x = 0; x < width; x += 1) {
    push(x);
    push((height - 1) * width + x);
  }
  for (let y = 0; y < height; y += 1) {
    push(y * width);
    push(y * width + width - 1);
  }
  while (head < tail) {
    const index = queue[head++];
    const x = index % width;
    const y = (index - x) / width;
    if (x > 0) push(index - 1);
    if (x < width - 1) push(index + 1);
    if (y > 0) push(index - width);
    if (y < height - 1) push(index + width);
  }

  // Enclosed white pockets — the gaps inside the ribbon loop, between the
  // arrow and the ring — never reach the border, yet they are the same flat
  // white. Big, near-pure ones are backdrop too; small bright specular spots on
  // the mark itself are kept.
  const seen = new Uint8Array(total);
  const stack = new Int32Array(total);
  for (let start = 0; start < total; start += 1) {
    if (background[start] || seen[start] || !nearWhite(start)) continue;
    const members = [];
    let top = 0;
    let sum = 0;
    stack[top++] = start;
    seen[start] = 1;
    while (top > 0) {
      const index = stack[--top];
      members.push(index);
      const i = index * 4;
      sum += Math.min(raw[i], raw[i + 1], raw[i + 2]);
      const x = index % width;
      const y = (index - x) / width;
      const visit = (neighbour) => {
        if (seen[neighbour] || background[neighbour] || !nearWhite(neighbour)) return;
        seen[neighbour] = 1;
        stack[top++] = neighbour;
      };
      if (x > 0) visit(index - 1);
      if (x < width - 1) visit(index + 1);
      if (y > 0) visit(index - width);
      if (y < height - 1) visit(index + width);
    }
    if (members.length < 3000 || sum / members.length < 245) continue;
    for (const index of members) background[index] = 1;
  }

  // Two-pixel transition band inside the background edge. Each pass dilates
  // from a frozen copy, otherwise the band would keep growing in scan order and
  // swallow the whole mark.
  const band = new Uint8Array(total);
  const touches = (edge, index) => {
    const x = index % width;
    const y = (index - x) / width;
    return (
      (x > 0 && (background[index - 1] || edge[index - 1])) ||
      (x < width - 1 && (background[index + 1] || edge[index + 1])) ||
      (y > 0 && (background[index - width] || edge[index - width])) ||
      (y < height - 1 && (background[index + width] || edge[index + width]))
    );
  };
  let edge = background;
  for (let pass = 0; pass < 2; pass += 1) {
    const grown = new Uint8Array(total);
    for (let index = 0; index < total; index += 1) {
      if (background[index] || band[index]) continue;
      if (!touches(edge, index)) continue;
      band[index] = 1;
      grown[index] = 1;
    }
    edge = grown;
  }

  /** How much white the pixel still holds, 0 = pure white, 1 = saturated. */
  const whiteness = (index) => {
    const i = index * 4;
    return (255 - Math.min(raw[i], raw[i + 1], raw[i + 2])) / 255;
  };

  /** Whiteness of the nearest solid artwork pixel, the reference for un-blending. */
  const reference = (index) => {
    const x = index % width;
    const y = (index - x) / width;
    let best = 0;
    for (let dy = -2; dy <= 2; dy += 1) {
      const ny = y + dy;
      if (ny < 0 || ny >= height) continue;
      for (let dx = -2; dx <= 2; dx += 1) {
        const nx = x + dx;
        if (nx < 0 || nx >= width) continue;
        const neighbour = ny * width + nx;
        if (background[neighbour] || band[neighbour]) continue;
        const value = whiteness(neighbour);
        if (value > best) best = value;
      }
    }
    return best;
  };

  const pixels = new Float32Array(total * 4);
  for (let index = 0; index < total; index += 1) {
    if (background[index]) continue;
    const i = index * 4;
    const o = index * 4;
    const r = raw[i];
    const g = raw[i + 1];
    const b = raw[i + 2];
    let alpha = 1;
    if (band[index]) {
      const solid = reference(index);
      if (solid <= 0.02) continue;
      alpha = Math.min(1, whiteness(index) / solid);
      if (alpha <= 0.04) continue;
      const unblend = (channel) =>
        Math.min(255, Math.max(0, (channel - (1 - alpha) * 255) / alpha));
      pixels[o] = unblend(r);
      pixels[o + 1] = unblend(g);
      pixels[o + 2] = unblend(b);
      pixels[o + 3] = alpha;
      continue;
    }
    pixels[o] = r;
    pixels[o + 1] = g;
    pixels[o + 2] = b;
    pixels[o + 3] = 1;
  }
  return pixels;
}

/** Square bounding box of the keyed mark, centred on its visible pixels. */
function iconBox(pixels, width, height) {
  let left = width;
  let right = -1;
  let top = height;
  let bottom = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (pixels[(y * width + x) * 4 + 3] <= 0.08) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }
  if (right < left) throw new Error('the artwork is fully transparent after keying');
  const side = Math.max(right - left + 1, bottom - top + 1);
  return {
    left: left + (right - left + 1 - side) / 2,
    top: top + (bottom - top + 1 - side) / 2,
    side,
    bounds: { left, right, top, bottom },
  };
}

/**
 * Box-filters the keyed artwork down to `size`, keeping a small margin. Alpha is
 * premultiplied while averaging so the edges do not pick up light fringes.
 */
function renderIcon(source, box, size, padding = 0.015) {
  const { pixels, width, height } = source;
  const scale = box.side / (size * (1 - padding * 2));
  const originX = box.left - padding * size * scale;
  const originY = box.top - padding * size * scale;
  const out = new Float32Array(size * size * 4);

  for (let y = 0; y < size; y += 1) {
    const sy0 = originY + y * scale;
    const sy1 = sy0 + scale;
    for (let x = 0; x < size; x += 1) {
      const sx0 = originX + x * scale;
      const sx1 = sx0 + scale;
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let weight = 0;
      for (let sy = Math.floor(sy0); sy < Math.ceil(sy1); sy += 1) {
        const wy = Math.min(sy + 1, sy1) - Math.max(sy, sy0);
        if (wy <= 0 || sy < 0 || sy >= height) continue;
        for (let sx = Math.floor(sx0); sx < Math.ceil(sx1); sx += 1) {
          const wx = Math.min(sx + 1, sx1) - Math.max(sx, sx0);
          if (wx <= 0 || sx < 0 || sx >= width) continue;
          const i = (sy * width + sx) * 4;
          const alpha = pixels[i + 3];
          if (alpha <= 0) continue;
          const w = wx * wy;
          r += pixels[i] * w * alpha;
          g += pixels[i + 1] * w * alpha;
          b += pixels[i + 2] * w * alpha;
          a += w * alpha;
          weight += w;
        }
      }
      const o = (y * size + x) * 4;
      if (a <= 0 || weight <= 0) continue;
      out[o] = r / a;
      out[o + 1] = g / a;
      out[o + 2] = b / a;
      out[o + 3] = (a / weight) * 255;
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

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * One ICO entry as a 32-bit DIB: BITMAPINFOHEADER, bottom-up BGRA pixels and the
 * 1-bit AND mask. Windows' classic icon readers (the notification area, the
 * shell, GDI+) cannot decode PNG entries, and show their transparent parts as a
 * black square — so every size, 256 included, is stored uncompressed.
 */
function dibEntry(size, pixels) {
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0); // biSize
  header.writeInt32LE(size, 4); // biWidth
  header.writeInt32LE(size * 2, 8); // biHeight: XOR image + AND mask
  header.writeUInt16LE(1, 12); // biPlanes
  header.writeUInt16LE(32, 14); // biBitCount
  header.writeUInt32LE(0, 16); // biCompression = BI_RGB
  header.writeUInt32LE(size * size * 4, 20); // biSizeImage

  const xor = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    const row = size - 1 - y; // bottom-up
    for (let x = 0; x < size; x += 1) {
      const source = (y * size + x) * 4;
      const target = (row * size + x) * 4;
      xor[target] = Math.round(pixels[source + 2]);
      xor[target + 1] = Math.round(pixels[source + 1]);
      xor[target + 2] = Math.round(pixels[source]);
      xor[target + 3] = Math.round(pixels[source + 3]);
    }
  }

  // Fully transparent pixels must also be masked out for readers that ignore
  // the alpha channel.
  const maskStride = Math.ceil(size / 32) * 4;
  const mask = Buffer.alloc(maskStride * size);
  for (let y = 0; y < size; y += 1) {
    const row = size - 1 - y;
    for (let x = 0; x < size; x += 1) {
      if (pixels[(y * size + x) * 4 + 3] > 8) continue;
      mask[row * maskStride + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }

  return Buffer.concat([header, xor, mask]);
}

function buildIco(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);

  const entries = images.map((image) => dibEntry(image.size, image.pixels));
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
    directory.writeUInt32LE(entries[index].length, entry + 8);
    directory.writeUInt32LE(offset, entry + 12);
    offset += entries[index].length;
  });

  return Buffer.concat([header, directory, ...entries]);
}

/** Accent ramp for the progress arc: amber → orange → lime → emerald. */
function progressAccent(progress) {
  if (progress < 0.25) return [255, 193, 7];
  if (progress < 0.5) return [255, 152, 0];
  if (progress < 0.75) return [158, 255, 46];
  return [0, 230, 118];
}

/**
 * The download-badge artwork sits on pure black, so its glow is the shape:
 * alpha comes from the brightest channel and the colour is un-premultiplied,
 * which keeps the neon halo soft on dark and light taskbars instead of leaving
 * a black square behind it.
 */
function keyBlack(raw, width, height) {
  const total = width * height;
  const pixels = new Float32Array(total * 4);
  for (let index = 0; index < total; index += 1) {
    const i = index * 4;
    const r = raw[i];
    const g = raw[i + 1];
    const b = raw[i + 2];
    const light = Math.max(r, g, b) / 255;
    if (light <= 0.06) continue;
    const unblend = (channel) => Math.min(255, channel / light);
    pixels[i] = unblend(r);
    pixels[i + 1] = unblend(g);
    pixels[i + 2] = unblend(b);
    pixels[i + 3] = Math.min(1, (light - 0.06) / 0.94);
  }
  return pixels;
}

/**
 * One animation frame of a download badge: the mark, a thin progress arc in the
 * download's accent colour, and a band of extra cyan light travelling down the
 * chevrons — the tray icon then reads as a still-running download.
 */
function renderDownloadBadge(source, box, size, phase) {
  // The tray is tiny, so the mark fills the tile and the extra light is strong
  // enough to read at 16px.
  const pixels = renderIcon(source, box, size, 0);
  const sweep = 0.1 + phase;

  for (let y = 0; y < size; y += 1) {
    const v = (y + 0.5) / size;
    const distance = Math.abs(((v - sweep) % 1 + 1) % 1 - 0.5);
    const gain = Math.max(0, 1 - distance / 0.28) ** 2;
    if (gain <= 0) continue;
    for (let x = 0; x < size; x += 1) {
      const o = (y * size + x) * 4;
      if (pixels[o + 3] <= 0) continue;
      // Only the cyan chevrons pick the light up, not the ring or the letters.
      const u = (x + 0.5) / size;
      if (Math.abs(u - 0.5) > 0.32) continue;
      if (pixels[o + 2] <= pixels[o] + 20) continue;
      pixels[o] = Math.min(255, pixels[o] + 45 * gain);
      pixels[o + 1] = Math.min(255, pixels[o + 1] + 125 * gain);
      pixels[o + 2] = Math.min(255, pixels[o + 2] + 150 * gain);
    }
  }
  return pixels;
}

if (!fs.existsSync(SOURCE)) throw new Error(`icon artwork missing: ${path.relative(ROOT, SOURCE)}`);
const art = decode(SOURCE);
const keyed = { pixels: keyWhite(art.raw, art.width, art.height), width: art.width, height: art.height };
const box = iconBox(keyed.pixels, art.width, art.height);
console.log(
  `[mobdi] artwork ${art.width}x${art.height}, mark ${box.side}px at ${Math.round(box.left)},${Math.round(box.top)}`,
);

fs.mkdirSync(OUT_DIR, { recursive: true });
const rendered = [];
for (const size of SIZES) {
  const pixels = renderIcon(keyed, box, size);
  const data = encodePng(size, pixels);
  fs.writeFileSync(path.join(OUT_DIR, `mobdi-${size}.png`), data);
  rendered.push({ size, pixels });
}
fs.copyFileSync(path.join(OUT_DIR, 'mobdi-512.png'), path.join(OUT_DIR, 'mobdi.png'));
fs.writeFileSync(path.join(OUT_DIR, 'app.ico'), buildIco(rendered.filter((image) => image.size <= 256)));

// The notification-area icon is the same mark at each tray size, so the window,
// the desktop shortcut and the taskbar all show one identity.
const trayRendered = [];
for (const size of TRAY_SIZES) {
  const pixels = renderIcon(keyed, box, size);
  fs.writeFileSync(path.join(OUT_DIR, `tray-${size}.png`), encodePng(size, pixels));
  trayRendered.push({ size, pixels });
}
fs.writeFileSync(path.join(OUT_DIR, 'tray.ico'), buildIco(trayRendered));

// Per-download tray badges: DOWNLOAD_FRAMES frames of the travelling light.
const downloadArt = decode(DOWNLOAD_SOURCE);
const downloadKeyed = {
  pixels: keyBlack(downloadArt.raw, downloadArt.width, downloadArt.height),
  width: downloadArt.width,
  height: downloadArt.height,
};
const downloadBox = iconBox(downloadKeyed.pixels, downloadArt.width, downloadArt.height);
console.log(`[mobdi] download badge ${downloadBox.side}px at ${Math.round(downloadBox.left)},${Math.round(downloadBox.top)}`);
for (let frame = 0; frame < DOWNLOAD_FRAMES; frame += 1) {
  const pixels = renderDownloadBadge(downloadKeyed, downloadBox, 32, frame / DOWNLOAD_FRAMES);
  fs.writeFileSync(path.join(OUT_DIR, `tray-download-anim-${frame}.png`), encodePng(32, pixels));
}
// Drop the badge files of the previous artwork (one still image per 10% bucket).
for (let n = 0; n <= 100; n += 1) {
  fs.rmSync(path.join(OUT_DIR, `tray-download-${n}.png`), { force: true });
}

console.log(
  `[mobdi] icons written to ${path.relative(ROOT, OUT_DIR)} (${SIZES.join(', ')} + app.ico, ${TRAY_SIZES.join(', ')} + tray.ico)`,
);
