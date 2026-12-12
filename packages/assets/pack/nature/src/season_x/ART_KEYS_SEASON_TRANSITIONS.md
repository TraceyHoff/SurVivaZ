# ART_KEYS_SEASON_TRANSITIONS — SurVivaZ in-between season art

Art & Assets delivery for the days between seasons, so the world changes gradually instead of switching at the boundary.
Everything is add-only. Nothing in the repo was modified, and nothing was committed or pushed.

- **Pages:** 6 atlases plus 1 mask, in `atlases/`. Each atlas has a 1x indexed PNG (oxipng), an exact @2x PNG and a KTX2 twin of each (ETC1S, mips, same toktx flags as the drainage delivery).
- **Palette:** one shared palette of 61 of 64 RGBA entries (`sx_palette.json`). It is lifted from the shipped summer, fall, winter and spring tree and ground art, plus the drainage water ramp.
- **Style:** solid cel with flat fills, one hard shade, a hard highlight, binary alpha and bold, slightly dark outlines. Only `fx_sx_flurry` is soft.
- **Scale:** resource frames are exactly the size of the existing season twins, with the same anchors and sway parameters, so they are true to scale against the 53 px player. Overlays are 64x32 tile diamonds.
- **Facings:** no new facings. Resources and tile decals are single-facing, like the art they sit beside.

## 1. Resource stages (category `resource`, single frame, sway mask, residency stream)

The placeholder is the resident summer key, the same as the existing `_fall/_winter/_spring` twins.

| Base key | `_turn` (summer→fall) | `_bare` (fall→winter) | `_thaw` (winter→spring) | `_leafout` (spring→summer) | Atlas |
|---|---|---|---|---|---|
| tree | green canopy turning gold and orange at the rim, first leaves down | bare limbs, a few orange and red clusters, thick litter | bare limbs with snow caps, green buds, melt drips, snow ring | fresh small canopy, white blossom, petals down | season_x_tall |
| tree_apple | ripe red apples, one dropped | 2 leftover apples, windfalls | buds and snow caps | pink blossom and fruitlets | season_x_tall |
| oak_tree | turning canopy with acorns (keeps the knot face) | keeps brown leaves (marcescent) | buds, last brown leaves, snow ring | catkins and fresh leaves | season_x_huge |
| tree_pine | n/a (evergreen) | `tree_pine_frost`: hoarfrost skirts and crystals | `tree_pine_thaw`: leftover snow clumps and drips | n/a | season_x_tall |
| bush | green with orange and red puffs | twigs and brown leaves | twigs with snow caps and buds | fresh leaves and blossom | season_x_res |
| berry_bush (idle + depleted) | ripe berries / picked | shrivelled berries / none | buds / buds on snapped twigs | green berries and blossom / leaves only | season_x_res |
| fiber_grass | half straw with seed heads | dead, flopped blades | flattened straw, snow, new shoots | fresh tall blades | season_x_res |
| flowers | wilting orange heads | dry seed stalks | rosette with crocus buds and snow | buds opening | season_x_res |

That is 30 keys and 34 frames.

## 2. Ground and water overlays (category `tile`, trimmed rect + anchor in `dirFrames`, like gt_drain_*)

Keys follow the pattern `gt_sx_<kind>_<level>_q<q>`, with **q = (tileX & 1) + 2*(tileY & 1)**.

- Each set of 4 quads is one field that is periodic over a 2x2 tile block, so neighbouring tiles at the same level always join seamlessly.
- Level k coverage sits inside level k+1 (patches grow or shrink in place).
- Overlays draw on top of the base ground tile (and road decals) at the same anchor: `(34,18)` of the 68x52 gt cell, which is `anchor {0.5, 0.346154}` for the frame. The dirFrames rect carries its own anchor.

