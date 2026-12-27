#!/usr/bin/env python3
"""Bake redesigned SurVivaZ character pack (existing + 41 new hair/face/eyes wearables) across all 22 animations."""
import sys, os, json, copy, time
from multiprocessing import Pool
import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.append(os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), "tools"))
import rerender, rectpack, build_all, catalog
from rig import FW, FH, FEET
import importlib.util as _iu
_spec = _iu.spec_from_file_location("cz_manifest", os.path.join(HERE, "../../../packages/assets/scripts/cz_manifest.py"))
czm = _iu.module_from_spec(_spec); _spec.loader.exec_module(czm)

ENG = sys.argv[1]
BATCH = sys.argv[2]   # "core" (body,hair,face,eyes) | "upper" (hat,top) | "lower" (bottom,shoes,accessory,hands)
JOBS = int(sys.argv[3]) if len(sys.argv) > 3 else 8
D = os.path.join(ENG, "packages/assets/pack/customization")
MP = os.path.join(D, "manifest.customization.json")
COLS = 32
REMOVED_FACES = {"face_moustache", "face_beard", "face_stubble", "face_goatee", "face_long_beard", "face_chops", "face_bushy"}

def ensure_new_registered(m):
    S = {s["key"]: s for s in m["sprites"]}
    W_have = {w["key"] for w in m["wearables"]}
    frag = build_all.fragment(build_all.jobs())
    FW_map = {w["key"]: w for w in frag["wearables"]}
    tpl = {
        "hair": copy.deepcopy({k: v for k, v in S["cz_hair_buzz_male"]["animations"].items() if not k.startswith("sleep_lie")}),
        "face": copy.deepcopy({k: v for k, v in S["cz_face_smile_male"]["animations"].items() if not k.startswith("sleep_lie")}),
        "eyes": copy.deepcopy({k: v for k, v in S["cz_eyes_round_male"]["animations"].items() if not k.startswith("sleep_lie")}),
    }
    en_path = os.path.join(D, "strings", "en.json")
    en = json.load(open(en_path))
    added_w = 0; added_s = 0
    for key, slot, spec, kw in catalog.W:
        if key in W_have or key in REMOVED_FACES: continue
        m["wearables"].append(copy.deepcopy(FW_map[key]))
        en[f"cosmetic.{key}"] = build_all.STR[f"cosmetic.{key}"]
        added_w += 1
        for bt in ("male", "female"):
            sk = f"cz_{key}_{bt}"
            if sk not in S:
                base_k = "buzz" if slot == "hair" else ("smile" if slot == "face" else "round")
                s_entry = {"key": sk, "category": "character", "atlas": S[f"cz_{slot}_{base_k}_{bt}"]["atlas"],
                           "anchor": {"x": 0.5, "y": 0.925}, "animations": copy.deepcopy(tpl[slot])}
                m["sprites"].append(s_entry); S[sk] = s_entry; added_s += 1
            if slot == "hair":
                hk = f"cz_{key}_{bt}_hathair"
                if hk not in S:
                    h_entry = {"key": hk, "category": "character", "atlas": S[f"cz_hair_buzz_{bt}_hathair"]["atlas"],
                               "anchor": {"x": 0.5, "y": 0.925}, "animations": copy.deepcopy(tpl[slot])}
                    m["sprites"].append(h_entry); S[hk] = h_entry; added_s += 1
    if added_w:
        json.dump(dict(sorted(en.items())), open(en_path, "w"), indent=1)
        print(f"Registered +{added_w} wearables, +{added_s} sprites in memory", flush=True)

