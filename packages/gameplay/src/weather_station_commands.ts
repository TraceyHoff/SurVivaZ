/**
 * 3-tier Barometer / Weather Station commands (definitions only, core imports only, so input.ts can
 * append them without an ESM cycle; handlers live in barometer.ts installWeatherStationCommands).
 * Append-only: registered after UI_SHIELD_COMMANDS.
 */
import { defineCommand, type CommandDef } from "@engine/core";

/** Read a placed weather station (Tier 1 Wind Sock, Tier 2 Copper Barometer, Tier 3 Powered Barometer). */
export const ReadWeatherStationCmd = defineCommand("gameplay.readWeatherStation", { target: "u32" });
export const WEATHER_STATION_COMMANDS: readonly CommandDef[] = [ReadWeatherStationCmd];
