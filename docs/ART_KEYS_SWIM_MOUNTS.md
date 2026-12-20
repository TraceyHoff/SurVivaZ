# ART_KEYS_SWIM_MOUNTS (Pack 1B: swim for the six remaining mounts + harness overlays)

Same conventions as docs/ART_KEYS_MOUNTS.md: 8 facings (E,SE,S,SW,W,NW,N,NE), dirFrames index = frame*8 + facing, pivot (0.5, 0.9), 1x px; @2x pages are independently rendered hi-res (2x dims, rect x2).

## Animation added to 43 existing sprites: key `swim`

| property | value (identical to mount_moose swim) |
|---|---|
| frames | [0..5] (6) |
| fps | 8 (125 ms/frame) |
| directions / dirStride | 8 / 6 |
| loop | true |
| dirFrames | 48 per sprite, {atlas, rect, anchor}; blank 4x4 cell (anchor .5/.5) = fully occluded fore facing |
| frameMeta | base `mount_<sp>` only: df:<i>.anchors = {seat:{x,y}, water:{x,y=swimWaterY}} (fore / saddles / harness have none, like moose) |

| sprite | swim dirFrames | non-blank cells | blank cells |
|---|---|---|---|
| mount_bison | 48 | 48 | 0 |
| mount_bison_fore | 48 | 18 | 30 |
| mount_deer | 48 | 48 | 0 |
| mount_deer_fore | 48 | 18 | 30 |
| mount_donkey | 48 | 48 | 0 |
| mount_donkey_fore | 48 | 18 | 30 |
| mount_elk | 48 | 48 | 0 |
| mount_elk_fore | 48 | 18 | 30 |
| mount_horse | 48 | 48 | 0 |
| mount_horse_fore | 48 | 18 | 30 |
| mount_saddle_bison_iron | 48 | 48 | 0 |
| mount_saddle_bison_leather | 48 | 48 | 0 |
| mount_saddle_bison_reinforced | 48 | 48 | 0 |
| mount_saddle_bison_steel | 48 | 48 | 0 |
| mount_saddle_deer_iron | 48 | 48 | 0 |
| mount_saddle_deer_leather | 48 | 48 | 0 |
| mount_saddle_deer_reinforced | 48 | 48 | 0 |
| mount_saddle_deer_steel | 48 | 48 | 0 |
| mount_saddle_donkey_iron | 48 | 48 | 0 |
| mount_saddle_donkey_leather | 48 | 48 | 0 |
| mount_saddle_donkey_reinforced | 48 | 48 | 0 |
| mount_saddle_donkey_steel | 48 | 48 | 0 |
| mount_saddle_elk_iron | 48 | 48 | 0 |
| mount_saddle_elk_leather | 48 | 48 | 0 |
| mount_saddle_elk_reinforced | 48 | 48 | 0 |
| mount_saddle_elk_steel | 48 | 48 | 0 |
| mount_saddle_horse_iron | 48 | 48 | 0 |
| mount_saddle_horse_leather | 48 | 48 | 0 |
| mount_saddle_horse_reinforced | 48 | 48 | 0 |
| mount_saddle_horse_steel | 48 | 48 | 0 |
| mount_saddle_yak_iron | 48 | 48 | 0 |
| mount_saddle_yak_leather | 48 | 48 | 0 |
| mount_saddle_yak_reinforced | 48 | 48 | 0 |
| mount_saddle_yak_steel | 48 | 48 | 0 |
| mount_yak | 48 | 48 | 0 |
| mount_yak_fore | 48 | 18 | 30 |
| mount_harness_bison (task361 manifest) | 48 | 48 | 0 |
| mount_harness_deer (task361 manifest) | 48 | 48 | 0 |
| mount_harness_donkey (task361 manifest) | 48 | 48 | 0 |
| mount_harness_elk (task361 manifest) | 48 | 48 | 0 |
| mount_harness_horse (task361 manifest) | 48 | 48 | 0 |
| mount_harness_moose (task361 manifest) | 48 | 48 | 0 |
| mount_harness_yak (task361 manifest) | 48 | 48 | 0 |
| **total** (36 + 7 sprites) | 2064 | 1884 | 180 |

