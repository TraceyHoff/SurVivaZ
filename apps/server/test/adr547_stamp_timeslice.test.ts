// ADR-547: ruin stamps stay time-sliced from tick 0. The ADR-382 pump (plan on chunk load,
// place <= ABANDONED_STAMP_PIECES_PER_TICK/tick) already sliced in-play stamps — but
// game.ts drained every pending stamp synchronously while world.tick < 60, so a site chunk
// loaded during the world-entry window still cost one 4-9 ms stamp ending its tick. The
// drain is removed (the boot drain stays: ADR-203 needs boot-area ruins complete before
// the first tick, and it runs once at load time). Seed 11, chunk (-8,7) is a site that
// loads after boot (found by probe: it goes pending on the first post-boot step).
// ADR-619 moved the probe site from chunk (-8,-8): that site's 5x5 footprint sat in the
// shore fade band and the distance-to-water cap grades it (heights 19-20, spread 1), so
// the strict single-level site gate now skips it and no stamp is ever planned there.
// Chunk (-8,7) held the replacement site until ADR-623: seed 11's outer south-west spawn
// point now stands at (-220.5, 243.5), ~20 tiles from that site's centre, inside the
// 96-tile building clear every start now keeps, so the site is correctly never planned.
// Chunk (-1,-17) holds a kind-27 4x6 site 246 tiles from the nearest of the twelve
// points, far outside every clear and the boot-loaded area.
// ADR-672 re-probe: the twelve points now scatter over a 2,800-tile disc, so the boot
// load (chunks around the points) completes NO site at all — every point's own 96-tile
// clear keeps its neighbourhood ruin-free and nothing else is loaded. bootPieces is
// therefore 0; the boot-area premise below is now just "nothing pending at boot".
// The (-1,-17) site stands: seed 11's nearest sampled point is ~560 tiles away.
// ADR-680 re-probe: the shared roll sequence and bench siting re-dealt seed 11's chunks —
// (-1,-17) now plans nothing (its legacy roll misses under the new sequence). Chunk
// (19,-12) holds a kind-27 6x4 site 372 tiles from the nearest of the twelve points,
// isolated from every other mapped site by several chunks on all sides.
// ADR-682 re-probe: the pad-gate retune (SITE_CHANCE 0.04, re-flattened radial factor)
// re-dealt the chunks again — (19,-12) now plans nothing. Chunk (1,-38) holds a kind-27
// 6x4 site (72 pieces) 423 tiles from the nearest spawn point, with no other mapped
// site within three chunks on any side (verified on the ADR-586 enumeration).
// ADR-684 re-probe: the 40-45% rate cut (SITE_CHANCE 0.022) re-dealt the chunks again —
// (1,-38) now plans nothing. Chunk (-6,-30) holds a kind-25 5x4 site (65 pieces) 578
// tiles from the nearest spawn point, with no other mapped site within three chunks
// on any side (verified on the ADR-586 enumeration).
// ADR-696 re-probe: the ~60% rate cut (SITE_CHANCE 0.006) re-dealt the chunks again —
// (-6,-30) now plans nothing. Chunk (-29,-11) holds a kind-27 6x4 site (73 pieces) 491
// tiles from the nearest spawn point, with no other mapped site within eight chunks
// on any side (verified on the ADR-586 enumeration).
import { describe, expect, it } from "vitest";
import { Transform } from "@engine/core";
import {
  AbandonedSite, ABANDONED_STAMP_PIECES_PER_TICK, AttachKind, BuildPiece, PieceSlot,
  drainAbandonedStamps, gameplayDefs, listSlots, pendingAbandonedStamps,
  resolveAttachment,
} from "@engine/gameplay";
import { LoopbackNetwork } from "@engine/net";
import { MemoryWorldStore } from "@engine/persist";
import { createGameServer } from "../src/main.js";

const SEED = 11;
/** Chunk (-29,-11): a site that is NOT boot-loaded, so its stamp is an in-play stamp. */
const SITE = { id: 92, x: -29 * 32 + 16, y: -11 * 32 + 16, radius: 0 };

