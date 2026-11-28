"""ADR-596 / ADR-597 new placeables art (brief docs/ART_PLACEABLES_DELIVERY.md): targeted, add-only packer for the 24 pieces.
Same pipeline as add_electricity.py (elec.lib toolkit, save_page), own pages `plc_<cls>`; static pieces (frames 0) ship
the unlit frame only (no `idle`, building.frames = the unlit frame).

Run from repo root:  python3 packages/assets/pack/building/src/add_placeables.py [--preview PKL]
Owns only atlases `plc_<cls>` (+ `_emissive`, + @2x) and the sprites keyed by the piece keys in plc/pieces*.py; never
touches build.py output or any other atlas, never renumbers. Frame order per class page is fixed (batch order, then
piece order, then [unlit, active 0..n-1] per painted facing), so a later batch only appends cells.
Per piece (hearth convention, ADR-218): `animations.idle` = looping active animation (rotations rows for unique4),
`animations.unlit` = 1 frame per painted facing, `building.frames` = first active frame [f,f,f,f] (damage via
bld_crack), `building.states.unlit` = the unlit frame. Emissive mask page per class (glowing pixels only).
After: oxipng + ktx2 (only these pages), `pnpm --filter @engine/assets lock:ids:pack`, shard-manifest, check size."""
import json, os, sys, subprocess, shutil, zlib
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
from PIL import Image
HERE = Path(__file__).resolve().parent; sys.path.insert(0, str(HERE))
ROOT = HERE.parents[4]; BLD = ROOT / 'packages/assets/pack/building'
from elec import lib   # noqa: E402

BATCHES = ['pieces_a', 'pieces_b']
LAYER = {'security_camera': 3, 'door_opener': 3}   # edge mounts (pieces.json layer 3), the rest layer 2
CLASS_ORDER = ['S', 'T', 'W', 'L']

def registry(upto):
    import importlib
    reg = {}
    for b in BATCHES[:upto]:
        try: mod = importlib.import_module('plc.' + b)
        except ModuleNotFoundError: continue
        for k, v in mod.PIECES.items(): reg[k] = (b, v)
    return reg

def save_page(im, path):
    """Byte-lean page: indexed PNG + tRNS. Exact when the page has <= 256 RGBA colours (masks, small pages); else the 192
    most-used colours (the cel palette: flat faces, ink, glow) stay exact and the remaining 64 entries cover the
    anti-aliased edges / soft smoke + glow (octree), every pixel mapped to its nearest entry in RGBA (no dither)."""
    import numpy as np
    a = np.asarray(im.convert('RGBA')); flat = a.reshape(-1, 4); key = flat.astype(np.uint32) @ np.array([1 << 24, 1 << 16, 1 << 8, 1], np.uint32)
    key[flat[:, 3] == 0] = 0
    uq, inv, cnt = np.unique(key, return_inverse=True, return_counts=True)
    dec = lambda k: np.stack([(k >> 24) & 255, (k >> 16) & 255, (k >> 8) & 255, k & 255], -1).astype(np.int32)
    if len(uq) <= 256:
        pal = dec(uq); idx = inv.astype(np.uint8)
    else:
        order = np.argsort(-cnt); keep = uq[order[:192]]
        if 0 not in keep: keep = np.concatenate([[0], keep[:191]])
        rest = np.isin(key, keep, invert=True)
        rp = Image.fromarray(flat[rest].reshape(1, -1, 4), 'RGBA').quantize(64, method=Image.Quantize.FASTOCTREE, dither=Image.Dither.NONE)
        extra = np.asarray(rp.convert('RGBA')).reshape(-1, 4)
        ex = np.unique(extra.astype(np.uint32) @ np.array([1 << 24, 1 << 16, 1 << 8, 1], np.uint32))
        pal = dec(np.unique(np.concatenate([keep, ex])))[:256]
        idx = np.zeros(len(uq), np.uint8); U = dec(uq); w = np.array([1, 1, 1, 2], np.int32)
        for i in range(0, len(uq), 4096):   # nearest palette entry per unique colour
            d = (((U[i:i + 4096, None, :] - pal[None, :, :]) ** 2) * w).sum(-1); idx[i:i + 4096] = d.argmin(1)
        idx = idx[inv]
    p = Image.fromarray(idx.reshape(a.shape[:2]), 'P'); p.putpalette([int(v) for c in pal for v in c[:3]] + [0] * (768 - 3 * len(pal)))
    p.save(path, optimize=True, transparency=bytes(int(c[3]) for c in pal))

def rot_of(v, row):
    """painted row -> render rotation: PIECES entries may carry a 7th field (rotation per row), e.g. (0, 3) for parts
    that must face the camera in both painted facings (panels, wall fixtures)."""
    return v[6][row] if len(v) > 6 else row

_REG = {}
def job(args):
    upto, key, r, f = args
    if upto not in _REG: _REG[upto] = registry(upto)
    b, v = _REG[upto][key]; fn, fp, cls, rows, nf, fps = v[:6]
    row, r = r, rot_of(v, r)
    seed = zlib.crc32(key.encode()) % 1000
    sh = not getattr(fn, 'no_shadow', False)   # wall / ceiling mounts cast no ground shadow
    if f == 'unlit': g = fn(False, 0.0); out = lib.render_frame(g, r, cls, fp, seed, shadow=sh)
    else: out = lib.render_frame(fn(True, f / nf), r, cls, fp, seed, shadow=sh, geom=lambda: fn(True, f / nf))
    return (key, row, f), out

def layer_of(key):
    p = json.load(open(ROOT / 'packages/gameplay/data/pieces.json'))['pieces']
    d = next((x for x in p if x['key'] == key), {}); return d.get('layer', LAYER.get(key, 2))