if __name__ == "__main__":
    t0 = time.time()
    m = czm.load(MP)
    rerender.sync_wearables(m)
    if BATCH == "core":
        ensure_new_registered(m)
        prefixes = ["body_", "cz_hair_", "cz_face_", "cz_eyes_"]
        slots = ["hair", "face", "eyes"]
        body = True
    elif BATCH == "upper":
        prefixes = ["cz_hat_", "cz_top_"]
        slots = ["hat", "top"]
        body = False
    elif BATCH == "lower":
        prefixes = ["cz_bottom_", "cz_shoes_", "cz_acc_", "cz_hands_"]
        slots = ["bottom", "shoes", "accessory", "hands"]
        body = False
    else:
        raise ValueError(BATCH)

    keys = sorted(s["key"] for s in m["sprites"] if any(s["key"].startswith(p) for p in prefixes))
    assert keys and all(k in rerender.JOBS for k in keys), [k for k in keys if k not in rerender.JOBS]
    S = {s["key"]: s for s in m["sprites"]}
    work = [(k, [(a, len(an["frames"]) * an.get("directions", 1), an.get("directions", 1))
                 for a, an in S[k]["animations"].items() if not a.startswith("sleep_lie")]) for k in keys]
    print(f"[{BATCH}] Rendering {len(work)} sprites with {JOBS} workers...", flush=True)
    done = 0
    with Pool(JOBS, maxtasksperchild=6) as P:
        for k, out in P.imap_unordered(rerender.render_sprite, work):
            done += 1
            if done % 20 == 0 or done == len(work):
                print(f"[{BATCH}] {done}/{len(work)} rendered ({time.time()-t0:.1f}s) last={k}", flush=True)
            n = len(out); rows = -(-n // COLS); pk = "cz_tmp_" + k.replace("cz_", "", 1)
            o1 = np.zeros((rows * FH, COLS * FW, 4), np.uint8); ot = np.zeros((rows * FH, COLS * FW, 3), np.uint8)
            o2 = np.zeros((2 * rows * FH, 2 * COLS * FW, 4), np.uint8); t2 = np.zeros((2 * rows * FH, 2 * COLS * FW, 3), np.uint8)
            for c, fr in enumerate(out):
                x, y = c % COLS * FW, c // COLS * FH
                o1[y:y + FH, x:x + FW] = fr[0]; ot[y:y + FH, x:x + FW] = fr[1][..., :3]
                o2[2 * y:2 * y + 2 * FH, 2 * x:2 * x + 2 * FW] = fr[2]; t2[2 * y:2 * y + 2 * FH, 2 * x:2 * x + 2 * FW] = fr[3][..., :3]
            del out
            pages = [(o1, f"atlases/{pk}.png", "RGBA"), (o2, f"atlases/{pk}@2x.png", "RGBA"), (ot, f"atlases/{pk}.tintmask.png", "RGB")]
            if k.startswith("body_"): pages.append((t2, f"atlases/{pk}.tintmask@2x.png", "RGB"))
            for arr, p, mode in pages: Image.fromarray(arr, mode).save(os.path.join(D, p))
            m["atlases"].append({"key": pk, "image": f"atlases/{pk}.png", "frameW": FW, "frameH": FH, "columns": COLS, "rows": rows,
                                 "pages": [{"scale": 2, "image": f"atlases/{pk}@2x.png"}], "masks": {"tintmask": f"atlases/{pk}.tintmask.png"}})
            S[k]["atlas"] = pk
            c = 0
            for a, an in S[k]["animations"].items():
                if a.startswith("sleep_lie"): continue
                df = []
                for _ in range(len(an["frames"]) * an.get("directions", 1)):
                    df.append({"atlas": pk, "rect": {"x": c % COLS * FW, "y": c // COLS * FH, "w": FW, "h": FH}, "anchor": {"x": 0.5, "y": FEET / FH}}); c += 1
                an["dirFrames"] = df
    # Save unsharded temporarily (avoids shard duplicate check before rectpack), then rectpack saves sharded!
    json.dump(m, open(MP, "w"), separators=(",", ":"))
    print(f"[{BATCH}] Running rectpack on slots={slots} body={body}...", flush=True)
    rectpack.main(ENG, slots, False, rectpack.ALL_TIGHT, body)
    # rectpack puts block / ride / crouch frames on the resident pages; move them back onto the dedicated
    # cz_block_* / cz_ride_* / cz_crouch_* pages (lazy ride/crouch streaming, shared block body page).
    import subprocess
    subprocess.run([sys.executable, os.path.join(HERE, "restore_pose_pages.py"), ENG], check=True)
    print(f"[{BATCH}] DONE in {time.time()-t0:.1f}s!", flush=True)
