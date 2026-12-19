/**
 * ADR-818: Tucked-in bed sleeping layers (sleep_tuck_head, sleep_tuck_face, sleep_tuck_eyes,
 * sleep_tuck_hair, sleep_tuck_quilt, fx_sleep_zzz) for both players and AI humans across all
 * 33 bed-sprite x spot combinations (rotations 0..3, 4-frame 2 fps breathing loop).
 *
 * Works identically on WebGL2 (CachedLayer via LayerCache.mapLayers) and Canvas2D
 * (CharacterDrawLayer via previewLayers2D), streaming all 5 sleep_tuck sheets on demand.
 */

export const SLEEP_TUCK_HAIR_STYLES = [
  "buzz", "pixie", "bob", "long", "ponytail", "pigtails", "bun", "afro", "spiky",
  "mohawk", "braid", "curtains", "curly", "sidepart", "wavy", "shag", "topknot", "space_buns",
] as const;
export type SleepTuckHairStyle = (typeof SLEEP_TUCK_HAIR_STYLES)[number];
const HAIR_SET = new Set<string>(SLEEP_TUCK_HAIR_STYLES);

export interface SleepTuckBedInfo {
  /** Exact bed sprite key (e.g. "bed", "bedroll", "dec_bed_double_rustic__canopy", "dec_bunk_bed__ladder"). */
  spriteKey: string;
  /** Bed spot name ("single", "left", "right", "upper", "lower"). */
  spot: string;
  /** Lie animation mode ("lie" -> sleep_lie, "under" -> sleep_lie_under). */
  lie: "lie" | "under";
}

export interface SpriteIdLookup {
  tryId(key: string): number | undefined;
  key(id: number): string | undefined;
}

/** Infer gender ("male" | "female") from a body layer's sprite key. */
export function inferSleepGender(bodySpriteKey: string): "male" | "female" {
  const k = bodySpriteKey.toLowerCase();
  return k.includes("female") || k.endsWith("_f") ? "female" : "male";
}

/** Normalize a hair layer's sprite key into one of the 18 sleep_tuck hair styles. */
export function normalizeSleepHairStyle(hairSpriteKey: string): SleepTuckHairStyle | undefined {
  const k = hairSpriteKey.toLowerCase();
  if (k.includes("bald") || k.includes("none")) return undefined;
  if (k.includes("space_bun")) return "space_buns";
  for (const style of SLEEP_TUCK_HAIR_STYLES) {
    if (k.includes(`_${style}_`) || k.endsWith(`_${style}`) || k.includes(`hair_${style}`)) return style;
  }
  // Friendly fallbacks for legacy hair key names
  if (k.includes("short")) return "sidepart";
  if (k.includes("twin")) return "pigtails";
  if (k.includes("dread") || k.includes("loc")) return "braid";
  if (k.includes("curl")) return "curly";
  if (k.includes("wave")) return "wavy";
  if (k.includes("spike")) return "spiky";
  if (k.includes("long")) return "long";
  return "bob";
}

/** Resolve the sleep_quilt_* sprite key for a bed sprite key + spot. */
export function sleepQuiltSpriteKey(bedSpriteKey: string, spot: string): string {
  const cleanSpot = spot || "single";
  return `sleep_quilt_${bedSpriteKey}_${cleanSpot}`;
}

export interface SleepTuckLayerKeys {
  head: string;
  face: string;
  eyes: string;
  hair?: string;
  quilt: string;
  zzz: string;
  anim: "sleep_lie" | "sleep_lie_under";
}

/** Pure sprite-key plan for a tucked-in sleeper. */
export function sleepTuckLayerKeys(
  gender: "male" | "female",
  hairStyle: SleepTuckHairStyle | undefined,
  bed: SleepTuckBedInfo,
): SleepTuckLayerKeys {
  const anim = bed.lie === "under" ? "sleep_lie_under" : "sleep_lie";
  return {
    head: `sleep_tuck_head_${gender}`,
    face: `sleep_tuck_face_${gender}`,
    eyes: `sleep_tuck_eyes_${gender}`,
    ...(hairStyle && HAIR_SET.has(hairStyle) ? { hair: `sleep_tuck_hair_${hairStyle}_${gender}` } : {}),
    quilt: sleepQuiltSpriteKey(bed.spriteKey, bed.spot),
    zzz: "fx_sleep_zzz",
    anim,
  };
}

