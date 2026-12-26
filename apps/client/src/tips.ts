/**
 * Task 14: gameplay tips shown on both loading screens (boot + the second post-mode screen), rotating every
 * few seconds. Kept short and tied to systems players actually meet early.
 * Task 16: rotation slowed to 10 s so each tip is readable, and the text darkened one step (still legible
 * against the dark loading-screen gradient — see TIP_COLOR).
 * ADR-618: the list grows to cover the whole game (claims, power, mounts, AI humans, farming, boats,
 * seasons, Creative…) and rotation returns to a brisk 2.5 s at the user's request — with this many tips,
 * a loading screen shows several, and the full set cycles across loads.
 * ADR-621: rotation eased to 3 s at the user's request — a touch more reading time per tip.
 * ADR-659: tip text is bright red on a solid black padded box, so it stays readable on every loading
 * screen (boot, world generation, and the ADR-642 build screen).
 * ADR-675: tips no longer rotate on their own at all — the timer is gone (TIP_ROTATION_MS removed).
 * A tip changes only when the player asks for the next one (ADR-669's inputs: tap/click the tip,
 * ArrowRight, or gamepad A), so a tip stays up as long as it takes to read it.
 * ADR-695: the list grows again (100+ tips) — wounds and infection care, fishing, vehicles, trade
 * stalls, clans, weather fronts, the moon, tracks, floods, ice, and the newest systems (menu
 * shield, explored-map memory, flat building plains, numbered spawn points).
 */
/**
 * ADR-659: bright red tip text (was Task 16's #9C968C warm gray, and #C9C2B8 before that).
 * Paired with TIP_BG, contrast is about 5.6:1 — readable, and clearly red.
 */
