/**
 * ADR-817: Forest Fire Weather Event — Wildfire ground burn stages, burning/smoldering/charred
 * vegetation sprite mapping, flame hierarchy, and per-tile burn-out tracker.
 * All 6 wildfire atlases (gt_ff_ground, ff_trees_tall, ff_trees_huge, ff_props, ff_flames,
 * ff_atmosphere) are residency "stream" -> 0 bytes VRAM when no wildfire is active.
 */

export type WildfireGroundStage = "scorch_edge" | "front" | "burn" | "smolder" | "char" | "ash";

/** Seamless 2x2-periodic gt_ff_ground overlay key (68x52 grid, q = (tx & 1) + 2*(ty & 1)). */
export function wildfireGroundKey(stage: WildfireGroundStage, tx: number, ty: number): string {
  const q = (tx & 1) + 2 * (ty & 1);
  return `gt_ff_${stage}_q${q}`;
}

/**
 * Map a vegetation sprite key to its dedicated burning / smoldering / charred forest-fire sprite.
 * Returns undefined for non-vegetation sprites (e.g. buildings or characters).
 */
export function wildfireVegetationSprite(
  baseKey: string,
  state: "burning" | "smolder" | "charred",
): string | undefined {
  const k = baseKey.toLowerCase();
  if (k === "oak_tree" || k.startsWith("oak_tree_")) {
    return `oak_tree_${state}`;
  }
  if (k === "tree_pine" || k === "pine_tree" || k.startsWith("tree_pine_") || k.startsWith("pine_tree_")) {
    return `tree_pine_${state}`;
  }
  if (k === "tree_stump" || k.startsWith("tree_stump_")) {
    return state === "charred" ? "tree_stump_charred" : "tree_stump_smolder";
  }
  if (k === "fallen_log" || k.startsWith("fallen_log_") || k.startsWith("log_")) {
    return state === "charred" ? "fallen_log_charred" : "fallen_log_burning";
  }
  if (
    k === "tree" ||
    k.startsWith("tree_") ||
    k === "apple_tree" || k === "pear_tree" || k === "cherry_tree" ||
    k === "birch_tree" || k === "maple_tree" || k === "willow_tree"
  ) {
    return `tree_${state}`;
  }
  if (k === "bush" || k.startsWith("bush_") || k.includes("berry_bush") || k === "shrub") {
    return `bush_${state}`;
  }
  if (k === "fiber_grass" || k.startsWith("fiber_grass_") || k === "tall_grass" || k === "grass_tuft") {
    return state === "charred" ? "fiber_grass_charred" : "fiber_grass_burning";
  }
  return undefined;
}

/** True when a sprite key represents a tall tree canopy that should layer ff_crown_blaze. */
export function isWildfireCanopyKey(baseKey: string): boolean {
  const k = baseKey.toLowerCase();
  return (k === "tree" || k.includes("tree")) && !k.includes("stump") && !k.includes("log");
}

/**
 * Pick dedicated wildfire flame VFX keys from ff_flames for burning vegetation.
 * - Grass / low intensity (< 75) -> ff_brush_flame
 * - High intensity (>= 170) or strong wind (>= 0.65) -> ff_tall_tongue
 * - Mid intensity / bushes / trees -> ff_roar_cluster
 * - Tree canopies also layer ff_crown_blaze at canopy height.
 */
export function pickWildfireFlame(
  baseKey: string,
  intensity: number,
  windSpeed = 0,
): { flame: string; crown?: string } {
  const k = baseKey.toLowerCase();
  const isGrass = k.includes("grass");
  const isTree = isWildfireCanopyKey(k);
  if (isGrass || intensity < 75) {
    return { flame: "ff_brush_flame" };
  }
  const flame = intensity >= 170 || windSpeed >= 0.65 ? "ff_tall_tongue" : "ff_roar_cluster";
  return isTree ? { flame, crown: "ff_crown_blaze" } : { flame };
}

interface BurnTileEntry {
  tx: number;
  ty: number;
  stage: WildfireGroundStage;
  firstLitAt: number;
  lastLitAt: number;
  lit: boolean;
}