/**
 * Transform a character's resolved paper-doll layer list into the tucked-in bed layer stack:
 * head (skin tint) -> face -> eyes -> hair (hair tint) -> quilt overlay.
 * Returns the original list untouched if sleep_tuck_head_* is not present in the registry.
 */
export function mapSleepTuckLayers<L extends { sprite: number; slot: string; layerName?: string; anim?: string; animName?: string; tint?: number; tint2?: number; tintR?: number; tintG?: number; outline?: boolean; minor?: boolean }>(
  ids: SpriteIdLookup,
  layers: readonly L[],
  bed: SleepTuckBedInfo,
): L[] {
  const body = layers.find((l) => l.slot === "body");
  if (!body) return [...layers];
  let bodyKey = "";
  try { bodyKey = ids.key(body.sprite) ?? ""; } catch { return [...layers]; }
  const gender = inferSleepGender(bodyKey);

  const hair = layers.find((l) => l.slot === "hair");
  let hairStyle: SleepTuckHairStyle | undefined;
  if (hair) {
    try { const hk = ids.key(hair.sprite); if (hk) hairStyle = normalizeSleepHairStyle(hk); } catch { /* ignore */ }
  }

  const keys = sleepTuckLayerKeys(gender, hairStyle, bed);
  const headId = ids.tryId(keys.head);
  if (headId === undefined) return [...layers];

  const out: L[] = [];
  const untint = (base: L, slot: string, sprite: number): L => {
    const copy = { ...base, slot, sprite, layerName: "" } as L;
    if ("tint" in copy) (copy as { tint?: number }).tint = 0;
    if ("tint2" in copy) (copy as { tint2?: number }).tint2 = 0;
    if ("tintR" in copy) delete (copy as Record<string, unknown>).tintR;
    if ("tintG" in copy) delete (copy as Record<string, unknown>).tintG;
    if ("anim" in copy) (copy as { anim?: string }).anim = keys.anim;
    if ("animName" in copy) (copy as { animName?: string }).animName = keys.anim;
    if ("minor" in copy) (copy as { minor?: boolean }).minor = false;
    return copy;
  };

  // 1. Head (keeps body's skin tint R and slot="body" so bedFit + depth sorting apply identically)
  const headLayer = { ...body, slot: "body", sprite: headId, layerName: "" } as L;
  if ("anim" in headLayer) (headLayer as { anim?: string }).anim = keys.anim;
  if ("animName" in headLayer) (headLayer as { animName?: string }).animName = keys.anim;
  out.push(headLayer);

  // 2. Face (empty on rotations 1/2 -> skipped automatically)
  const faceId = ids.tryId(keys.face);
  if (faceId !== undefined) out.push(untint(body, "face", faceId));

  // 3. Eyes (empty on rotations 1/2 -> skipped automatically)
  const eyesId = ids.tryId(keys.eyes);
  if (eyesId !== undefined) out.push(untint(body, "eyes", eyesId));

  // 4. Hair (keeps hair's G-channel hair tint)
  if (keys.hair && hair) {
    const hairId = ids.tryId(keys.hair);
    if (hairId !== undefined) {
      const hairLayer = { ...hair, slot: "hair", sprite: hairId, layerName: "" } as L;
      if ("anim" in hairLayer) (hairLayer as { anim?: string }).anim = keys.anim;
      if ("animName" in hairLayer) (hairLayer as { animName?: string }).animName = keys.anim;
      out.push(hairLayer);
    }
  }

  // 5. Quilt / blanket overlay (falls back to base bed sprite without __variant suffix if needed)
  let quiltId = ids.tryId(keys.quilt);
  if (quiltId === undefined && bed.spriteKey.includes("__")) {
    const baseKey = bed.spriteKey.split("__")[0]!;
    quiltId = ids.tryId(sleepQuiltSpriteKey(baseKey, bed.spot));
  }
  if (quiltId !== undefined) out.push(untint(body, "quilt", quiltId));

  return out;
}
