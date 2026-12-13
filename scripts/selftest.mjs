// 端到端自检：造一张真精灵图 → 切帧 → 写清单和预览 → 再读回来核对。
// 用法：node scripts/selftest.mjs
//
// 这不是单元测试（那在 test/ 里），是"真的落盘、真的能打开"的验收。

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { encodePng, decodePng } from "../lib/png.js";
import { analyzeSheet, frameToPng, contactSheet } from "../lib/forge.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(here, "..", ".selftest-out");
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

const FRAME = 24;
const COLS = 4;
const ROWS = 2;
const W = FRAME * COLS;
const H = FRAME * ROWS;

// 造图：每帧画一个不同颜色的小方块，四周留透明边。第 6 帧故意留空。
const palette = [
  [235, 87, 87],
  [242, 153, 74],
  [242, 201, 76],
  [111, 207, 151],
  [86, 204, 242],
  [155, 140, 246],
  [255, 255, 255],
  [120, 120, 120],
];
const sheet = Buffer.alloc(W * H * 4);
for (let fy = 0; fy < ROWS; fy++) {
  for (let fx = 0; fx < COLS; fx++) {
    const idx = fy * COLS + fx;
    if (idx === 5) continue; // 第 6 帧空着
    const [r, g, b] = palette[idx % palette.length];
    for (let y = 5; y < FRAME - 5; y++) {
      for (let x = 5; x < FRAME - 5; x++) {
        const px = (fy * FRAME + y) * W + (fx * FRAME + x);
        sheet[px * 4] = r;
        sheet[px * 4 + 1] = g;
        sheet[px * 4 + 2] = b;
        sheet[px * 4 + 3] = 255;
      }
    }
  }
}

const sheetPath = path.join(outDir, "test_sheet.png");
fs.writeFileSync(sheetPath, encodePng(W, H, sheet));

// 切帧
const result = analyzeSheet(fs.readFileSync(sheetPath), {
  frameWidth: FRAME,
  frameHeight: FRAME,
  cols: COLS,
  rows: ROWS,
});

const framesDir = path.join(outDir, "frames");
fs.mkdirSync(framesDir, { recursive: true });
let written = 0;
const manifestFrames = result.frames.map((f) => {
  const name = `test_${String(f.index).padStart(3, "0")}.png`;
  if (!f.blank) {
    fs.writeFileSync(path.join(framesDir, name), frameToPng(f));
    written += 1;
  }
  return { index: f.index, file: f.blank ? null : name, blank: f.blank, trim: f.trim };
});
fs.writeFileSync(
  path.join(framesDir, "test.manifest.json"),
  JSON.stringify({ frameSize: { width: FRAME, height: FRAME }, frames: manifestFrames }, null, 2),
  "utf8",
);

// 预览
const cs = contactSheet(result);
fs.writeFileSync(path.join(outDir, "preview.png"), encodePng(cs.width, cs.height, cs.data));

// 校验
const problems = [];
if (result.frames.length !== 8) problems.push(`帧数应为 8，实际 ${result.frames.length}`);
if (written !== 7) problems.push(`应写 7 张（1 张空帧跳过），实际 ${written}`);
if (result.blankCount !== 1) problems.push(`空帧应为 1，实际 ${result.blankCount}`);

// 读回一张，确认像素真的是那个颜色
const back = decodePng(fs.readFileSync(path.join(framesDir, "test_000.png")));
const center = ((FRAME / 2) * FRAME + FRAME / 2) * 4;
const [r, g, b, a] = [back.data[center], back.data[center + 1], back.data[center + 2], back.data[center + 3]];
if (r !== palette[0][0] || g !== palette[0][1] || b !== palette[0][2] || a !== 255) {
  problems.push(`第 0 帧中心像素不对：rgba(${r},${g},${b},${a})`);
}

// 非透明边界应该是 5..FRAME-6
const t = result.frames[0].trim;
if (!t || t.x !== 5 || t.y !== 5 || t.width !== FRAME - 10 || t.height !== FRAME - 10) {
  problems.push(`第 0 帧包围盒不对：${JSON.stringify(t)}`);
}

if (problems.length) {
  console.error("FAIL");
  for (const p of problems) console.error(" - " + p);
  process.exit(1);
}

console.log("OK  8 帧 / 写 7 张 / 空帧 1 / 像素与包围盒都对");
console.log("产出目录：" + outDir);
console.log("  帧：" + path.join(framesDir, "test_000.png … test_007.png"));
console.log("  清单：" + path.join(framesDir, "test.manifest.json"));
console.log("  预览：" + path.join(outDir, "preview.png"));
