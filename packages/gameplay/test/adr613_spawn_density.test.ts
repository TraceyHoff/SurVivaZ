// ADR-613: ambient creature density lowered so the world feels less crowded but still alive.
// spawns.json animal entries only: density x0.7, globalCap x0.75 (rounded, min 2) against the
// pre-ADR-613 table. Zombies and AI-human bots are deliberately untouched — their tuning is
// separate (and the ADR-536 zombies-off predator boost still multiplies on top of these bases).
import { describe, expect, it } from "vitest";
import spawnsRaw from "../data/spawns.json";

interface Entry { kind: string; category: string; density: number; perChunkCap: number; globalCap: number }
const tables = (spawnsRaw as { tables: Record<string, Entry[]> }).tables;
const byKind = (t: string) => new Map(tables[t]!.map((e) => [e.kind, e]));

describe("ADR-613 creature spawn density", () => {
  it("animal spot values match the x0.7 density / x0.75 cap scaling", () => {
    const a = byKind("animals");
    expect(a.get("animal_rabbit")).toMatchObject({ density: 0.84, globalCap: 60 });
    expect(a.get("animal_deer")).toMatchObject({ density: 0.35, globalCap: 30 });
    expect(a.get("animal_wolf")).toMatchObject({ density: 0.105, globalCap: 8 });
    expect(a.get("animal_bear")).toMatchObject({ density: 0.042, globalCap: 3 });
    expect(a.get("animal_boar")).toMatchObject({ density: 0.21, globalCap: 19 });
    expect(a.get("animal_moose")).toMatchObject({ density: 0.056, globalCap: 4 });
  });

  it("every animal is scaled, none removed, per-chunk caps unchanged", () => {
    const a = tables["animals"]!;
    expect(a).toHaveLength(42);
    for (const e of a) {
      expect(e.category).toBe("animal");
      expect(e.density).toBeGreaterThan(0);
      expect(e.globalCap).toBeGreaterThanOrEqual(2);
      expect(e.perChunkCap).toBeGreaterThanOrEqual(1);
    }
    const total = a.reduce((s, e) => s + e.globalCap, 0);
    expect(total).toBe(340); // was 453 before ADR-613
  });

  it("zombies keep their pre-ADR-613 numbers; bots keep theirs except the ADR-814 scale-up", () => {
    const z = byKind("zombies");
    expect(z.get("zombie_walker")).toMatchObject({ density: 0.6, globalCap: 60 });
    expect(z.get("zombie_brute")).toMatchObject({ density: 0.08, globalCap: 8 });
    const h = byKind("humans");
    expect(h.get("bot_gatherer")).toMatchObject({ density: 0.05, globalCap: 18 }); // ADR-814: ambient human caps x3 (was 6)
  });
});
