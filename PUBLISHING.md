# 发布指引

这个包同时能发到 **npm**（DSH 插件市场从 npm 取包）和 **GitHub**（源码）。

## 一、发 GitHub

```bash
cd D:\dafeiyu\plugins\dsh-game-asset-forge
git init
git add .
git commit -m "feat: game asset forge — sprite sheet slicing and asset audit"
git branch -M main
git remote add origin https://github.com/dafeiyu/dsh-game-asset-forge.git
git push -u origin main
```

`.gitignore` 已排除 `node_modules/`、`.selftest-out/`、`*.log`。

想让别人用 git 地址直接装，`package.json` 不用改：

```
plugin_manager install_bundle target: git+https://github.com/dafeiyu/dsh-game-asset-forge.git
```

## 二、发 npm

```bash
npm login          # 一次性
npm test           # 17 个用例必须全过
npm publish        # publishConfig.access = public，不需要再加 --access
```

装：

```
plugin_manager install_bundle target: dsh-game-asset-forge
```

### 发之前核对

```bash
npm pack --dry-run
```

应当是 12 个文件、约 13 kB。`files` 已经把 `test/` 和 `scripts/` 排除在包外——
源码在 GitHub 上有，装到用户机器上的不需要。

## 三、版本节奏

- `0.1.x` — 修 bug、补测试
- `0.2.0` — 新增工具，或改了已有工具的参数语义
- `1.0.0` — 参数与清单格式冻结，承诺向后兼容

清单格式（`.manifest.json`）一旦有人依赖，改动就必须升 minor 并在 README 里写迁移。

## 四、发完要验的

1. 在**新会话**里确认 `sprite_sheet_slice` 和 `asset_audit` 出现在工具列表
2. 插件页应显示「游戏素材工坊」标题、描述、详情页和图标（中英各看一次）
3. 拿一张真实精灵图跑一遍，打开 `*_preview.png` 看网格是否对齐

第 1 条只有新会话能验——本会话的工具列表在启动时就固定了。
