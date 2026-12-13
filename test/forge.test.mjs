import test from "node:test";
import assert from "node:assert/strict";

import { decodePng, encodePng, cropRgba, isBlank, opaqueBounds } from "../lib/png.js";
import { planGrid, analyzeSheet, frameToPng, contactSheet, auditAssets } from "../lib/forge.js";

/** 造一块 RGBA 缓冲，fill(x,y) 返回 [r,g,b,a]。 */
function makeImage(width, height, fill) {
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = fill(x, y);
      const i = (y * width + x) * 4;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = a;
    }
  }
  return data;
}

test("PNG 编码解码往返：像素一致", () => {
  const w = 7;
  const h = 5;
  const src = makeImage(w, h, (x, y) => [x * 30, y * 40, (x + y) * 10, 255]);
  const png = encodePng(w, h, src);
  const back = decodePng(png);

  assert.equal(back.width, w);
  assert.equal(back.height, h);
  assert.deepEqual(back.data, src);
});

test("PNG 往返保留半透明像素", () => {
  const src = makeImage(3, 3, (x, y) => [10 * x, 20 * y, 5, (x + y) * 40]);
  const back = decodePng(encodePng(3, 3, src));
  assert.deepEqual(back.data, src);
});

test("非 PNG 数据明确报错", () => {
  assert.throws(() => decodePng(Buffer.from("not a png at all")), /不是 PNG/);
});

test("cropRgba 抠图正确", () => {
  const img = makeImage(4, 4, (x, y) => [x, y, 0, 255]);
  const cut = cropRgba(img, 4, 1, 1, 2, 2);
  assert.equal(cut.length, 2 * 2 * 4);
  // (1,1) 处的像素应该是 r=1,g=1
  assert.equal(cut[0], 1);
  assert.equal(cut[1], 1);
  // 右下 (2,2) 处
  assert.equal(cut[(1 * 2 + 1) * 4], 2);
  assert.equal(cut[(1 * 2 + 1) * 4 + 1], 2);
});

test("isBlank 只认全透明", () => {
  assert.equal(isBlank(Buffer.from([0, 0, 0, 0, 0, 0, 0, 0])), true);
  assert.equal(isBlank(Buffer.from([0, 0, 0, 0, 0, 0, 0, 1])), false);
  // RGB 有值但 alpha=0 仍算空
  assert.equal(isBlank(Buffer.from([255, 10, 10, 0])), true);
});

test("opaqueBounds 给出紧包围盒", () => {
  const w = 5;
  const h = 4;
  const img = makeImage(w, h, (x, y) => {
    const inside = x >= 1 && x <= 3 && y >= 1 && y <= 2;
    return inside ? [255, 255, 255, 255] : [0, 0, 0, 0];
  });
  assert.deepEqual(opaqueBounds(img, w, h), { x: 1, y: 1, width: 3, height: 2 });
});

test("opaqueBounds 全透明返回 null", () => {
  const img = makeImage(3, 3, () => [0, 0, 0, 0]);
  assert.equal(opaqueBounds(img, 3, 3), null);
});

test("planGrid：给行列数推帧尺寸", () => {
  const g = planGrid({ width: 128, height: 64, cols: 4, rows: 2 });
  assert.equal(g.frameWidth, 32);
  assert.equal(g.frameHeight, 32);
  assert.equal(g.frames.length, 8);
  assert.deepEqual(
    g.frames.slice(0, 2).map((f) => [f.x, f.y]),
    [
      [0, 0],
      [32, 0],
    ],
  );
});

test("planGrid：给帧尺寸推行列数，余数不产生半帧", () => {
  // 宽 100 / 帧 32 → 只能放 3 帧（96），不产生 4 像素的半帧
  const g = planGrid({ width: 100, height: 33, frameWidth: 32, frameHeight: 32 });
  assert.equal(g.cols, 3);
  assert.equal(g.rows, 1);
  assert.equal(g.frames.length, 3);
});

test("planGrid：margin 与 spacing 生效", () => {
  // 2 帧 10 宽 + 中间 4 间隙 + 两边各 3 留白 = 30
  const g = planGrid({
    width: 30,
    height: 16,
    frameWidth: 10,
    frameHeight: 10,
    margin: 3,
    spacing: 4,
  });
  assert.equal(g.cols, 2);
  assert.deepEqual(
    g.frames.map((f) => f.x),
    [3, 17],
  );
});