/**
 * Lightweight client/render tracker for per-tile wildfire ground overlays (gt_ff_ground).
 * Transitions tiles cleanly through scorch_edge -> front -> burn -> smolder -> char -> ash
 * and prunes cooled tiles so gt_ff_ground releases back to 0 bytes VRAM once the wildfire ends.
 */
export class WildfireTileTracker {
  private tiles = new Map<string, BurnTileEntry>();
  version = 0;

  get hasActive(): boolean { return this.tiles.size > 0; }
  get size(): number { return this.tiles.size; }

  stageAt(tx: number, ty: number): WildfireGroundStage | undefined {
    return this.tiles.get(`${tx},${ty}`)?.stage;
  }

  clear(): void {
    if (this.tiles.size > 0) { this.tiles.clear(); this.version++; }
  }

  update(burningTiles: readonly { tx: number; ty: number; intensity: number }[], now: number): void {
    let changed = false;
    const activeKeys = new Set<string>();
    const edgeKeys = new Set<string>();

    for (const b of burningTiles) {
      const k = `${b.tx},${b.ty}`;
      activeKeys.add(k);
      const prev = this.tiles.get(k);
      const nextStage: WildfireGroundStage =
        b.intensity <= 32 ? "smolder" :
        !prev || now - prev.firstLitAt < 4 ? "front" : "burn";
      if (!prev) {
        this.tiles.set(k, { tx: b.tx, ty: b.ty, stage: nextStage, firstLitAt: now, lastLitAt: now, lit: true });
        changed = true;
      } else {
        prev.lastLitAt = now;
        prev.lit = true;
        if (prev.stage !== nextStage) { prev.stage = nextStage; changed = true; }
      }
      // Mark immediate 4-neighbors as scorch_edge if not burning
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const nk = `${b.tx + dx},${b.ty + dy}`;
        edgeKeys.add(nk);
      }
    }

    for (const nk of edgeKeys) {
      if (activeKeys.has(nk)) continue;
      if (!this.tiles.has(nk)) {
        const [txs, tys] = nk.split(",");
        this.tiles.set(nk, { tx: Number(txs), ty: Number(tys), stage: "scorch_edge", firstLitAt: now, lastLitAt: now, lit: false });
        changed = true;
      }
    }

    // Age tiles that are no longer actively burning: smolder (0..18s) -> char (18..48s) -> ash (48..90s) -> prune
    for (const [k, e] of this.tiles) {
      if (activeKeys.has(k)) continue;
      if (e.stage === "scorch_edge" && !edgeKeys.has(k)) {
        if (now - e.lastLitAt > 20) { this.tiles.delete(k); changed = true; }
        continue;
      }
      if (e.stage === "scorch_edge") { e.lastLitAt = now; continue; }
      e.lit = false;
      const elapsed = now - e.lastLitAt;
      let next: WildfireGroundStage | null;
      if (elapsed < 18) next = "smolder";
      else if (elapsed < 48) next = "char";
      else if (elapsed < 90) next = "ash";
      else next = null;
      if (next === null) { this.tiles.delete(k); changed = true; }
      else if (e.stage !== next) { e.stage = next; changed = true; }
    }

    if (changed) this.version++;
  }
}

/** ADR-820: Fireproof non-tiered structures (tier >= 2 in pieces.json) that NEVER draw fire overlays. */
const FIREPROOF_STRUCTURES = new Set([
  "watchtower", "gate_clan", "clan_hall_door", "garage", "shipyard", "claim_totem", "raid_bell",
  "furnace", "anvil", "fireplace", "wood_stove", "market_counter", "curing_box", "cold_store",
  "bear_trap", "arrow_turret", "bolt_turret", "flame_turret", "large_chest", "lantern",
  "window_glass", "window_bars",
]);

/**
 * ADR-820: Map a flammable base piece (strictly Tier 0 twig or Tier 1 wood per fire.json
 * flammableTiers: [0, 1]) to its dedicated fs_* wildfire overlay sprite key.
 * Returns null for stone tier or higher (tier >= 2), fireproof structures, or non-piece sprites.
 */
