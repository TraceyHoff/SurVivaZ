// @vitest-environment jsdom
// ADR-425: the map-generation window states exactly how big the map is, in numbers computed
// from the same constants worldgen uses — so the note and the world cannot drift apart
// silently. If PREVIEW, SURVEY_STRIDES or the walk speed changes, this test fails until
// menu.ts (which builds the note from those constants) is re-checked.
// ADR-585: the window is now a zoomable survey (see adr585_survey_map.test.ts); the note
// states the CURRENT survey extent (PREVIEW.width x the current stride).
import { afterEach, describe, expect, it, vi } from "vitest";
import { PREVIEW, SURVEY_STRIDES } from "@engine/world";
import { defaultDefs } from "@engine/gameplay";
import { BootUI } from "../src/menu.js";

(globalThis as { matchMedia?: unknown }).matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
let ui: BootUI | undefined;
afterEach(() => { ui?.hide(); document.body.innerHTML = ""; vi.useRealTimers(); });
const click = (name: string) => Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent === name)!.click();
const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };

describe("ADR-425: map size display in the map-generation window", () => {
  it("note shows the survey extent from PREVIEW x the default stride and the walk-across time from that extent", async () => {
    vi.useFakeTimers();
    ui = new BootUI("/");
    void ui.menu({ hostedStatic: true, defaultUrl: "", initialSeed: "424242", savedSeed: async () => undefined, mp: { probe: async () => 1 } });
    click("Singleplayer"); await flush();
    const note = document.querySelector(".preview-note")!;
    // ADR-677: the survey opens at the widest stride (the last SURVEY_STRIDES entry) —
    // the note's extent is PREVIEW.width x that stride. If the menu's default zoom
    // changes, this fails until the note (built from the same constants in menu.ts)
    // is re-checked.
    const extent = PREVIEW.width * SURVEY_STRIDES[SURVEY_STRIDES.length - 1]!;
    expect(note.textContent).toContain(`${extent} × ${extent} tiles`);
    // Human-readable scale: minutes to walk across the surveyed extent at the player walk
    // speed (movement.json walkSpeed, tiles/s). No metres-per-tile constant exists, so no metres.
    const walkMinutes = Math.max(1, Math.round(extent / defaultDefs().movement.walkSpeed / 60));
    expect(note.textContent).toContain(`about ${walkMinutes} minutes' walk across`);
    // The survey is one window on an endless world: no fixed edge.
    expect(note.textContent).toMatch(/streams on beyond/i);
    expect(note.textContent).toMatch(/no fixed edge/i);
    // ADR-585 legend: spawn points are marked on the survey. ADR-731: abandoned
    // structures are NOT — their placements are discovered in the world, so the note
    // carries no structure legend.
    expect(note.textContent).toMatch(/spawn point/i);
    expect(note.textContent).not.toMatch(/abandoned structure/i);
  });

  it("note follows the seed's framed survey and the preview still renders for a fixed seed", async () => {
    vi.useFakeTimers();
    ui = new BootUI("/");
    void ui.menu({ hostedStatic: true, defaultUrl: "", initialSeed: "424242", savedSeed: async () => undefined, mp: { probe: async () => 1 } });
    click("Singleplayer"); await flush();
    const note = document.querySelector(".preview-note")!;
    const noteBefore = note.textContent;
    const img = document.querySelector<HTMLImageElement>("[data-role=world-preview]")!;
    vi.advanceTimersByTime(100);
    expect(img.dataset["seed"]).toBe("424242");
    expect(img.src).toContain("data:image/svg+xml");
    // A different seed redraws the preview. ADR-672: the note is no longer seed-independent
    // by design — it names the chosen spawn point (position-derived) and reports the extent
    // the survey auto-framed to for that seed's points. What ADR-425 still guarantees is
    // the shape: a ladder extent, honestly labelled, with the endless-world note.
    const input = document.querySelector<HTMLInputElement>("[data-role=world-seed]")!;
    input.value = "7"; input.dispatchEvent(new Event("input"));
    vi.advanceTimersByTime(100);
    expect(img.dataset["seed"]).toBe("7");
    expect(img.src).toContain("data:image/svg+xml");
    expect(note.textContent).toMatch(/^World survey · (384|768|1536|3072|6144) × \1 tiles around the spawn area/);
    expect(note.textContent).toMatch(/no fixed edge/i);
    expect(noteBefore).toMatch(/^World survey · /);
  });
});
