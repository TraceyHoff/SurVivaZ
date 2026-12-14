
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

## ADR-776: Target lock — persistent mark, TargetNext cycling, overhead chevron

User ask (2026-12-12, third slice of the weapon batch): quick target switching on all
platforms/inputs with an icon over the targeted enemy's head, and targets dropping when they
run out of range. Until now attacks were per-press aim picks (ADR-755) with no persistent
target. Design: the lock lives server-side in combat.ts on the lastHits WeakMap pattern
(targetLocks); validation runs on every input frame in the server's applyInput.

- Picker refactor: attackTargetCandidates returns every auto-targetable creature in the
  ADR-755 picker's own preference order (same scores; stable sort keeps tie order);
  nearestAttackTarget is element 0 — behaviour unchanged (adr755 suite green untouched).
  attackAcquireReach exposes the acquisition distance (melee: swing reach + ATTACK_STEP;
  ranged: weapon range + slack).
- Lock rules: an attack press with no lock acquires through the picker and that becomes the
  lock; a held attack keeps swinging at the lock. The lock drops when the target dies, stops
  being auto-targetable (tamed / petted), or drifts past acquisition reach + TARGET_LOCK_GRACE
  (2 tiles). TargetNext cycles the candidate list with wraparound; with no candidates it
  clears. New edge TargetNext appended to GAMEPLAY_EDGES + EDGE_ACTIONS (no input-queue
  command — applyInput handles it like the ADR-244 stance edges, before the attack branch so
  a same-frame switch + swing already aims at the new target).
