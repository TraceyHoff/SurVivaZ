/**
 * ADR-868 (W8): the barometer — a craftable instrument that reads the weather field at the
 * player's position: the cell's pressure tendency (from its bounded history ring) plus an
 * outlook built from REAL scheduled state — the current spell's remaining span and any front
 * already in flight toward the cell — presented as ranges, never exact minutes. Reading is an
 * ordinary item Use (the inventory / hotbar use path every input method already shares);
 * barometerSystem answers it on the authority and emits BarometerRead, which the server
 * bridges to the owning client; the client composes the text with barometerText.
 */
import { entityIndex, timeOfDay, Transform, type Entity, type World } from "@engine/core";
import { gameplayDefs, isAuthority } from "./config.js";
import { IntentAction, PlayerIntent } from "./components.js";
import { slotItem } from "./inventory.js";
import { BarometerRead, emit } from "./events.js";
import { ToolKind } from "./defs.js";
import { cellCoordsAt, ensureCell, pressureTendency, Tendency, weatherRegionsOf } from "./weather_field.js";

/** Wire codes: 255 = "none" for frontKind / dir / spellSpan (pinned weather has no span). */
export const NONE = 255;
export interface BarometerReading { tendency: number; frontKind: number; dir: number; span: number; spellKind: number; spellSpan: number }

const KIND_NAME = ["clear skies", "rain", "a storm", "snow", "fog", "overcast skies", "heat", "a blizzard", "wind", "a cold snap", "heat lightning"];
/** 8-point compass names for a world atan2 angle (+x east, +y south, north up-centre). */
const DIR_NAME = ["east", "south-east", "south", "south-west", "west", "north-west", "north", "north-east"];
/** Span buckets (of game hours): 0 <1h, 1 <3h, 2 <8h, 3 longer. Arrival phrasing vs remaining phrasing. */
const ARRIVE_TEXT = ["within the hour", "within a few hours", "within much of a day", "a day or more out"];
const REMAIN_TEXT = ["less than another hour", "another hour or two", "several more hours", "a good while yet"];

function spanBucket(world: World, ticks: number): number {
  const dayTicks = timeOfDay(world).dayLengthTicks;
  const hours = dayTicks > 0 ? (ticks * 24) / dayTicks : ticks / 72000;
  return hours < 1 ? 0 : hours < 3 ? 1 : hours < 8 ? 2 : 3;
}
const dirCode = (angle: number): number => Math.round((((angle % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) / (Math.PI / 4)) % 8;

/** The reading for a position: tendency of the containing cell + its scheduled outlook. */
export function barometerReading(world: World, x: number, y: number): BarometerReading {
  const regions = weatherRegionsOf(gameplayDefs(world).environment);
  const { cx, cy } = cellCoordsAt(regions, x, y);
  const cell = ensureCell(world, cx, cy, regions, true);
  const out: BarometerReading = {
    tendency: pressureTendency(world, cell, regions),
    frontKind: NONE, dir: NONE, span: 0,
    spellKind: cell.live.kind,
    spellSpan: cell.live.endsAtTick === 0xffffffff ? NONE : spanBucket(world, Math.max(0, cell.live.endsAtTick - world.tick)),
  };
  const fr = cell.pendingFront;
  if (fr) {
    out.frontKind = fr.kind;
    out.dir = dirCode(fr.fromDir);
    // A front lands only when the current spell ends, so the wait is the later of the two.
    out.span = spanBucket(world, Math.max(0, Math.max(fr.arriveTick, cell.live.endsAtTick) - world.tick));
  }
  return out;
}

/** The plain-language readout (the client toasts this; tests pin its shape). */
export function barometerText(r: BarometerReading): string {
  const tendency = r.tendency === Tendency.Rising ? "The needle is rising."
    : r.tendency === Tendency.FallingFast ? "The needle is falling fast."
    : r.tendency === Tendency.Falling ? "The needle is falling."
    : "The needle is steady.";
  let outlook: string;
  if (r.frontKind !== NONE) {
    outlook = `${cap(KIND_NAME[r.frontKind] ?? "a change")} is moving in from the ${DIR_NAME[r.dir] ?? "somewhere"} — expect it ${ARRIVE_TEXT[r.span] ?? ARRIVE_TEXT[3]}.`;
  } else if (r.spellSpan === NONE) {
    outlook = "The weather is set and holding.";
  } else if (r.tendency === Tendency.Falling || r.tendency === Tendency.FallingFast) {
    outlook = `${cap(KIND_NAME[r.spellKind] ?? "This weather")} for ${REMAIN_TEXT[r.spellSpan] ?? REMAIN_TEXT[3]} — and the pressure says it is likely to turn.`;
  } else if (r.tendency === Tendency.Rising) {
    outlook = `${cap(KIND_NAME[r.spellKind] ?? "This weather")} for ${REMAIN_TEXT[r.spellSpan] ?? REMAIN_TEXT[3]} — fair weather is likely to hold.`;
  } else {
    outlook = `${cap(KIND_NAME[r.spellKind] ?? "This weather")} for ${REMAIN_TEXT[r.spellSpan] ?? REMAIN_TEXT[3]}.`;
  }
  return `${tendency} ${outlook}`;
}
const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

const READ_COOLDOWN_TICKS = 20;
const nextRead = new WeakMap<World, Map<Entity, number>>();

/** Answer barometer Use intents (authority): read at the user's position, emit BarometerRead. */
export function barometerSystem(world: World): void {
  if (!isAuthority(world) || world.isReplaying) return;
  const defs = gameplayDefs(world);
  const intent = world.store(PlayerIntent);
  let ready = nextRead.get(world); if (!ready) nextRead.set(world, (ready = new Map()));
  for (const e of world.query([PlayerIntent, Transform])) {
    const s = intent.slot(entityIndex(e));
    if (intent.data.action[s] !== IntentAction.Use) continue;
    const slot = intent.data.slot[s]!;
    if (slot < 0) continue;
    const { item } = slotItem(world, e, slot);
    if (defs.items.get(item)?.tool?.kind !== ToolKind.Barometer) continue;
    if (world.tick < (ready.get(e) ?? 0)) continue;
    ready.set(e, world.tick + READ_COOLDOWN_TICKS);
    const tf = world.get(e, Transform)!;
    emit(world, BarometerRead, { entity: e, ...barometerReading(world, tf.x, tf.y) });
  }
}