## Atlas pages (all `residency: stream`, placeholder placeholder_animal_l, indexed PNG + @2x + ktx2 twins)

| key | 1x size | colours 1x / 2x | layers | png 1x+2x B | ktx2 1x+2x B |
|---|---|---|---|---|---|
| nature_mount_swim_horse_0 | 1008x96 | 248 / 157 | full | 47048 | 131885 |
| nature_mount_swim_horse_1 | 1008x80 | 194 / 140 | fore, full | 29308 | 89489 |
| nature_mount_swim_horse_2 | 1024x32 | 169 / 175 | saddle_leather | 15004 | 43136 |
| nature_mount_swim_horse_3 | 1024x48 | 218 / 220 | saddle_reinforced | 19703 | 57573 |
| nature_mount_swim_horse_4 | 1024x48 | 133 / 95 | saddle_iron | 16008 | 57972 |
| nature_mount_swim_horse_5 | 1024x64 | 170 / 180 | saddle_steel | 23862 | 79162 |
| nature_mount_swim_donkey_0 | 1024x144 | 240 / 179 | fore, full | 82943 | 187497 |
| nature_mount_swim_donkey_1 | 976x32 | 149 / 162 | saddle_leather | 12117 | 36162 |
| nature_mount_swim_donkey_2 | 1008x32 | 155 / 159 | saddle_reinforced | 15118 | 44827 |
| nature_mount_swim_donkey_3 | 1024x80 | 247 / 234 | saddle_iron, saddle_steel | 32953 | 104903 |
| nature_mount_swim_deer_0 | 992x144 | 230 / 91 | fore, full | 72990 | 192695 |
| nature_mount_swim_deer_1 | 976x32 | 150 / 178 | saddle_leather | 12201 | 36279 |
| nature_mount_swim_deer_2 | 1024x48 | 184 / 208 | saddle_reinforced | 15942 | 48698 |
| nature_mount_swim_deer_3 | 1024x80 | 201 / 240 | saddle_iron, saddle_steel | 33172 | 106655 |
| nature_mount_swim_elk_0 | 992x112 | 240 / 190 | fore, full | 49199 | 140031 |
| nature_mount_swim_elk_1 | 992x128 | 222 / 186 | full | 38402 | 113824 |
| nature_mount_swim_elk_2 | 1008x32 | 154 / 166 | saddle_leather | 13506 | 39766 |
| nature_mount_swim_elk_3 | 1024x48 | 173 / 210 | saddle_reinforced | 17756 | 54049 |
| nature_mount_swim_elk_4 | 1024x48 | 109 / 104 | saddle_iron | 14991 | 54465 |
| nature_mount_swim_elk_5 | 1008x64 | 139 / 155 | saddle_steel | 21928 | 73265 |
| nature_mount_swim_bison_0 | 1008x96 | 229 / 186 | full | 45225 | 113489 |
| nature_mount_swim_bison_1 | 976x128 | 254 / 206 | full | 44481 | 127269 |
| nature_mount_swim_bison_2 | 672x48 | 145 / 135 | fore | 18177 | 48420 |
| nature_mount_swim_bison_3 | 1024x48 | 160 / 173 | saddle_leather | 16513 | 50112 |
| nature_mount_swim_bison_4 | 1024x48 | 196 / 237 | saddle_reinforced | 20437 | 61439 |
| nature_mount_swim_bison_5 | 1024x48 | 150 / 88 | saddle_iron | 16908 | 62147 |
| nature_mount_swim_bison_6 | 1024x64 | 155 / 143 | saddle_steel | 24443 | 81650 |
| nature_mount_swim_yak_0 | 1024x224 | 248 / 223 | fore, full | 88944 | 232278 |
| nature_mount_swim_yak_1 | 1024x48 | 169 / 167 | saddle_leather | 15913 | 48662 |
| nature_mount_swim_yak_2 | 1024x48 | 220 / 217 | saddle_reinforced | 19955 | 60336 |
| nature_mount_swim_yak_3 | 1008x48 | 127 / 106 | saddle_iron | 16513 | 59839 |
| nature_mount_swim_yak_4 | 1024x64 | 156 / 162 | saddle_steel | 24318 | 81151 |
| nature_mount_harness_swim_horse_0 | 1024x48 | 229 / 249 | harness | 16612 | 65608 |
| nature_mount_harness_swim_donkey_0 | 1024x48 | 210 / 215 | harness | 14607 | 57768 |
| nature_mount_harness_swim_deer_0 | 1008x48 | 255 / 233 | harness | 14638 | 57618 |
| nature_mount_harness_swim_elk_0 | 1008x48 | 217 / 243 | harness | 15640 | 62118 |
| nature_mount_harness_swim_bison_0 | 1024x48 | 215 / 242 | harness | 15702 | 63348 |
| nature_mount_harness_swim_bison_1 | 304x32 | 70 / 61 | harness | 2591 | 13496 |
| nature_mount_harness_swim_yak_0 | 1024x48 | 192 / 251 | harness | 14209 | 55360 |
| nature_mount_harness_swim_yak_1 | 544x32 | 86 / 122 | harness | 4397 | 19724 |
| nature_mount_harness_swim_moose_0 | 1008x48 | 233 / 217 | harness | 15791 | 63215 |
| nature_mount_harness_swim_moose_1 | 304x32 | 90 / 58 | harness | 2595 | 12516 |