- Marker: TargetMark { by: u32 } (networked, appended last in GAMEPLAY_COMPONENTS; by = the
  locking player's clientId) sits on the targeted creature; net.setScope replicates it only
  to the owner. The server's syncTargetMark keeps it in step with the lock every input frame
  and leave() removes a departing player's mark. World schema hash re-pinned
  0x5270f9e0 -> 0x2957da4c (adr360/adr371; appended components need no save migration).
- Client: target-marker.ts (name-tags pattern: own overlay canvas, pure targetMarkPoints,
  bobbing red chevron over the marked creature's head — the client only ever sees its own
  marks, so no identity check). Bindings (Gameplay context): keyboard mouse.middle +
  Backquote; gamepad LT + B (the free LT chord; every pad control is already booked, chords
  are the codebase's answer); touch gains a contextual Target button (touch.btn.target,
  layout anchor 0.85/0.64, portrait 0.74/0.62 — moved after the 320x568 audit found it
  44.6 px from Reload, under the 48 px floor) shown while a hostile is within 12 tiles or a
  lock is held.
- Gates: adr776 gameplay suite 9/9 (candidates order, cycle + wrap, grace hold/drop, death
  drop, ranged reach, registry/edge pins); adr776 server suite 1/1 end-to-end over loopback
  (acquire -> mark replicates to the owner -> TargetNext cycles -> out-of-range drops);
  adr776 client suite 2/2 (marker points, touch label/gating); adr755 + adr180 + adr258 +
  arms + adr134 + the GAMEPLAY_COMPONENTS pin group (adr161/expression/vehicles/adr319/
  adr352/adr353/adr359) + input suites + adr360/adr371 re-pins all green; gameplay/input
  typechecks clean, server/client show only the known pre-existing errors.
  Phone/Xbox checks owed: engage a creature — chevron appears and the held attack stays on
  it; switch with wheel-click / ` / LT+B / the Target button and the chevron moves; the mark
  drops when the creature flees past range; no chevron over pets, mounts, or other players.
- CI fix (2026-12-13): CI #771 caught the adr244 touch-context pin (now lists "target") —
  re-pinned in the fix commit. The same run's vehicle_bandwidth overage (401.1 vs the 400
  kbit/s cap) is NOT from this batch: an A/B in a pristine pre-776 worktree (1e5396fc)
  measures the identical 501.4 B/tick mean — the budget test sits on a 0.3% razor edge and
  flips with runner environment (it passed CI #769 on the same code).
- Budget re-pin (2026-12-13, user-approved): VEHICLE_P2P_BUDGET.hostUplinkKbps 400 -> 420.
  The 401.1 overage is identical on the pre-batch tree (e4e8c1fc); the byte growth came from
  replicated vehicle features added since ADR-102 (seats/passengers, condition, paint). Raw
  caps (mean 600 / p95 1000 / max 2048) unchanged; attribution lives in the test header.

## ADR-777 — Animal aging: real lifespans, old-age death, age in the pet areas (2026-12-13)
Ask: can all animals grow old and die of old age, with lifespans from real life per species
(with variation), and can the pet areas show their age? Before this ADR nothing aged:
Animal.old (ADR-496) is a rare tough spawn variant, not an age.
- Data: ai.json gains `lifespanYears` on all 42 animal archetypes — typical real-life
  lifespans (rabbit 2, wolf 7, deer 8, bear 22, horse 27, turtle 35, parrot 45, bee 0.15).
  validateAiData rejects an animal archetype without one; AnimalDef carries it through.
- Storage: Animal gains appended fields bornTick (i32 — a wild animal in a young world is
  born before tick 0) and lifeTicks (u32). Absent in old saves = 0 = unrolled; the aging
  system / animalAge roll lazily on first sight at a wild-style mixed age, so a legacy pet
  is never killed by the upgrade itself.
- Rolls: at spawn (spawnAnimal, so husbandry babies too) the individual lifespan is the
  species value x U(0.75, 1.25) on the animal's own "animal.life" stream, converted with
  ticksPerYear — the world's own calendar (day length x season lengthDays x 4; seasons-off
  falls back to 15-day seasons). Wild spawn paths (spawner host, pack director) back-date
  the birth to 15–60% of the lifespan via applyWildAge, so wild populations hold mixed
  ages; bred animals start at zero.
- Death: agingSystem runs every AGING_EVERY = 1200 ticks (1/min — no per-tick cost) after
  gameplay.death; an animal past its lifespan gets hp 0 + Dead{cause OldAge (DamageCause 15,
  appended), killer 0} + Died, exactly a combat death's state, so the animal dead sweep
  drops its normal loot and lingers the corpse. OldAge joins KILLERLESS_CAUSES; the client
  death screen's cause mirror gains the label for completeness (players never take it).
- Display: petView (pet + livestock branches) and mountView carry ageYears + ageStage
  (Young <25%, Adult <70%, Old <90%, Elderly beyond, by lifespan fraction); the pet and
  mount panels render "Age: X yrs · Stage" (months under a year). Animal is networked, so
  the client panels compute from replicated fields.
- Deliberate cut (v1): no stat decay in old age — elderly animals keep full speed/strength
  and simply die when their time comes.
- Gate: adr777 8/8 (census + validation, spawn roll bounds, wild-age band, old-age death +
  loot, legacy lazy roll, stage bands, system-order pin, pet/mount view ages); neighbours
  adr360/371, population, adr496, adr719, task14, adr359, adr319, adr352, adr463, adr612,
  task15, adr368, adr353 + client adr612/gameplay-panels all green; gameplay typecheck
  clean, client typecheck shows only the known pre-existing errors.

## ADR-778 — Projectile recovery: arrows, darts and thrown weapons stick, land, and break by tier (2026-12-13)
Ask: can arrows, blowgun darts and throwable melee weapons be picked up after being fired /
thrown; can they break, with the break chance falling as tier rises; does a miss land on the
ground to pick up, and a hit come back from the creature's loot after it dies? Before this
ADR only a thrown weapon that hit survived (loot bag at the target's feet); fired ammo
vanished, and a rejected throw silently stayed in hand.
- Recoverable set (data): the ammo block of 16 kinds gains "recoverable": true — every
  arrow, bolt, dart and the sling stone. Gun ammo (balls, rounds, shells) never recovers.
  AmmoDef carries the flag through the defs loader. Thrown weapons need no flag: a def's
  thrown block is the marker.
- Break chance (data/pvp.json projectileRecovery): base minus a step per tier above 1,
  rolled once per shot / throw on the shooter's "projectile.break" stream. Ammo 35% at
  tier 1 down to 15% at tier 5; thrown weapons 18% down to 6%. Broken = gone, hit or miss.
- Hits stick in the creature: combat/projectiles.ts keeps an authority-side embedded
  store (WeakMap per world — not replicated, not saved; the body is the inventory). A
  thrown weapon embeds as its full slot tuple (durability / crafter / quality kept); ammo
  aggregates by kind. dropAnimalLoot and dropZombieLoot drain the store into the death
  bag (the bag is created for the stuck projectiles even when the loot table rolls empty).
- Misses land: a shot the hit validator rejects (the round was already spent) drops the
  projectile in a ground bag at the target; a rejected throw now actually leaves the hand
  and lands the same way (or breaks). A hit on a building piece lands at the piece's base.
  Landed bags carry the shooter's 60 s owner window and the "thrown" 5-minute lifetime.
- Deliberate cuts: projectiles that hit a human (player or AI) are lost — creatures only;
  a whiff with no target fires nothing; auto-turrets keep consuming their ammo.
- Ride-along fix: the world schema hash re-pin for ADR-777's Animal fields (bornTick /
  lifeTicks) lands here — adr360 / adr371 now pin 0xcf11532e with the attribution on
  ADR-777 (CI #774 caught the stale pin; ADR-778 itself changes no schema).
- Gate: adr778 8/8 (recoverable census, break table, embed -> death loot for animals and
  zombies, ground-bag landing, bow-hit accounting, thrown tuple round-trip, rejected
  shot/throw behaviour); neighbours green: arms, adr755, adr776, adr474, adr496, adr777,
  population, adr160, adr238, adr774, adr362, adr612, task15, adr319/353/359/360/368/371,
  gameplay; gameplay typecheck clean.
- Audit addendum (2026-12-13, same day): the embedded store leaked entries for carriers
  destroyed without looting (distance despawn, crow self-cleanup) — projectiles in them
  were forgotten by the game but not by the store. A per-world despawn hook now deletes a
  destroyed carrier's entry (death loot always drains first). Entity handles are
  generation-packed, so no entry could ever surface on a recycled entity; this is hygiene,
  not a correctness fix. Gate: adr778 9/9.
- ADR-779 rotate buttons clear of the minimap (user, 2026-12-13): the ADR-253 rotate pair sat at a
  fixed top:56px and the ADR-762 minimap card (top 6px, 150 tall) grew over it. The pair now hangs
  below the whole top-right stack — top: calc(58px + safe-area + var(--mmh)) — the same --mmh offset
  the ADR-770 menubar uses, plus the bar's 44px and an 8px gap; minimap hidden, it sits right under
  the menubar instead. Gate: adr253 HUD test re-pinned + adr779_780_781.
- ADR-780 one north (user correction, 2026-12-13; supersedes the ADR-273 basis): north is the tile
  axis (0,-1) and east (+1,0) for movement labels, compass, world map, minimap, seed preview and
  survey — everywhere. geography.ts: NORTH_FACING -3π/4 → -π/2 and worldToNorthUp/northUpToWorld
  are now the identity (kept as the single source of truth), so the world map paints the tile grid
  STRAIGHT (no 45° rotation, no √2 terms in picking/pan/pinch/bounds) with north up-centre, and the
  minimap's existing straight raster and "N" label become true. ADR-273's diagonal north had made
  the iso view's screen-up exactly north; the user ruled for the straight grid and one axis north,
  so in the iso view screen-up is now a tile diagonal (the compass calls q0's up NW). Spawn-point
  compass order (ADR-623/672) already used -y = north and is unchanged — it now agrees with the
  compass for the first time. No sim/save/wire change: facings stay world atan2; only the geographic
  reading of a facing moved (+45° of heading for the same facing). Gates: adr780 (world), adr273 +
  adr292 + task9 + task10 re-pinned with attribution, adr779_780_781.
- ADR-781 camera starts north-view and turns with the compass (user, 2026-12-13): the view quarter
  is no longer persisted — attachCameraRotate always starts at quarter 0 and main.ts resets the
  view when a fresh player entity appears (join / rejoin / new body), instead of reviving the last
  session's quarter. CW input now turns the CAMERA clockwise: rotate(+1) steps the quarter DOWN, so
  screen-up walks the compass clockwise (under ADR-780: NW → NE → SE → SW); ADR-253's step turned
  the world clockwise (screen-up walked the other way). stepView/rotateRequest are unchanged; the
  flip lives in the control's rotate(). Gates: adr253 + adr273 re-pinned, adr779_780_781.
