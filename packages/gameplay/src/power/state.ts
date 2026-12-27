/** ADR-590: power state helpers with no system imports (placePiece calls addPowerState; keeps building/place.ts cycle-free). */
import type { Entity, World } from "@engine/core";
import { Power, PoweredRoom, PowerInfo, PowerStore, Thermostat } from "../components.js";
import type { PowerSpec } from "./data.js";

/** Give a newly placed powered piece its grid state (placePiece, authority). Switch defaults on; stores start empty. */
export function addPowerState(world: World, e: Entity, spec: PowerSpec): void {
  if (!world.has(e, Power)) world.add(e, Power, { on: 1, powered: 0, active: 0, level: 0, supply: 0, demand: 0 });
  if ((spec.store || spec.kind === "fuel") && !world.has(e, PowerStore)) world.add(e, PowerStore, { stored: 0, fuel: 0 });
  // ADR-596: sources and batteries carry the networked readout (own output, why, bank totals)
  if ((spec.role === "source" || spec.role === "battery") && world.isRegistered(PowerInfo) && !world.has(e, PowerInfo)) world.add(e, PowerInfo, { out: 0, inW: 0, why: 0, stored: 0, gStored: 0, gCap: 0, gIn: 0, gOut: 0, cold: 0 });
  // ADR-596: the powered building tier carries its interior temperature (the grid eases it; NaN = not sampled yet)
  if (spec.room && world.isRegistered(PoweredRoom) && !world.has(e, PoweredRoom)) world.add(e, PoweredRoom, { tempC: Number.NaN });
  if (spec.thermostat && world.isRegistered(Thermostat) && !world.has(e, Thermostat)) world.add(e, Thermostat, { targetF: spec.thermostat.defaultF });
}