export const TIP_COLOR = "#ff2a2a";
/** ADR-659: solid black panel behind every rotating loading / build-screen tip. */
export const TIP_BG = "#000";
/** ADR-659: padding and corner radius of the tip panel (CSS). */
export const TIP_PAD_Y = 6;
export const TIP_PAD_X = 10;
export const TIP_RADIUS = 6;
export const TIPS: readonly string[] = [
  "Raw meat and untreated water can make you sick — boil water at a lit campfire and cook meat before eating.",
  "A cloth mask (fiber ×6) blocks disease spread — wear one near sick players or AI humans.",
  "Pets can guard a spot, a building, a station, or a friend — open your pet's panel and pick Guard.",
  "Hunger drains slowly, thirst faster — keep cooked food and a filled waterskin on you.",
  "Roofs and upper floors need a wall below them somewhere in the same cluster, or they won't place.",
  "A fully enclosed, roofed room holds {temp:8}–{temp:32} — build shelter before the heat wave or the cold snap.",
  "Your pack holds 24 slots — stash spare gear in a chest at your base.",
  "Heat waves are rarer now but still deadly — stay indoors, drink, and rest through the worst of it.",
  "Press M for the world map — place markers for your base, water, and good loot, and share them with your party or clan.",
  "Offer a treat to a wild dog, cat, bird, rabbit or ferret — each species loves some treats and refuses others.",
  "Fence your livestock in and keep the gate shut — an open or broken gate lets them wander off.",
  "Sick? Charcoal Tonic, Salt Brew, Honey Tea, Cooling Brew and Medicated Bandages cure the matching disease — brew them at a campfire.",
  "Your pets and farm animals defend your claim when a zombie wanders in — even fenced animals fight back from behind the fence.",
  "Nothing builds until you plant a Claim Flag (10 logs) — its radius is your land, and the preview shows exactly how far it reaches.",
  "Claimed land is yours to shape: pieces inside your claim can be demolished or picked up and moved, so a base is never stuck.",
  "Abandoned structures out in the wild hold loot, working stations, and sometimes a head start on a home — check every room.",
  "When you die, your bag is yours alone for 60 seconds — after that, anyone can take it. Run fast, or respawn at your bed nearby.",
  "Sleep in a bed to set your respawn point — dying without one sends you back to the world spawn, far from your gear.",
  "Zombies can't notice you inside your bed's safe zone — a bed at base is protection, not just a respawn point.",
  "With zombies off, the wild takes their place: more wolves and fiercer bears, and predator packs hunt at dusk and night instead of hordes.",
  "A wolf pack won't break your walls — it waits outside and watches the doors. Slip out the back, or wait for daylight.",
  "Hire AI humans at your base and give them jobs — a hired hand on Farm harvests your crops while you're away exploring.",
  "AI humans eat, drink, and sleep like you do — keep food and water stocked at base, or your hires go hungry.",
  "A sick AI human seeks care and medicine — keep tonics in a chest at base and they'll dose themselves back to health.",
  "Tame a horse, donkey, deer, elk, moose or buffalo with the food it loves, then ride it — galloping covers a map faster than any cart.",
  "Saddles come in four tiers, and the better ones carry saddlebags — craft them at the Saddlery once your skills allow.",
  "Keep a feeding trough stocked where your mounts graze — a fed mount heals and stays close; an unfed one strays.",
  "Lead a tame animal with a rope to bring it home — walk it inside your claim and the lead releases on its own.",
  "Dung is fertilizer, not trash — spread it on your crops and they'll grow noticeably faster.",
  "Plant a herb planter and you can grow herbs on any ground, even rock or a deck — no tilled soil needed.",
  "A cold frame keeps crops growing through winter instead of going dormant in the cold and dark.",
  "Bees from an Apiary pollinate nearby crops — put the hive by your fields and everything around it yields better.",
  "Hay and grazing keep livestock fed outdoors — a penned animal with grass underfoot rarely needs the trough.",
  "Salt keeps food from spoiling — a smokehouse or dehydrator turns a big hunt into stores that last the season.",
  "Food freezes in the cold — frozen stores keep far longer, so winter hunting is worth the trip.",
  "Seasons last 15 days each — plant with the season ahead in mind, and never let winter catch your stores empty.",
  "Getting soaked chills you fast — dry off by a fire before the cold turns into flu, and wear fur when the snow comes.",
  "Fur clothing is real insulation — a full fur set shrugs off cold that would floor you in cloth.",
  "A well gives your base clean water that never needs boiling — worth the build before your first summer.",
  "Generators burn fuel only as fast as the load demands — the power card tells you how many hours your tank will last.",
  "A gold bolt over a generator or battery means it's live — grey with a red slash means it's off, idle, or empty.",
  "A powered gate opens by hand like any gate when the power's out — power just adds the motor swing and auto-close.",
  "An electric fence only bites while it's powered — cut the power and it goes back to being wire and posts.",
  "Turrets guard while you sleep — arrow, bolt and flame turrets cover your walls, but each one eats ammunition.",
  "Barbed wire slows and cuts anything that pushes through it — a cheap ring of it buys your turrets time.",
  "Six boats wait at a Dock or Shipyard in deep water — the sailboat is fastest, but only when the wind is with you.",
  "Dig with the shovel to raise or lower ground a level at a time — water flows into a dug channel and fills it tile by tile.",
  "A base can go underground — dig down, roof it over, and the surface looks untouched while you live beneath it.",
  "The ramp tool turns a cliff into a walkable slope — no more ledges your carts and animals can't climb.",
  "Wagons, carts and carriages haul what your pack can't — harness a tame animal and drive from the driver's seat.",
  "Every level earns skill points — spend them down the skill trees to unlock new stations, recipes and gear tiers.",
  "Crafting sorts what you can make right now to the top, and your most recent crafts get their own section.",
  "Dye your gear at the dye bench — crafted dyes recolor equipment and pieces so your base looks like yours.",
  "Tools wear out as you use them — a worn axe chops slower, so keep a spare or repair before a big job.",
  "The in-game Guide covers every system in the game — open it from the main menu or the pause menu any time.",
  "Creative mode is chosen when you create the world — Creative players start with every skill unlocked and nothing hunts them.",
  "Zombies on or off is also a world-creation choice — a world's rules are fixed when it's made and can't change later.",
  "Your death screen tells you exactly what killed you — read it, learn from it, and go back better prepared.",
  "Bleeding doesn't stop on its own — bandage a wound fast, and keep a spare bandage where you can reach it mid-fight.",
  "A bite or cut that breaks the skin can fester — Medicated Bandages fight infection, and early care beats a late cure.",
  "Watch the icons by your bars — hunger, thirst, temperature, wounds and infection each have one, and the Guide explains them all.",
  "Cooking beats eating raw every time — cooked meals restore more hunger and never carry sickness.",
  "A fishing rod turns any lake or river into dinner — cast out, wait for the bite, and reel in.",
  "Queue several crafts at once and the bench works through the list while you do other things.",
  "Skill points come from doing — chop, mine, craft and fight, and the matching trees level as you go.",
  "The line under the clock reads your height above or below sea level — one level is one metre, up a hill or down a pit.",
  "Zoom the world map right out to see everywhere you've explored — the map remembers explored ground in full detail.",
  "With the pause menu, Guide or world map open, creatures leave you alone — but fire, falls and deep water still hurt.",
  "Twelve spawn points ring every new world's survey — pick the start that suits your plan, not just the first.",
  "Broad flat plains out in the wilds are prime building land — claim a level bench and foundations go down easy.",
  "New game? The Guide opens when you first enter the world — it covers movement, gathering, crafting, building and staying alive.",
  "Start or join a clan to share map markers and goals — clanmates show on your world map, with their health.",
  "Build a market stall on your claim and price your surplus — shoppers buy from the shelves, and the ledger tracks every sale.",
  "Cold storage slows spoilage to a crawl — keep meat and cooked meals in the coldest storage you have.",
  "In fall and winter a cold snap can drop the temperature hard for a few minutes — the HUD names it; get inside and stoke the fire.",
  "Fronts ease in and out over a minute or two — when the sky turns, you have time to get under a roof before the worst lands.",
  "The moon lights some nights and leaves others pitch black — carry a torch for the dark ones.",
  "A torch or lantern in hand pushes back the dark — its light stops at walls, but pours through open doors and glass.",
  "Smoke on the horizon marks a hearth or campfire — somebody's home is that way, friend or stranger.",
  "Birds circle fresh kills — follow them down to carrion, or to whatever made it.",
  "Deer travel in herds — spook one and the whole herd bolts, so hunt the edge of the herd and pick your moment.",
  "Footprints linger in mud and snow — fresh tracks mean the animal that made them is still close.",
  "Rain fills open containers and water stores left outside — set barrels out before a storm rolls in.",
  "Heavy rain can flood low ground — if your base sits in a hollow, keep stores and beds a level up.",
  "Lakes freeze in deep winter and the ice bears weight — but what's frozen in is stuck until the thaw.",
  "Lightning can fire a dry forest — clear brush back from your walls before the storm season.",
  "Vehicles burn fuel as they run — a dry tank strands you, so carry a spare can on long trips.",
  "Passengers ride in real seats — a full crew travels together, everyone in their own seat.",
  "Vehicle headlights light the road after dark — toggle them from the driver's seat.",
  "A battered vehicle isn't scrap — repairs at a station put a wreck back on the road.",
  "Tamed animals earn skill points of their own — a trained guard animal fights far harder than a fresh tame.",
  "Every mount species has a favourite food — offer the wrong snack and it will walk away unimpressed.",
  "Hired hands prepare for long journeys — food, water and gear — before setting out, so give them time to arrive.",
  "Beds and AI homes project safe zones — hostiles won't hunt you inside one.",
  "Fruit trees and wild crops grow out in the world — harvest as you travel, and mark the best spots on your map.",
  "A sick crowd spreads sickness — keep your distance from anyone coughing, or wear that mask.",
  "Your body feels the air, your clothes and the nearest fire together — dress for the coldest of the three.",
  "A roofed room with a lit hearth stays warm through the night — bank the fire before you sleep.",
  "Abandoned structures sometimes hold working stations — a found forge or bench is a head start worth claiming around.",
  "Mark water, game and good loot on your map as you find them — future you, hungry and lost, will be grateful.",
  "When in doubt, open the Guide — every system in the game has a page, from your main menu or the pause menu.",
] as const;
/** Next tip index, wrapping around (pure, so the rotation is testable without a timer). */
export const nextTip = (i: number): number => (i + 1) % TIPS.length;
/** ADR-753: a random starting tip index, so each loading screen opens on a different tip. */
export const randomTipIndex = (rng: () => number = Math.random): number => Math.min(TIPS.length - 1, Math.max(0, Math.floor(rng() * TIPS.length)));

/**
 * ADR-844: which input the player is using right now, so the "another tip" hint names the control they
 * actually have (a phone has no "A" button and a pad has no "click"). Pure, so the wording is pinned by tests.
 */
export type TipInput = "touch" | "pad" | "mouse";
export const tipHintFor = (mode: TipInput): string =>
  mode === "touch" ? "Tap the tip for another tip" : mode === "pad" ? "Press A for another tip" : "Click the tip or press \u2192 for another tip";
/** ADR-844: starting input mode from the environment — a connected pad or the Xbox shell wins, then a coarse (touch) pointer. */
export const detectTipInput = (env: { coarse: boolean; pad: boolean; xbox: boolean }): TipInput => (env.pad || env.xbox ? "pad" : env.coarse ? "touch" : "mouse");
