// 验证插件真的能注册工具、工具真的能执行并产出文件。
//
// 做法：模拟 cordis 的最小生命周期。
//   apply(ctx) → ctx.inject(["tools"], cb) → cb(sctx) → sctx.effect(fn) → fn() → sctx.tools.register(def)
// 然后直接调用每个工具的 execute()，检查返回值与落盘结果。
//
// 用法：node scripts/verify-registration.mjs
//
// 注意：真实的 @deepseek-ai/dsh-tools 打包在 DSH 的 app.asar 里，普通 node 读不到。
// 本脚本会就地生成一个恒等的 defineTool 替身，让插件的 apply() 能在 node 里真跑一遍。
// 这个替身只用于验证，不进发布包（files 已排除 node_modules）。

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..");

// 需要时才生成替身模块
const stubDir = path.join(root, "node_modules", "@deepseek-ai", "dsh-tools");
if (!fs.existsSync(path.join(stubDir, "index.js"))) {
  fs.mkdirSync(stubDir, { recursive: true });
  fs.writeFileSync(
    path.join(stubDir, "package.json"),
    JSON.stringify(
      {
        name: "@deepseek-ai/dsh-tools",
        version: "0.0.0-local-stub",
        type: "module",
        main: "index.js",
        exports: { ".": "./index.js" },
        private: true,
      },
      null,
      2,
    ),
  );
  fs.writeFileSync(
    path.join(stubDir, "index.js"),
    "// 验证用替身：defineTool 的职责是包装工具定义，这里按同样语义恒等返回。\n" +
      "export function defineTool(definition) {\n  return definition;\n}\n",
  );
  console.log("（已生成 @deepseek-ai/dsh-tools 验证替身）");
}

const failures = [];
const ok = (msg) => console.log("  ok   " + msg);
const bad = (msg) => {
  failures.push(msg);
  console.log("  FAIL " + msg);
};

// ---- 最小 cordis 替身 ----------------------------------------------------
const registered = [];
const effects = [];

const sctx = {
  tools: {
    register(def) {
      registered.push(def);
      return () => {}; // dispose
    },
  },
  effect(fn) {
    effects.push(fn);
  },
};

let injectArgs = null;
const ctx = {
  inject(names, cb) {
    injectArgs = names;
    cb(sctx);
    return () => {};
  },
};

// ---- 加载插件并跑 apply --------------------------------------------------
const mod = await import("../lib/index.js");
if (typeof mod.apply !== "function") {
  console.error("FAIL 插件没有导出 apply");
  process.exit(1);
}
mod.apply(ctx, {});

console.log("== 注册阶段 ==");
injectArgs && injectArgs.includes("tools")
  ? ok(`ctx.inject 声明了 tools（${injectArgs.join(", ")}）`)
  : bad(`ctx.inject 参数不对：${JSON.stringify(injectArgs)}`);

effects.length === 1 ? ok("注册被包在 ctx.effect 里（可清理）") : bad(`effect 数量应为 1，实际 ${effects.length}`);

// effect 的回调负责真正 register，并返回清理函数
const cleanup = effects[0]();
typeof cleanup === "function" ? ok("effect 返回了清理函数") : bad("effect 没返回清理函数");

console.log(`  已注册工具数：${registered.length}`);
const names = registered.map((d) => d.name);
names.includes("sprite_sheet_slice") ? ok("注册了 sprite_sheet_slice") : bad("没注册 sprite_sheet_slice");
names.includes("asset_audit") ? ok("注册了 asset_audit") : bad("没注册 asset_audit");

for (const def of registered) {
  if (!def.description || def.description.length < 20) bad(`${def.name} 缺少像样的 description`);
  if (!def.parameters || typeof def.parameters !== "object") bad(`${def.name} 缺少 parameters`);
  if (typeof def.execute !== "function") bad(`${def.name} 缺少 execute`);
}
if (!failures.length) ok("两个工具的描述、参数、execute 都在");

// ---- 执行阶段 ------------------------------------------------------------
const outDir = path.join(root, ".verify-out");
fs.rmSync(outDir, { recursive: true, force: true });

const sheetPath = path.join(root, ".selftest-out", "test_sheet.png");
if (!fs.existsSync(sheetPath)) {
  bad("找不到测试精灵图，先跑 node scripts/selftest.mjs");
} else {
  console.log("== 执行 sprite_sheet_slice ==");
  const slice = registered.find((d) => d.name === "sprite_sheet_slice");
  const r1 = await slice.execute({
    path: sheetPath,
    outDir,
    frameWidth: 24,
    frameHeight: 24,
    cols: 4,
    rows: 2,
  });
  const text1 = Array.isArray(r1) ? r1.map((p) => p.text ?? "").join("\n") : String(r1);
  console.log("  返回：" + text1.replace(/\n/g, " | "));

  const frameFiles = fs.existsSync(outDir)
    ? fs.readdirSync(outDir).filter((f) => /^test_sheet_\d{3}\.png$/.test(f))
    : [];
  frameFiles.length === 7
    ? ok(`落盘 7 张帧（空帧已跳过），实际 ${frameFiles.length}`)
    : bad(`帧数应为 7，实际 ${frameFiles.length}`);

  const manifest = path.join(outDir, "test_sheet.manifest.json");
  fs.existsSync(manifest) ? ok("生成了 manifest.json") : bad("没生成 manifest.json");
  const preview = path.join(outDir, "test_sheet_preview.png");
  fs.existsSync(preview) ? ok("生成了拼版预览") : bad("没生成预览图");
  /切出 8 帧/.test(text1) ? ok("返回文本含「切出 8 帧」") : bad("返回文本没提到切出的帧数");

  console.log("== 执行 asset_audit ==");
  const audit = registered.find((d) => d.name === "asset_audit");
  const r2 = await audit.execute({ dir: outDir });
  const text2 = Array.isArray(r2) ? r2.map((p) => p.text ?? "").join("\n") : String(r2);
  console.log("  返回：" + text2.replace(/\n/g, " | "));
  /扫描 \d+ 张 PNG/.test(text2) ? ok("audit 返回了扫描数量") : bad("audit 返回格式不对");

  // 清理函数能跑通（注销时不抛错）
  try {
    cleanup();
    ok("清理函数执行不抛错");
  } catch (e) {
    bad("清理函数抛错：" + e.message);
  }
}

// ---- 结论 ----------------------------------------------------------------
console.log("");
if (failures.length) {
  console.log(`验证失败：${failures.length} 项`);
  for (const f of failures) console.log(" - " + f);
  process.exit(1);
}
console.log("验证通过：插件能注册工具，工具能执行并产出文件。");
console.log("产出目录：" + outDir);
