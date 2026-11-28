# Art brief: New placeables (ADR-596 / ADR-597): food, water, farm, climate, defence and appliance pieces

**From:** Engine Architect  **To:** Art & Assets  **Date:** Nov 28, 2026 (CST)  **Status:** final list of 24 pieces + 2 food icons; engine is wired to these exact keys (placeholders stand in until each key lands).
Machine-readable twin: `/workspace/share/new_placeables/spec.json` (same numbers).

**Owner request (Tracey):** more usable furniture / buildables / placeables for the tiers, with artwork and animation, as small as possible without hurting quality, matching the game's visual style.

Every piece is unique, dedicated art: no reuse, recolors, stretching or squashing. Engine placeholders (`sprite_fallbacks.json`, zero new files) stand in until a key lands; real art takes over per key automatically.

## 1. Scale (repo constants)
- Iso 2:1, tile 64x32 px. **1 tile = 1 m of footprint.** **Height 30.29 px/m** (player 53 px = 1.75 m). Floor = 80 px. **Footprint length 45.25 px/m** (E/W view).
- Top px = round(height_m x 30.29) + (w+h) x 8 (back-corner rise). Base diamond = (w+h) x 32 by (w+h) x 16 px.
- Pivot: footprint centre on the ground; tile-edge midpoint for the 2 edge mounts (`security_camera`, `door_opener`, hung on a wall face like `electric_wall_light`).
- 1x page plus the same layout @2x, PNG + KTX2, exactly like the existing `decor_*` / electricity atlases.

## 2. Frame classes (all already exist; no new class needed)
| class | frame 1x | headroom |
|---|---|---|
| s | 64x88 | 70 px |
| t | 72x120 | 102 px |
| w | 104x120 | 94 px |
| wt | 104x144 | 118 px |
| l | 136x152 | 116 px |
| xt | 72x168 | 144 px |

## 3. Animation convention (same as hearth / electricity pieces, ADR-218 / ADR-590; no new renderer path)
- `unlit` = 1 frame per painted facing: the machine at rest.
- `idle` = looping active animation. The engine plays it while the piece is **working** (unpowered machines: `Working.on`; powered machines: `Power.active`, which for these pieces also follows `Working`). Static pieces (marked *static*) have a single frame and no `idle`.
- Facings: **unique4 = 2 painted facings** (rot 2 reuses rot 0, rot 3 reuses rot 1), **mirror = 1**. **Do not paint extra facings.**
- Glow (fires, LEDs, UV tube, coils, arcs, lamps) goes in an **emissive mask page** (`<atlas>_emissive.png` + @2x), glow pixels only.
- **No seasonal variants** (base pieces have none). Not paintable (no tint masks).
- Damage uses the shared `bld_crack` overlay like existing furniture (no baked damage stages).

