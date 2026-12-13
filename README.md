# dsh-game-asset-forge

Game asset tooling for DeepSeek Harness. Two tools that touch real files, aimed at the fiddly part of starting a 2D game.

| Tool | What it does |
|---|---|
| `sprite_sheet_slice` | Slices a sprite sheet into numbered frame PNGs, plus a `manifest.json` and a **contact-sheet preview** |
| `asset_audit` | Audits a PNG asset folder: size mismatches, missing alpha, oversize files, awkward names |

## Why

An artist hands you one big image; the engine wants individual frames. Slicing by hand goes wrong quietly — you find out in the engine, looking at a smeared sprite. Every slice here also emits a contact sheet, so a misaligned grid is visible immediately.

The audit covers the other class of problem: assets at inconsistent sizes, an export that lost its transparency, one image that is mysteriously 5 MB. Cheaper to catch before the engine than after.

## Usage

Slice a 4×4 sheet at 32×32 per frame:

```
sprite_sheet_slice
  path: <project>/assets/raw/hero.png
  outDir: <project>/assets/frames/hero
  frameWidth: 32
  frameHeight: 32
  cols: 4
  rows: 4
```

Output:

```
hero_000.png … hero_015.png   frames
hero.manifest.json            coordinates, blank flag, opaque bounds per frame
hero_preview.png              contact sheet
```

Frame size is optional — give `cols`/`rows` and it derives them from the image. `trim: true` crops each frame to its opaque pixels; blank frames are skipped by default and still marked in the manifest.

Audit:

```
asset_audit
  dir: <project>/assets
```

## Limits

- **PNG only**, non-interlaced, 8-bit. 16-bit and interlaced files raise an explicit error rather than producing wrong pixels.
- **Grid slicing only.** Irregular layouts (varying frame sizes, labelled frames) are out of scope.
- The manifest is **this plugin's own format** — not TexturePacker, Godot `.tres`, or Unity `.meta`. Read the coordinates on the engine side.
- No atlas packing, no compression, no nine-slice.

## Install

```
plugin_manager install_bundle target: <absolute path to this package>
```

or, once published, `install_bundle target: dsh-game-asset-forge`.

The bundle appears as **Game asset forge** in Plugins; the two tools are available in a new session.

## Development

No runtime dependencies — `node:zlib` only.

```bash
npm test
```

Tests cover PNG encode/decode round-trips, grid derivation, blank detection, trimming, contact sheets, and the audit rules.

## License

MIT.