Base / fore / saddle pages: `nature_mount_swim_<sp>_<n>` (layers bin-packed so every page keeps <= 255 colours at 1x and 2x => lossless palette). Harness pages: `nature_mount_harness_swim_<art>_<n>` (defined in the NATURE manifest; the task361 sprites reference them, the merged registry resolves atlas keys globally).

## Anchors (mount_anchors.json)

- `acts.anims.swim.species` -> [moose, horse, donkey, deer, elk, bison, yak]; riderAnim.swim stays ride_idle.
- `species.<sp>.actSeat.swim[frame][facing]` and `species.<sp>.swimWaterY[frame][facing]` for horse, donkey, deer, elk, bison, yak (see mount_anchors_patch.json). swimWaterY is frame-invariant per facing (as on the moose):

| species | swimWaterY by facing 0..7 (E,SE,S,SW,W,NW,N,NE) | seat.y range | clip px (seat.y - water.y) |
|---|---|---|---|
| moose (shipped) | [7, 10, 7, 5, 6, 10, 5, 5] | -7.95..-3.93 | -17.95..-10.18 |
| horse | [6, 9, 6, 4, 5, 9, 4, 4] | -7.55..-3.74 | -16.55..-8.89 |
| donkey | [5, 7, 4, 3, 4, 7, 4, 3] | -7.28..-4.01 | -14.28..-7.89 |
| deer | [5, 7, 5, 3, 4, 7, 3, 3] | -7.33..-3.96 | -14.33..-7.89 |
| elk | [5, 8, 5, 3, 4, 8, 4, 3] | -7.45..-3.84 | -15.45..-7.89 |
| bison | [7, 11, 7, 5, 7, 10, 6, 5] | -7.89..-4.00 | -17.89..-10.18 |
| yak | [7, 10, 7, 5, 6, 10, 6, 5] | -7.85..-4.03 | -17.85..-10.18 |

## Head-lift rule (only species-specific change vs the moose renderer)

The moose swim holds its head centre ~0.43 m above the water. Low-necked species (bison neck dz -0.18, yak -0.06) would drown their heads with the moose constant, so `swim_params()` in src/swim_mounts_gen.py lifts every non-moose head to max(0.43 m, head radius + 0.16 m) above the surface (+ the usual +-0.03 m bob). Horse/donkey/deer/elk already sit above 0.43 so they use 0.43 m; bison/yak get 0.535 m / 0.475 m. The moose output is unchanged (byte-identical regeneration, checker step 8).

