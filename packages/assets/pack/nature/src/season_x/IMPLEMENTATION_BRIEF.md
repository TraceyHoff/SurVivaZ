# IMPLEMENTATION_BRIEF: gradual season transitions (for Engine Architect)

From Art & Assets to Engine Architect. The delivery is in /workspace/share/seasons_transition/delivery/. Keys and bytes are in ART_KEYS_SEASON_TRANSITIONS.md.
Nothing has been committed. Please merge, wire, test and push as usual (ff-only, with CI and Pages green).

## 0. What the engine does today (audited on origin/main f611530e)

- **Season clock.** CLOCK_SRC derives the season from the replicated day clock. ENV_SRC sets lengthDays 15 and blendDays 0.75, which gives a 60-day year with boundaries at day 15 (fall), 30 (winter), 45 (spring) and 60/0 (summer).
- **Art swap.** VIS_SRC sets ART_SWAP. That one index drives three things, and they all flip at once, roughly 9 game-hours into the blend:
  - every `<key>_<season>` twin (SeasonArt, resources);
  - the whole gt_ ground set (terrainTiles.ts holds one season's gt pages and swaps the whole world once the new pages are resident);
  - the road twins (season_roads_fall and season_roads_winter).
- **What already blends.** Only the shader amounts blend: seasonGround, the seasonSnow floor, seasonIce on legacy tiles, and gtSnow on gt art. The gt art itself is seasonal, so the visible jump comes from the art swap.
- **Water.** Winter water is aliased to gt_ice in groundArt.ts, and gameplay/frozen.ts freezes on the season blend.
- **Gaps.** Nothing staggers per tile, and nothing blends the art itself.

## 1. Model

Everything is a pure function of three inputs:
- the fractional day (day + t + offsetDays, the same input as seasonFromDays);
- lengthDays L;
- the tile (x, y).

That makes it deterministic on the server and on every client, with no new networked state.

The reference implementation is **src/sx_schedule.py**. Port it 1:1 to render/src/seasonTransition.ts, plus a core helper if frozen.ts will use it.

- **Per-tile hash.** thash(x, y, salt) is a stable per-tile hash in [0,1). Each layer has its own salt (base, tree, bush, ovl, water, frost), so the layers don't change in lockstep.
- **Scaling with L.** All offsets below assume L = 15 and scale by k = L/15. L = 0 means seasons are off: always summer, with no overlays.
- **How a tile switches.** A tile switches at **start + span·h**. Across the span, the share of switched tiles grows linearly and is scattered by the hash, so the change spreads gradually instead of wiping across the map.

## 2. Schedule

Days are absolute days in the 60-day year. h is the per-tile hash for that layer.

### Ground base art

Use the gt_ set per tile, passed as the per-tile season argument to groundLayers (salt: base).

| Transition | The tile swaps to the next season's gt art at |
|---|---|
| summer → fall | 13 + 3h (days 13–16) |
| fall → winter | 31 + 1.5h (days 31–32.5). The snow overlays cover it first. |
| winter → spring | 42 + 2h (days 42–44). The slush overlays keep it snowed under. |
| spring → summer | 58.5 + 2h (days 58.5–60.5, wrapping) |

Road twins (road_* _fall/_winter) follow the base of their tile. Overlays also draw on roads, since they use the same 64x32 diamond.

### Ground overlays

Salt: ovl. Frost uses the frost salt. Draw overlays after base, edges and road, and before resources.

| Overlay | Days | Condition |
|---|---|---|
| dry 1 → 2 | 11 + 2h → 12.5 + 2h → until the base swap | summer base only |
| leaf 1 | 13 + 2h → 18 + 2h | any base |
| leaf 2 → 3 | 25 + 2h → 27 + 2h → until the winter swap | leaf 3 on fall base |
| frost 1/2/3 | from 26.5 / 27.5 / 28.5 (+h) until day 30.5 | Fall base. Before day 29 it drops one level between time of day 0.45 and 0.75, burning off at midday. |
| snow 1/2/3/4 | from 28.5 / 29.3 / 30.0 / 30.8 (+1.5h) | Fall base only. After the swap, the winter gt art carries the snow. |
| slush 1 / 2 / 3 | from the base swap → 43 / 43–44 / 44–45 (+2h) | spring base only |
| puddle 2 → 1 | 45–46.5 → 46.5–48 (+2h) | spring base |
| sprout 1 / 2 / 3 | 45–46.5 / 46.5–48 / 48–55 (+2h) | spring base |
| petal 1 → 2 | 56–57.5 → 57.5–61 (= day 1) (+2h) | any base |

- Several overlays can stack. They draw in list order: dry, leaf, frost, snow, slush, puddle, sprout, petal.
- The key is gt_sx_<kind>_<lvl>_q<(x&1)+2*(y&1)>.

### Resources

Salts: tree for trees; bush for bushes, grass and flowers. A stage key is <base>_<stage>; outside a stage the existing twin is used.

| Transition | Trees, bushes, grass, flowers | tree_pine |
|---|---|---|
| summer → fall | _turn from 11.5 + 3h, then _fall from 14.5 + 2.5h | unchanged |
| fall → winter | _bare from 26 + 3h, then _winter from 29.5 + 2h | _frost from 27 + 2h, then _winter from 30 + 1.5h |
| winter → spring | _thaw from 41.5 + 3h, then _spring from 45.5 + 2.5h | _thaw from 42 + 2h, then _spring from 45 + 2h |
| spring → summer | _leafout from 56 + 3h, then summer from 59.5 + 2.5h (wrapping) | unchanged |

- berry_bush stages have idle and depleted animations, exactly like the twins.
- tree_autumn (maple) has no stages of its own. Either map it to the tree_* stages the way SEASON_ALIASES already does, or leave it as it is.

### Water

Salt: water. Shallow or shore-adjacent tiles run 1 day ahead: they freeze first and thaw first.

| State | Days (−1 for shallow/shore) | Drawn as |
|---|---|---|
| skim 1 / 2 / 3 | 29–30 / 30–31 / 31–32 (+2h) | gt_water (or the drain flow surface) + gt_sx_skim_<n> |
| ice | 32 + 2h → 41 + 2h | gt_ice or gt_drain_ice_stream / ice_rapid |
| crack 1 / 2 / 3 | 41–42.5 / 42.5–43.5 / 43.5–44.5 (+2h) | gt_ice or drain ice + gt_sx_crack_<n> |
| water | from 44.5 + 2h | gt_water_spring or drain flow |

### Drainage tie-in (the gt_drain_* delivery)

These use the same per-tile water state:
- **Calm, riffle, silt and eddy surfaces:** follow the table above.
- **Rapids (flow_rapid → ice_rapid):** use the state at day − 1 when freezing (they freeze 1 day later) and day + 0.5 when thawing (they thaw half a day earlier).
- **Falls (fall_lip, fall_mid, fall_base → icefall_*):** freeze 1.5 days after the pool below them. Mist fades out over skim 3 and comes back at crack 3.
- **Bank edges:** lap_* becomes icerim_* on any water tile at skim ≥ 1 that borders land, and goes back to lap at crack ≥ 2. The rim leads the freeze and trails the thaw.
- **Floes (gt_drain_floe_a/b/c):** drift on water tiles from crack 3 until 2 days after the water opens.
- **Leaf drift (gt_drain_leafdrift_a/b/c):** from day 13 + 2h to day 30.
- **Delta (delta_*_winter):** follows the base swap of its tile.
- **frozen.ts (suggestion):** make ice walkable while the tile is at skim 3, ice or crack 1. Use the same pure function so the server and the visuals agree.

### Particles

These are rate multipliers on the weather spawner (weatherFx.ts style). Each ramp rises from 0 to 1 and falls back to 0 at the four listed days.

| Key | Ramp days | Notes |
|---|---|---|
| fx_sx_leaf_turn | 11, 13, 15, 17 | spawns under tree canopies and drifts down |
| fx_leaf_autumn (existing) | 14, 16, 29, 30.5 | |
| fx_sx_flurry | 27.5, 28.5, 30, 31 | Screen-wide, falling slowly. Weather fx_snowflake takes over afterwards. |
| fx_sx_drip | 41.5, 42.5, 45, 46.5 | One-shot. Spawns under _thaw canopies and under winter roof eaves. |
| fx_sx_petal | 56, 57.5, 60.5, 62 (= 2) | spawns under _leafout canopies |

On the A16, cap these with the existing weather caps, for example 40 live particles in total.

## 3. Rendering and wiring

1. **SeasonArt (render/season.ts).** Add { re: /_(turn|bare|thaw|leafout|frost)$/, flags: 0 } to SEASON_CLASS_RULES, so the stage art gets no procedural tint or snow pass. No existing key on main ends in these suffixes (checked).
2. **Resource pick.** seasonPick (the ADR-606 cache) has to become per entity. Resolve resource_key(base, days, L, tx, ty) and cache by (sid, stageIndex 0..8). Recompute only when the stage epoch changes (item 5).
3. **Ground.** groundLayers should take the per-tile base season from base_season() instead of the global groundSeason, then append the overlay layers.
   - Edge and blob transitions keep each tile's own season suffix.
   - Mixed seasons across a blob edge are fine, because the sets share frames and silhouettes.
4. **Residency.** A window runs from 4·k days before a boundary to 3·k days after it. Inside a window:
   - retain both seasons' gt pages: keep held, add pend, and release the old set when the window closes;
   - retain gt_sx_ground and gt_sx_water;
   - retain season_x_* only in the windows that use them.
   Outside the windows nothing extra stays resident. On the A16, keep groundPinSeason at 1x for both sets. The peak cost is about one extra season's 1x gt pages for about 7 days in every 15.
5. **Stage epoch.** Stages are step functions of the day, so inside a window quantise to epoch = floor(days * 24), which is about one game-hour.
   - Rebuild chunk instance rows and the resource pick cache only when the epoch changes.
   - Frost also changes at time of day 0.45 and 0.75.
   - Never recompute per frame.
6. **Shader snow.** For gt art, set the seasonal snow floor in gtSnow to 0 while a window is active, because the overlays now carry the snow. Keep weather snow. The legacy art==0 path is unchanged. Optionally, drive SEASON_ROOFSNOW / roof snow with the snow overlay progress so roofs whiten along with the ground.
7. **Dissolve (optional, phase 2, desktop/WebGPU).** For a tile whose base swap is in progress:
   - draw the old-season base;
   - then draw the new-season base, discarding where mask(screenXY) >= p.
   The mask is gt_sx_dissolve: 256x128, nearest sampling, repeating in world-screen px. p = clamp((days - (start + span·h - 0.5k)) / k) per tile. This gives hard cel patches that grow over about a day, instead of whole diamonds popping. Skip it on the A16 and use the per-tile swap only.
8. **Draw order.** Base → edges → road decal → overlays (in list order) → resources and entities. Sprout and dry tufts stand a few px above the diamond and belong to their own tile, so draw overlays in tile order (category tile, like the gt_drain decals).

## 4. Merge steps

1. **Atlases.** Copy atlases/* into packages/assets/pack/atlases/. That is the PNG, @2x and KTX2 files for each of the 6 atlases, 3 sway masks with their KTX2, and gt_sx_dissolve as PNG and KTX2.
2. **Manifest.** Append the atlases and sprites from sx_manifest.json to packages/assets/pack/manifest.json.
   - It adds 146 sprites: 30 resources, 112 tile overlays and 4 vfx.
   - Placeholders: each resource uses its resident summer key; overlays use null.
   - The seasonTransition block is only an index (stage and overlay key lists, plus the dissolve spec). Drop it, or move it under x_survival.
   - No keys collide with main.
3. **ground_pack.py retain list.** _retain_gt() drops every gt_* atlas or sprite that isn't on its list. Add key.startswith('gt_sx_'), and gt_drain_ if it isn't there yet.
4. **seasons_art.py re-run guard.** Line 32, SEASON_ATLAS = k.startswith('season_'), would delete season_x_* if the script is ever re-run. Make it 'season_' and not 'season_x_'.
5. **Lock ids.** Run pnpm --filter ./packages/assets lock:ids:pack. The ids.lock.json change is add-only.
6. **Shards.** Run pnpm art:shard-manifest, then pnpm art:check-manifest-size. Each shard must stay under 20 MiB, and this fragment adds about 79 KB of JSON.
7. **Dist delta.** +689,800 B (673.6 KiB) of atlas files plus the manifest JSON, against the 800 MB guard.
8. **Checks and push.** Run pnpm typecheck and the full tests, then push ff-only.

## 5. Tests (suggested)

- **Schedule units (port of sx_schedule):**
  - each tile and layer moves through its stages in order across the year, with no skipped or reversed stages, and every window opens and closes;
  - continuity across the year wrap (day 59.999 → 0);
  - L = 7, 15 and 30 all scale correctly, and no window overlaps the next;
  - L = 0 gives constant summer and no overlays;
  - shallow and shore tiles lead by exactly 1·k day;
  - identical output for the same (days, x, y) on server and client worlds.
- **Key coverage:** every (kind, level, q) and every <base>_<stage> the schedule can return exists in the merged manifest and resolves to real art once streamed.
- **Manifest:**
  - the merged manifest parses with no issues (dirFrames rects and anchors within slack, placeholders resident or null);
  - ids are locked;
  - shard sizes pass.
- **Render goldens** using the dev jump setSeason(world, s, daysInto):
  - days 14, 28.5 (morning and noon, for frost), 30.5, 32, 43, 46 and 58;
  - a 2x2 overlay seam check: a 3x3 grid at one level shows no diamond edges (see season_transitions_seams.png).
- **A16 performance:**
  - at most one chunk rebuild per epoch inside a window;
  - frame time inside a window versus outside;
  - peak texture memory while both seasons' gt pages are retained;
  - no per-frame allocation in seasonPick.
- **Gameplay:** if frozen.ts adopts water_state, walkability matches the visual skim, ice and crack states tile by tile.

## 6. Open points for Tracey and EA

- **Window length.** The windows assume L = 15 and scale with L. For longer, softer transitions, widen the spans (the + n·h terms), not the art.
- **Buildings.** Winter building pieces (season_bld_*_winter) still swap all at once. The cheap fix is to ramp roof snow with the snow overlay progress (item 3.6). Dedicated in-between building art would be a separate, much larger batch.
- **Other resources.** Crops, reeds and any other resources without season twins don't change.
- **Dissolve mask.** It's optional. The per-tile hash swaps already spread each change over 1.5 to 3 days.