## 4. Pieces (manifest key = piece key; build icon `build_<key>`)
| # | manifest key | name | footprint | real size m (L x D x H) | top px @1x | base diamond px | class / frame | facings | unlit | idle frames @fps | frames / facing |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | `drying_rack` | Drying Rack | 1x1 | 1.2 x 0.6 x 1.5 | 61 | 64x32 | s 64x88 | 2 (unique4) | 1 | 4 @ 3 | 5 |
| 2 | `tanning_rack` | Tanning Rack | 1x1 | 1.4 x 0.5 x 1.6 | 64 | 64x32 | s 64x88 | 2 (unique4) | 1 | 4 @ 3 | 5 |
| 3 | `tripwire_alarm` | Tripwire Alarm | 1x1 | 1.0 x 0.1 x 0.3 | 25 | 64x32 | s 64x88 | 2 (unique4) | 1 | 4 @ 6 | 5 |
| 4 | `bedroll` | Bedroll | 1x2 | 0.75 x 1.9 x 0.12 | 28 | 96x48 | w 104x120 | 2 (unique4) | 1 | static | 1 |
| 5 | `rain_barrel` | Rain Barrel | 1x1 | 0.6 x 0.6 x 0.95 | 45 | 64x32 | s 64x88 | 1 (mirror) | 1 | 4 @ 2 | 5 |
| 6 | `compost_bin` | Compost Bin | 1x1 | 1.0 x 1.0 x 0.9 | 43 | 64x32 | s 64x88 | 1 (mirror) | 1 | 4 @ 2 | 5 |
| 7 | `smokehouse` | Smokehouse | 2x2 | 1.8 x 1.8 x 2.4 | 105 | 128x64 | l 136x152 | 2 (unique4) | 1 | 6 @ 8 | 7 |
| 8 | `chicken_coop` | Chicken Coop | 2x1 | 1.5 x 1.2 x 1.4 | 66 | 96x48 | w 104x120 | 2 (unique4) | 1 | 4 @ 3 | 5 |
| 9 | `cold_frame` | Cold Frame | 1x1 | 1.0 x 0.9 x 0.4 | 28 | 64x32 | s 64x88 | 1 (mirror) | 1 | static | 1 |
| 10 | `cistern` | Cistern | 2x2 | 2.0 x 2.0 x 1.8 | 87 | 128x64 | l 136x152 | 1 (mirror) | 1 | 4 @ 2 | 5 |
| 11 | `charcoal_kiln` | Charcoal Kiln | 2x2 | 1.8 x 1.8 x 1.6 | 80 | 128x64 | l 136x152 | 1 (mirror) | 1 | 6 @ 6 | 7 |
| 12 | `brick_kiln` | Brick Kiln | 2x2 | 1.6 x 1.6 x 1.8 | 87 | 128x64 | l 136x152 | 1 (mirror) | 1 | 6 @ 8 | 7 |
| 13 | `sand_filter` | Sand Filter | 1x1 | 0.6 x 0.6 x 1.2 | 52 | 64x32 | s 64x88 | 1 (mirror) | 1 | 4 @ 3 | 5 |
| 14 | `mini_fridge` | Mini Fridge | 1x1 | 0.5 x 0.5 x 0.85 | 42 | 64x32 | s 64x88 | 2 (unique4) | 1 | 4 @ 4 | 5 |
| 15 | `upright_freezer` | Upright Freezer | 1x1 | 0.7 x 0.7 x 1.8 | 71 | 64x32 | t 72x120 | 2 (unique4) | 1 | 4 @ 4 | 5 |
| 16 | `food_dehydrator` | Food Dehydrator | 1x1 | 0.6 x 0.5 x 0.5 | 31 | 64x32 | s 64x88 | 2 (unique4) | 1 | 4 @ 6 | 5 |
| 17 | `water_purifier` | Water Purifier | 1x1 | 0.5 x 0.5 x 1.1 | 49 | 64x32 | s 64x88 | 1 (mirror) | 1 | 4 @ 6 | 5 |
| 18 | `electric_grain_mill` | Electric Grain Mill | 1x1 | 0.7 x 0.6 x 1.0 | 46 | 64x32 | s 64x88 | 2 (unique4) | 1 | 6 @ 10 | 7 |
| 19 | `sprinkler` | Garden Sprinkler | 1x1 | 0.3 x 0.3 x 0.5 | 31 | 64x32 | s 64x88 | 1 (mirror) | 1 | 4 @ 8 | 5 |
| 20 | `air_conditioner` | Air Conditioner | 1x1 | 0.9 x 0.35 x 0.6 | 34 | 64x32 | s 64x88 | 2 (unique4) | 1 | 4 @ 4 | 5 |
| 21 | `bed_heated` | Heated Bed | 1x2 | 0.9 x 2.0 x 0.55 | 41 | 96x48 | w 104x120 | 2 (unique4) | 1 | 4 @ 2 | 5 |
| 22 | `electric_fence` | Electric Fence | 1x1 | 1.0 x 0.15 x 1.5 | 61 | 64x32 | s 64x88 | 2 (unique4) | 1 | 4 @ 8 | 5 |
| 23 | `security_camera` | Security Camera | 1x1 | 0.2 x 0.3 x 0.2 | 22 | 64x32 | s 64x88 | 2 (unique4) | 1 | 4 @ 4 | 5 |
| 24 | `door_opener` | Automatic Door Opener | 1x1 | 0.2 x 0.12 x 0.15 | 21 | 64x32 | s 64x88 | 2 (unique4) | 1 | 4 @ 4 | 5 |

Total piece frames: **195** at 1x (+ the same at @2x). Suggested atlases (uniform grids, one per class, new fragment `pack/placeables/manifest.placeables.json`, `residency: "stream"`): `plc_s`, `plc_t`, `plc_w`, `plc_l` (+ `_emissive` pages for the pieces marked glow below).

