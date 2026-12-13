
## ADR-772: Hub body children keep their natural height (build tab rows were crushed)

Playtest (2026-12-12, on the ADR-768–770 build): in the hub's Build tab the pieces showed,
but the category tabs (Structure / Furniture / Hand Crafted / …) and the tier tabs (Twig /
Wood / …) were invisible, so players could not switch type or tier. Root cause is layout,
not data — both tab strips are built (gameplay-panels build case) and the ADR-768 icon fix
had already restored their button styling. The hub body is a flex column
(`.gm-hub-body{display:flex;flex-direction:column}`); a flex item's automatic minimum size
drops to 0 when its own overflow is not visible, and the tab strips (phone media query:
`overflow-x:auto;overflow-y:hidden`) plus the piece grid (`overflow-y:auto`) are the only
children that qualify — so whenever a tab's content is taller than the body, those rows
absorb ALL the shrinkage (down to slivers) while the details section, whose overflow is
visible, keeps its full height. The standalone panels never hit this: their body is a block
container where children keep natural height and the body scrolls. Fix (game-menus CSS):
`.gm-hub-body>*{flex-shrink:0}` — every hub tab now lays out exactly like its standalone
panel, with the body scrolling. No child of any hub tab relies on shrinking or flex-filling
(the world map sizes from its canvas aspect ratio). Gate: adr772_773 test pins the rule in
the injected stylesheet; adr762 hub suite stays green.

## ADR-773: Minimap repaints as tiles stream in (was black until the player moved)

Playtest (2026-12-12): the HUD minimap stayed black until the player moved. The repaint
signature keyed only on the player's position, facing, and the TileMap object's identity —
but tiles stream into the SAME TileMap after spawn, so the first paint (mostly unstreamed,
hence dark) was also the last until the player moved or turned. Fix (minimap.ts): the
signature gains `minimapViewHash` — the loaded-chunk count plus a 5×5 probe grid of tile
ids across the 56-tile view (probes 14 tiles apart, closer than a 32-tile chunk, so any
chunk arriving in view flips a probe; in-place edits like dug channels and floods flip one
too). Cost: 25 getTile probes per 200 ms tick instead of a repaint, and repaints still only
happen when something visible actually changed. Gate: adr772_773 unit tests cover hash
stability, chunk-arrival and probe-tile changes; adr764 minimap suite stays green.

## ADR-774: Weapon expansion — nine new families, tier fills, and the missing ammo (data)

User ask (2026-12-12): more realistic melee + ranged weapon types for all tiers with ammo
for them; per-weapon reach (spear farther than a club, a club farther than a knife, a knife
farther than fists); bows and arrows for all tiers. Survey first: reach already varies per
weapon in items.json and combatSystem enforces it (fists 1.0 < dagger 0.9 aside, knife 1.1 <
club 1.3 < sword 1.7 < spear 2.2), and bows already span tiers 1–5 — the real gaps were
arrows stopping at tier 3, bone_arrow wired into NO bow's ammo list, and families that stop
early (no tier-5 spear/dagger/crossbow/shotgun; maul missing tiers 2/5; machete 1/2/5; bat
tier 1). This batch is data only (items.json + recipes.json + ids.lock via lock:ids);
art is ADR-775, the target lock is ADR-776.

