/**
 * ADR-816: Progressive Snow Accumulation, Surface Caps & Snowfall Depth Model.
 * Pure, deterministic helpers shared by WebGL2 (IsoRenderer / TerrainTilePass / SpriteBatch),
 * Canvas2D (Canvas2DRenderer), WeatherFx, and client footprints.
 */

export interface SnowSurfaceCapSpec {
  /** Primary snow cap sprite key in snow_surface_caps. */
  key: string;
  /** Offset in 1x px from the parent's ground pivot (cap pivot (48,44) relative to parent pivot). */
  dx: number;
  dy: number;
  /** Optional icicle sprite key attached on exposed eaves when snowDepth >= 0.55. */
  icicle?: string;
}

/** Deterministic per-tile hash in [-1, 1] for organic threshold stagger across adjacent tiles. */
export function tileSnowJitter(tx: number, ty: number): number {
  let h = (Math.imul(tx | 0, 374761393) + Math.imul(ty | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) | 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return (h / 2147483647.5) - 1; // [-1, 1]
}

/**
 * Advance the smooth snowDepth scalar in [0, 1].
 * - Floor from seasonVisual(world).snow (0..0.82 in winter).
 * - Buildup while weatherSnow > 0.05: +0.025 * weatherSnow * (1 + 0.6 * weatherWind) / s.
 * - Melt/decay when weatherSnow <= 0.05: -0.015/s mild, -0.035/s during snowmeltActive.
 */
export function updateSnowDepth(
  current: number,
  seasonSnow: number,
  weatherSnow: number,
  weatherWind: number,
  snowmelt: boolean,
  dt: number,
): number {
  const floor = Math.max(0, Math.min(1, seasonSnow));
  const cur = Math.max(0, Math.min(1, current));
  const step = Math.max(0, Math.min(0.5, dt));
  if (weatherSnow > 0.05) {
    const rate = 0.025 * weatherSnow * (1 + 0.6 * Math.max(0, weatherWind));
    return Math.max(floor, Math.min(1, cur + rate * step));
  }
  const decay = snowmelt ? 0.035 : 0.015;
  if (cur > floor) return Math.max(floor, cur - decay * step);
  if (cur < floor) return Math.min(floor, cur + 0.025 * step);
  return floor;
}

/** Effective per-tile snow depth with +-0.06 organic stagger so tiles cross thresholds over ~10-20s. */
export function tileSnowDepth(baseDepth: number, tx: number, ty: number): number {
  if (baseDepth <= 0.02) return 0;
  return Math.max(0, Math.min(1, baseDepth + tileSnowJitter(tx, ty) * 0.06));
}

/** Quantize snowDepth into 16 coarse buckets so terrain chunks rebuild only on visible steps. */
export function snowDepthBucket(depth: number): number {
  if (depth < 0.08) return 0;
  return Math.max(1, Math.min(16, Math.round(depth * 16)));
}

/**
 * Map effective tile snow depth to a seamless 2x2-periodic gt_snow_acc sprite key, or undefined if < 0.08.
 * q = (tx & 1) + 2 * (ty & 1) matches gt_sx_ground exactly.
 */
export function snowAccOverlayKey(depth: number, tx: number, ty: number): string | undefined {
  if (depth < 0.08) return undefined;
  const level = depth < 0.30 ? 1 : depth < 0.58 ? 2 : depth < 0.82 ? 3 : 4;
  const q = (tx & 1) + 2 * (ty & 1);
  return `gt_snowacc_${level}_q${q}`;
}

/**
 * Select a progressive snow_surface_caps overlay (and optional icicle) for a building piece, tree,
 * rock, or prop sprite key at the given snowDepth. Returns undefined below threshold or for
 * non-capped sprites.
 *
 * Placement offsets (cap pivot (48,44) relative to parent pivot) follow ART_KEYS_SNOW_WEATHER.md:
 * - Roof pieces share pivot (roof cell = cap + (16,52) -> dx=0, dy=0)
 * - Pine (0,-60), broadleaf (0,-66), rock/boulder (0,-8), crate (0,+6), barrel (0,-10)
 */
export function snowSurfaceCapFor(spriteKey: string, snowDepth: number, rot = 0): SnowSurfaceCapSpec | undefined {
  if (snowDepth < 0.15) return undefined;
  const k = spriteKey.toLowerCase();

  // Building roofs (L1 >= 0.15, L2 >= 0.45, L3 >= 0.78; icicles >= 0.55)
  if (k.startsWith("roof_")) {
    const lvl = snowDepth >= 0.78 ? 3 : snowDepth >= 0.45 ? 2 : 1;
    let form: "pitch" | "ridge" | "flat" | "hip" = "pitch";
    if (k.includes("ridge")) form = "ridge";
    else if (k.includes("flat") || k.includes("deck")) form = "flat";
    else if (k.includes("hip") || k.includes("corner")) form = "hip";
    let icicle: string | undefined;
    if (snowDepth >= 0.55) {
      if (form === "hip") icicle = "snow_icicle_corner";
      else icicle = (rot & 1) === 0 ? "snow_icicle_eave_se" : "snow_icicle_eave_sw";
    }
    return { key: `snow_roof_${form}_l${lvl}`, dx: 0, dy: 0, ...(icicle ? { icicle } : {}) };
  }

  // Walls & fences (L1 >= 0.25, L2 >= 0.65)
  if (k.startsWith("wall_") || k.startsWith("fence_") || k.startsWith("palisade_")) {
    if (snowDepth < 0.25) return undefined;
    const lvl = snowDepth >= 0.65 ? 2 : 1;
    const side = (rot & 1) === 0 ? "se" : "sw";
    return { key: `snow_wall_${side}_l${lvl}`, dx: 0, dy: -26 };
  }

  // Posts / pillars
  if (k.startsWith("post_") || k.startsWith("pillar_") || k.startsWith("lamp_post")) {
    if (snowDepth < 0.25) return undefined;
    return { key: "snow_post_cap", dx: 0, dy: -24 };
  }

  // Trees (L1 >= 0.20, L2 >= 0.60; skip stumps, logs, dead/burning/charred/palm)
  if ((k.includes("tree") || k.startsWith("pine_")) && !k.includes("stump") && !k.includes("log") && !k.includes("burning") && !k.includes("charred") && !k.includes("smolder") && !k.includes("palm")) {
    if (snowDepth < 0.20) return undefined;
    const lvl = snowDepth >= 0.60 ? 2 : 1;
    if (k.includes("pine") || k.includes("spruce") || k.includes("fir")) {
      return { key: `snow_tree_pine_l${lvl}`, dx: 0, dy: -60 };
    }
    return { key: `snow_tree_leaf_l${lvl}`, dx: 0, dy: -66 };
  }

  // Rocks / boulders / ore nodes (L1 >= 0.20, L2 >= 0.60)
  if (k.startsWith("rock") || k.startsWith("boulder") || k.startsWith("ore_") || k.includes("_boulder")) {
    if (snowDepth < 0.20) return undefined;
    const lvl = snowDepth >= 0.60 ? 2 : 1;
    const sz = k.includes("large") || k.includes("big") || k.includes("boulder") || k.includes("ore_") ? "lg" : "sm";
    return { key: `snow_rock_${sz}_l${lvl}`, dx: 0, dy: -8 };
  }

  // Props: crates & barrels (>= 0.25)
  if (snowDepth >= 0.25) {
    if (k.includes("crate") || k === "storage_box" || k === "curing_box" || k === "large_chest") {
      return { key: "snow_prop_crate", dx: 0, dy: 6 };
    }
    if (k.includes("barrel")) {
      return { key: "snow_prop_barrel", dx: 0, dy: -10 };
    }
  }

  return undefined;
}

/**
 * ADR-819: Snow accumulation overlay lookup for base building pieces, rfx continuous roofs,
 * fences, and large outdoor/clan structures (5 streamed atlases, 111 unique keys).
 * Honors sheltered-floor suppression (skipping deck/floor/stairs under intact roofs)
 * and exact outdoorPivotOffsets from snow_structures_manifest.json.
 */
export function snowStructureOverlayFor(
  spriteKey: string,
  snowDepth: number,
  rot = 0,
  sheltered = false,
): SnowSurfaceCapSpec | undefined {
  if (snowDepth < 0.12) return undefined;
  const k = spriteKey.toLowerCase();
  const r = ((rot % 4) + 4) % 4;
  const side = (r === 1 || r === 3) ? "sw" : "se";
  const l3 = snowDepth >= 0.75 ? 3 : snowDepth >= 0.42 ? 2 : 1;
  const l2 = snowDepth >= 0.55 ? 2 : snowDepth >= 0.15 ? 1 : 0;

  // --- Decks, foundations, floors, steps, ramps (suppressed when sheltered under a roof) ---
  if (k.includes("foundation") || k.includes("floor")) {
    if (sheltered) return undefined;
    const isFloor = k.includes("floor") && !k.includes("foundation");
    const dy = isFloor ? 7 : 0;
    if (k.includes("triangle")) {
      return l2 ? { key: `snow_str_found_tri_${side}_l${l2}`, dx: 0, dy } : undefined;
    }
    if (k.includes("stilt")) {
      return l2 ? { key: `snow_str_stilt_l${l2}`, dx: 0, dy: 0 } : undefined;
    }
    if (k.includes("steps")) {
      if (side === "se") return { key: `snow_str_steps_se_l${l3}`, dx: 0, dy: 0 };
      return l2 ? { key: `snow_str_steps_sw_l${l2}`, dx: 0, dy: 0 } : undefined;
    }
    if (k.includes("ramp")) {
      if (side === "se") return { key: `snow_str_ramp_se_l${l3}`, dx: 0, dy: 0 };
      return l2 ? { key: `snow_str_ramp_sw_l${l2}`, dx: 0, dy: 0 } : undefined;
    }
    if (k.includes("stairwell")) {
      return l2 ? { key: `snow_str_floor_stairwell_l${l2}`, dx: 0, dy } : undefined;
    }
    if (k.includes("hatch") || k.includes("skylight")) {
      return { key: `snow_str_floor_open_l${l3}`, dx: 0, dy };
    }
    return { key: `snow_str_found_sq_l${l3}`, dx: 0, dy };
  }

  // --- Stairs (suppressed when sheltered) ---
  if (k.includes("stairs")) {
    if (sheltered) return undefined;
    return l2 ? { key: `snow_str_stairs_r${r}_l${l2}`, dx: 0, dy: 0 } : undefined;
  }

  // --- Outdoor fences, barricades, low walls, raid bell (outdoorPivotOffsets) ---
  if (k.includes("wall_low")) {
    return l2 ? { key: `snow_str_wall_low_${side}_l${l2}`, dx: 0, dy: 0 } : undefined;
  }
  if (k.includes("fence_picket")) {
    return l2 ? { key: `snow_str_fence_picket_${side}_l${l2}`, dx: 0, dy: 0 } : undefined;
  }
  if (k.includes("fence_rail")) {
    return l2 ? { key: `snow_str_fence_rail_l${l2}`, dx: 0, dy: 0 } : undefined;
  }
  if (k.includes("fence_iron")) {
    return l2 ? { key: `snow_str_fence_iron_l${l2}`, dx: 0, dy: 0 } : undefined;
  }
  if (k.includes("garden_gate")) {
    return l2 ? { key: `snow_str_garden_gate_l${l2}`, dx: 0, dy: 0 } : undefined;
  }
  if (k.includes("barricade")) {
    return l2 ? { key: `snow_str_barricade_l${l2}`, dx: 0, dy: -8 } : undefined;
  }
  if (k === "raid_bell") {
    return l2 ? { key: `snow_str_raid_bell_l${l2}`, dx: 0, dy: -56 } : undefined;
  }

  // --- Large outdoor & clan structures (outdoorPivotOffsets) ---
  if (k.startsWith("dec_well") || k.startsWith("dec_fountain")) {
    return l2 ? { key: `snow_str_well_roofed_l${l2}`, dx: 0, dy: -40 } : undefined;
  }
  if (k.startsWith("dec_bench_park") || k.startsWith("dec_garden_bed") || k.startsWith("dec_planter_box")) {
    return l2 ? { key: `snow_str_bench_yard_l${l2}`, dx: 0, dy: 0 } : undefined;
  }
  if (k === "gate_clan" || k === "clan_hall_door") {
    return l2 ? { key: `snow_str_clan_gate_l${l2}`, dx: 0, dy: -68 } : undefined;
  }
  if (k === "watchtower") {
    return { key: `snow_str_watchtower_l${l3}`, dx: 0, dy: -142 };
  }
  if (k === "clan_pavilion") {
    return l2 ? { key: `snow_str_pavilion_l${l2}`, dx: 0, dy: -118 } : undefined;
  }
  if (k === "clan_trading_post") {
    return l2 ? { key: `snow_str_trading_post_l${l2}`, dx: 0, dy: -86 } : undefined;
  }
  if (k.startsWith("stall_booth_") || k.startsWith("stall_cart_")) {
    return { key: `snow_str_market_stall_l${l3}`, dx: 0, dy: -80 };
  }

  // --- Continuous rfx roofs & chimney ---
  if (k.includes("chimney")) {
    return l2 ? { key: `snow_str_chimney_l${l2}`, dx: 0, dy: 0 } : undefined;
  }
  if (k.startsWith("rfx_") || k.includes("gambrel") || k.includes("pyramid") || k.includes("valley") || k.includes("gable_end") || k.includes("hip_end")) {
    const icicle = snowDepth >= 0.70
      ? (k.includes("gable") ? "snow_str_icicle_verge" : k.includes("flat") ? "snow_str_icicle_parapet" : "snow_str_icicle_ridge")
      : undefined;
    if (k.includes("outer")) return { key: `snow_str_rfx_outer_l${l3}`, dx: 0, dy: 0, ...(icicle ? { icicle } : {}) };
    if (k.includes("valley")) return { key: `snow_str_rfx_valley_l${l3}`, dx: 0, dy: 0, ...(icicle ? { icicle } : {}) };
    if (k.includes("hip_end")) return l2 ? { key: `snow_str_rfx_hip_end_l${l2}`, dx: 0, dy: 0, ...(icicle ? { icicle } : {}) } : undefined;
    if (k.includes("pyramid") || k.includes("peak")) return l2 ? { key: `snow_str_rfx_pyramid_l${l2}`, dx: 0, dy: 0, ...(icicle ? { icicle } : {}) } : undefined;
    if (k.includes("gambrel") || k.includes("gam_")) return l2 ? { key: `snow_str_rfx_gambrel_l${l2}`, dx: 0, dy: 0, ...(icicle ? { icicle } : {}) } : undefined;
    if (k.includes("shed") || k.includes("shd_")) return l2 ? { key: `snow_str_rfx_shed_l${l2}`, dx: 0, dy: 0, ...(icicle ? { icicle } : {}) } : undefined;
    if (k.includes("gable")) return l2 ? { key: `snow_str_rfx_gable_end_l${l2}`, dx: 0, dy: 0, ...(icicle ? { icicle } : {}) } : undefined;
    return { key: `snow_str_rfx_outer_l${l3}`, dx: 0, dy: 0, ...(icicle ? { icicle } : {}) };
  }

  // --- Full walls, windows, doorways, fortified walls, corners, pillars ---
  if (k.includes("wall_corner")) {
    return l2 ? { key: `snow_str_corner_l${l2}`, dx: 0, dy: 0 } : undefined;
  }
  if (k.includes("pillar")) {
    return l2 ? { key: `snow_str_pillar_l${l2}`, dx: 0, dy: 0 } : undefined;
  }
  if (k.includes("wall_fort")) {
    return l2 ? { key: `snow_str_fort_${side}_l${l2}`, dx: 0, dy: 0 } : undefined;
  }
  if (k.includes("wall_window") || k.includes("window_")) {
    if (side === "se") return { key: `snow_str_window_se_l${l3}`, dx: 0, dy: 0 };
    return l2 ? { key: `snow_str_window_sw_l${l2}`, dx: 0, dy: 0 } : undefined;
  }
  if (k.includes("wall_doorway") || k.includes("wall_arched")) {
    if (side === "se") return { key: `snow_str_doorway_se_l${l3}`, dx: 0, dy: 0 };
    return l2 ? { key: `snow_str_doorway_sw_l${l2}`, dx: 0, dy: 0 } : undefined;
  }
  if (k.includes("wall")) {
    return { key: `snow_str_wall_${side}_l${l3}`, dx: 0, dy: 0 };
  }

  return undefined;
}
