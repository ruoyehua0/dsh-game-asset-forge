// dsh-game-asset-forge —— 游戏素材工坊
//
// 两个工具：
//   sprite_sheet_slice  把精灵图按网格切成单帧，写 manifest + 拼版预览
//   asset_audit         体检一个目录的图片素材（尺寸统一、透明通道、体积、命名）
//
// 只读 PNG（非交错 8 位），零运行时依赖。

import { defineTool } from "@deepseek-ai/dsh-tools";
import fs from "node:fs";
import path from "node:path";

import { decodePng, encodePng } from "./png.js";
import { analyzeSheet, frameToPng, contactSheet, auditAssets } from "./forge.js";

/** 读目录下所有 PNG 的基本信息，供体检用。 */
function readImageInfos(dir, recursive) {
  const out = [];
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) {
        if (recursive && !entry.name.startsWith(".")) walk(full);
        continue;
      }
      if (!/\.png$/i.test(entry.name)) continue;
      const buf = fs.readFileSync(full);
      const img = decodePng(buf); // 顺便验证它是不是能读的 PNG
      let hasAlpha = false;
      for (let i = 3; i < img.data.length; i += 4) {
        if (img.data[i] !== 255) {
          hasAlpha = true;
          break;
        }
      }
      out.push({
        name: path.relative(dir, full) || entry.name,
        width: img.width,
        height: img.height,
        hasAlpha,
        sizeBytes: buf.length,
      });
    }
  };
  walk(dir);
  return out;
}