New families (all five material tiers, damage rising per tier, durability on the standard
150/250/400/600/850 ladder): pike (reach 2.7 — the new reach king, slow 0.85 s thrust, no
throw), halberd (2.5, structureMul 0.8), quarterstaff (1.9, 0.35 s, cheap — a shod pole
outreaches a sword, as it should), javelin (1.9 melee, throw-optimised: thrown damage beats
its melee and the spear's throw at tier), tomahawk (1.3, fast, throwable), flail (1.7),
war pick (1.4, structureMul 1.2), sickle (1.1, 0.3 s — joint-fastest swing, ADR-151's
cooldown band is 0.3–0.85), and the blowgun (quiet ranged, range 10) with five dart tiers
(reed/bone/iron/steel/alloy; metal darts pierce). Tier fills: alloy spear, alloy dagger,
alloy crossbow, combat shotgun (tier 5), bronze + alloy maul, bone/bronze/alloy machete,
wooden bat. New ammo: bronze/steel/alloy arrows (damageMul 1.1/1.35/1.55, rising pierce)
and alloy bolts, wired into every bow and crossbow; bone_arrow is finally in every bow's
ammo list too. Recipes mirror each family's existing stations and materials (hand/workbench
for tier 1, anvil for forged tiers; combat shotgun takes gunsmithing 3 like the pump's 2+1).
Pins moved with the data, in their established style: guide recipe count 469 → 533
(adr362), world schema hash 0x13099bed → 0x5270f9e0 (adr360/adr371 — the hash tracks the
item count; ids are append-only so saves stay compatible). The push was three-way merged
onto the remote's ADR-748 preserved-goods data (+14 items, +7 recipes, rice spoil edit)
after blob checks caught the local checkout's staleness — the merged ids.lock is a pure
append (+64/+64, zero changed or removed). Gate: adr774 suite (families, ladder, ammo
wiring, craftability) + defs + adr755 + adr362 + adr151 + adr360 + adr371 green on the
merged tree; full gameplay suite solo: 3,205 passed, remaining failures are the known
pre-existing local-staleness set (adr234 farming audit, task28/task32, and the adr748
drying-rack behaviour tests whose code files are not in this checkout).

## ADR-775: Code-painted art for the ADR-774 weapons (held sprites + icons)

User ask (2026-12-12, with ADR-774): all artwork, icons and animations made in code and
matching the game's graphic design. The binary `held` atlas is full (120/120), so the art
is runtime-painted, the task34/task493 route: new module apps/client/src/adr774-art.ts,
two painted atlases (held_weapons_a: the eight melee families x five tiers; held_weapons_b:
blowguns + the ten tier fills), a layout-only pack fragment (pack/adr774), and the group
registered in all three painter registries (view.ts paint list, painted-groups.ts,
painted-parallel.ts) plus the manifest index and the vite serve allowlist.
Conventions measured from the shipped art, not assumed: held cells are authored UPRIGHT
(butt down, tip up, handle over the (0.5, 0.75) anchor, identical across all 8 facings) —
emitHeld pivots and rotates the cell on the character's hand anchor, and the shipped
spear/club/sword cells are exactly that. Palettes sampled from the shipped pixels (wood
164,100,58; bronze 232,177,140 / 169,88,62; iron 214,227,232 / 161,178,191 / 116,127,146;
steel/alloy continue the brightening ladder). Silhouettes are per family in a shared
weapon-space pen (u along, v across) that also draws the 128px icons in the shipped icons'
diagonal pose; icons install as [data-icon] overrides (the ADR-357 route) for all 64
items — ammo (darts/arrows/bolts) is icon-only, never held. Attack animation stays the
procedural rig swing every weapon uses.
Two painter bugs caught by rendering the cells to maps during the build: (1) Px.ellipseRot
clips long rotated beams to a band around their centre (its shape window uses the unrotated
radii) — a pike shaft rendered as its 1px sheen line with fat bands where short beams
overlapped; Pen.beam now stamps discs along the segment (outline pass, then fill), which
has correct windows at any angle. (2) A pommel's outline pass bled 1px into the next
atlas row — cells are now painted standalone and blitted into the atlas.
Pins moved: adr551 painter counts 18 groups / 74 atlases / 78 variants -> 19 / 76 / 80
(eviction repaint 19 -> 20). Gate: adr775 suite (geometry, per-cell paint + facing
identity, reach-ordered silhouettes, tier/family distinctness, fragment agreement, icon
coverage) + adr551 + pack + adr548/549/406 green; contact-sheet eyeball of all 64 icons
and the held cells done at build time (families read distinctly; the user is the final
visual check in game). Phone checks owed: new weapons show their own held art and icons
at play zoom; nothing else's art changed.
