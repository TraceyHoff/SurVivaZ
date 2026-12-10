import { describe, expect, it } from "vitest";
import { loadMergedPackManifest } from "@engine/assets/node";
import { SLOT_COUNT, slotIndex } from "@engine/core";
import { coreAppearanceBinding } from "../src/character/layers.js";
import { Canvas2DRenderer } from "../src/canvas2d.js";

/**
 * ADR-711: character customization did not show on characters in the game world.
 * Root cause: the client built its paper-doll binding ONCE from the boot catalog (wear shards
 * deferred, so the catalog is empty), while mergeWearShard REPLACES registry.cosmetics as the
 * shards land — the stale binding resolved every wearable to nothing, forever. The fix rebinds
 * after shard loads (IsoView.ensureWearShards) and relies on two contracts pinned here:
 *  1. a binding resolves against the catalog it was built from — empty boot catalog: no
 *     wearable layers; full catalog: the chosen layers appear (so rebinding is sufficient);
 *  2. Canvas2DRenderer.bindGameplay merges like IsoRenderer — rebinding one binding must not
 *     wipe the others on the Xbox fallback path.
 */
describe("ADR-711 appearance binding catalog", () => {
  it("boot catalog resolves no wearable layers; the full catalog resolves the look", async () => {
    const boot = (await loadMergedPackManifest({ excludeWearShards: true })).result.registry as any;
    const full = (await loadMergedPackManifest({})).result.registry as any;
    expect(boot.cosmetics.size).toBe(0);
    expect(full.cosmetics.size).toBeGreaterThan(0);
    // A look wearing a hair style the full catalog knows (with art for the male body).
    const hair = full.cosmetics.bySlot("hair").find((w: any) => w.bodies.male) as any;
    expect(hair, "the full catalog carries hair").toBeTruthy();
    const parts = new Array(SLOT_COUNT).fill(0);
    parts[slotIndex("hair")] = hair.id;
    const look = { bodyType: 0, skinTone: 0, parts, primary: new Array(SLOT_COUNT).fill(0), secondary: new Array(SLOT_COUNT).fill(0) };
    const bootLayers = coreAppearanceBinding(boot.cosmetics).resolve(look as never, 0, {});
    const fullLayers = coreAppearanceBinding(full.cosmetics).resolve(look as never, 0, {});
    // Boot catalog: the hair choice resolves to nothing extra; full catalog: it draws.
    expect(fullLayers.length).toBeGreaterThan(bootLayers.length);
  });

  it("Canvas2DRenderer.bindGameplay merges instead of replacing", () => {
    const canvas = { width: 64, height: 64, getContext: () => null } as never;
    const r = new Canvas2DRenderer(canvas, { fillRect: () => {}, canvas: {} } as never);
    const appearance = coreAppearanceBinding({ wearables: new Map(), wearable: () => undefined, skinTones: [], hairColors: [], clothingColors: [], size: 0 } as never);
    r.bindGameplay({ appearance });
    r.bindGameplay({ buildPiece: { name: "x" } as never });
    expect((r as any).bindings.appearance).toBe(appearance);
    expect((r as any).bindings.buildPiece).toBeTruthy();
  });
});
