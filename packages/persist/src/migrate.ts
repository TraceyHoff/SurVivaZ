import { fieldLength, fieldType, schemaHash, type ComponentStore, type FieldType, type Schema, type World } from "@engine/core";
import { CHUNK_AREA } from "@engine/world";

/**
 * Schema migration "fields added since": a save written before `fields` existed on component `component` (by
 * name) carries the schema hash of the current schema minus those fields. Persist then decodes it with that old
 * layout and fills the added fields with 0 (every element). Field order is the schema's key order, so added
 * fields may sit anywhere; the rest must keep their order and types.
 */
export interface AddedFields {
  component: string; fields: readonly string[];
  /** Array fields that were NARROWER in the old layout: name -> old element count (ADR-098). Old elements are copied
   *  in order and the tail is zero-filled. May be combined with `fields` (a save that predates both). */
  grown?: Readonly<Record<string, number>>;
  /** Scalar fields whose DEFAULT changed since the old layout: name -> old default. The schema hash includes
   *  defaults, so a migration that also changed a default must name the old one or it never matches a real save. */
  oldDefaults?: Readonly<Record<string, number>>;
  /** Scalar fields whose TYPE widened since the old layout: name -> old type (ADR-411: TerrainEdit.dig i8 -> i16).
   *  Old values are extended into the wider field (signed old types sign-extend, unsigned zero-extend). */
  widened?: Readonly<Record<string, FieldType>>;
}
/** core Slot.crafterId on gameplay's slot containers (4b8b28d): 0 = no crafter. */
export const CRAFTER_ID_MIGRATIONS: readonly AddedFields[] = [
  { component: "Inventory", fields: ["crafterId"] },
  { component: "Container", fields: ["crafterId"] },
];
/** core Appearance.version (a287243): saves from 81cdf46 lack it; 0 = first version. (Such saves also predate skinScheme.) */
export const APPEARANCE_VERSION_MIGRATION: AddedFields = { component: "Appearance", fields: ["version", "skinScheme"] };
/** ADR-098: Container arrays grew 24 -> 96 slots (slotCount stays per-instance). Old rows zero-pad the tail. */
const C24 = { items: 24, counts: 24, createdTick: 24, durability: 24, crafterId: 24 } as const;
export const CONTAINER_96_MIGRATIONS: readonly AddedFields[] = [
  { component: "Container", fields: [], grown: C24 },
  { component: "Container", fields: ["crafterId"], grown: C24 },
];
/** Player Inventory grew 16 -> 24 slots (16 pack + 8 hotbar, hotbar stored after the pack). Old rows zero-pad the
 * tail, so every old item lands in the pack and the hotbar starts empty — the player re-assigns it. */
const I16 = { items: 16, counts: 16, createdTick: 16, durability: 16, crafterId: 16 } as const;
/** slotCount's default moved with INVENTORY_SLOTS (16 -> 24), so the old hash carries default 16. */
export const INVENTORY_24_MIGRATIONS: readonly AddedFields[] = [
  { component: "Inventory", fields: [], grown: I16, oldDefaults: { slotCount: 16 } },
  { component: "Inventory", fields: ["crafterId"], grown: I16, oldDefaults: { slotCount: 16 } },
];
/** ADR-137: Appearance gained the "hands" wear slot (WEARABLE_SLOTS 8 -> 9). Old rows zero-pad it (no hands part, palette 0). */
const A8 = { parts: 8, primary: 8, secondary: 8 } as const;
export const APPEARANCE_HANDS_MIGRATIONS: readonly AddedFields[] = [
  { component: "Appearance", fields: ["skinScheme"], grown: A8 },
  { component: "Appearance", fields: ["version", "skinScheme"], grown: A8 },
];
/**
 * ADR-245: Appearance gained skinScheme (skin palette of skinTone). Every row saved before it zero-fills to 0 = the
 * legacy 12-tone palette; core migrateSkinTone remaps it on load (persistence: chunk decode + restorePlayer).
 */
