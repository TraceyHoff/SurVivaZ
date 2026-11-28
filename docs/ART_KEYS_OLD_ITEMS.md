# Older item icons (Art & Assets)

Thirteen older items had no icon of their own: they fell back to a generic category icon (`fiber`, `stone_axe`), shared a
neighbour's art through an `items.json` `sprite` override, or were painted at runtime as a stand-in. Each now has a unique,
dedicated icon on the resident `items_old` atlas (32 px cells, `@2x` page 64 px, 13 cells x 1 row, indexed PNG + KTX2, ~46 KB total).

| Item key | Was | Icon |
|---|---|---|
| `wet_wood` | runtime-painted log (`wetwood-art.ts`, removed) | rain-soaked pine log, pale sawn end with rings, blue sheen, beaded droplets and a drip |
| `dung` | `fiber` category icon | cartoon dung swirl, two flies and green stink wiggles |
| `dung_fertilizer` | `fiber` category icon | burlap fertilizer sack, dark compost mound on top, green sprout label, crumbs |
| `harness` | runtime-painted tile (ADR-361, no longer overridden) | leather horse collar with brass hames, trace straps, rings and belly-strap buckle |
| `fishing_rod` | runtime-painted rod (ADR-493 icon painter, removed; the held rod stays runtime-painted) | diagonal rod with cork grip, reel, line and a red/white bobber with hook |
| `cured_venison` | `jerky` | netted, salt-crusted burgundy haunch hung from a rope loop, bone end |
| `cured_poultry` | `jerky` | golden salt-cured drumstick with bone knobs, twine knot, herb sprig |
| `cured_prime_cut` | `jerky` | marbled slab with a cream fat cap, crossed twine, pepper and rosemary |
| `smoked_fish` | `salted_fish` | golden smoked fish with curls of smoke |
| `well_water_flask` | `water_flask` | round-bottom glass flask, cork, clean water, small stone-well badge |
| `well_canteen` | `canteen` | tan canvas-covered steel canteen, strap loop, stone-well badge |
| `well_water_bottle` | `water_bottle` | ribbed bottle with a blue cap and clean water, stone-well badge |
| `well_waterskin` | `waterskin` | stitched leather waterskin with wooden stopper, stone-well badge |

`reeds` and `flax` (listed in the first count) already own `item_reeds` / `item_flax` in `vitems_icons`; they are unchanged.

## Pipeline
- Generator `packages/assets/pack/items/src/old_icons.py` (draw.C, cel mode, binary alpha, bold outline; 32 / 64 px rendered separately from the vector, never scaled).
  Add-only: it owns only atlas `items_old` and the 13 sprites of the same name; nothing else is rewritten.
- `python3 packages/assets/pack/building/src/elec_encode.py items_old` (oxipng + KTX2), `python3 packages/assets/pack/vehicle_items/src/gen_icon_css.py`
  (`items_old` added to its SRC), `pnpm --filter @engine/assets lock:ids:pack`.
- `items.json`: the eight `sprite` overrides (`jerky`, `salted_fish`, `water_flask`, `canteen`, `water_bottle`, `waterskin`) are gone, so each item's sprite key is its own key.
- Runtime stand-ins removed: `wetwood-art.ts`, the fishing-rod icon painter and the harness override (`VEHICLE_MENU_OVERRIDE_KEYS` in `task361-art.ts`).
  `paintVehicleMenuIconPixels("harness")` stays only for the Guide's composite image (task364-art.ts).
- Test `packages/assets/test/old_item_icons.test.ts` enforces: own sprite key, no fallback / share, generated `[data-icon]` rule on a unique cell, solid-cel pixels
  at 1x and 2x, and that no icon is pixel-identical to any other item icon.