export function fireStructOverlayKey(spriteOrPieceKey: string, rot = 0, tier?: number): string | null {
  if (tier !== undefined && tier >= 2) return null;
  const raw = spriteOrPieceKey.toLowerCase();
  // Enforce tier < 2 from sprite keys carrying _t<N> (e.g. bld_wall_t2..t5, rfx_*_t2..t5)
  const tm = raw.match(/_t(\d+)(?:$|_)/);
  if (tm && Number(tm[1]) >= 2) return null;
  if (raw.includes("stone") || raw.includes("metal") || raw.includes("reinforced") || raw.includes("powered")) return null;

  // Normalize sprite key (bld_wall_t1 / wall_twig -> wall)
  const baseKey = raw
    .replace(/^bld_/, "")
    .replace(/_t[01]$/, "")
    .replace(/_twig$/, "")
    .replace(/_wood$/, "");

  if (FIREPROOF_STRUCTURES.has(raw) || FIREPROOF_STRUCTURES.has(baseKey)) return null;

  const r = ((rot % 4) + 4) % 4;
  const r01 = (r === 1 || r === 3) ? "r1" : "r0";

  // Walls & vertical openings
  if (baseKey === "wall" || baseKey === "wall_fortified") return `fs_wall_${r01}`;
  if (baseKey === "wall_window" || baseKey === "window_shutters" || baseKey === "window_planter") return `fs_wall_win_${r01}`;
  if (baseKey === "wall_doorway" || baseKey === "wall_arched" || baseKey === "door" || raw === "door_wood") return `fs_wall_door_${r01}`;
  if (baseKey === "pillar" || baseKey.startsWith("wall_corner") || baseKey === "ladder") return "fs_pillar";

  // Decks, low walls, fences & ramps
  if (baseKey === "wall_low" || baseKey.startsWith("fence") || baseKey === "barbed_wire" || baseKey === "barricade_spiked") return "fs_wall_low";
  if (baseKey === "floor_hatch_frame" || baseKey === "floor_stairwell" || baseKey === "shaft_hatch" || raw === "hatch_wood") return "fs_deck_open";
  if (baseKey === "foundation_triangle" || baseKey === "floor_triangle") return "fs_deck_tri";
  if (baseKey === "foundation_ramp" || baseKey === "foundation_steps") return "fs_ramp";
  if (baseKey.startsWith("foundation") || baseKey.startsWith("floor") || baseKey === "dock" || baseKey === "spike_trap" || baseKey === "stall_blanket") return "fs_deck_sq";

  // Roofs (modular + rfx continuous roofs)
  if (baseKey === "roof_flat" || baseKey === "roof_chimney") return "fs_roof_flat";
  if (baseKey === "roof_slope" || baseKey === "roof_shed" || baseKey.startsWith("rfx_shd")) return (r === 1 || r === 2) ? "fs_roof_slope_r1" : "fs_roof_slope_r0";
  if (baseKey.startsWith("roof_") || baseKey.startsWith("rfx_")) return "fs_roof_hip";

  // Stairs & flammable larger structures
  if (baseKey === "stairs") return "fs_stairs";
  if (baseKey.startsWith("stall_booth") || baseKey.startsWith("stall_cart")) return "fs_stall_booth";
  if (baseKey === "clan_pavilion") return "fs_pavilion";

  return null;
}

export type FireStructAnim = "scorch" | "burn" | "char";

/**
 * ADR-820: Select animation state for a flammable BuildPiece's fs_* overlay:
 * - lit === 1 && intensity < 96 -> "scorch"
 * - lit === 1 && intensity >= 96 -> "burn" (3-frame animated flames @ 7 fps)
 * - lit === 0 && wasBurned && hpRatio < 0.5 -> "char"
 */
export function fireStructAnimState(
  lit: number,
  intensity: number,
  hpRatio = 1,
  wasBurned = false,
): FireStructAnim | null {
  if (lit) return intensity >= 96 ? "burn" : "scorch";
  if (wasBurned && hpRatio < 0.5) return "char";
  return null;
}