export const APPEARANCE_SKIN_SCHEME_MIGRATION: AddedFields = { component: "Appearance", fields: ["skinScheme"] };
/** ADR-209: Progression gained per-tree xp / level / points (tver 0 = legacy global pool; gameplay converts it on load). */
export const PROGRESSION_TREES_MIGRATION: AddedFields = { component: "Progression", fields: ["tver", "txp", "tlevel", "tpoints"] };
/** ADR-238: LootBag gained spawnTick / kind / emptiedTick (0 = legacy: spawn derived from despawnAtTick, label inferred). */
export const LOOTBAG_DESPAWN_MIGRATION: AddedFields = { component: "LootBag", fields: ["spawnTick", "kind", "emptiedTick"] };
/** Task 22: WorldRules gained aiHumans (0 = legacy: AI humans on, the default). */
export const WORLD_RULES_AI_HUMANS_MIGRATION: AddedFields = { component: "WorldRules", fields: ["aiHumans"] };
/** ADR-535: WorldRules gained zombies (1 = on, the default; a save predating the field loads with zombies on —
 *  the value comes from the save meta, which has no zombies key on old saves, so game.ts falls back to on).
 *  Two entries: saves written after aiHumans (Task 22) but before zombies, and saves predating both. */
export const WORLD_RULES_ZOMBIES_MIGRATIONS: readonly AddedFields[] = [
  { component: "WorldRules", fields: ["zombies"] },
  { component: "WorldRules", fields: ["aiHumans", "zombies"] },
];
/** ADR-580: WorldRules gained creative (0 = off, the default and the legacy value: Creative is opt-in, so a
 *  save predating the field loads as a survival world — the rule comes from the save meta, which has no
 *  creative key on old saves, and game.ts falls back to off). Three entries: saves written after zombies,
 *  saves written after aiHumans but before zombies, and saves predating both. */
export const WORLD_RULES_CREATIVE_MIGRATIONS: readonly AddedFields[] = [
  { component: "WorldRules", fields: ["creative"] },
  { component: "WorldRules", fields: ["zombies", "creative"] },
  { component: "WorldRules", fields: ["aiHumans", "zombies", "creative"] },
];
/** ADR-720: WorldRules gained hardcore (0 = off, the default and the legacy value: hardcore is opt-in, so a
 *  save predating the field loads as a normal world - the rule comes from the save meta, which has no
 *  hardcore key on old saves, and game.ts falls back to off). Four entries: saves written after creative,
 *  after zombies, after aiHumans, and saves predating all three. */
/** ADR-715: Crop gained soilHealth / lastKind (defaults 100 / 0: legacy soil is full-health, no last kind).
 *  Two entries: saves after ADR-287's fertilizer field, and saves predating both. */
export const CROP_SOIL_MIGRATIONS: readonly AddedFields[] = [
  { component: "Crop", fields: ["soilHealth", "lastKind"] },
  { component: "Crop", fields: ["fertilizerUntilTick", "soilHealth", "lastKind"] },
];
/** ADR-793: Crop gained vigor (0 = a fresh seed line: legacy plots start unproven, neither
 *  scarred nor strong). Three entries, one per older layout era (post-soil, post-fertilizer,
 *  and predating both), mirroring CROP_SOIL_MIGRATIONS. */
export const CROP_VIGOR_MIGRATIONS: readonly AddedFields[] = [
  { component: "Crop", fields: ["vigor"] },
  { component: "Crop", fields: ["soilHealth", "lastKind", "vigor"] },
  { component: "Crop", fields: ["fertilizerUntilTick", "soilHealth", "lastKind", "vigor"] },
];
/** ADR-793: GrownPlant gained vigor (0 = no line: legacy ripe plants harvest at base yield). */
export const GROWNPLANT_VIGOR_MIGRATION: AddedFields = { component: "GrownPlant", fields: ["vigor"] };
/** ADR-714: Inventory / Container gained the per-slot quality array (0 = standard: legacy items are
 *  standard). The matcher tries entries independently, so every older era needs its own combined
 *  entry: post-crafterId, pre-crafterId, and both pre-widening layouts (ADR-098 / Task 9) — a save
 *  predating quality AND the widening matches nothing without the combined grown entries. */
