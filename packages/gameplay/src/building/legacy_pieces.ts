import type { Entity, World } from "@engine/core";
import { BuildPiece } from "../components.js";
import type { GameDefs } from "../defs.js";

/**
 * ADR-636: pieces merged into tiered families. Saves written before the merge store the
 * retired keys' stable ids (the id lock never renumbers); on chunk load they become the
 * tiered piece at their stored tier — door_wood stored tier 1, door_metal 3, fence_picket 1,
 * fence_rail 1, fence_iron 3, garden_gate 1 — which is exactly each piece's material tier.
 * Idempotent: a converted row never matches again.
 */
const LEGACY_PIECE_KEYS: Readonly<Record<string, string>> = {
  door_wood: "door", door_metal: "door",
  fence_picket: "fence", fence_rail: "fence", fence_iron: "fence",
  garden_gate: "fence_gate",
};

export function makeLegacyPieceFix(defs: GameDefs): (world: World, e: Entity) => boolean {
  const byOldId = new Map<number, number>();
  for (const [oldKey, newKey] of Object.entries(LEGACY_PIECE_KEYS)) {
    const oldId = defs.lock.pieces[oldKey];
    if (oldId !== undefined) byOldId.set(oldId, defs.pieceId(newKey));
  }
  const wireId = defs.pieceId("barbed_wire");
  return (world, e) => {
    if (!world.isRegistered(BuildPiece) || !world.has(e, BuildPiece)) return false;
    const bp = world.get(e, BuildPiece);
    if (!bp) return false;
    const nt = byOldId.get(bp.type);
    if (nt !== undefined) { world.set(e, BuildPiece, { type: nt }); return true; }
    // barbed wire kept its key but its stored tier was the fixed tier 1; its material is metal (3)
    if (bp.type === wireId && bp.tier < 3) { world.set(e, BuildPiece, { tier: 3 }); return true; }
    return false;
  };
}
