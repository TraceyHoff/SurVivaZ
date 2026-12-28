/**
 * @engine/gameplay - Survival Systems team. Rules for vitals, inventory, crafting, gathering, environment,
 * base building (structures, integrity, persistence), combat and zombies on @engine/core + @engine/world.
 * See ../DESIGN.md.
 */
export * from "./components.js";
export * from "./events.js";
export * from "./chronicle.js";
export * from "./quality.js";
export * from "./defs.js";
export * from "./config.js";
export * from "./data.js";
export * from "./inventory.js";
export * from "./input.js";
export * from "./map_marker_commands.js";
export * from "./map_markers.js";
export * from "./compass.js";
export * from "./install.js";
export * from "./replication.js";
export * from "./realism.js";
export * from "./river_current.js"; // ADR-490 river current (downstream push on forced rivers)
export * from "./discoveries.js"; // ADR-498 first-visit discoveries + the Guide journal
export * from "./geological_discoveries.js"; // ADR-892 major geological discoveries
export * from "./place_names.js"; // ADR-806 procedural place names (pure hash, no stored state)
export * from "./wells.js"; // ADR-471 river risk + wells run low
export * from "./placeables/index.js"; // ADR-597/598 new placeables (processors, rain catch, sprinklers, sensors, auto doors)
export * from "./flood.js"; // ADR-467 rivers that flood, then recede
export * from "./standing.js"; // ADR-791 standing storage (leaf accessors)
export * from "./comfort.js"; // ADR-792 home comfort scoring
export * from "./ai/standing.js"; // ADR-791 standing observer system
export * from "./world.js";
export * from "./spells.js"; // ADR-798 weather spell log
export * from "./weather_field.js"; // ADR-868 regional weather cells, fronts, pressure, replication windows
export * from "./barometer.js";
export * from "./weather_station_commands.js"; // ADR-868 barometer readings + text
export * from "./worldgen_shared.js"; // ADR-665 the authority generator, shared (no second cold copy)
export * from "./frozen.js"; // ADR-450 winter ice (frozen-water predicate)
export * from "./wildCropTopUp.js"; // ADR-429
export * from "./systems/environment.js";
export * from "./systems/vitals.js";
export * from "./systems/diseases.js";
export * from "./diseases.js";
export * from "./systems/gathering.js";
export * from "./systems/crafting.js";
export * from "./systems/fuel.js";
export * from "./systems/windsock.js";
export * from "./food.js";
export * from "./customization.js";
export * from "./systems/noise.js";
export * from "./systems/spoilage.js";
export * from "./systems/movement.js";
export { depleteFishBody, fishBodyStock, fishStock, FishStockStore, fishWaterClass, measureFishBody, rollFishSpecies, type FishBody, type FishStockEntry, type FishStockRecord, type FishWaterClass } from "./systems/fishing.js"; // ADR-808: the client's jumping-fish sampler rolls the same tables; ADR-858: body measurement + stock; ADR-859: the stock store (persists via the "fishstock" blob)
export * from "./systems/creature_nav.js";
export * from "./systems/steering.js";
export * from "./building/structure.js";
export * from "./building/links.js";
export * from "./building/place.js";
export * from "./building/legacy_pieces.js"; // ADR-636
export * from "./building/zones.js";
export * from "./building/surface.js"; // ADR-162
export * from "./building/integrity.js";
export * from "./building/collapse_refund.js";
export * from "./building/actions.js";
export * from "./overflow.js"; // ADR-516
export * from "./building/edit.js"; // ADR-317 / ADR-318
export * from "./building/abandoned.js";
export { REALISTIC_KINDS, REALISTIC_KIND_KEYS, buildRealistic, realisticBuilt, type KindDef as RealisticKindDef, type RBuilt, type Setting as SettlementSetting } from "./building/realistic.js";
export * from "./building/legacy_floors.js"; // ADR-514
export * from "./building/stairs.js"; // ADR-372: stair ramps + level links
export * from "./building/ghost.js";
export * from "./building/shelter.js";
export * from "./building/persist.js";
export * from "./building/modular.js";
export * from "./combat/combat.js";
export * from "./combat/path.js";
export * from "./combat/zombies.js";
export * from "./economy/config.js";
export * from "./economy/provenance.js";
export * from "./economy/stall.js";
export * from "./combat/pvp_pieces.js";
export * from "./combat/defenses.js";
export * from "./systems/lights.js";
export * from "./vehicle_keys.js";
export * from "./combat/pvp.js";
export * from "./loot_labels.js";
export * from "./container_name.js";
export * from "./loot_despawn.js";
export * from "./dung.js"; // ADR-352: animal dung production + dung fertilizer data
export * from "./spawn_points.js";
export * from "./respawn.js";
export * from "./ai_spawn.js";
export * from "./combat/arms.js";
export * from "./combat/gear_sets.js";
export * from "./combat/effects.js";
export * from "./combat/animal_bleed.js"; // ADR-861: pierced-animal bleed store + system
export * from "./combat/projectiles.js";
export * from "./net_hooks.js";
export * from "./input_hooks.js";
export * from "./population.js";
export * from "./territory.js"; // Task 14: territory defense helpers
export * from "./ready.js"; // Task 14: second loading screen — client loaded-in signal
export * from "./ui_shield.js"; // ADR-691: menu-open shield — client reports pause/guide/map open
export * from "./agents.js";
export * from "./systems/craft_queue.js";
export * from "./recent.js"; // Task 33: Recently Crafted lists
export * from "./ai/population.js";
export * from "./ai/bot_input.js";
export * from "./ai/agent_output.js";
export * from "./ai/stance_policy.js"; // ADR-252
export * from "./ai/storage_api.js";
export * from "./ai/survivor_behaviors.js";
export * from "./ai/autonomy.js";
export * from "./systems/stall_display.js";
export * from "./systems/store_fill.js"; // ADR-356: store fill mirror (StoreFill, storeFillLevel, STORE_PIECE_KEYS)
export * from "./expression.js";
export * from "./party.js";
export * from "./ai/party_behaviors.js";
export * from "./ai/clan_behaviors.js";
export * from "./ai/vehicle_behaviors.js";
export * from "./ai/mount_behaviors.js";
export * from "./ai/rope_behaviors.js"; // ADR-351: lead farm animals home on a rope
export * from "./ai/mount_preference.js"; // ADR-339: tame a mount of the bot's own choice
export * from "./ai/travel.js";
export * from "./ai/worn_paths.js"; // ADR-413: AI-worn paths on routes travelled often
export * from "./ai/journey.js"; // ADR-344: distance-based journey preparation
export * from "./ai/water_crossing.js"; // ADR-345: swim / ford / route-around decisions for AI humans
export * from "./ai/social_memory.js";
export * from "./ai/planner.js";
export * from "./ai/base_behaviors.js";
export * from "./clan_state.js";
export * from "./clan.js";
export * from "./ui/menus.js";
export * from "./ui/placement.js";
export * from "./vehicles.js";
export * from "./vehicle_craft.js";
export * from "./vehicle_net.js";
export * from "./ui/camper.js";
export * from "./ui/mount_view.js"; // ADR-319 / ADR-320
export * from "./forget.js";
export * from "./farming.js";
export * from "./tool-hint.js";
export * from "./skills/tree.js";
export * from "./skills/progression.js";
export * from "./skills/xp_sim.js";
export * from "./combat/zombie_gate.js";
export * from "./skills/describe.js";
export * from "./skills/xp.js";
export * from "./skills/husbandry.js";
export * from "./clutter.js";
export * from "./sprite-fallback.js";
export * from "./roads.js";
export * from "./terrain.js";
export * from "./ramp.js"; // ADR-419: ramp planning + gameplay.terrainRamp
export * from "./signs.js";
export * from "./hordes.js";
export * from "./creative.js";
export * from "./packs.js"; // ADR-539: predator packs replace hordes
export * from "./pets.js"; // ADR-145
export * from "./mount_defs.js"; // ADR-319 / ADR-320
export * from "./mount_commands.js";
export * from "./mounts.js";
export * from "./item_repair_commands.js"; // ADR-474: tool / weapon repair command
export * from "./item_repair.js"; // ADR-474: tool / weapon repair (cost / check / install)
export * from "./power/data.js"; // ADR-590: electricity tier data
export * from "./power/commands.js"; // ADR-590: power switch command
export * from "./power/grid.js"; // ADR-590: power grid (solve, toggle handler)
export * from "./power/hydro.js"; // ADR-592: hydroponic tables
export * from "./power/water.js"; // ADR-596: flowing water for the mills
export * from "./power/thermal.js"; // ADR-596: powered-tier thermostat rooms
export * from "./rope_defs.js"; // ADR-351: rope data + leadable-species helpers
export * from "./tameable_defs.js"; // ADR-354: the single tameable-species list
export * from "./rope_commands.js";
export * from "./rope.js";
export * from "./animal_skills.js"; // Task 15: per-animal skill trees
export * from "./recruitment.js"; // Task 22: AI-human recruitment (hire / jobs / multiplayer toggle)
export * from "./guide.js"; // ADR-362: in-game guide content + data
export * from "./dye.js"; // Task 25: dye system (DyeCmd, SlotDye, brush rule)
export * from "./ai/hire_behaviors.js"; // Task 22: hired-worker sensors + job behaviors
export * from "./ai/claim_build.js"; // ADR-337: claim / repair / rebuild abandoned structures, build own home
export * from "./ai/defence.js"; // ADR-338: defend own claimed territory
export * from "./ai/life.js"; // ADR-336: wants / personality / moods
export * from "./ai/shared_meal.js"; // ADR-446: shared meals at the hearth
export * from "./ai/sick_care.js"; // ADR-442: sick bots seek care and rest
export * from "./ai/rhythm.js"; // ADR-800: daily rhythm layer for AI humans
export * from "./ai/grief.js"; // ADR-801: grief and morale (death log, mood stamp, mourn goal)
export * from "./ai/self_care.js"; // ADR-801: bot self-bandage + infection rest / medicine want
export * from "./ai/mutual_aid.js"; // ADR-801: mutual aid between clanmates (sensor, behaviour, execution system)
export * from "./ai/seasonal.js"; // ADR-804: seasonal preparation (fall stockpile, autumn repair, spring gardening)
export * from "./ai/places.js"; // ADR-804: remembered places (resource / water / danger spots in life state)
export * from "./ai/fishing.js"; // ADR-807: bot fishing spots (remembered water first, then the shore ring search)
export * from "./ai/projects.js"; // ADR-804: self-set projects (catalogue lifecycle, gift intent / system / log)
export * from "./ai/gear.js"; // ADR-805: gear self-improvement (worn-gear repair target + next-tier upgrade goal)
export * from "./ai/bonds.js"; // ADR-805: friendships & rivalries derived from social-memory affinity
export * from "./ai/personalities.js"; // ADR-822: 8 deterministic personality archetypes
export * from "./ai/hazards.js"; // ADR-822: fire evacuation, severe weather sheltering, campfire maintenance
export * from "./ai/settlements.js"; // ADR-822: organic settlements, role-splitting, rally, surplus trading
export * from "./ai/opportunistic.js"; // ADR-822: opportunistic multitasking en route
export * from "./inventory_ops.js"; // ADR-204
export * from "./stance.js"; // ADR-244
export * from "./building/terrain-hatch.js"; // ADR-299

export * from "./exposure-stages.js";

export { AUTO_SPRINT_SECONDS, AUTO_SPRINT_HEADING_COS } from "./systems/auto-sprint.js";

export * from "./ai/names.js";
export * from "./ai/dialogue.js";
