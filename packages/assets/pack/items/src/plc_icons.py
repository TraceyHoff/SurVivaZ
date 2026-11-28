# ADR-596 / ADR-597 new placeables icons (brief docs/ART_PLACEABLES_DELIVERY.md section 5). Add-only, same pipeline as elec_icons.py:
#   items_build_plc (stream, CSS-only like items_build_elec): build_<key> for the 24 pieces, cut from each piece's own in-game
#                   art (active frame, painted row 0, @2x; static pieces their single frame) with the ADR-224 cel pass; the
#                   11 powered pieces also register unit_<key> on the SAME cell (inventory icon = build icon, like kit_<key>).
#   items_plc       (resident): dried_fish / dried_fruit food icons, painted with draw.C in cel mode.
# Run from repo root: python3 packages/assets/pack/items/src/plc_icons.py [preview.png]
#   then python3 packages/assets/pack/building/src/elec_encode.py items_build_plc items_plc, gen_icon_css.py, lock:ids:pack.
import json, os, sys
os.environ['CEL'] = '1'
HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, HERE)
ROOT = os.path.normpath(os.path.join(HERE, '../../../../..'))
sys.path.insert(0, os.path.join(ROOT, 'packages/assets/pack/building/src'))
from PIL import Image
from draw import C, lt, dk
from elec_icons import figure, palette, icon, crisp, sheet, ITEMS, BLD
from add_electricity import save_page

PIECES = ['drying_rack', 'tanning_rack', 'tripwire_alarm', 'bedroll', 'rain_barrel', 'compost_bin', 'smokehouse', 'chicken_coop', 'cold_frame',
          'cistern', 'charcoal_kiln', 'brick_kiln', 'sand_filter', 'mini_fridge', 'upright_freezer', 'food_dehydrator', 'water_purifier',
          'electric_grain_mill', 'sprinkler', 'air_conditioner', 'bed_heated', 'electric_fence', 'security_camera', 'door_opener']
POWERED = PIECES[13:]
AT_REST = {'sprinkler', 'security_camera', 'door_opener'}   # icon from the unlit frame (spray / siren glow would clutter 32 px)


def piece_frame(key):
    m = json.load(open(os.path.join(BLD, 'manifest.building.json'))); A = {a['key']: a for a in m['atlases']}
    s = next(x for x in m['sprites'] if x['key'] == key); a = A[s['atlas']]
    fi = s['animations']['unlit' if key in AT_REST else 'idle']['frames'][0]
    pg = next(p for p in a['pages'] if p['scale'] == 2); im = Image.open(os.path.join(BLD, pg['image'])).convert('RGBA')
    fw, fh = a['frameW'] * 2, a['frameH'] * 2; x, y = fi % a['columns'] * fw, fi // a['columns'] * fh
    return im.crop((x, y, x + fw, y + fh))


def from_art(im, small_pad=2):
    f = figure(im); P = palette(f); return icon(f, P, 64, 3, 2), icon(f, P, 32, small_pad, 1)


FISH, FISHD, CORD, APPLE, APPLEC, BERRY = '#a9c6d6', '#7894ac', '#c9a265', '#f2c45a', '#fff0b0', '#b8304f'
def P_dried_fish(c):   # three split, dried fish hung on a cord
    c.stroke([(3, 6), (16, 9), (29, 6)], .9, CORD)
    for i, (x, rot) in enumerate(((8, -1), (16, 0), (24, 1))):
        y0 = 8.5 if i != 1 else 9.5
        body = [(x - 3.2, y0 + 3), (x + 3.2, y0 + 3), (x + 3.8, y0 + 10), (x + 2.6, y0 + 15.5), (x, y0 + 17), (x - 2.6, y0 + 15.5), (x - 3.8, y0 + 10)]
        c.poly([(px + rot * (py - y0) * .08, py) for px, py in body], '#c88a5a' if i == 1 else FISH, shade=.2)
        c.poly([(x - 3 + rot * 1.5, y0 + 17), (x + rot * 1.5, y0 + 15), (x + 3 + rot * 1.5, y0 + 17), (x + rot * 1.5, y0 + 21.5)], FISHD if i != 1 else '#9a5c3c', shade=.15)
        c.line([(x + rot * .3, y0 + 4.5), (x + rot * 1.1, y0 + 14)], .5, dk(FISH, .4) if i != 1 else '#7a4630')
        for k in range(3): c.line([(x - 2.4 + rot * (.4 + k * .3), y0 + 7 + k * 2.6), (x + 2.4 + rot * (.4 + k * .3), y0 + 6 + k * 2.6)], .35, lt(FISH, .5) if i != 1 else '#e0a878')
        c.dot(x - 1.4 + rot * .2, y0 + 5, .55, '#2c2f38')
        c.stroke([(x, y0 + .5), (x, y0 + 3.2)], .5, CORD)
    c.shine(6.5, 13, .7, 200)
