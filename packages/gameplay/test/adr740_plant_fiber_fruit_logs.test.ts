/**
 * ADR-740: every plant gives fiber; fruit trees give logs (wood).
 * User ruling 2026-12-11: "all plants give fiber and fruit trees should give logs as well."
 * Fiber joins each flora node's yields at the house rate (1 @ 0.2, the tree / berry-bush
 * precedent); fruit trees additionally yield wood 2-3 guaranteed, like a small tree.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

interface Yield { item: string; min: number; max: number; chance: number }
interface Node { key: string; yields: Yield[] }

const data = JSON.parse(readFileSync(fileURLToPath(new URL("../data/resources.json", import.meta.url)), "utf8")) as { resources: Node[] };
const byKey = new Map(data.resources.map((r) => [r.key, r]));

/** Not plants: minerals, deposits, animal remains, water life, treasure, debris piles. */
const NON_FLORA = new Set(["loose_rocks", "sand_dune", "clay_deposit", "boulder", "copper_vein", "tin_vein",
  "iron_vein", "coal_seam", "animal_carcass", "beehive", "salt_flat", "node_peat_mound", "node_highland_outcrop", "node_sulfur_crust", "rubble_pile", "saltpeter_deposit",
  "sulfur_vent", "galena_vein", "oil_seep", "chromite_vein", "fish_shoal", "sunken_cache"]);
const FRUIT_TREES = ["apple_tree", "pear_tree", "cherry_tree", "orange_tree", "peach_tree"];

describe("ADR-740 plant fiber + fruit-tree logs", () => {
  it("every flora node yields fiber", () => {
    const missing = data.resources.filter((r) => !NON_FLORA.has(r.key) && !r.yields.some((y) => y.item === "fiber")).map((r) => r.key);
    expect(missing).toEqual([]);
  });
  it("non-flora nodes did not gain fiber", () => {
    const gained = data.resources.filter((r) => NON_FLORA.has(r.key) && r.yields.some((y) => y.item === "fiber")).map((r) => r.key);
    expect(gained).toEqual([]);
  });
  it("fruit trees yield logs (wood) alongside their fruit", () => {
    for (const key of FRUIT_TREES) {
      const wood = byKey.get(key)?.yields.find((y) => y.item === "wood");
      expect(wood, key).toBeDefined();
      expect(wood!.chance).toBe(1);
      expect(wood!.min).toBeGreaterThanOrEqual(2);
    }
  });
  it("appended yields never displace the primary (first) yield — bare-hands and tier bonus read it", () => {
    expect(byKey.get("apple_tree")?.yields[0]?.item).toBe("apple");
    expect(byKey.get("crop_wheat")?.yields[0]?.item).toBe("wheat");
    expect(byKey.get("berry_bush")?.yields[0]?.item).toBe("berries");
  });
});
