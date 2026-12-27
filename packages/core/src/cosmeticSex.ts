import type { BodyType } from "./appearance.js";

/**
 * Sex tags for the redesigned hair / face / eyes catalog (Art & Assets
 * packages/assets/pack/customization/hair_face_eyes_tags.json, the source of truth; a test pins this table to it).
 * Every style ships art for both bodies, so body compatibility alone never separated the sexes: the survivor
 * picker and the AI-human roll (randomAppearance) use these tags so a male rolls male + unisex styles and a
 * female rolls female + unisex styles. Tags only steer ROLLS: validation and rendering accept any style on
 * either body, so saved looks from before the split keep exactly what they stored.
 */
export type CosmeticSex = "male" | "female" | "unisex";
export const COSMETIC_SEX_TAGS: Readonly<Record<"hair" | "face" | "eyes", Readonly<Record<string, CosmeticSex>>>> = {
  hair: { hair_buzz: "male", hair_pixie: "female", hair_bob: "female", hair_long: "female", hair_ponytail: "female", hair_pigtails: "female", hair_bun: "female", hair_afro: "unisex", hair_spiky: "male", hair_mohawk: "male", hair_braid: "female", hair_curtains: "male", hair_curly: "unisex", hair_sidepart: "male", hair_wavy: "female", hair_topknot: "male", hair_space_buns: "female", hair_shag: "unisex", hair_textured_crop: "male", hair_taper_fade: "male", hair_quiff: "male", hair_surfer_waves: "male", hair_slick_back: "male", hair_undercut: "male", hair_wolf_cut: "male", hair_short_curls: "male", hair_crew_fade: "male", hair_messy_fringe: "male", hair_layered_waves: "female", hair_twin_braids: "female", hair_messy_bun: "female", hair_curtain_lob: "female", hair_side_bob: "female", hair_half_up: "female", hair_curly_puffs: "female", hair_sleek_long: "female", hair_low_chignon: "female", hair_french_braid: "female" },
  face: { face_smile: "unisex", face_grin: "unisex", face_freckles: "unisex", face_cat: "female", face_tongue: "unisex", face_rosy: "female", face_smirk: "male", face_determined: "male", face_calm: "unisex", face_laugh: "unisex", face_shy: "female", face_intense: "male", face_surprised: "unisex", face_playful: "female", face_serene: "female", face_curious: "unisex", face_weary: "male", face_relaxed: "unisex" },
  eyes: { eyes_round: "unisex", eyes_sparkle: "female", eyes_sleepy: "unisex", eyes_happy: "unisex", eyes_cat: "female", eyes_button: "unisex", eyes_lashes: "female", eyes_wide: "unisex", eyes_wink: "unisex", eyes_bold: "male", eyes_sharp: "male", eyes_steady: "male", eyes_rugged: "male", eyes_almond: "female", eyes_doe: "female", eyes_glam: "female", eyes_gentle: "female", eyes_bright: "unisex" },
};

/** The sex tag of a hair / face / eyes wearable key; undefined for untagged keys (legacy or other slots). */
export function cosmeticSexOf(key: string): CosmeticSex | undefined {
  for (const slot of ["hair", "face", "eyes"] as const) { const t = COSMETIC_SEX_TAGS[slot][key]; if (t) return t; }
  return undefined;
}

/** True when a rolled `body` may pick wearable `key`: its own sex or unisex. Untagged keys stay rollable (legacy packs). */
export function cosmeticAllowedForSex(key: string, body: BodyType | string): boolean {
  const t = cosmeticSexOf(key);
  return t === undefined || t === "unisex" || t === body;
}