function zOf(w: ReturnType<typeof createGameServer>["world"], e: number): number {
  return w.getField(e, PieceSlot, "z") ?? Math.round((w.getField(e, Transform, "z") ?? 0) / gameplayDefs(w).building.levelHeight);
}
/** Exact final-ruin signature: piece key, position, level, rot, tier, hp — order-insensitive. */
function ruinSig(w: ReturnType<typeof createGameServer>["world"]): string[] {
  return [...w.query([BuildPiece])].map((e) => {
    const t = w.get(e, Transform)!;
    const k = gameplayDefs(w).pieces.get(w.getField(e, BuildPiece, "type")!)?.key ?? "?";
    return `${k}@${t.x.toFixed(2)},${t.y.toFixed(2)},${zOf(w, e)},r${w.getField(e, BuildPiece, "rot")},t${w.getField(e, BuildPiece, "tier")},hp${w.getField(e, BuildPiece, "hp")}`;
  }).sort();
}
/** Loot signature over storage pieces (loot follows placement order, so this pins the stream too). */
function ruinLoot(w: ReturnType<typeof createGameServer>["world"]): string[] {
  return [...w.query([BuildPiece])].flatMap((e) => {
    const k = gameplayDefs(w).pieces.get(w.getField(e, BuildPiece, "type")!)?.key ?? "?";
    if (!(k.includes("storage") || k.includes("chest") || k === "barrel_storage" || k.includes("wardrobe"))) return [];
    const st = resolveAttachment(w, e, AttachKind.Storage);
    if (!st) return [`${k}:nostorage`];
    return listSlots(w, st).map((s) => `${k}:${s.item}:${s.count}`);
  }).sort();
}
function markerSig(w: ReturnType<typeof createGameServer>["world"]): string[] {
  return [...w.query([AbandonedSite])].map((m) =>
    `${w.getField(m, AbandonedSite, "originX")},${w.getField(m, AbandonedSite, "originY")},${w.getField(m, AbandonedSite, "width")}x${w.getField(m, AbandonedSite, "height")},k${w.getField(m, AbandonedSite, "kind")}`).sort();
}

function makeGame() {
  const net = new LoopbackNetwork(3);
  const gs = createGameServer({ transport: net.createServer(), store: new MemoryWorldStore(), seed: SEED });
  return { gs, w: gs.world };
}

describe("ruin stamps stay time-sliced from tick 0 (ADR-547)", () => {
  it("a site chunk loaded in play leaves its stamp pending after the load tick, then completes over ticks", () => {
    const { gs, w } = makeGame();
    const bootPieces = [...w.query([BuildPiece])].length;
    const bootMarkers = [...w.query([AbandonedSite])].length;
    expect(pendingAbandonedStamps(w)).toEqual([]); // nothing pending at boot (ADR-672: the boot load completes no site — see header)
    gs.chunks.setSource(SITE);
    gs.step(1 / 20); // tick 1: the site chunk loads and its stamp is planned in onLoad
    expect(pendingAbandonedStamps(w).length).toBeGreaterThan(0); // NOT drained synchronously
    expect([...w.query([BuildPiece])].length).toBe(bootPieces); // no piece of the new site placed in the load tick
    expect([...w.query([AbandonedSite])].length).toBe(bootMarkers); // marker only when the site completes
    gs.step(1 / 20); // tick 2: the postSim pump places the first slice
    const afterSlice = [...w.query([BuildPiece])].length - bootPieces;
    expect(afterSlice).toBeGreaterThan(0);
    expect(afterSlice).toBeLessThanOrEqual(ABANDONED_STAMP_PIECES_PER_TICK); // 20 pieces/tick
    let guard = 0;
    while (pendingAbandonedStamps(w).length > 0 && guard++ < 30) gs.step(1 / 20);
    expect(pendingAbandonedStamps(w)).toEqual([]);
    expect([...w.query([AbandonedSite])].length).toBe(bootMarkers + 1); // the site finished, with its marker
    expect([...w.query([BuildPiece])].length).toBeGreaterThan(bootPieces);
  });

  it("a sliced stamp ends byte-identical to the old synchronous drain (pieces + loot + markers)", () => {
    const run = (drainEachStep: boolean) => {
      const { gs, w } = makeGame();
      gs.chunks.setSource(SITE);
      for (let i = 0; i < 40; i++) { gs.step(1 / 20); if (drainEachStep) drainAbandonedStamps(w); }
      expect(pendingAbandonedStamps(w)).toEqual([]);
      return { pieces: ruinSig(w), loot: ruinLoot(w), markers: markerSig(w) };
    };
    const sliced = run(false); // ADR-547: pump only, no tick<60 drain
    const drained = run(true); // old behaviour: drain after every step while tick < 60
    expect(sliced.markers).toEqual(drained.markers);
    expect(sliced.pieces).toEqual(drained.pieces);
    expect(sliced.loot).toEqual(drained.loot);
  });
});
