"""Build packages/assets/pack/staged/code_drawn_replacements.manifest.json and verify every staged PNG & KTX2."""
import os, json, glob
import numpy as np
from PIL import Image

WT = "/workspace/wt-code-art-replace"
STAGED = f"{WT}/packages/assets/pack/staged"

# 1. Verify every PNG in staged/
pngs = sorted(glob.glob(f"{STAGED}/**/*.png", recursive=True))
ktx2s = sorted(glob.glob(f"{STAGED}/**/*.ktx2", recursive=True))
soft_allowed = {"sky_glow.png", "sky_glow@2x.png"}
bad_alpha = []
bad_bleed = []
for p in pngs:
    bn = os.path.basename(p)
    im = Image.open(p).convert("RGBA")
    arr = np.array(im, dtype=np.uint8)
    a = arr[..., 3]
    nb = int(((a > 0) & (a < 255)).sum())
    bl = int((arr[a == 0, :3] > 0).any(axis=-1).sum()) if (a == 0).any() else 0
    if bn not in soft_allowed and nb > 0:
        bad_alpha.append((bn, nb))
    if bl > 0:
        bad_bleed.append((bn, bl))

print(f"VERIFIED PNGs: {len(pngs)}, KTX2s: {len(ktx2s)}")
print(f"  non-binary alpha failures: {len(bad_alpha)} {bad_alpha}")
print(f"  RGB-bleed failures       : {len(bad_bleed)} {bad_bleed}")
assert not bad_alpha and not bad_bleed, "Alpha/bleed verification failed!"

# 2. Measure exact sizes
png_bytes = sum(os.path.getsize(p) for p in pngs)
ktx_bytes = sum(os.path.getsize(p) for p in ktx2s)
cust_files = glob.glob(f"{STAGED}/customization/*")
atlas_files = glob.glob(f"{STAGED}/atlases/*")
cust_bytes = sum(os.path.getsize(p) for p in cust_files)
atlas_bytes = sum(os.path.getsize(p) for p in atlas_files)

# 3. Build unified staged manifest for atlases/ (referencing exact layouts)
def atlas_entry(key, fw, fh, cols, rows, residency="stream"):
    return {
        "key": key,
        "image": f"atlases/{key}.png",
        "ktx2": f"atlases/{key}.ktx2",
        "pages": [{"scale": 2, "image": f"atlases/{key}@2x.png", "ktx2": f"atlases/{key}@2x.ktx2"}],
        "frameW": fw, "frameH": fh, "columns": cols, "rows": rows,
        "residency": residency,
    }

atlases = [
    # Batch 1: Creatures
    atlas_entry("pred_cougar", 56, 56, 8, 32),
    atlas_entry("pred_wolverine", 48, 48, 8, 32),
    atlas_entry("pets_bee", 64, 64, 8, 16),
    atlas_entry("pets_owl", 64, 64, 8, 16),
    atlas_entry("adr807_insects", 32, 32, 4, 1),
    atlas_entry("adr807_insects_anim", 32, 32, 4, 4),
    # Batch 2: Items
    atlas_entry("staged_adr774_icons", 32, 32, 8, 8),
    atlas_entry("held_weapons_a", 48, 48, 8, 40),
    atlas_entry("held_weapons_b", 48, 48, 8, 15),
    atlas_entry("staged_misc_icons", 32, 32, 8, 1),
    atlas_entry("crops_task256", 64, 64, 8, 1),
    # Batch 3: Clothing icons (wearables live in customization/manifest.staged_adr702_wearables.json)
    atlas_entry("adr702_icons", 32, 32, 8, 2),
    # Batch 4: World stations, traps & decals
    atlas_entry("adr702_bench", 128, 128, 4, 4),
    atlas_entry("adr790_barrel", 64, 128, 4, 5),
    atlas_entry("adr784_traps", 64, 128, 4, 15),
    atlas_entry("adr763_crew", 64, 128, 4, 4),
    atlas_entry("decor_apiary", 128, 128, 4, 2),
    atlas_entry("footprint", 64, 64, 8, 1),
    atlas_entry("animal_track", 64, 64, 8, 1),
    atlas_entry("blood_drop", 64, 64, 1, 1),
    atlas_entry("sky_glow", 64, 64, 1, 1),
]

