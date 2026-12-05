import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ARTHASH_FILE, artContentHashes } from "../vite.config.js";

/** ADR-661: the build's art/hashes.json — every shipped art file by its path under art/, hashed by content. */
describe("ADR-661 art content hashes", () => {
  it("hashes every file under art/ by its bytes (stable, 12 hex), skipping the table itself", () => {
    const d = mkdtempSync(join(tmpdir(), "arthash-"));
    mkdirSync(join(d, "pack/atlases"), { recursive: true });
    writeFileSync(join(d, "pack/atlases/a.png"), "AAA"); writeFileSync(join(d, "pack/atlases/b.png"), "AAA");
    writeFileSync(join(d, "pack/manifest.json.gz"), "M"); writeFileSync(join(d, ARTHASH_FILE), "{}");
    const h = artContentHashes(d);
    expect(Object.keys(h).sort()).toEqual(["pack/atlases/a.png", "pack/atlases/b.png", "pack/manifest.json.gz"]);
    expect(h["pack/atlases/a.png"]).toMatch(/^[0-9a-f]{12}$/);
    expect(h["pack/atlases/a.png"]).toBe(h["pack/atlases/b.png"]); // same bytes, same key
    writeFileSync(join(d, "pack/atlases/b.png"), "AAB");
    expect(artContentHashes(d)["pack/atlases/b.png"]).not.toBe(h["pack/atlases/b.png"]);
    expect(artContentHashes(join(d, "missing"))).toEqual({});
  });
});