def P_dried_fruit(c):   # dried apple rings + a few dried berries in a little pile
    c.ell(16, 25.5, 12, 3.6, '#c9a265', shade=.15)
    for (x, y, r) in ((10.5, 17.5, 5.6), (21, 16.5, 5.8), (15.5, 11, 5.4)):
        c.ell(x, y, r, r * .82, '#d8584a', shade=.22); c.ell(x, y, r * .84, r * .68, APPLEC, ol=False, shade=.12)
        c.ell(x, y, r * .26, r * .22, APPLE, ol=False); c.ell(x, y, r * .12, r * .1, dk(APPLE, .4), ol=False)
        c.line([(x - r * .55, y - r * .1), (x - r * .3, y - r * .45)], .45, '#d2903a')
    for (x, y) in ((7, 23.5), (11, 25), (20.5, 24.5), (24.5, 23), (16, 22.8)):
        c.ell(x, y, 2.1, 1.8, BERRY, shade=.25); c.dot(x - .6, y - .6, .45, '#ff9fb2')
    c.shine(13.5, 9.5, .8, 200)
PAINT = {'dried_fish': P_dried_fish, 'dried_fruit': P_dried_fruit}
def paint(k):
    c = C(32, 8); c.ow = 1.0; PAINT[k](c); return crisp(c.out(64)), crisp(c.out(32))


def main():
    build = [(f'build_{k}', from_art(piece_frame(k))) for k in PIECES]
    small = [(k, paint(k)) for k in PAINT]
    man = json.load(open(os.path.join(ITEMS, 'manifest.items.json')))
    mine = {'items_build_plc', 'items_plc'}; keys = {k for k, _ in build + small} | {'unit_' + k for k in POWERED}
    man['atlases'] = [a for a in man['atlases'] if a['key'] not in mine]
    man['sprites'] = [s for s in man['sprites'] if s['key'] not in keys]
    for ak, ents, cols, res in (('items_build_plc', build, 8, 'stream'), ('items_plc', small, 2, 'resident')):
        s2, rows = sheet([e[1][0] for e in ents], cols, 64); s1, _ = sheet([e[1][1] for e in ents], cols, 32)
        save_page(s1, os.path.join(ITEMS, f'atlases/{ak}.png')); save_page(s2, os.path.join(ITEMS, f'atlases/{ak}@2x.png'))
        man['atlases'].append({'key': ak, 'image': f'atlases/{ak}.png', 'frameW': 32, 'frameH': 32, 'columns': cols, 'rows': rows, 'residency': res,
                               'pages': [{'scale': 2, 'image': f'atlases/{ak}@2x.png'}]})
        for i, (k, _) in enumerate(ents):
            cat = 'item' if ak == 'items_plc' else 'ui'
            man['sprites'].append({'key': k, 'category': cat, 'atlas': ak, 'anchor': {'x': 0.5, 'y': 0.5}, 'animations': {'idle': {'frames': [i], 'fps': 1}}})
            if ak == 'items_build_plc' and k[6:] in POWERED:   # brief section 5: unit_<key> IS its build_<key> cell (no second painting)
                man['sprites'].append({'key': 'unit_' + k[6:], 'category': 'item', 'atlas': ak, 'anchor': {'x': 0.5, 'y': 0.5}, 'animations': {'idle': {'frames': [i], 'fps': 1}}})
        print(ak, s1.size, len(ents))
    open(os.path.join(ITEMS, 'manifest.items.json'), 'w').write(json.dumps(man, indent=1) + '\n')
    if len(sys.argv) > 1:   # preview: @2x cells on a mid-grey card, 1x beneath
        allc = build + small; cols = 13; rows = (len(allc) + cols - 1) // cols
        pv = Image.new('RGBA', (cols * 72 + 8, rows * 112 + 8), (74, 78, 92, 255))
        for i, (k, (b, s)) in enumerate(allc):
            x, y = 8 + (i % cols) * 72, 8 + (i // cols) * 112; pv.alpha_composite(b, (x, y)); pv.alpha_composite(s, (x + 16, y + 70))
        pv.save(sys.argv[1]); print(sys.argv[1], pv.size)


if __name__ == '__main__':
    main()
