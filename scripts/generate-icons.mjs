import { deflateSync } from "node:zlib";
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outputDirectory = resolve(root, "icons");
mkdirSync(outputDirectory, { recursive: true });

const palette = {
  ink: [23, 25, 28, 255],
  blue: [49, 85, 214, 255],
  coral: [255, 105, 77, 255],
  paper: [244, 246, 243, 255],
  transparent: [0, 0, 0, 0]
};

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const name = Buffer.from(type);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([length, name, data, checksum]);
}

function createCanvas(size) {
  const pixels = new Uint8Array(size * size * 4);
  function setPixel(x, y, color) {
    x = Math.round(x);
    y = Math.round(y);
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    pixels.set(color, (y * size + x) * 4);
  }
  function disc(cx, cy, radius, color) {
    const radiusSquared = radius * radius;
    for (let y = Math.floor(cy - radius); y <= Math.ceil(cy + radius); y += 1) {
      for (let x = Math.floor(cx - radius); x <= Math.ceil(cx + radius); x += 1) {
        if ((x - cx) ** 2 + (y - cy) ** 2 <= radiusSquared) setPixel(x, y, color);
      }
    }
  }
  function line(x1, y1, x2, y2, width, color) {
    const steps = Math.max(Math.abs(x2 - x1), Math.abs(y2 - y1), 1) * 2;
    for (let step = 0; step <= steps; step += 1) {
      const amount = step / steps;
      disc(x1 + (x2 - x1) * amount, y1 + (y2 - y1) * amount, width / 2, color);
    }
  }
  return { pixels, setPixel, disc, line };
}

function roundedSquare(canvas, size, inset, radius, fill, stroke, strokeWidth) {
  const center = size / 2;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const dx = Math.max(Math.abs(x - center) - (center - inset - radius), 0);
      const dy = Math.max(Math.abs(y - center) - (center - inset - radius), 0);
      const distance = Math.hypot(dx, dy);
      if (distance <= radius) canvas.setPixel(x, y, distance > radius - strokeWidth ? stroke : fill);
    }
  }
}

function drawIcon(size) {
  const canvas = createCanvas(size);
  const scale = size / 128;
  const point = (value) => value * scale;
  roundedSquare(canvas, size, point(5), point(24), palette.blue, palette.ink, Math.max(1, point(9)));

  const stroke = Math.max(1.4, point(8));
  canvas.line(point(30), point(39), point(44), point(39), stroke, palette.paper);
  canvas.line(point(44), point(39), point(60), point(72), stroke, palette.paper);
  canvas.line(point(60), point(72), point(74), point(89), stroke, palette.paper);
  canvas.line(point(74), point(89), point(100), point(89), stroke, palette.paper);
  canvas.line(point(30), point(89), point(44), point(89), stroke, palette.paper);
  canvas.line(point(44), point(89), point(62), point(56), stroke, palette.paper);
  canvas.line(point(62), point(56), point(74), point(39), stroke, palette.paper);
  canvas.line(point(74), point(39), point(100), point(39), stroke, palette.paper);
  canvas.line(point(89), point(28), point(101), point(39), stroke, palette.paper);
  canvas.line(point(101), point(39), point(89), point(50), stroke, palette.paper);
  canvas.line(point(89), point(78), point(101), point(89), stroke, palette.paper);
  canvas.line(point(101), point(89), point(89), point(100), stroke, palette.paper);
  canvas.disc(point(30), point(39), Math.max(1.5, point(5)), palette.coral);
  canvas.disc(point(30), point(89), Math.max(1.5, point(5)), palette.coral);

  const rows = [];
  for (let y = 0; y < size; y += 1) {
    rows.push(Buffer.from([0]), Buffer.from(canvas.pixels.slice(y * size * 4, (y + 1) * size * 4)));
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0))
  ]);
}

for (const size of [16, 32, 48, 128]) {
  writeFileSync(resolve(outputDirectory, `icon-${size}.png`), drawIcon(size));
}