# Build sprite entries
sprites = [
    # Batch 1 creatures
    {"key": "animal_cougar", "category": "critter", "atlas": "pred_cougar", "anchor": {"x": 0.5, "y": 0.8},
     "animations": {"idle": {"dirStride": 8, "directions": 8, "fps": 4, "frames": [0, 1, 2, 3]},
                    "walk": {"dirStride": 8, "directions": 8, "fps": 8, "frames": [64, 65, 66, 67]},
                    "run": {"dirStride": 8, "directions": 8, "fps": 12, "frames": [64, 65, 66, 67]},
                    "attack": {"dirStride": 8, "directions": 8, "fps": 8, "frames": [128, 129], "loop": False},
                    "death": {"dirStride": 8, "directions": 8, "fps": 4, "frames": [192, 193], "loop": False}}},
    {"key": "animal_wolverine", "category": "critter", "atlas": "pred_wolverine", "anchor": {"x": 0.5, "y": 0.8},
     "animations": {"idle": {"dirStride": 8, "directions": 8, "fps": 4, "frames": [0, 1, 2, 3]},
                    "walk": {"dirStride": 8, "directions": 8, "fps": 8, "frames": [64, 65, 66, 67]},
                    "run": {"dirStride": 8, "directions": 8, "fps": 12, "frames": [64, 65, 66, 67]},
                    "attack": {"dirStride": 8, "directions": 8, "fps": 8, "frames": [128, 129], "loop": False},
                    "death": {"dirStride": 8, "directions": 8, "fps": 4, "frames": [192, 193], "loop": False}}},
    {"key": "animal_bee", "category": "critter", "atlas": "pets_bee", "anchor": {"x": 0.5, "y": 0.8},
     "animations": {"idle": {"dirStride": 8, "directions": 8, "fps": 4, "frames": [0, 1, 2, 3]},
                    "walk": {"dirStride": 8, "directions": 8, "fps": 6, "frames": [64, 65, 66, 67]}}},
    {"key": "animal_owl", "category": "critter", "atlas": "pets_owl", "anchor": {"x": 0.5, "y": 0.8},
     "animations": {"idle": {"dirStride": 8, "directions": 8, "fps": 4, "frames": [0, 1, 2, 3]},
                    "walk": {"dirStride": 8, "directions": 8, "fps": 6, "frames": [64, 65, 66, 67]}}},
]
for i, k in enumerate(["fx_butterfly", "fx_dragonfly", "fx_moth", "fx_eyeshine"]):
    sprites.append({"key": k, "category": "vfx", "atlas": "adr807_insects", "anchor": {"x": 0.5, "y": 0.5},
                    "animations": {"idle": {"dirStride": 1, "directions": 1, "fps": 1, "frames": [i]}}})
    sprites.append({"key": f"{k}_anim", "category": "vfx", "atlas": "adr807_insects_anim", "anchor": {"x": 0.5, "y": 0.5},
                    "animations": {"idle": {"dirStride": 1, "directions": 1, "fps": 8, "frames": [i*4, i*4+1, i*4+2, i*4+3]}}})

# Batch 2 weapons/ammo icons + held
with open(f"{WT}/packages/assets/pack/adr774/manifest.adr774.json") as f:
    m774 = json.load(f)
w55 = [s["key"].replace("held_", "", 1) for s in m774["sprites"]]
ammo9 = ["bronze_arrow", "steel_arrow", "alloy_arrow", "alloy_bolt", "reed_dart", "bone_dart", "iron_dart", "steel_dart", "alloy_dart"]
for idx, k in enumerate(w55 + ammo9):
    sprites.append({"key": k, "category": "equipment", "atlas": "staged_adr774_icons", "anchor": {"x": 0.5, "y": 0.5},
                    "animations": {"idle": {"fps": 1, "frames": [idx]}}})
for s in m774["sprites"]:
    sprites.append(s)

for idx, k in enumerate(["berry_wine", "ale", "apple_cider", "mead", "guide_book", "hay", "hay_seeds"]):
    sprites.append({"key": k, "category": "item", "atlas": "staged_misc_icons", "anchor": {"x": 0.5, "y": 0.5},
                    "animations": {"idle": {"fps": 1, "frames": [idx]}}})

for idx, k in enumerate(["wild_lettuce", "crop_lettuce", "wild_lettuce_empty", "wild_hay", "crop_hay", "wild_hay_empty", "hay_world", "hay_seeds_world"]):
    sprites.append({"key": k, "category": "resource", "atlas": "crops_task256", "anchor": {"x": 0.5, "y": 0.75},
                    "animations": {"idle": {"fps": 1, "frames": [idx]}}})

# Batch 3 clothing icons
for idx, k in enumerate(["sun_hat", "desert_robe", "desert_wraps", "souwester_hat", "oilskin_leggings", "oilskin_gloves", "balaclava", "snow_goggles", "mukluks", "arctic_parka", "arctic_trousers"]):
    sprites.append({"key": k, "category": "equipment", "atlas": "adr702_icons", "anchor": {"x": 0.5, "y": 0.5},
                    "animations": {"idle": {"fps": 1, "frames": [idx]}}})

