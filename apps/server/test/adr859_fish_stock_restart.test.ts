import { describe, it, expect } from "vitest";
import { fishStock } from "@engine/gameplay";
import { LoopbackNetwork } from "@engine/net";
import { FISHSTOCK_BLOB, MemoryWorldStore } from "@engine/persist";
import { createGameServer } from "../src/main.js";
import { SPAWN } from "../src/game.js";

/**
 * ADR-859: the fish stock store is wired into the world save at the one server
 * construction site — a depleted body survives a shutdown + recreate on the same
 * store, and a world nobody fished writes no "fishstock" blob at all.
 */
describe("ADR-859 fish stock server wiring", () => {
  it("stock records survive a restart; an unfished world writes no blob", { timeout: 30_000 }, async () => {
    const store = new MemoryWorldStore();
    const mk = () => createGameServer({ transport: new LoopbackNetwork(11).createServer(), spawnPoints: [SPAWN], store, seed: 77, autosaveSeconds: 2, playerSaveSeconds: 1 });

    const gs1 = mk();
    expect(store.readBlob(FISHSTOCK_BLOB)).toBeUndefined();
    const t0 = gs1.world.tick;
    const fs = fishStock(gs1.world);
    fs.load([{ x: 3, y: 4, stock: 2, updatedTick: t0 }]); fs.touch(); // a body fished down to 2
    await gs1.shutdown();
    expect(store.readBlob(FISHSTOCK_BLOB)).toBeDefined(); // the saver wrote it on shutdown

    const gs2 = mk();
    expect(fishStock(gs2.world).entries).toEqual([{ x: 3, y: 4, stock: 2, updatedTick: t0 }]); // restored, not restocked
    await gs2.shutdown();

    const fresh = new MemoryWorldStore();
    const gs3 = createGameServer({ transport: new LoopbackNetwork(11).createServer(), spawnPoints: [SPAWN], store: fresh, seed: 77, autosaveSeconds: 2, playerSaveSeconds: 1 });
    await gs3.shutdown();
    expect(fresh.readBlob(FISHSTOCK_BLOB)).toBeUndefined(); // unfished: no blob, ever
  });
});
