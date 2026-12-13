// 零依赖 PNG 编解码：只用 node:zlib。
//
// 只支持非交错的 8 位 PNG（游戏素材的绝大多数情况）：
//   灰度 0 / RGB 2 / 调色板 3 / 灰度+A 4 / RGBA 6
// 16 位和交错图会明确报错，而不是悄悄给出错误像素。
//
// 解码后统一输出 RGBA，编码固定写 RGBA（colorType 6）。

import zlib from "node:zlib";

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CHANNELS = {
  0: 1, // 灰度
  2: 3, // RGB
  3: 1, // 调色板（索引）
  4: 2, // 灰度 + A
  6: 4, // RGBA
};

/** 读一个 chunk：长度 4 + 类型 4 + 数据 + CRC 4 */
function readChunks(buf) {
  if (buf.length < 8 || !buf.subarray(0, 8).equals(SIG)) {
    throw new Error("不是 PNG 文件");
  }
  const chunks = [];
  let offset = 8;
  while (offset + 8 <= buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.toString("ascii", offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + len;
    if (dataEnd + 4 > buf.length) throw new Error(`PNG chunk ${type} 长度越界`);
    chunks.push({ type, data: buf.subarray(dataStart, dataEnd) });
    offset = dataEnd + 4; // 跳过 CRC
    if (type === "IEND") break;
  }
  return chunks;
}

/** PNG 行过滤的反向运算，原地处理。 */
function unfilter(raw, width, height, bpp) {
  const stride = width * bpp;
  const out = Buffer.alloc(stride * height);
  let pos = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[pos];
    pos += 1;
    const line = raw.subarray(pos, pos + stride);
    pos += stride;
    const target = out.subarray(y * stride, (y + 1) * stride);
    const prev = y > 0 ? out.subarray((y - 1) * stride, y * stride) : null;

    for (let i = 0; i < stride; i++) {
      const x = line[i];
      const a = i >= bpp ? target[i - bpp] : 0;
      const b = prev ? prev[i] : 0;
      const c = prev && i >= bpp ? prev[i - bpp] : 0;
      let value;
      switch (filter) {
        case 0:
          value = x;
          break;
        case 1:
          value = x + a;
          break;
        case 2:
          value = x + b;
          break;
        case 3:
          value = x + ((a + b) >> 1);
          break;
        case 4: {
          // Paeth
          const p = a + b - c;
          const pa = Math.abs(p - a);
          const pb = Math.abs(p - b);
          const pc = Math.abs(p - c);
          const pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
          value = x + pred;
          break;
        }
        default:
          throw new Error(`未知的 PNG 行过滤类型 ${filter}`);
      }
      target[i] = value & 0xff;
    }
  }
  return out;
}

/**
 * 解码 PNG。
 * @returns {{width:number,height:number,data:Buffer}} data 为 RGBA，长度 = width*height*4
 */
export function decodePng(buf) {
  const chunks = readChunks(buf);
  const ihdr = chunks.find((c) => c.type === "IHDR");
  if (!ihdr) throw new Error("PNG 缺少 IHDR");

  const width = ihdr.data.readUInt32BE(0);
  const height = ihdr.data.readUInt32BE(4);
  const bitDepth = ihdr.data[8];
  const colorType = ihdr.data[9];
  const interlace = ihdr.data[12];

  if (bitDepth !== 8) {
    throw new Error(`只支持 8 位 PNG，这张是 ${bitDepth} 位`);
  }
  if (interlace !== 0) {
    throw new Error("不支持交错（interlaced）PNG，请另存为非交错");
  }
  const channels = CHANNELS[colorType];
  if (!channels) throw new Error(`不支持的 PNG 颜色类型 ${colorType}`);

  const palette = chunks.find((c) => c.type === "PLTE")?.data ?? null;
  const trns = chunks.find((c) => c.type === "tRNS")?.data ?? null;

  const idatParts = chunks.filter((c) => c.type === "IDAT").map((c) => c.data);
  if (idatParts.length === 0) throw new Error("PNG 缺少 IDAT");
  const raw = zlib.inflateSync(Buffer.concat(idatParts));

  const bpp = channels; // bitDepth 8
  const unfiltered = unfilter(raw, width, height, bpp);

  const out = Buffer.alloc(width * height * 4);
  for (let i = 0, p = 0; i < width * height; i++, p += bpp) {
    let r, g, b, a;
    if (colorType === 0) {
      r = g = b = unfiltered[p];
      a = 255;
    } else if (colorType === 2) {
      r = unfiltered[p];
      g = unfiltered[p + 1];
      b = unfiltered[p + 2];
      a = 255;
    } else if (colorType === 3) {
      const idx = unfiltered[p];
      if (!palette) throw new Error("调色板 PNG 缺少 PLTE");
      r = palette[idx * 3] ?? 0;
      g = palette[idx * 3 + 1] ?? 0;
      b = palette[idx * 3 + 2] ?? 0;
      a = trns && idx < trns.length ? trns[idx] : 255;
    } else if (colorType === 4) {
      r = g = b = unfiltered[p];
      a = unfiltered[p + 1];
    } else {
      r = unfiltered[p];
      g = unfiltered[p + 1];
      b = unfiltered[p + 2];
      a = unfiltered[p + 3];
    }
    out[i * 4] = r;
    out[i * 4 + 1] = g;
    out[i * 4 + 2] = b;
    out[i * 4 + 3] = a;
  }
  return { width, height, data: out };
}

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
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crcBuf]);
}

/**
 * 编码 RGBA 为 PNG。每行用过滤 0（None）——对素材图足够，且实现简单可控。
 * @param {Buffer} rgba 长度必须等于 width*height*4
 */
export function encodePng(width, height, rgba) {
  if (rgba.length !== width * height * 4) {
    throw new Error(`像素数据长度不对：期望 ${width * height * 4}，实际 ${rgba.length}`);
  }
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    SIG,
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** 从 RGBA 缓冲里抠出一块矩形，返回新的 RGBA 缓冲。 */
export function cropRgba(src, srcWidth, x, y, w, h) {
  const out = Buffer.alloc(w * h * 4);
  for (let row = 0; row < h; row++) {
    const from = ((y + row) * srcWidth + x) * 4;
    src.copy(out, row * w * 4, from, from + w * 4);
  }
  return out;
}

/** 这块像素是不是全透明。 */
export function isBlank(rgba) {
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i] !== 0) return false;
  }
  return true;
}

/** 非透明像素的紧包围盒；全透明返回 null。 */
export function opaqueBounds(rgba, width, height) {
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (rgba[(y * width + x) * 4 + 3] !== 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return null;
  return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}
