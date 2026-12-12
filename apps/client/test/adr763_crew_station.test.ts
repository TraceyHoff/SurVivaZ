// @vitest-environment jsdom
/**
 * ADR-763: the Crew Station roster — opening the worker panel at a crew_board lists the player's
 * hired AI humans (nearest first) and Manage opens the usual per-worker page (jobs / release)
 * with a way back to the roster. Crew beyond the 40-tile order range are listed but not orderable.
 */
import { beforeEach, describe, expect, test } from "vitest";
import { installPermissions, Membership, PlayerId, Transform, World, type Entity } from "@engine/core";
import * as G from "@engine/gameplay";
import { GameMenus } from "../src/game-menus.js";

function setup() {
  const w = new World({ seed: 1, maxEntities: 1 << 12 }); G.installGameplay(w, {}); installPermissions(w); G.installEconomy(w); G.installCraftQueue(w);
  const names = G.playerNames(w);
  const mk = (pid: number, name: string, x = 0): Entity => { const p = G.spawnPlayer(w, { x, y: 0, maxWeight: 0, clientId: pid }); w.add(p, PlayerId, { id: pid }).add(p, Membership, { partyId: 0, clanId: 0 }); names.set(pid, name); return p; };
  const me = mk(7, "Ada");
  const hire = (bot: Entity): void => { const v = G.workerView(w, me, bot)!; G.addItem(w, me, v.wantedItem, Math.max(1, v.hireCost)); expect(G.hireWorker(w, me, bot)).toBe(G.WorkerFail.None); };
  const sent: G.MenuIntent[] = [];
  const menus = new GameMenus({ root: document.getElementById("game-root")!, onQuit: () => {}, pollGamepads: false, gameplay: { ctx: () => ({ world: w, player: me, names }), send: (i) => { sent.push(i); return true; } } });
  return { w, me, menus, mk, hire, sent };
}
const q = (sel: string): HTMLElement | null => document.querySelector<HTMLElement>(sel);
const panelText = (): string => document.querySelector("[data-menu=worker]")?.textContent ?? "";

beforeEach(() => { document.head.innerHTML = ""; document.body.innerHTML = `<div id="game-root"><canvas id="game"></canvas></div>`; localStorage.clear(); (globalThis as { matchMedia?: unknown }).matchMedia = () => ({ matches: false }); });

describe("ADR-763 Crew Station roster", () => {
  test("empty roster explains hiring; hired crew appear with job + distance and Manage opens their page", () => {
    const { w, menus, mk, hire } = setup();
    const bot = mk(9, "Boris", 1); G.setAiHumanPredicate(w, (e) => e === bot); G.ensureWorker(w, bot);
    menus.openCrewStation();
    expect(panelText()).toContain("Your crew");
    expect(panelText()).toContain("No AI humans work for you yet");
    hire(bot);
    menus.openCrewStation();
    const manage = q(`[data-key="crew-manage-${bot}"]`) as HTMLButtonElement;
    expect(manage).toBeTruthy();
    expect(manage.disabled).toBe(false);
    expect(manage.textContent).toContain("Boris");
    manage.click();
    expect(panelText()).toContain("Job:");
    expect(q('[data-key="crew-back"]')).toBeTruthy(); // back to the roster
    expect(q('[data-key="worker-dismiss"]')).toBeTruthy(); // release lives on the member page
    q('[data-key="crew-back"]')!.click();
    expect(q(`[data-key="crew-manage-${bot}"]`)).toBeTruthy();
    menus.destroy();
  });

  test("crew beyond the 40-tile order range are listed with Manage disabled", () => {
    const { w, menus, mk, hire } = setup();
    const far = mk(11, "Farrah", 1); G.setAiHumanPredicate(w, (e) => e === far); G.ensureWorker(w, far);
    hire(far); // hired up close…
    w.set(far, Transform, { x: 100 }); // …then far away (teleport stands in for the walk)
    menus.openCrewStation();
    const manage = q(`[data-key="crew-manage-${far}"]`) as HTMLButtonElement;
    expect(manage).toBeTruthy();
    expect(manage.disabled).toBe(true);
    expect(manage.dataset["tip"]).toContain("40 tiles");
    menus.destroy();
  });

  test("opening a worker directly (Interact) does not show the roster or the back row", () => {
    const { w, menus, mk, hire } = setup();
    const bot = mk(9, "Boris", 1); G.setAiHumanPredicate(w, (e) => e === bot); G.ensureWorker(w, bot);
    hire(bot);
    menus.openWorker(bot);
    expect(panelText()).toContain("Job:");
    expect(q('[data-key="crew-back"]')).toBeNull();
    expect(q(`[data-key="crew-manage-${bot}"]`)).toBeNull();
    menus.destroy();
  });
});