export function apply(ctx, config) {
  // 直接用 ctx.tools，不要包 ctx.inject(["tools"], cb)：
  // 那个回调在本环境里不会触发，结果是插件 fiber active 但一个工具都没注册出去。
  // 写法对齐 dsh-skill-cockpit 的 apply。
  console.log("[game-asset-forge] host half loaded");
  ctx.effect(() => {
      const disposers = [];

      disposers.push(
        ctx.tools.register(
          defineTool({
            name: "sprite_sheet_slice",
            description:
              "把一个精灵图（sprite sheet）按网格切成单帧 PNG，并生成 manifest.json 与拼版预览图。" +
              "用于把美术给的大图拆成引擎要的单张帧；也能顺带看出格子切得对不对。" +
              "只支持非交错的 8 位 PNG，其它格式会明确报错。",
            parameters: {
              path: {
                type: "string",
                description: "精灵图 PNG 的路径。",
              },
              outDir: {
                type: "string",
                description: "输出目录，不存在会自动创建；已有的同名帧会被覆盖。",
              },
              frameWidth: {
                type: "integer",
                description: "单帧宽度（像素）。不给就按 cols 从图片宽度推算。",
              },
              frameHeight: {
                type: "integer",
                description: "单帧高度（像素）。不给就按 rows 从图片高度推算。",
              },
              cols: {
                type: "integer",
                description: "列数。不给就按 frameWidth 推算。",
              },
              rows: {
                type: "integer",
                description: "行数。不给就按 frameHeight 推算。",
              },
              margin: {
                type: "integer",
                description: "图片四周留白像素，默认 0。",
                default: 0,
              },
              spacing: {
                type: "integer",
                description: "帧与帧之间的间隙像素，默认 0。",
                default: 0,
              },
              trim: {
                type: "boolean",
                description: "为 true 时每帧按非透明像素裁边，导出更小的图。默认 false。",
                default: false,
              },
              skipBlank: {
                type: "boolean",
                description: "为 true 时跳过全透明的空帧（不写文件，但仍在 manifest 里标注）。默认 true。",
                default: true,
              },
            },
            output: {
              schema: {
                type: "object",
                properties: {
                  frames: { type: "integer" },
                  written: { type: "integer" },
                  blank: { type: "integer" },
                  frameSize: { type: "string" },
                  outDir: { type: "string" },
                  manifest: { type: "string" },
                  preview: { type: "string" },
                },
              },
            },
            async execute(args) {
              const src = path.resolve(args.path);
              if (!fs.existsSync(src)) throw new Error(`找不到文件：${src}`);

              const sheet = analyzeSheet(fs.readFileSync(src), {
                frameWidth: args.frameWidth,
                frameHeight: args.frameHeight,
                cols: args.cols,
                rows: args.rows,
                margin: args.margin ?? 0,
                spacing: args.spacing ?? 0,
              });
              if (sheet.frames.length === 0) {
                throw new Error("按这些参数一帧都切不出来，检查帧尺寸 / 行列数 / 留白");
              }

              const outDir = path.resolve(args.outDir);
              fs.mkdirSync(outDir, { recursive: true });

              const baseName = path.basename(src, path.extname(src));
              const skipBlank = args.skipBlank !== false;
              let written = 0;

              const manifestFrames = sheet.frames.map((frame) => {
                const name = `${baseName}_${String(frame.index).padStart(3, "0")}.png`;
                const willWrite = !(skipBlank && frame.blank);
                if (willWrite) {
                  fs.writeFileSync(
                    path.join(outDir, name),
                    frameToPng(frame, { trim: args.trim === true }),
                  );
                  written += 1;
                }
                return {
                  index: frame.index,
                  file: willWrite ? name : null,
                  x: frame.x,
                  y: frame.y,
                  width: frame.width,
                  height: frame.height,
                  blank: frame.blank,
                  trim: frame.trim,
                };
              });

              const manifest = {
                source: path.basename(src),
                sourceSize: { width: sheet.width, height: sheet.height },
                frameSize: { width: sheet.grid.frameWidth, height: sheet.grid.frameHeight },
                grid: { cols: sheet.grid.cols, rows: sheet.grid.rows },
                trimmed: args.trim === true,
                frames: manifestFrames,
              };
              const manifestPath = path.join(outDir, `${baseName}.manifest.json`);
              fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), "utf8");

              // 拼版预览：切歪了一眼就能看出来
              const sheetImg = contactSheet(sheet);
              const previewPath = path.join(outDir, `${baseName}_preview.png`);
              fs.writeFileSync(previewPath, encodePng(sheetImg.width, sheetImg.height, sheetImg.data));

              return [
                {
                  type: "text",
                  text:
                    `切出 ${sheet.frames.length} 帧（${sheet.grid.cols} 列 × ${sheet.grid.rows} 行，` +
                    `每帧 ${sheet.grid.frameWidth}×${sheet.grid.frameHeight}），写入 ${written} 张，` +
                    `空帧 ${sheet.blankCount} 张。\n` +
                    `目录：${outDir}\n清单：${manifestPath}\n预览：${previewPath}`,
                },
              ];
            },
          }),
        ),
      );

      disposers.push(
        ctx.tools.register(
          defineTool({
            name: "asset_audit",
            description:
              "体检一个目录里的 PNG 素材，报告尺寸是否统一、有没有透明通道、文件是否过大、文件名是否有坑。" +
              "用于提交前自查，避免素材进了引擎才发现对不齐或没有透明背景。",
            parameters: {
              dir: {
                type: "string",
                description: "素材目录。",
              },
              recursive: {
                type: "boolean",
                description: "是否递归子目录，默认 true。",
                default: true,
              },
              maxBytes: {
                type: "integer",
                description: "单张图体积上限（字节），超过就报。默认 2 MiB。",
                default: 2097152,
              },
            },
            output: {
              schema: {
                type: "object",
                properties: {
                  scanned: { type: "integer" },
                  problems: { type: "array", items: { type: "string" } },
                  notes: { type: "array", items: { type: "string" } },
                },
              },
            },
            async execute(args) {
              const dir = path.resolve(args.dir);
              if (!fs.existsSync(dir)) throw new Error(`找不到目录：${dir}`);
              if (!fs.statSync(dir).isDirectory()) throw new Error(`不是目录：${dir}`);

              const images = readImageInfos(dir, args.recursive !== false);
              if (images.length === 0) {
                return [{ type: "text", text: `${dir} 里没有 PNG 素材。` }];
              }

              const { problems, notes } = auditAssets(images, {
                maxBytes: args.maxBytes ?? 2097152,
              });

              const lines = [`扫描 ${images.length} 张 PNG。`];
              if (problems.length === 0 && notes.length === 0) {
                lines.push("没有发现问题。");
              } else {
                if (problems.length) {
                  lines.push("", `问题 ${problems.length} 条：`);
                  for (const p of problems) lines.push(`- ${p}`);
                }
                if (notes.length) {
                  lines.push("", `提醒 ${notes.length} 条：`);
                  for (const n of notes) lines.push(`- ${n}`);
                }
              }
              return [{ type: "text", text: lines.join("\n") }];
            },
          }),
        ),
      );

      return () => {
        for (const dispose of disposers) {
          try {
            dispose();
          } catch {
            // 注销失败不该影响其它工具
          }
        }
      };
  }, "dsh-game-asset-forge: tools");
}