export const QUALITY_MIGRATIONS: readonly AddedFields[] = [
  { component: "Inventory", fields: ["quality"] },
  { component: "Inventory", fields: ["crafterId", "quality"] },
  { component: "Inventory", fields: ["quality"], grown: I16, oldDefaults: { slotCount: 16 } },
  { component: "Inventory", fields: ["crafterId", "quality"], grown: I16, oldDefaults: { slotCount: 16 } },
  { component: "Container", fields: ["quality"] },
  { component: "Container", fields: ["crafterId", "quality"] },
  { component: "Container", fields: ["quality"], grown: C24 },
  { component: "Container", fields: ["crafterId", "quality"], grown: C24 },
];
export const WORLD_RULES_HARDCORE_MIGRATIONS: readonly AddedFields[] = [
  { component: "WorldRules", fields: ["hardcore"] },
  { component: "WorldRules", fields: ["creative", "hardcore"] },
  { component: "WorldRules", fields: ["zombies", "creative", "hardcore"] },
  { component: "WorldRules", fields: ["aiHumans", "zombies", "creative", "hardcore"] },
];
/** Task 31: Diseases gained careTicks (0 = legacy: no care-cure progress yet). */
export const DISEASES_CARE_TICKS_MIGRATION: AddedFields = { component: "Diseases", fields: ["careTicks"] };
/** ADR-280: infection clock rate; zero-filled legacy values are interpreted as the standard 20Hz. */
export const DISEASES_INFECTION_CLOCK_MIGRATIONS: readonly AddedFields[] = [
  { component: "Diseases", fields: ["infectionHz"] },
  { component: "Diseases", fields: ["careTicks", "infectionHz"] },
];
/** ADR-811: Diseases gained immersionTicks (0 = legacy: no prolonged-immersion progress yet), one
 * entry per prior layout era (current, pre-infectionHz, pre-careTicks). */
export const DISEASES_IMMERSION_MIGRATIONS: readonly AddedFields[] = [
  { component: "Diseases", fields: ["immersionTicks"] },
  { component: "Diseases", fields: ["immersionTicks", "infectionHz"] },
  { component: "Diseases", fields: ["immersionTicks", "careTicks", "infectionHz"] },
];
/** ADR-287: finite fertilizer timer; legacy fertilized flags receive one dose in gameplay. */
export const CROP_FERTILIZER_MIGRATION: AddedFields = { component: "Crop", fields: ["fertilizerUntilTick"] };
/** ADR-411: TerrainEdit.dig widened i8 -> i16 (the shovel's ±300-level range does not fit a byte); old values
 *  sign-extend, so a dug -5 stays -5 instead of becoming 251. */
export const TERRAIN_EDIT_WIDEN_MIGRATION: AddedFields = { component: "TerrainEdit", fields: [], widened: { dig: "i8" } };
/** ADR-707: Well.level widened u8 -> u16 for the large water tanks (480 / 960 sips). Old values zero-extend. */
export const WELL_LEVEL_WIDEN_MIGRATION: AddedFields = { component: "Well", fields: [], widened: { level: "u8" } };
/** ADR-519: Vehicle gained paint (0 = unpainted; gameplay's vehicleSystem assigns a pick on the next tick). */
export const VEHICLE_PAINT_MIGRATION: AddedFields = { component: "Vehicle", fields: ["paint"] };
export const DEFAULT_MIGRATIONS: readonly AddedFields[] = [VEHICLE_PAINT_MIGRATION, ...CRAFTER_ID_MIGRATIONS, APPEARANCE_VERSION_MIGRATION, ...CONTAINER_96_MIGRATIONS, ...INVENTORY_24_MIGRATIONS, ...APPEARANCE_HANDS_MIGRATIONS, APPEARANCE_SKIN_SCHEME_MIGRATION, PROGRESSION_TREES_MIGRATION, LOOTBAG_DESPAWN_MIGRATION, WORLD_RULES_AI_HUMANS_MIGRATION, ...WORLD_RULES_ZOMBIES_MIGRATIONS, ...WORLD_RULES_CREATIVE_MIGRATIONS, ...WORLD_RULES_HARDCORE_MIGRATIONS, ...QUALITY_MIGRATIONS, ...CROP_SOIL_MIGRATIONS, ...CROP_VIGOR_MIGRATIONS, GROWNPLANT_VIGOR_MIGRATION, DISEASES_CARE_TICKS_MIGRATION, ...DISEASES_INFECTION_CLOCK_MIGRATIONS, ...DISEASES_IMMERSION_MIGRATIONS, CROP_FERTILIZER_MIGRATION, TERRAIN_EDIT_WIDEN_MIGRATION, WELL_LEVEL_WIDEN_MIGRATION];

