/**
 * ADR-691: the client reports the pause menu, guide, or world map opening and closing. While
 * any of them is open the player is reading, not playing — they cannot see the world or fight
 * back — so zombies and aggressive creatures must not target them. A direct command like
 * ReadyCmd (registered + bridged, handled by installUiShieldCommands), NOT an input-queue
 * command, so it never becomes a PlayerIntent. The client re-sends on every stack change and
 * the flag is a plain set, so a lost close can never wedge a player shielded (or unshielded)
 * forever: the next open/close corrects it.
 */
import { defineCommand, type CommandDef, type CommandHandlers, type Entity, type World } from "@engine/core";
import { UiShield } from "./components.js";

export const UiShieldCmd = defineCommand("gameplay.uiShield", { open: "u8" });
export const UI_SHIELD_COMMANDS: readonly CommandDef[] = [UiShieldCmd];
export const UI_SHIELD_ENTITY_FIELDS: Readonly<Record<string, readonly string[]>> = {};

/** ADR-873: UiShield.open levels — 1 = pause menu / world map (hostiles stand down), 2 = the Guide is open
 * (hostiles stand down AND hunger, thirst and temperature stop worsening while it is read). */
export const UI_SHIELD_MENU = 1;
export const UI_SHIELD_GUIDE = 2;

/** True when `e` has the pause menu, guide, or world map open (ADR-691). */
export const isUiShielded = (world: World, e: Entity): boolean => world.isRegistered(UiShield) && world.has(e, UiShield) && (world.getField(e, UiShield, "open") ?? 0) !== 0;

/** ADR-873: the Guide itself is open (level 2) — the full shield, needs and temperature included. */
export const isGuideShielded = (world: World, e: Entity): boolean => world.isRegistered(UiShield) && world.has(e, UiShield) && (world.getField(e, UiShield, "open") ?? 0) >= UI_SHIELD_GUIDE;

/** `open`: false / 0 closes; true / 1 = pause or map shield; 2 (or more) = the Guide's full shield. */
export function setUiShield(world: World, e: Entity, open: boolean | number): void {
  const v = typeof open === "number" ? (open >= UI_SHIELD_GUIDE ? UI_SHIELD_GUIDE : open > 0 ? UI_SHIELD_MENU : 0) : open ? UI_SHIELD_MENU : 0;
  if (world.has(e, UiShield)) world.set(e, UiShield, { open: v }); else if (open) world.add(e, UiShield, { open: v });
}

export function installUiShieldCommands(world: World, handlers: CommandHandlers): void {
  handlers.on(UiShieldCmd, { handle: (v, c) => { setUiShield(world, c.actor, (v.open as number)); } });
}