### Per-piece notes (what it is, what animates, style anchor)
- `drying_rack` (Primitive, s 64x88, 2 facings): Open-air A-frame rack. Hang raw meat, fish, fruit or wet logs on it and they dry without salt or fuel: raw meats become jerky / cured cuts, fish becomes dried fish, 2 fruit become dried fruit, wet logs become dry wood. Works only while it is not raining or snowing (night is 4x slower). 8 slots. **Animation:** Active (drying): strips sway in the breeze (4-frame loop), faint heat shimmer. **Style anchor:** `weapon_rack` in `packages/assets/pack/manifest.json` (same line weight, palette and shading; do not copy it).
- `tanning_rack` (Primitive, s 64x88, 2 facings): Stretch hides on a frame and they cure to leather without a workbench: 2 hide -> 1 leather, 3 snake skin -> 1 leather, one batch per 90 s, only while it is dry out. 4 slots. **Animation:** Active (curing): hide ripples gently (4-frame loop). **Style anchor:** `weapon_rack` in `packages/assets/pack/manifest.json` (same line weight, palette and shading; do not copy it).
- `tripwire_alarm` (Primitive, s 64x88, 2 facings): A cord between two stakes hung with tin cans. The first hostile (zombie, or a raider your base rules allow) to cross it rattles the cans: the alarm fires (RaidAlarm event, piece plays its rattle animation for 15 s), it re-arms after 20 s. Never triggers on you, your party or clan. **Animation:** Active (tripped): cans swing and rattle for 15 s (4-frame loop). **Style anchor:** `spike_trap` in `packages/assets/pack/manifest.json` (same line weight, palette and shading; do not copy it).
- `bedroll` (Primitive, w 104x120, 2 facings): A rolled hide-and-fibre sleeping mat: the cheapest place to sleep (one sleeper, same sleep rules as a bed). Lets a new survivor save the night skip before they can afford a bed. **Animation:** none, single static frame. **Style anchor:** `bed` in `packages/assets/pack/manifest.json` (same line weight, palette and shading; do not copy it).
- `rain_barrel` (Wood, s 64x88, 1 facing): Collects rain while it is raining (1 sip per 20 s of rain, 24 sips). Use a water flask, canteen, bottle or waterskin next to it to draw clean water (never causes dysentery, like a well). Fills only under open sky. **Animation:** Active (collecting): ripples on the water surface, drip (4-frame loop). **Style anchor:** `barrel_storage` in `packages/assets/pack/manifest.json` (same line weight, palette and shading; do not copy it).
- `compost_bin` (Wood, s 64x88, 1 facing): Slatted bin that turns waste into fertilizer: 4 of rot / dung / hay / fiber -> 1 dung fertilizer every 90 s, unattended. 12 slots. **Animation:** Active (composting): slow steam wisps (4-frame loop). **Style anchor:** `crate_decor` in `packages/assets/pack/manifest.json` (same line weight, palette and shading; do not copy it).
- `smokehouse` (Wood, l 136x152, 2 facings): Smoke shed over a firebox. Burns 1 wood per 2 minutes while it works: raw meats become cured cuts and jerky with no salt (30 s each batch), fish becomes smoked fish. Food keeps for hours. 16 slots (fuel and food share them). **Animation:** Active (smoking): smoke from the roof vent, firebox glow (6-frame loop, emissive firebox). Emissive mask: yes. **Style anchor:** `clay_oven` in `packages/assets/pack/manifest.json` (same line weight, palette and shading; do not copy it).
- `chicken_coop` (Wood, w 104x120, 2 facings): Hen house with nest boxes. Tame chickens, ducks, geese and turkeys within 10 tiles lay into it (eggs land in its 12 slots) 30% faster than at a trough, even with no trough nearby. Still needs feed. **Animation:** Active (a hen is laying): nest-box flap and hen bob (4-frame loop). **Style anchor:** `storage_box` in `packages/assets/pack/manifest.json` (same line weight, palette and shading; do not copy it).
- `cold_frame` (Wood, s 64x88, 1 facing): Glass-lidded planter box. The crop inside ignores winter dormancy and frost, so you can grow through the cold months outdoors (still needs water and light, no yield bonus). One soil spot. **Animation:** none, single static frame. **Style anchor:** `planter` in `packages/assets/pack/manifest.json` (same line weight, palette and shading; do not copy it).
- `cistern` (Stone, l 136x152, 1 facing): Roof-fed stone tank: 96 sips, fills 3x faster than a rain barrel while it rains. Use a water container next to it to draw clean water. The water source for a sprinkler. **Animation:** Active (collecting rain): water ripples (4-frame loop). **Style anchor:** `well` in `packages/assets/pack/manifest.json` (same line weight, palette and shading; do not copy it).
- `charcoal_kiln` (Stone, l 136x152, 1 facing): Beehive kiln that chars wood unattended: 6 wood -> 4 charcoal (6 hardwood -> 5) every 150 s, no fuel needed. Stock it and walk away. 12 slots. **Animation:** Active (charring): vent smoke and low glow (6-frame loop, emissive glow). Emissive mask: yes. **Style anchor:** `furnace` in `packages/assets/pack/manifest.json` (same line weight, palette and shading; do not copy it).
- `brick_kiln` (Stone, l 136x152, 1 facing): Clamp kiln for bulk bricks: burns 1 wood or charcoal per 90 s while it works; 2 clay + 1 sand -> 2 clay brick every 60 s, unattended. 12 slots (fuel and stock share them). **Animation:** Active (firing): flame at the stoke hole, heat shimmer (6-frame loop, emissive flame). Emissive mask: yes. **Style anchor:** `furnace` in `packages/assets/pack/manifest.json` (same line weight, palette and shading; do not copy it).
- `sand_filter` (Stone, s 64x88, 1 facing): Gravel, sand and charcoal column. Put raw water containers inside (and a few charcoal): each becomes safe well-style water in 60 s; burns 1 charcoal per 6 containers. Accepts only water containers and charcoal. 6 slots. **Animation:** Active (filtering): drip and water level shimmer (4-frame loop). **Style anchor:** `barrel_storage` in `packages/assets/pack/manifest.json` (same line weight, palette and shading; do not copy it).
- `mini_fridge` (Powered, s 64x88, 2 facings): Compact 8-slot fridge (60 W) for a hut or a battery-only bank: food inside spoils at 0.3x while powered. Half the draw of the full fridge. **Animation:** Active (holding food): LED cycle, compressor hum shimmer (4-frame loop). **Style anchor:** `kitchen_cupboard` in `packages/assets/pack/manifest.json` (same line weight, palette and shading; do not copy it).
- `upright_freezer` (Powered, t 72x120, 2 facings): Single-door freezer, 20 slots (180 W): food sits at -18 C and its age stands still, like the chest freezer but in a 1x1 footprint. **Animation:** Active (holding food): display LED cycle, frost wisp at the door seal (4-frame loop). **Style anchor:** `cold_store` in `packages/assets/pack/manifest.json` (same line weight, palette and shading; do not copy it).
- `food_dehydrator` (Powered, s 64x88, 2 facings): Stackable-tray dehydrator (250 W): the drying rack's recipes (jerky, cured cuts, dried fish, dried fruit, dry wood) in any weather and 4x faster (30 s a batch). 8 slots. **Animation:** Active (drying): fan blur and warm-air shimmer on the trays (4-frame loop). **Style anchor:** `kitchen_cupboard` in `packages/assets/pack/manifest.json` (same line weight, palette and shading; do not copy it).
- `water_purifier` (Powered, s 64x88, 1 facing): UV and carbon filter column (180 W): raw water containers placed inside become safe well-style water in 20 s each. Accepts only water containers. 4 slots. **Animation:** Active (purifying): UV tube glow pulse, bubbles (4-frame loop, emissive UV). Emissive mask: yes. **Style anchor:** `barrel_storage` in `packages/assets/pack/manifest.json` (same line weight, palette and shading; do not copy it).
- `electric_grain_mill` (Powered, s 64x88, 2 facings): Hopper and burr mill (300 W): 3 wheat or wild grain -> 1 flour every 8 s, unattended, so no workbench trip per batch. 8 slots. **Animation:** Active (milling): burr wheel spins, flour dusts the spout (6-frame loop). **Style anchor:** `workbench` in `packages/assets/pack/manifest.json` (same line weight, palette and shading; do not copy it).
- `sprinkler` (Powered, s 64x88, 1 facing): Pop-up rotary sprinkler (120 W): while powered it waters every crop within 4 tiles. Needs water: a water tile within 10 tiles, or a cistern, rain barrel or well with water within 8 tiles (drains 1 sip per 2 minutes). **Animation:** Active (watering): rotating spray arms, droplets (4-frame loop). **Style anchor:** `planter` in `packages/assets/pack/manifest.json` (same line weight, palette and shading; do not copy it).
- `air_conditioner` (Powered, s 64x88, 2 facings): Wall-style split unit (900 W): chills the air within 5 tiles by up to 14 C while switched on, so a sealed room stays safe in a heat wave. The opposite of the electric heater. **Animation:** Active (cooling): louvre sweep, fan blur, cold-air streaks (4-frame loop). **Style anchor:** `electric_heater` in `packages/assets/pack/building/manifest.building.json` (same line weight, palette and shading; do not copy it).
- `bed_heated` (Powered, w 104x120, 2 facings): Single bed with an electric underblanket (80 W): sleeping in it works like any bed and the warmth around it stops a cold night from ruining your sleep. **Animation:** Active (warming): soft heat-coil glow under the covers (4-frame loop, emissive coils). Emissive mask: yes. **Style anchor:** `bed` in `packages/assets/pack/manifest.json` (same line weight, palette and shading; do not copy it).
- `electric_fence` (Powered, s 64x88, 2 facings): Insulated posts with live wire strands (40 W per segment). While powered and switched on, anyone outside your tribe who touches it takes 10 damage/s and is slowed. Dead without power: then it is just a fence. **Animation:** Active (live): blue arcs crawl along the wires (4-frame loop, emissive arcs). Emissive mask: yes. **Style anchor:** `fence_iron` in `packages/assets/pack/manifest.json` (same line weight, palette and shading; do not copy it).
- `security_camera` (Powered, s 64x88, 2 facings): Wall-mounted camera with a motion sensor (25 W): when a hostile comes within 12 tiles it fires the alarm (RaidAlarm event, red siren light on the camera for 15 s), once per 20 s. Ignores you, your party and clan. **Animation:** Active (alarm, 15 s after a trip): red lamp flashes (4-frame loop, emissive lamp). The unlit frame is the camera at rest, with no lamp. Emissive mask: yes. **Style anchor:** `wall_sconce` in `packages/assets/pack/manifest.json` (same line weight, palette and shading; do not copy it).
- `door_opener` (Powered, s 64x88, 2 facings): Wall-mounted motion sensor and door motor (30 W). While powered it opens every door of your tribe within 3 tiles when you, your party or your clan come within 2 tiles of the door, and closes it 3 s after you leave. Respects door locks. Unpowered, doors work by hand as usual. **Animation:** Active (powered): sensor eye pulses (4-frame loop, emissive eye). Emissive mask: yes. **Style anchor:** `wall_sconce` in `packages/assets/pack/manifest.json` (same line weight, palette and shading; do not copy it).