const BYTES: Record<FieldType, number> = { f32: 4, f64: 8, i8: 1, u8: 1, i16: 2, u16: 2, i32: 4, u32: 4 };
export const oldSchemaOf = (s: Schema, added: readonly string[], grown: Readonly<Record<string, number>> = {}, oldDefaults: Readonly<Record<string, number>> = {}, widened: Readonly<Record<string, FieldType>> = {}): Schema =>
  Object.fromEntries(Object.entries(s).filter(([k]) => !added.includes(k)).map(([k, v]) => {
    let out = k in grown && typeof v === "object" ? { ...v, length: grown[k]! } : v;
    if (k in widened) out = typeof out === "string" ? widened[k]! : { ...out, type: widened[k]! };
    if (k in oldDefaults) out = typeof out === "string" ? { type: out, default: oldDefaults[k]! } : { ...out, default: oldDefaults[k]! };
    return [k, out];
  })) as Schema;
/** Per field of the CURRENT schema: byte size now, byte size in the old record (0 = added), and whether it is added.
 *  `signExtend` marks a widened field whose old type was signed: the new high bytes copy the old sign bit. */
export interface FieldPlan { fields: { bytes: number; oldBytes: number; added: boolean; signExtend?: boolean }[]; oldSize: number; newSize: number }
/** The migration that explains stored hash `h` for `store`, if any. */
export function planFor(store: ComponentStore, h: number, migrations: readonly AddedFields[]): FieldPlan | undefined {
  for (const m of migrations) {
    const grown = m.grown ?? {}; const gk = Object.keys(grown);
    const widened = m.widened ?? {}; const wk = Object.keys(widened);
    if (m.component !== store.def.name) continue;
    if (!m.fields.some((f) => f in store.def.schema) && !gk.some((f) => f in store.def.schema) && !wk.some((f) => f in store.def.schema)) continue;
    if (gk.some((f) => !(f in store.def.schema) || fieldLength(store.def.schema[f]!) < grown[f]!)) continue;
    if (wk.some((f) => !(f in store.def.schema) || fieldType(store.def.schema[f]!) === widened[f]!)) continue;
    if (schemaHash(oldSchemaOf(store.def.schema, m.fields, grown, m.oldDefaults ?? {}, widened)) !== h) continue;
    const fields = store.fields.map((f) => {
      const spec = store.def.schema[f]!; const added = m.fields.includes(f); const el = BYTES[fieldType(spec)];
      const oldEl = f in widened ? BYTES[widened[f]!] : el;
      const signExtend = f in widened && (widened[f] === "i8" || widened[f] === "i16" || widened[f] === "i32");
      return { bytes: el * fieldLength(spec), oldBytes: added ? 0 : oldEl * (grown[f] ?? fieldLength(spec)), added, ...(signExtend ? { signExtend: true } : {}) };
    });
    let oldSize = 0, newSize = 0; for (const f of fields) { newSize += f.bytes; oldSize += f.oldBytes; }
    return { fields, oldSize, newSize };
  }
  return undefined;
}
/** Old-layout record bytes -> current-layout bytes (added fields and grown array tails zero; widened signed
 *  fields sign-extend, so a negative old value keeps its sign instead of becoming a large positive). */
