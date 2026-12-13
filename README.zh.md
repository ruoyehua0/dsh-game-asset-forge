# 游戏素材工坊 · Game asset forge

两个工具，解决 2D 游戏开工时最琐碎、又最容易在引擎里才发现的那部分工作：

| 工具 | 干什么 |
|---|---|
| `sprite_sheet_slice` | 把精灵图按网格切成单帧 PNG，输出 `manifest.json` 和**拼版预览图** |
| `asset_audit` | 体检素材目录：尺寸不统一、缺透明通道、文件过大、命名有坑 |

## 为什么有它

美术给一张大图，引擎要一张张单帧。手工切容易切歪，而且**切歪了往往进了引擎才发现**——所以这里每次都顺手生成一张拼版预览，切错一眼就看见。

`asset_audit` 管的是另一类毛病：素材尺寸不齐、忘了导透明背景、某张图莫名 5 MB。这些在提交前查一遍，比在引擎里对着拉伸的贴图找原因便宜得多。

## 用法

切一张 4×4 的精灵图，每帧 32×32：

```
sprite_sheet_slice
  path: <项目>/assets/raw/hero.png
  outDir: <项目>/assets/frames/hero
  frameWidth: 32
  frameHeight: 32
  cols: 4
  rows: 4
```

输出：

```
hero_000.png … hero_015.png   单帧
hero.manifest.json            每帧的坐标、是否空帧、内容包围盒
hero_preview.png              拼版预览
```

只有列数、不知道帧尺寸也行——由图片宽度推：`cols: 8, rows: 8`。

体检：

```
asset_audit
  dir: <项目>/assets
```

## 边界（明确的限制）

- **只读 PNG**，非交错、8 位。16 位和交错图会直接报错，不会给出错像素。
- **只切网格**。不规则排布（每帧尺寸不同、帧间有标签）切不了。
- `manifest.json` 是**本插件自己的格式**，不是 TexturePacker / Godot `.tres` / Unity `.meta`。引擎侧要么直接读坐标，要么另做导入。
- 不生成图集（atlas），不压缩，不做九宫格。

## 安装

在 DSH 里：

```
plugin_manager install_bundle target: <这个包的绝对目录>
```

发布版也可以 `install_bundle target: dsh-game-asset-forge`。

装好后在 **插件** 页能看到「游戏素材工坊」，新开会话即可使用这两个工具。

## 开发

零运行时依赖，只用 `node:zlib`。

```bash
npm test
```

测试覆盖 PNG 编解码往返、网格推算、空帧判定、裁边、拼版、体检规则。

## 许可

MIT。