## 5. Icons
- **Build icons** (`items_build` sheet, 32x32 cell + @2x 64x64, art inset 2 px): `build_<key>` for all 24 pieces above, each its own cell.
- **Unit icons** (inventory, the 11 electrician-crafted pieces): `unit_<key>` is the **same cell** as `build_<key>` (same convention as `kit_<key>` in the electricity tier; no second painting). Keys: `unit_mini_fridge`, `unit_upright_freezer`, `unit_food_dehydrator`, `unit_water_purifier`, `unit_electric_grain_mill`, `unit_sprinkler`, `unit_air_conditioner`, `unit_bed_heated`, `unit_electric_fence`, `unit_security_camera`, `unit_door_opener`.
- **Food icons** (`items_icons`, 32x32 + @2x): `dried_fish` (strips of dried fish on a cord), `dried_fruit` (dried apple rings / berries).

## 6. Compression target (smallest file with no visible quality loss)
- PNG RGBA8 straight alpha, oxipng-optimised, + KTX2 (Basis, same settings as existing decor atlases) for every page and mask, 1x and @2x. Indexed / limited palette where lossless.
- Pack frames tightly: uniform grids sized to the class, no empty rows or columns past the last frame.
- Emissive pages: glow pixels only (a few KB each).
- Budget for the whole drop: **<= +3 MB of dist** (all pages, masks, KTX2, icons).

## 7. Engine contract (so art drops straight in)
- Piece keys, `build_*`, `unit_*`, `dried_*` are the manifest keys. The piece def, recipe, power spec and placeholder fallback are already in `packages/gameplay/data/` (pieces / items / recipes / power / sprite_fallbacks).
- When a key ships, delete its entry from `sprite_fallbacks.json`.