export function upgradeRecord(plan: FieldPlan, src: Uint8Array, at: number, out: Uint8Array, to: number): void {
  let i = at, o = to;
  for (const f of plan.fields) {
    if (f.oldBytes) out.set(src.subarray(i, i + f.oldBytes), o);
    const fill = f.signExtend && f.oldBytes > 0 && (src[i + f.oldBytes - 1]! & 0x80) !== 0 ? 0xff : 0;
    out.fill(fill, o + f.oldBytes, o + f.bytes); i += f.oldBytes; o += f.bytes;
  }
}

/**
 * Rewrites a chunk row (world chunk format v1 or v2) whose component table has hashes explained by `migrations`
 * into the current layout so world's decodeChunk accepts it. Returns undefined when nothing needs migrating (or the row is
 * not understood: decodeChunk then reports the real error). Pure byte rewrite; world/core are untouched.
 */
export function migrateChunkBytes(world: World, bytes: Uint8Array, migrations: readonly AddedFields[] = DEFAULT_MIGRATIONS): Uint8Array | undefined {
  if (!migrations.length || bytes.length < 16) return undefined;
  const d = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // ADR-411: the height section is 1 byte/tile in v1 and 2 in v2; the component table + entity section
  // after it are the same in both, so the walk skips the right number of height bytes for the row's version.
  const ver = d.getUint16(4, true);
  if (ver !== 1 && ver !== 2) return undefined; // unknown layout: decodeChunk reports the real error
  try {
    let o = 14; const runs = d.getUint16(o, true); o += 2 + runs * 4 + CHUNK_AREA * (ver === 2 ? 2 : 1);
    const nb = d.getUint16(o, true); o += 2 + nb * 10;
    const tableAt = o; const nc = d.getUint8(o); o += 1;
    const sizes: number[] = []; const plans: (FieldPlan | undefined)[] = []; let any = false;
    for (let k = 0; k < nc; k++) {
      const id = d.getUint16(o, true), h = d.getUint32(o + 2, true); o += 6;
      const st = world.storeById(id); if (!st) return undefined;
      const plan = schemaHash(st.def.schema) === h ? undefined : planFor(st, h, migrations);
      if (!plan && schemaHash(st.def.schema) !== h) return undefined;
      plans.push(plan); if (plan) any = true;
      sizes.push(plan ? plan.oldSize : st.fields.reduce((n, f) => n + BYTES[fieldType(st.def.schema[f]!)] * fieldLength(st.def.schema[f]!), 0));
    }
    if (!any) return undefined;
    // Pass 1: size of the rewritten entity section.
    const entAt = o; const ne = d.getUint32(o, true); o += 4; let grow = 0;
    for (let k = 0; k < ne; k++) {
      const cc = d.getUint8(o); o += 1;
      for (let c = 0; c < cc; c++) { const t = d.getUint8(o); o += 1; const p = plans[t]; if (sizes[t] === undefined) return undefined; o += sizes[t]!; if (p) grow += p.newSize - p.oldSize; }
    }
    if (o !== bytes.length) return undefined;
    const out = new Uint8Array(bytes.length + grow); out.set(bytes.subarray(0, entAt));
    const od = new DataView(out.buffer);
    for (let k = 0; k < nc; k++) { const p = plans[k]; if (p) { const id = d.getUint16(tableAt + 1 + k * 6, true); od.setUint32(tableAt + 1 + k * 6 + 2, schemaHash(world.storeById(id)!.def.schema), true); } }
    // Pass 2: copy entities, widening migrated records.
    let i = entAt + 4, w = entAt + 4; od.setUint32(entAt, ne, true);
    for (let k = 0; k < ne; k++) {
      const cc = d.getUint8(i); out[w++] = cc; i++;
      for (let c = 0; c < cc; c++) {
        const t = d.getUint8(i); out[w++] = t; i++; const p = plans[t];
        if (p) { upgradeRecord(p, bytes, i, out, w); i += p.oldSize; w += p.newSize; }
        else { out.set(bytes.subarray(i, i + sizes[t]!), w); i += sizes[t]!; w += sizes[t]!; }
      }
    }
    return out;
  } catch { return undefined; }
}
