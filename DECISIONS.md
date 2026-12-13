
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
