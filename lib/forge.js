// 切图 / 打包 / 体检的纯逻辑：不碰文件系统，方便单测。

import { decodePng, encodePng, cropRgba, isBlank, opaqueBounds } from "./png.js";

/**
 * 规划网格切分。
 *
 * 帧尺寸可以显式给，也可以只给行列数由图片尺寸推出来。
 * margin = 整张图四周留白，spacing = 帧与帧之间的间隙（很多素材工具默认 0）。
 */
export function planGrid({ width, height, frameWidth, frameHeight, cols, rows, margin = 0, spacing = 0 }) {
  if (!width || !height) throw new Error("图片宽高无效");

  let fw = frameWidth;
  let fh = frameHeight;
  let c = cols;
  let r = rows;

  if (!fw && !c) throw new Error("要么给 frameWidth，要么给 cols");
  if (!fh && !r) throw new Error("要么给 frameHeight，要么给 rows");

  if (!fw) {
    fw = Math.floor((width - margin * 2 - spacing * (c - 1)) / c);
    if (fw <= 0) throw new Error("算出的帧宽 <= 0，检查 margin/spacing/cols");
  }
  if (!fh) {
    fh = Math.floor((height - margin * 2 - spacing * (r - 1)) / r);
    if (fh <= 0) throw new Error("算出的帧高 <= 0，检查 margin/spacing/rows");
  }
  if (!c) {
    c = Math.floor((width - margin * 2 + spacing) / (fw + spacing));
    if (c <= 0) throw new Error("算出的列数 <= 0");
  }
  if (!r) {
    r = Math.floor((height - margin * 2 + spacing) / (fh + spacing));
    if (r <= 0) throw new Error("算出的行数 <= 0");
  }

  const frames = [];
  for (let row = 0; row < r; row++) {
    for (let col = 0; col < c; col++) {
      const x = margin + col * (fw + spacing);
      const y = margin + row * (fh + spacing);
      if (x + fw > width || y + fh > height) continue; // 越界的帧直接丢掉
      frames.push({ index: frames.length, row, col, x, y, width: fw, height: fh });
    }
  }
  return { frameWidth: fw, frameHeight: fh, cols: c, rows: r, frames };
}

/**
 * 切一张精灵图。
 * @returns {{width:number,height:number,grid:object,frames:Array,blankCount:number,trimmedCount:number}}
 */
export function analyzeSheet(pngBuffer, options) {
  const img = decodePng(pngBuffer);
  const grid = planGrid({ width: img.width, height: img.height, ...options });

  const frames = grid.frames.map((f) => {
    const pixels = cropRgba(img.data, img.width, f.x, f.y, f.width, f.height);
    const blank = isBlank(pixels);
    const bounds = blank ? null : opaqueBounds(pixels, f.width, f.height);
    return {
      index: f.index,
      row: f.row,
      col: f.col,
      x: f.x,
      y: f.y,
      width: f.width,
      height: f.height,
      blank,
      // 帧里真正有内容的区域（相对帧左上角），供裁边用
      trim: bounds,
      pixels,
    };
  });

  return {
    width: img.width,
    height: img.height,
    grid: {
      frameWidth: grid.frameWidth,
      frameHeight: grid.frameHeight,
      cols: grid.cols,
      rows: grid.rows,
    },
    frames,
    blankCount: frames.filter((f) => f.blank).length,
    trimmedCount: frames.filter((f) => !f.blank).length,
  };
}

/** 把某一帧重新编码成 PNG buffer。 */
export function frameToPng(frame, { trim = false } = {}) {
  if (!trim || !frame.trim) {
    return encodePng(frame.width, frame.height, frame.pixels);
  }
  const t = frame.trim;
  return encodePng(t.width, t.height, cropRgba(frame.pixels, frame.width, t.x, t.y, t.width, t.height));
}

/** 把预览拼版画出来：每帧缩到一格，排成网格，方便一眼看出切得对不对。 */
export function contactSheet(sheet, { cell = 64, gap = 4, background = [24, 26, 32, 255] } = {}) {
  const n = sheet.frames.length;
  if (n === 0) throw new Error("没有帧可以拼版");
  const cols = Math.min(sheet.grid.cols, 16);
  const rows = Math.ceil(n / cols);
  const outW = cols * cell + (cols + 1) * gap;
  const outH = rows * cell + (rows + 1) * gap;
  const out = Buffer.alloc(outW * outH * 4);
  // 铺底色
  for (let i = 0; i < outW * outH; i++) {
    out[i * 4] = background[0];
    out[i * 4 + 1] = background[1];
    out[i * 4 + 2] = background[2];
    out[i * 4 + 3] = background[3];
  }

  sheet.frames.forEach((f, i) => {
    const cx = gap + (i % cols) * (cell + gap);
    const cy = gap + Math.floor(i / cols) * (cell + gap);
    // 最近邻缩放：像素画不会被插值糊掉
    for (let y = 0; y < cell; y++) {
      const sy = Math.min(f.height - 1, Math.floor((y * f.height) / cell));
      for (let x = 0; x < cell; x++) {
        const sx = Math.min(f.width - 1, Math.floor((x * f.width) / cell));
        const from = (sy * f.width + sx) * 4;
        const to = ((cy + y) * outW + (cx + x)) * 4;
        const a = f.pixels[from + 3] / 255;
        if (a === 0) continue; // 透明处保留底色
        out[to] = Math.round(f.pixels[from] * a + out[to] * (1 - a));
        out[to + 1] = Math.round(f.pixels[from + 1] * a + out[to + 1] * (1 - a));
        out[to + 2] = Math.round(f.pixels[from + 2] * a + out[to + 2] * (1 - a));
        out[to + 3] = 255;
      }
    }
  });

  return { width: outW, height: outH, data: out };
}

/**
 * 素材体检：给一组已读出的图片信息挑毛病。
 * @param {Array<{name:string,width:number,height:number,hasAlpha:boolean,sizeBytes:number}>} images
 */
export function auditAssets(images, { maxBytes = 2 * 1024 * 1024 } = {}) {
  const problems = [];
  const notes = [];

  if (images.length === 0) return { problems, notes };

  // 尺寸不一致：2D 素材最常见的坑
  const bySize = new Map();
  for (const img of images) {
    const key = `${img.width}x${img.height}`;
    bySize.set(key, (bySize.get(key) || 0) + 1);
  }
  if (bySize.size > 1) {
    const detail = [...bySize.entries()].sort((a, b) => b[1] - a[1]);
    problems.push(
      `尺寸不统一：${detail.map(([k, v]) => `${k} ×${v}`).join("，")}。` +
        `同一套素材通常应同尺寸，否则引擎里会拉伸或对不齐。`,
    );
  }

  for (const img of images) {
    if (!img.hasAlpha) {
      problems.push(`${img.name}：没有透明通道。2D 素材通常需要透明背景，否则边缘会露出底色。`);
    }
    if (img.sizeBytes > maxBytes) {
      problems.push(
        `${img.name}：${(img.sizeBytes / 1024 / 1024).toFixed(1)} MB，超过 ${maxBytes / 1024 / 1024} MB。` +
          `考虑压缩或改图集。`,
      );
    }
  }

  // 命名：空格和中文在部分引擎/CI 里会出问题
  for (const img of images) {
    if (/\s/.test(img.name)) problems.push(`${img.name}：文件名含空格，跨平台容易出问题。`);
    if (/[^\x20-\x7e]/.test(img.name)) notes.push(`${img.name}：文件名含非 ASCII 字符，部分工具链不友好。`);
  }

  return { problems, notes };
}