| Kind | Levels | Look | Used on |
|---|---|---|---|
| dry | 1-2 | sun-bleached straw patches and tufts | summer base, late summer |
| leaf | 1-3 | litter: gold-green, then orange and red, then brown mat | fall |
| frost | 1-3 | hoarfrost crystals, then frosted patches | fall base, nights and mornings before winter |
| snow | 1-4 | dusting, patchy, mostly, near-full (about 10/32/58/84 % cover) | fall base, first snow |
| slush | 1-3 | melting snow with slush rims and wet earth, shrinking | spring base during the thaw |
| puddle | 1-2 | meltwater puddles with mud rims and sky streaks | early spring |
| sprout | 1-3 | green-up shoots, then crocus and dandelion dots | early spring (tufts are owned by their tile, not clipped) |
| petal | 1-2 | blossom petal fall and small drifts | late spring |
| skim | 1-3 | pancake ice, then plates, then a sheet with open leads (over gt_water / drain flow) | freeze-up |
| crack | 1-3 | crack lines, then dark leads, then broken floes (over gt_ice / drain frozen) | break-up |

That is 28 levels × 4 = 112 keys (88 on gt_sx_ground, 24 on gt_sx_water).

## 3. Particles (category `vfx`, atlas season_x_fx, 20x24 grid, anchor centre)

| Key | Frames | fps | Loop |
|---|---|---|---|
| fx_sx_leaf_turn | 6 | 10 | seamless (gold-green tumbling leaf, early fall) |
| fx_sx_petal | 6 | 8 | seamless (blossom petal, spring→summer) |
| fx_sx_flurry | 4 | 6 | seamless, soft (first-flurry snow clump) |
| fx_sx_drip | 6 | 8 | one-shot (melt drip: swell, fall, splash) |

These sit alongside the existing fx_leaf_autumn and fx_snowflake, which are still used once the season is established.

## 4. Dissolve mask (optional)

`atlases/gt_sx_dissolve.png` (+ `.ktx2`, UASTC, no mips) is a 256x128 L8 texture with 16 hard levels (value = level*17).

- It repeats in world-screen space, and its 256x128 period equals a 4x4 tile iso block.
- Sampling: `nearest`. A pixel shows the next season's base art where `mask/255 < progress`.
- Patches grow organically with hard cel edges instead of whole diamonds popping.
- It is optional: the per-tile hash schedule works without it.

## 5. Bytes

| Atlas | Cells | PNG 1x + 2x | KTX2 1x + 2x | Sway PNG + KTX2 | Total |
|---|---|---|---|---|---|
| season_x_tall | 10 | 33,462 | 129,797 | 17,964 | 181,223 |
| season_x_huge | 4 | 20,112 | 83,390 | 11,527 | 115,029 |
| season_x_res | 20 | 19,482 | 80,641 | 12,312 | 112,435 |
| season_x_fx | 22 | 1,559 | 9,978 | n/a | 11,537 |
| gt_sx_ground | 88 | 39,586 | 162,788 | n/a | 202,374 |
| gt_sx_water | 24 | 9,631 | 48,459 | n/a | 58,090 |
| gt_sx_dissolve | 1 | 2 files | | | 9,112 |
| **Total** | **168 cells + mask** | | | | **689,800 B = 673.6 KiB** |

Against the budget, that is about 650 KB targeted and an 800 KB hard cap, so the delivery is under the cap. KTX2 twins are about 75 % of the bytes. For comparison, a single extra full ground season set (gt_<season>_p0..p2) costs about 3 MB.

## 6. QA (sx_check.py)

- 168 cells: 0 identical, 0 mirrored (flipX, flipY or rot180, checked at 1x and @2x).
- Packed rects: 0 px overlap.
- Seams: every flat overlay was re-rendered unclipped and compared with its +u and +v neighbour on the shared edge band. The result was **0 mismatched pixels** for all levels. Sprout tufts and dry tufts are owned by their tile and stand up, so they are excluded by design.
- Loops: frame N equals frame 0 for leaf_turn, petal and flurry (0 px difference).
- Palette: 61 of 64 entries.

## 7. Files

- `sx_manifest.json`: the manifest fragment (atlases and sprites), plus a `seasonTransition` index (stage keys, overlay keys, dissolve spec, particles). The loader ignores the index, and it can be stripped on merge.
- `sx_palette.json`
- `src/sx_art.py`: the painters.
- `src/sx_build.py`: render, pack and encode. It is resumable through the cache in $SX_TMP/cells.
- `src/sx_check.py`: QA.
- `src/sx_preview.py`: previews.
- `src/sx_schedule.py`: the reference schedule to port to TS.
- Previews in /workspace/assets/preview/: season_transitions.png, season_transitions.gif, season_transitions_cells.png, season_transitions_seams.png.