def main():
    upto = int(sys.argv[sys.argv.index('--upto') + 1]) if '--upto' in sys.argv else len(BATCHES)
    prev = sys.argv[sys.argv.index('--preview') + 1] if '--preview' in sys.argv else None
    reg = registry(upto)
    jobs = [(upto, k, r, f) for k, (b, v) in reg.items() for r in range(v[3]) for f in ['unlit'] + list(range(v[4]))]
    with ProcessPoolExecutor(os.cpu_count()) as ex: R = dict(ex.map(job, jobs, chunksize=1))
    clipped = sorted({k for (k, r, f), v in R.items() if v['clip']})
    assert not clipped, f'clipped: {clipped}'
    man = json.loads((BLD / 'manifest.building.json').read_text())
    keys = set(reg)
    man['atlases'] = [a for a in man['atlases'] if not a['key'].startswith('plc_')]
    man['sprites'] = [s for s in man['sprites'] if s['key'] not in keys]
    stats = {}
    for cls in CLASS_ORDER:
        ks = [k for k in reg if reg[k][1][2] == cls]
        if not ks: continue
        w, h, ox, oy = lib.CLS[cls]
        cap_c = 2048 // (2 * w); cap = cap_c * (2048 // (2 * h))
        pages_k, cur = [], []
        for k in ks:   # whole pieces per page, in registry order (earlier pieces never move)
            n = reg[k][1][3] * (reg[k][1][4] + 1)
            if cur and sum(reg[x][1][3] * (reg[x][1][4] + 1) for x in cur) + n > cap: pages_k.append(cur); cur = []
            cur.append(k)
        pages_k.append(cur)
        for pi, pks in enumerate(pages_k):
            akey = f'plc_{cls.lower()}' + (f'_{pi + 1}' if pi else '')
            cells = [(k, r, f) for k in pks for r in range(reg[k][1][3]) for f in ['unlit'] + list(range(reg[k][1][4]))]
            cols = min(len(cells), cap_c); nrows = (len(cells) + cols - 1) // cols
            assert nrows * h * 2 <= 2048, (cls, nrows)
            pages = {suf: Image.new('RGBA', (cols * w * s, nrows * h * s), (0, 0, 0, 0)) for suf, s in (('', 1), ('@2x', 2), ('_emissive', 1), ('_emissive@2x', 2))}
            idx = {}
            for i, c in enumerate(cells):
                o = R[c]; x, y = i % cols, i // cols; idx[c] = i
                for suf, im, s in (('', o['col'][0], 1), ('@2x', o['col'][1], 2), ('_emissive', o['em'][0], 1), ('_emissive@2x', o['em'][1], 2)):
                    pages[suf].paste(im, (x * w * s, y * h * s))
            for suf, im in pages.items(): save_page(im, BLD / f'atlases/{akey}{suf}.png')
            man['atlases'].append({'key': akey, 'image': f'atlases/{akey}.png', 'frameW': w, 'frameH': h, 'columns': cols, 'rows': nrows,
                                   'pages': [{'scale': 2, 'image': f'atlases/{akey}@2x.png'}],
                                   'masks': {'emissive': f'atlases/{akey}_emissive.png'}, 'residency': 'stream'})
            for k in pks:
                b, v = reg[k]; fn, fp, _, rows, nf, fps = v[:6]
                lit = [[idx[(k, r, f)] for f in range(nf)] for r in range(rows)]; cold = [idx[(k, r, 'unlit')] for r in range(rows)]
                if not nf: lit = [[c] for c in cold]   # static: one painted frame per facing, plain decor sprite (idle = 1 frame, fps 1)
                anim = {'idle': {'frames': lit[0], 'fps': fps, 'loop': True}, 'unlit': {'frames': [cold[0]], 'fps': 1}} if nf else {'idle': {'frames': [cold[0]], 'fps': 1}}
                if rows == 1: fr = [[lit[0][0]] * 4]; un = [[cold[0]] * 4]
                else:
                    if nf: anim['idle']['rotations'] = [lit[r % rows] for r in range(4)]
                    if nf: anim['unlit']['rotations'] = [[cold[r % rows]] for r in range(4)]
                    fr = [[lit[r % rows][0]] * 4 for r in range(4)]; un = [[cold[r % rows]] * 4 for r in range(4)]
                man['sprites'].append({'key': k, 'category': 'building', 'atlas': akey, 'anchor': {'x': ox / w, 'y': oy / h}, 'animations': anim,
                                       'building': {'piece': k, 'footprint': {'w': fp[0], 'h': fp[1]}, 'layer': layer_of(k), 'frames': fr,
                                                    **({'states': {'unlit': un}} if nf else {}), 'crackOverlay': 'bld_crack'},
                                       'rotationArt': 'mirror' if rows == 1 else 'unique4'})
                stats[k] = dict(cls=cls, atlas=akey, rows=rows, rots=[rot_of(v, r) for r in range(rows)],
                                top=max(R[(k, r, f)]['top'] for r in range(rows) for f in ['unlit'] + list(range(nf))),
                                top_unlit=R[(k, 0, 'unlit')]['top'], frames=rows * (nf + 1))
    (BLD / 'manifest.building.json').write_text(json.dumps(man, indent=1) + '\n')
    json.dump(stats, open(os.environ.get('PLC_STATS', '/workspace/tmp-aa-plc/plc_stats.json'), 'w'), indent=1)
    for k, v in stats.items(): print(k, v)
    if prev:
        import pickle; pickle.dump({k: (v['col'][0], v['em'][0]) for k, v in R.items()}, open(prev, 'wb'))

if __name__ == '__main__':
    main()
