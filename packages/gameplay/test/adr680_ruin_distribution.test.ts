import { describe, expect, it } from "vitest";
import { ProceduralGenerator } from "@engine/world";
import * as G from "../src/index.js";

/**
 * ADR-680: abandoned structures spread out, thin out, and vary.
 *
 * Before ADR-680 the ADR-586 enumeration measured the lived complaint exactly: 8-11 sites per
 * 100 chunks within 256 tiles of the middle but 0.5-0.9 per 100 beyond 512 tiles — the strict
 * single-level gate passes ~40% of planned sites on the flat starter terrain and ~3% in the
 * wilds, so ruins clustered at the centre and the far survivors skewed to small kinds. ADR-680
 * sites origins on ADR-530 bench cores where they reach a chunk and scales the planned chance
 * by distance (radialSiteFactor), with the base rates cut (SITE_CHANCE 0.25 -> 0.11,
 * RURAL_SITE_CHANCE 0.10 -> 0.06, TOWN_CHANCE 0.18 -> 0.15, TOWN_SITE_CHANCE 0.85 -> 0.75).
 * This census pins the outcome over the real enumeration: no band is barren, the centre no
 * longer dominates, and each seed still stands a wide variety of kinds.
 */
describe("ADR-680 ruin distribution (map enumeration census)", () => {
  it("density is roughly uniform with distance, the centre is thin, kinds vary per seed", () => {
    // ADR-684: R 32 -> 48 — at the 0.022/0.012 rates the 65x65 window holds only ~35
    // sites (kinds 18-22), too few for the variety pin; the 97x97 window holds 84-108
    // sites, kinds 30-37. The innermost band (<256 tiles) can now be empty on a seed
    // (seed 42 measures 0.00 — the spawn clear plus the 0.35 centre factor), so the
    // "nowhere barren" floor applies to the bands outside the spawn disc.
    // ADR-685 (rates 0.015/0.008): the window holds 48-72 sites, kinds 20-29, and the
    // 256-512 band can also be empty on a seed (seed 1 measures 0.00 — it sits on the
    // radial factor's inner ramp), so the floor now guards bands 2-3, the far bands
    // whose barrenness was the original ADR-680 complaint.
    const R = 48; // chunks each way (97x97 chunks, ~3100 tiles across)
    for (const seed of [1, 42]) {
      const gen = new ProceduralGenerator({ seed });
      const sites = G.mapAbandonedSites(seed, (x, y) => gen.sampleAt(x, y), -R, -R, R, R);
      const bandChunks = [0, 0, 0, 0];
      for (let cy = -R; cy <= R; cy++) for (let cx = -R; cx <= R; cx++) {
        const d = Math.hypot(cx * 32 + 16, cy * 32 + 16);
        const bi = d < 256 ? 0 : d < 512 ? 1 : d < 1024 ? 2 : 3;
        bandChunks[bi] = (bandChunks[bi] ?? 0) + 1;
      }
      const bandSites = [0, 0, 0, 0];
      const kinds = new Set<number>();
      for (const s of sites) {
        kinds.add(s.kind);
        const d = Math.hypot(s.originX, s.originY);
        const bi = d < 256 ? 0 : d < 512 ? 1 : d < 1024 ? 2 : 3;
        bandSites[bi] = (bandSites[bi] ?? 0) + 1;
      }
      const per100 = bandSites.map((n, i) => (n / (bandChunks[i] ?? 1)) * 100);
      // Nowhere in the far bands is barren (the old far bands were 0.5-0.9 with the
      // centre at 8-11). ADR-684: measured band 1-3 minimum is 0.33 (seed 1 band 1).
      // ADR-685: measured band 2-3 minimum is 0.46 (seed 1 band 2).
      for (const [i, v] of per100.entries()) if (i > 1) expect(v, `seed ${seed} band ${i} density`).toBeGreaterThanOrEqual(0.25);
      // The centre no longer dominates: at most ~2.5x the far band (was ~12x).
      expect(per100[0]!, `seed ${seed} centre vs far`).toBeLessThanOrEqual(Math.max(2.5, per100[3]! * 2.5));
      // The centre is thin in absolute terms (was 8-11 per 100 chunks).
      expect(per100[0]!, `seed ${seed} centre density`).toBeLessThanOrEqual(4);
      // Variety: dozens of distinct kinds stand per seed (ADR-684 at R=48: measured 30-37;
      // ADR-685: measured 20-29).
      expect(kinds.size, `seed ${seed} distinct kinds`).toBeGreaterThanOrEqual(18);
    }
  }, 300_000);
});