test("planGrid：参数不足时报错", () => {
  assert.throws(() => planGrid({ width: 32, height: 32, rows: 2 }), /cols/);
  assert.throws(() => planGrid({ width: 32, height: 32, cols: 2 }), /rows/);
});

test("analyzeSheet：识别空帧与内容包围盒", () => {
  // 2×1 的图，每帧 8×8；第一帧中间有 2×2 白块，第二帧全透明
  const w = 16;
  const h = 8;
  const img = makeImage(w, h, (x, y) => {
    const inFirst = x < 8;
    const solid = inFirst && x >= 3 && x <= 4 && y >= 3 && y <= 4;
    return solid ? [255, 255, 255, 255] : [0, 0, 0, 0];
  });
  const sheet = analyzeSheet(encodePng(w, h, img), {
    frameWidth: 8,
    frameHeight: 8,
    cols: 2,
    rows: 1,
  });

  assert.equal(sheet.frames.length, 2);
  assert.equal(sheet.frames[0].blank, false);
  assert.deepEqual(sheet.frames[0].trim, { x: 3, y: 3, width: 2, height: 2 });
  assert.equal(sheet.frames[1].blank, true);
  assert.equal(sheet.frames[1].trim, null);
  assert.equal(sheet.blankCount, 1);
});

test("frameToPng：裁边后尺寸等于内容框", () => {
  const img = makeImage(8, 8, (x, y) => (x >= 2 && x <= 5 && y >= 1 && y <= 3 ? [9, 9, 9, 255] : [0, 0, 0, 0]));
  const sheet = analyzeSheet(encodePng(8, 8, img), {
    frameWidth: 8,
    frameHeight: 8,
    cols: 1,
    rows: 1,
  });
  const frame = sheet.frames[0];

  const whole = decodePng(frameToPng(frame));
  assert.equal(whole.width, 8);

  const trimmed = decodePng(frameToPng(frame, { trim: true }));
  assert.equal(trimmed.width, 4);
  assert.equal(trimmed.height, 3);
});

test("contactSheet：尺寸随帧数变化且能编码", () => {
  const img = makeImage(16, 16, () => [200, 100, 50, 255]);
  const sheet = analyzeSheet(encodePng(16, 16, img), {
    frameWidth: 8,
    frameHeight: 8,
    cols: 2,
    rows: 2,
  });
  const cs = contactSheet(sheet, { cell: 16, gap: 2 });
  // 2 列 × 2 行，每格 16，间隙 2，四周各 2
  assert.equal(cs.width, 2 * 16 + 3 * 2);
  assert.equal(cs.height, 2 * 16 + 3 * 2);
  // 能编回 PNG 就算通过
  const back = decodePng(encodePng(cs.width, cs.height, cs.data));
  assert.equal(back.width, cs.width);
});

test("auditAssets：尺寸不统一会被指出", () => {
  const { problems } = auditAssets([
    { name: "a.png", width: 32, height: 32, hasAlpha: true, sizeBytes: 1000 },
    { name: "b.png", width: 64, height: 64, hasAlpha: true, sizeBytes: 1000 },
  ]);
  assert.ok(problems.some((p) => p.includes("尺寸不统一")));
});

test("auditAssets：缺透明通道、过大、含空格都会报", () => {
  const { problems } = auditAssets([
    { name: "no alpha.png", width: 32, height: 32, hasAlpha: false, sizeBytes: 5 * 1024 * 1024 },
  ]);
  assert.ok(problems.some((p) => p.includes("没有透明通道")));
  assert.ok(problems.some((p) => p.includes("超过")));
  assert.ok(problems.some((p) => p.includes("空格")));
});

test("auditAssets：干净素材不报问题", () => {
  const { problems } = auditAssets([
    { name: "hero_idle_0.png", width: 32, height: 32, hasAlpha: true, sizeBytes: 2000 },
    { name: "hero_idle_1.png", width: 32, height: 32, hasAlpha: true, sizeBytes: 2000 },
  ]);
  assert.deepEqual(problems, []);
});
