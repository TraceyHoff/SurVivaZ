import { describe, expect, it } from "vitest";
import { World } from "@engine/core";
import { installGameplay } from "../src/index.js";
import { riverCurrentAt } from "../src/river_current.js";

describe("ADR-832 non-authority client never triggers cold region builds in riverCurrentAt", () => {
  it("skips cold network-river region builds on non-authority client worlds", () => {
    const w = new World({ seed: 1337 });
    installGameplay(w, { role: "client" });
    // Far-off cold region (3, 3): on a client without SharedWorldGenRes, riverCurrentAt must return
    // immediately without running a synchronous 1536x1536 region build on the main thread.
    const t0 = performance.now();
    const cur = riverCurrentAt(w, 4600, 4600);
    const ms = performance.now() - t0;
    expect(cur).toBeUndefined();
    expect(ms).toBeLessThan(30);
  });
});
