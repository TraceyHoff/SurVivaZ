# Art delivery: new placeables (ADR-596 / ADR-597)

**From:** Art & Assets  **To:** Engine Architect  **Date:** Nov 28, 2026 (CST)
Brief: Engine Architect's ART_BRIEF.md / spec.json for ADR-596 / ADR-597 (24 pieces + 2 food icons). This file lists what shipped and how to rebuild it.
(Named `ART_PLACEABLES_DELIVERY.md` so it never collides with the engine-side `ART_KEYS_PLACEABLES.md` brief copy.)

## What shipped
| key | class / page | facings (painted rotations) | unlit | idle | glow (emissive) |
|---|---|---|---|---|---|
| `drying_rack` | s 64x88 / `plc_s` | unique4 (0, 1) | empty rack | 4 @ 3: meat / fish / jerky / apple rings sway, shimmer | no |
| `tanning_rack` | s / `plc_s` | unique4 (0, 1) | empty frame, loose lacing | 4 @ 3: laced hide ripples | no |
| `tripwire_alarm` | s / `plc_s` | unique4 (0, 1) | cans still | 4 @ 6: cans swing + rattle strokes, rag flag flaps | no |
| `bedroll` | w 104x120 / `plc_w` | unique4 (0, 1) | static (1 frame per facing, decor-style sprite: `idle` = 1 frame, no `unlit`) | - | no |
| `rain_barrel` | s / `plc_s` | mirror | still water | 4 @ 2: ripples + falling drop | no |
| `compost_bin` | s / `plc_s` | mirror | heap at rest | 4 @ 2: steam wisps | no |
| `smokehouse` | l 136x152 / `plc_l` | unique4 (0, 3) | cold firebox | 6 @ 8: roof-vent smoke, firebox flames, side-vent haze | firebox |
| `chicken_coop` | w / `plc_w` | unique4 (0, 3) | closed, no hen | 4 @ 3: hen bobs in the doorway, nest lid lifts (egg) | no |
| `cold_frame` | s / `plc_s` | mirror | static | - | no |
| `cistern` | l / `plc_l` | mirror | still water | 4 @ 2: ripples + chute drips | no |
| `charcoal_kiln` | l / `plc_l` | mirror | cold dome | 6 @ 6: vent smoke, glowing vents + top | vents, top |
| `brick_kiln` | l / `plc_l` | mirror | cold stoke hole | 6 @ 8: stoke-hole flames, chimney shimmer + smoke | flame |
| `sand_filter` | s / `plc_s` | mirror | still | 4 @ 3: drip into the pail, surface glint | no |
| `mini_fridge` | s / `plc_s` | unique4 (0, 3) | LEDs off | 4 @ 4: LED cycle, coil shimmer | LEDs |
| `upright_freezer` | t 72x120 / `plc_t` | unique4 (0, 3) | display off | 4 @ 4: display digits, frost wisps at the seal | display |
| `food_dehydrator` | s / `plc_s` | unique4 (0, 3) | fan still | 4 @ 6: lid fan blur, warm shimmer | power LED |
| `water_purifier` | s / `plc_s` | mirror | UV tube off | 4 @ 6: UV pulse, bubbles | UV tube, LED |
| `electric_grain_mill` | s / `plc_s` | unique4 (0, 3) | burr still | 6 @ 10: burr wheel spins, flour dust at the sack | LED |
| `sprinkler` | s / `plc_s` | mirror | arms at rest | 4 @ 8: arms rotate, droplet arcs, mist | LED |
| `air_conditioner` | s / `plc_s` | unique4 (0, 3) | louvre shut | 4 @ 4: louvre sweep, fan, cold-air streaks | LEDs |
| `bed_heated` | w / `plc_w` | unique4 (0, 1) | coils cold | 4 @ 2: warm coil glow under the quilt | coils, controller LED |
| `electric_fence` | s / `plc_s` | unique4 (0, 1) | dead wires | 4 @ 8: blue arcs crawl the strands | arcs |
| `security_camera` | s / `plc_s`, edge mount (layer 3, no shadow) | unique4 (0, 1) | no lamp | 4 @ 4: red siren lamp flashes | lamp |
| `door_opener` | s / `plc_s`, edge mount (layer 3, no shadow) | unique4 (0, 1) | eye dark | 4 @ 4: sensor eye pulses | eye |

195 piece frames (brief total). Hearth convention: `animations.idle` (rotations for unique4), `animations.unlit` + `building.states.unlit`, `building.frames` = first active frame, damage via `bld_crack`. Rotation (0, 3): row 1 is painted from render rotation 3 so the working face (door, display, firebox, nest boxes) faces the camera in both painted facings (same as the electricity solar panel / water wheels).

Icons: `items_build_plc` (stream, 8x3 cells, 32 px + @2x) = `build_<key>` x24 cut from each piece's own art (ADR-224 cel pass; sprinkler / camera / door opener from the unlit frame), plus `unit_<key>` on the same cell for the 11 powered pieces. `items_plc` (resident, 2 cells) = `dried_fish`, `dried_fruit` (painted, draw.C cel mode). CSS regenerated (gen_icon_css.py lists both atlases).

## Scale
Heights metres x 30.29 px (53 px doll = 1.75 m), 1 tile = 1 m of footprint. Edge mounts: camera body ~1.7-1.9 m up the wall, door-opener box ~1.5 m (both inside the s class headroom). Long pieces that overhang a 1x1 tile in the brief (tanning rack 1.4 m, drying rack 1.2 m) keep their length along the rack and stay inside the 64 px frame. Cistern top = the rain chute posts (2.2 m); the tank rim is 1.7 m.

## Bytes
plc pages 1,743,326 B (PNG indexed + oxipng, KTX2 same settings as elec_*), icons 98,890 B, manifests + CSS + lock ~44 KB. All pages `residency: "stream"` except the 2-cell food sheet.

## Rebuild (add-only, never touches other pages)
```
python3 packages/assets/pack/building/src/add_placeables.py          # plc_* pages + sprites (plc/pieces_a.py, plc/pieces_b.py)
python3 packages/assets/pack/building/src/elec_encode.py plc_
python3 packages/assets/pack/items/src/plc_icons.py [preview.png]
python3 packages/assets/pack/building/src/elec_encode.py items_build_plc items_plc
python3 packages/assets/pack/vehicle_items/src/gen_icon_css.py
pnpm --filter @engine/assets lock:ids:pack && pnpm art:shard-manifest && pnpm art:check-manifest-size
```
Test: `packages/assets/test/adr596_placeables_art.test.ts` (also asserts no `sprite_fallbacks.json` entry remains for these keys and no icon fallback for dried_fish / dried_fruit).