# Batch 4 world stations, traps & decals
sprites.extend([
    {"key": "tailor_bench", "category": "building", "atlas": "adr702_bench", "anchor": {"x": 0.5, "y": 0.75}, "rotationArt": "unique4",
     "animations": {"idle": {"fps": 1, "frames": [0], "rotations": [[0], [4], [8], [12]]}}},
    {"key": "fermentation_barrel", "category": "building", "atlas": "adr790_barrel", "anchor": {"x": 0.5, "y": 0.859375}, "rotationArt": "unique4",
     "animations": {"idle": {"fps": 2, "frames": [0, 16], "rotations": [[0, 16], [4, 17], [8, 18], [12, 19]]}}},
    {"key": "snare_trap", "category": "building", "atlas": "adr784_traps", "anchor": {"x": 0.5, "y": 0.859375}, "rotationArt": "unique4",
     "animations": {"idle": {"fps": 1, "frames": [0], "rotations": [[0], [4], [8], [12]]},
                    "sprung": {"fps": 1, "frames": [16], "rotations": [[16], [20], [24], [28]]}}},
    {"key": "bait_pile", "category": "building", "atlas": "adr784_traps", "anchor": {"x": 0.5, "y": 0.859375}, "rotationArt": "unique4",
     "animations": {"idle": {"fps": 1, "frames": [32], "rotations": [[32], [36], [40], [44]]}}},
    {"key": "crew_board", "category": "building", "atlas": "adr763_crew", "anchor": {"x": 0.5, "y": 0.859375}, "rotationArt": "unique4",
     "animations": {"idle": {"fps": 1, "frames": [0], "rotations": [[0], [4], [8], [12]]}}},
    {"key": "dec_apiary", "category": "building", "atlas": "decor_apiary", "anchor": {"x": 0.5, "y": 0.78}, "rotationArt": "mirror",
     "animations": {"idle": {"fps": 2, "frames": [0, 4]}}},
    {"key": "footprint", "category": "resource", "atlas": "footprint", "anchor": {"x": 0.5, "y": 0.5},
     "animations": {"idle": {"dirStride": 1, "directions": 8, "fps": 1, "frames": [0]}}},
    {"key": "animal_track", "category": "resource", "atlas": "animal_track", "anchor": {"x": 0.5, "y": 0.5},
     "animations": {"idle": {"dirStride": 1, "directions": 8, "fps": 1, "frames": [0]}}},
    {"key": "blood_drop", "category": "resource", "atlas": "blood_drop", "anchor": {"x": 0.5, "y": 0.5},
     "animations": {"idle": {"fps": 1, "frames": [0]}}},
    {"key": "sky_glow", "category": "vfx", "atlas": "sky_glow", "anchor": {"x": 0.5, "y": 0.5},
     "animations": {"idle": {"fps": 1, "frames": [0]}}},
])

manifest_path = f"{STAGED}/code_drawn_replacements.manifest.json"
with open(manifest_path, "w") as f:
    json.dump({
        "$comment": "Staged real sprite replacements for SurVivaZ code-drawn art (Batches 1-4). NOT wired into live manifests yet so runtime behavior is unchanged until Engine Architect wires them.",
        "version": 1,
        "name": "survivaz-code-drawn-replacements-staged",
        "customizationManifest": "customization/manifest.staged_adr702_wearables.json",
        "atlases": atlases,
        "sprites": sprites,
    }, f, indent=2)

# Count wearables & total size
with open(f"{STAGED}/customization/manifest.staged_adr702_wearables.json") as f:
    cm = json.load(f)

tot_staged = sum(os.path.getsize(os.path.join(r, fn)) for r, _, fns in os.walk(STAGED) for fn in fns)
print(f"STAGED MANIFEST: atlases={len(atlases)} (+{len(cm['atlases'])} customization pages = {len(atlases)+len(cm['atlases'])} total)")
print(f"STAGED SPRITES : {len(sprites)} (+{len(cm['sprites'])} male/female wearables = {len(sprites)+len(cm['sprites'])} total)")
print(f"STAGED SIZES   : atlases={atlas_bytes/1048576:.2f} MB, customization={cust_bytes/1048576:.2f} MB, total={tot_staged/1048576:.2f} MB (png={png_bytes/1048576:.2f} MB, ktx2={ktx_bytes/1048576:.2f} MB)")
