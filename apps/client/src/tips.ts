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
] as const;
/** Next tip index, wrapping around (pure, so the rotation is testable without a timer). */
export const nextTip = (i: number): number => (i + 1) % TIPS.length;
