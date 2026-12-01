// @vitest-environment jsdom
/**
 * ADR-633: the targeted-piece strip is slimmed in place — one non-wrapping row (title + compact action
 * buttons) over one optional caption line (refund · why), instead of the old wrapping flex row that
 * stacked 4-5 rows tall over the base on phones. Same data-bh / data-role hooks, same click behaviour.
 */
import { describe, expect, test } from "vitest";
import { mountBuildHud, renderBuildHud } from "../src/build-hud.js";
import type { BuildMode } from "../src/build-mode.js";

function fakeBm(over: Partial<Record<string, unknown>> = {}): BuildMode {
  const bm = {
    active: true, toast: undefined, demolishMode: false, level: 0, snap: true, freePlacing: false, fineRot: 0,
    selection: { piece: 1, tier: 0, variant: 0, paint: 0 }, preview: undefined, moving: undefined, hasTools: false,
    touchPoint: { x: 0, y: 0 },
    context: {
      target: { pickup: false },
      title: "Reinforced Wall · Powered · 87%",
      refund: "Refund: 6 Wood, 2 Stone (50%)",
      actions: [
        { id: "repair", label: "Repair", hint: "R", enabled: true },
        { id: "upgrade", label: "Upgrade → Powered", hint: "U", enabled: false, why: "Not enough materials" },
        { id: "reclaim", label: "Reclaim", hint: "", enabled: true },
        { id: "demolish", label: "Demolish", hint: "Del", enabled: true, armed: false },
        { id: "move", label: "Move", hint: "M", enabled: false, why: "Something rests on it" },
      ],
    },
    ...over,
  };
  return bm as unknown as BuildMode;
}

describe("ADR-633 slim contextual strip", () => {
  test("one row holds the title and every action; refund and whys share one caption line", () => {
    const html = renderBuildHud(fakeBm(), "keyboardMouse");
    const doc = new DOMParser().parseFromString(html, "text/html");
    const strip = doc.querySelector(".bh-ctx")!; expect(strip.getAttribute("role")).toBe("menu");
    const row = strip.querySelector(".bh-row")!; expect(row).not.toBeNull();
    expect(row.querySelector(".bh-title")!.textContent).toContain("Reinforced Wall");
    expect(Array.from(row.querySelectorAll("button")).map((b) => b.getAttribute("data-bh")))
      .toEqual(["repair", "upgrade", "reclaim", "demolish", "move"]); // all actions stay in the row, in order
    const meta = strip.querySelector(".bh-meta")!; expect(meta).not.toBeNull();
    expect(meta.querySelector("[data-role=bh-refund]")!.textContent).toContain("Refund: 6 Wood");
    expect(meta.querySelector("[data-role=bh-ctx-why]")!.textContent).toContain("Not enough materials · Something rests on it");
    expect(strip.children.length).toBe(2); // row + caption, nothing else stacks
  });
  test("no caption line when there is no refund and no why", () => {
    const bm = fakeBm(); (bm as unknown as { context: { refund: string; actions: { why?: string }[] } }).context.refund = "";
    for (const a of (bm as unknown as { context: { actions: { why?: string }[] } }).context.actions) delete a.why;
    const html = renderBuildHud(bm, "keyboardMouse");
    expect(html).not.toContain("bh-meta"); expect(html).toContain("bh-row");
  });
  test("touch demolish mode keeps Confirm + Deselect in the row", () => {
    const html = renderBuildHud(fakeBm({ demolishMode: true }), "touch");
    const doc = new DOMParser().parseFromString(html, "text/html");
    const row = doc.querySelector(".bh-ctx .bh-row")!;
    expect(row.querySelector("[data-bh=demolish]")!.textContent).toContain("Confirm demolish");
    expect(row.querySelector("[data-bh=deselect]")).not.toBeNull();
  });
  test("the mounted stylesheet keeps the strip from wrapping and ellipsises the title", () => {
    const root = document.createElement("div"); document.body.append(root);
    const hud = mountBuildHud(root, { buildMode: fakeBm(), device: () => "keyboardMouse" });
    const css = Array.from(document.querySelectorAll("style")).map((s) => s.textContent).join("");
    expect(css).toContain(".bh-ctx{max-width:calc(100vw - 16px);flex-direction:column");
    expect(css).toContain(".bh-row{display:flex;align-items:center;gap:4px;flex-wrap:nowrap");
    expect(css).toContain("text-overflow:ellipsis");
    hud.destroy(); root.remove();
  });
});
