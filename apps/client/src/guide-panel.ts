/**
 * ADR-363: the in-game guide window — section list + detail view over the ADR-362 content model.
 *
 * One builder serves both openings: the in-game modal (./game-menus.ts, gm-modal shell) and the main-menu
 * screen (./menu.ts, boot panel). The body is the same DOM in both; only the shell differs, so the guide
 * looks and behaves like the rest of the UI in each place. Guide text comes from the ADR-362 data, never
 * hardcoded here. No search box: the 15 sections are a button grid (the quick-jump), and gamepad LB/RB
 * cycles them through the existing `[data-tabs=tab]` tab pattern — adding a text search would invent a new
 * modal pattern for a list short enough to scan.
 *
 * Section icons render through the menus' own `[data-icon]` mechanism (./gameplay-panels.css): a section
 * shows its icon only when the stylesheet has art for the resolved key, otherwise the title renders
 * text-only — never a broken image. `mount:` / `pet:` resolve through the ADR-364 rules in
 * gameplay-panels.css (the SW idle frame cropped out of the shipped pet/mount atlases).
 *
 * Action images (`{ image, caption }` items, ADR-364) render as a figure: a row of `[data-icon]` tiles
 * composed by ./task364-art.ts (GUIDE_ACTION_IMAGES) plus the caption. Tiles are spans, never `<img>` —
 * the same rule as the section icons — and every tile key is pinned to real pixels by the ADR-364 tests.
 */
import { defaultDefs, discoveryLabel, discoveryName, getGuideQuickStart, getGuideSections, iconForItem, resolvedGuideSection, type ChronicleEntry, type Discovery, type GuideIconRef, type GuideRowIcon, type ResolvedGuideSection } from "@engine/gameplay";
import { chronicleLine } from "./chronicle-text.js";
import { formatTemp, formatTempDelta, loadTempUnit, TEMP_UNIT_EVENT } from "./hud-temp.js";
import { conditionIconImg, iconImg } from "./game-icons.js";
import { buildIconKey, iconKeysFromCss } from "./gameplay-panels.js";
import { guideActionImage } from "./task364-art.js";

const CSS = `.guide{display:flex;flex-direction:column;gap:10px}
.guide-sections{display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:8px}
.guide-sections button{font:700 15px Fredoka,system-ui,sans-serif;min-height:44px;min-width:44px;border-radius:10px;padding:6px 10px;cursor:pointer;box-sizing:border-box;display:flex;align-items:center;gap:6px;text-align:left}
.guide-sections .guide-icon{width:24px;height:24px}
.guide-sections button:focus-visible{outline:3px solid #FFD45A;outline-offset:2px}
.guide-detail{display:flex;flex-direction:column;gap:8px}
.guide-detail h3{margin:0;font-size:19px;color:#74432C;display:flex;align-items:center;gap:8px}
.guide-detail p{margin:0;font-size:14px;line-height:1.4}
.guide-icon{display:inline-block;flex:none;width:28px;height:28px;background:var(--cz-icon,none) var(--cz-ipos,center)/var(--cz-isize,contain) no-repeat}
.guide-fact{display:flex;justify-content:space-between;align-items:baseline;gap:12px;font-size:14px}
.guide-fact-label{display:block;min-width:0}/* ADR-870: inline flow (not flex) so search <mark> highlights never split a word across lines */
.guide-fact-label > .guide-icon,.guide-fact-label > img{vertical-align:middle;margin-right:6px}
.guide-fact .guide-icon{width:20px;height:20px}
.guide-fact b{white-space:nowrap;text-align:right}
.guide-keys{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:14px}
.guide-keys kbd{font:700 13px Fredoka,system-ui,sans-serif;background:#FFFAF0;border:2px solid #4A2F3D;border-radius:6px;padding:2px 7px;box-sizing:border-box}
.guide-image{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:4px 0}
.guide-img-tile{display:inline-block;flex:none;width:44px;height:44px;background:var(--cz-icon,none) var(--cz-ipos,center)/var(--cz-isize,contain) no-repeat}
.guide-img-join{font:700 18px Fredoka,system-ui,sans-serif;color:#74432C}
.guide-image figcaption{font-size:14px;line-height:1.4}
/* ADR-821: PC / Xbox wide-screen Guide — scrollable section sidebar on the left, spacious reading pane on the right. */
@media (min-width:960px) and (min-height:600px){
  .guide{display:grid;grid-template-columns:240px minmax(0,1fr);gap:16px;align-items:start}
  .guide-sections{display:flex;flex-direction:column;gap:6px;max-height:min(68vh,620px);overflow-y:auto;padding:4px 8px 4px 2px;overscroll-behavior:contain}
  .guide-sections button{justify-content:flex-start;width:100%;text-align:left}
  .guide-detail{max-height:min(68vh,620px);overflow-y:auto;padding:12px 16px;border-radius:10px;background:rgba(255,250,240,.65);border:2px solid #E6C47E;overscroll-behavior:contain}
  .guide-top{grid-column:1/-1}
}
/* ADR-870: guide upgrades — search bar, Start here strip, chapter banner, At a glance card, tip callout, fact cards, See also links. */
.guide-top{display:flex;flex-direction:column;gap:8px;min-width:0}
.guide-search{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}
.guide-search-box{position:relative;flex:1 1 220px;min-width:0;display:flex;align-items:center}
.guide-search-box::before{content:"⌕";position:absolute;left:12px;font-size:20px;color:#74432C;pointer-events:none;line-height:1}
.guide-search input{flex:1;min-width:0;width:100%;min-height:44px;box-sizing:border-box;font:600 16px Fredoka,system-ui,sans-serif;color:#3B2433;background:#FFFAF0;border:3px solid #74432C;border-radius:12px;padding:6px 44px 6px 36px}
.guide-search input:focus-visible{outline:3px solid #FFD45A;outline-offset:2px}
.guide-search input::-webkit-search-cancel-button{display:none}
.guide-search .guide-search-clear{position:absolute;right:4px;min-width:36px;min-height:36px;width:36px;height:36px;padding:0;border-radius:9px;font-size:16px;line-height:1}
.guide-search-status{font:600 13px Fredoka,system-ui,sans-serif;color:#74432C;flex:0 1 auto;min-width:0}
.guide-quick{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.guide-quick-label{font:700 13px Fredoka,system-ui,sans-serif;color:#74432C;text-transform:uppercase;letter-spacing:.06em;margin-right:2px}
.guide-quick button{font:700 14px Fredoka,system-ui,sans-serif;min-height:44px;border-radius:999px;padding:4px 12px 4px 8px;display:inline-flex;align-items:center;gap:6px;cursor:pointer;box-sizing:border-box;max-width:100%}
.guide-quick .guide-icon{width:22px;height:22px}
.guide-sections button[hidden],.guide-quick[hidden]{display:none}
.guide-sections button{flex-wrap:wrap;overflow-wrap:normal;word-break:normal}
.guide-sections button.guide-hit::after{margin-left:auto;flex:none}
.guide-sections button.guide-hit::after{content:attr(data-hits);margin-left:auto;font-size:12px;background:#FFD45A;color:#3B2433;border-radius:999px;padding:0 7px;line-height:18px}
.guide-chapter{display:flex;align-items:center;gap:12px;padding:10px 14px;border-radius:12px;background:linear-gradient(135deg,#8A5234 0%,#6B3E2A 60%,#5A3324 100%);color:#FFF6E3;border:2px solid #432C24;box-shadow:0 3px 0 #432C24;min-width:0}
.guide-detail .guide-chapter h3{margin:0;font-size:21px;color:#FFF6E3;display:block;min-width:0;overflow-wrap:break-word}
.guide-chapter-icon{flex:none;width:46px;height:46px;border-radius:12px;background:rgba(255,246,227,.92);border:2px solid #E6C47E;display:flex;align-items:center;justify-content:center}
.guide-chapter-icon .guide-icon{width:34px;height:34px}
.guide-chapter-text{display:flex;flex-direction:column;gap:2px;min-width:0}
.guide-chapter-kicker{font:700 11px Fredoka,system-ui,sans-serif;letter-spacing:.1em;text-transform:uppercase;color:#FFD45A}
.guide-detail .guide-intro{font-size:15px;line-height:1.45;color:#5A3324;font-weight:600}
.guide-glance{background:#FFF6E3;border:2px solid #E6C47E;border-left:6px solid #5A9A4A;border-radius:10px;padding:8px 12px}
.guide-glance h4,.guide-related h4{margin:0 0 4px;font:700 13px Fredoka,system-ui,sans-serif;letter-spacing:.08em;text-transform:uppercase;color:#3F6E33}
.guide-glance ul{margin:0;padding-left:18px;display:flex;flex-direction:column;gap:3px}
.guide-glance li{font-size:14px;line-height:1.4}
.guide-tip{display:flex;gap:8px;align-items:flex-start;background:#FFF1C9;border:2px solid #E0B85A;border-radius:10px;padding:8px 12px;font-size:14px;line-height:1.4}
.guide-tip-badge{flex:none;font:700 12px Fredoka,system-ui,sans-serif;background:#E0A93B;color:#3B2433;border-radius:999px;padding:2px 9px;margin-top:1px}
.guide-detail p.guide-text{line-height:1.45}
.guide-facts{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:6px}
.guide-facts .guide-fact{flex-direction:column;align-items:flex-start;justify-content:flex-start;gap:2px;background:#FFFAF0;border:2px solid #E6C47E;border-radius:10px;padding:6px 10px;min-width:0}
.guide-facts .guide-fact b{white-space:normal;text-align:left;color:#5A3324;font-size:16px;overflow-wrap:anywhere}
.guide-facts .guide-fact-label{font-size:13px;color:#6B4A3A}
.guide-related{display:flex;flex-direction:column;gap:6px;border-top:2px dashed #E6C47E;padding-top:8px;margin-top:4px}
.guide-related-links{display:flex;flex-wrap:wrap;gap:6px}
.guide-related button{font:700 14px Fredoka,system-ui,sans-serif;min-height:44px;border-radius:999px;padding:4px 12px;display:inline-flex;align-items:center;gap:6px;cursor:pointer;box-sizing:border-box;max-width:100%}
.guide-related .guide-icon{width:22px;height:22px}
.guide-empty{font-size:14px;line-height:1.4;background:#FFF6E3;border:2px dashed #E6C47E;border-radius:10px;padding:10px 12px}
.guide-results{display:flex;flex-direction:column;gap:6px}
.guide-result{display:flex;flex-direction:column;align-items:flex-start;gap:2px;text-align:left;min-height:44px;border-radius:10px;padding:8px 12px;cursor:pointer;width:100%;box-sizing:border-box}
.guide-result-chapter{font-size:12px;letter-spacing:.06em;text-transform:uppercase;opacity:.85}
.guide-result-snippet{font-size:14px;font-weight:600;white-space:normal;overflow-wrap:anywhere}
mark.guide-mark{background:#FFD45A;color:#3B2433;border-radius:3px;padding:0 1px}
@media (max-width:480px){
  .guide-sections{grid-template-columns:repeat(auto-fill,minmax(150px,1fr))}
  .guide-chapter{padding:8px 10px;gap:8px}
  .guide-chapter h3{font-size:18px}
  .guide-chapter-icon{width:38px;height:38px}
  .guide-chapter-icon .guide-icon{width:28px;height:28px}
  .guide-facts{grid-template-columns:repeat(auto-fill,minmax(140px,1fr))}
}`;

/** Inject the guide stylesheet once (same pattern as GameMenus' `#gm-style`). */
export function installGuideCss(doc: Document = document): void {
  if (doc.getElementById("guide-style")) return;
  const st = doc.createElement("style"); st.id = "guide-style"; st.textContent = CSS; doc.head.append(st);
}

/**
 * The `[data-icon]` keys the shipped stylesheet has art for (same scan as gameplay-panels' hasIcon).
 * ADR-853: scanned ONCE per document and cached — this used to re-read every rule's full
 * cssText on every buildGuidePanel() call (the panels' stylesheet is ~170 KB with ~1,200
 * icon rules; ADR-846 measured this scan class at ~51–56 ms on a 4x-throttled phone, paid
 * on every Guide open, boot menu and in-game alike). The scan text mirrors gameplay-panels'
 * ruleScanText: a style rule's selector only (declarations never hold a `[data-icon=…]`
 * selector), cssText only for rules without one (@media nests rules).
 */
const guideIconCache = new WeakMap<Document, Set<string>>();
export function guideIconKeysFromDom(doc: Document = document): Set<string> {
  const hit = guideIconCache.get(doc);
  if (hit) return hit;
  const texts: string[] = [];
  try { for (const sh of Array.from(doc.styleSheets)) { try { for (const r of Array.from(sh.cssRules)) texts.push(typeof (r as CSSStyleRule).selectorText === "string" ? (r as CSSStyleRule).selectorText : r.cssText); } catch { /* cross-origin sheet */ } } } catch { /* no DOM */ }
  const keys = iconKeysFromCss(texts);
  guideIconCache.set(doc, keys);
  return keys;
}

/** Test seam: forget the cached guide icon set for a document. */
export function resetGuideIconCacheForTests(doc: Document = document): void { guideIconCache.delete(doc); }

/**
 * `has` for the icon resolver: true when the stylesheet carries the key — or when no stylesheet info is
 * available at all (tests / headless), where keys are kept as-is, like gameplay-panels' hasIcon.
 */
export function hasGuideIcon(key: string, known: Set<string> = guideIconKeysFromDom()): boolean {
  return known.size === 0 || known.has(key);
}

/**
 * Resolve a guide icon ref to a `[data-icon]` key the shipped stylesheet has art for, or undefined when
 * no art exists yet (the section renders text-only; ADR-364). `item:` uses the item's own sprite key via
 * the same `iconForItem` fallback the panels use; `piece:` uses the build-menu icon (`build_<key>`,
 * tiered candidates first); `vehicle:` uses the runtime-painted kit icon key from ADR-361; `pet:` /
 * `mount:` use the ADR-364 atlas-crop rules (`pet_<key>` / `mount_<key>`, the SW idle frame).
 */
export function guideIconKey(icon: GuideIconRef, has: (k: string) => boolean): string | undefined {
  const [kind, key] = icon.split(":", 2);
  if (!kind || !key) return undefined;
  switch (kind) {
    case "item": {
      try {
        const defs = defaultDefs();
        const it = defs.items.get(defs.itemId(key));
        if (!it) return undefined;
        const k = iconForItem(it, has);
        return has(k) ? k : undefined;
      } catch { return undefined; }
    }
    case "piece": return buildIconKey(key, 1, true, has);
    case "vehicle": { const k = `item_vehicle_kit_${key}`; return has(k) ? k : undefined; }
    case "pet": { const k = `pet_${key}`; return has(k) ? k : undefined; }
    case "mount": { const k = `mount_${key}`; return has(k) ? k : undefined; }
    default: return undefined;
  }
}

/**
 * The icon node for one fact row (ADR-387), or undefined when the row's icon has no art yet.
 * `guide` keys render as [data-icon] spans through the same hook as section icons; `condition`
 * icons (diseaseIcon results) render through conditionIconImg — the HUD's own status-art path, an
 * <img> that stays hidden until the UI atlas loads; `file` icons are embedded ic_ PNGs via iconImg.
 * A row whose icon resolves to nothing renders text-only, never a broken image.
 */
function factIconNode(icon: GuideRowIcon, has: (k: string) => boolean, label: string): Node | undefined {
  if (icon.kind === "guide") {
    const key = guideIconKey(icon.key, has);
    if (!key) return undefined;
    const ic = document.createElement("span"); ic.className = "guide-icon"; ic.dataset["role"] = "ic"; ic.dataset["icon"] = key;
    ic.setAttribute("aria-hidden", "true");
    return ic;
  }
  if (icon.kind === "condition") return conditionIconImg(icon.icon, 20, label);
  return iconImg(icon.file, 20, label);
}


/**
 * ADR-870 / ADR-282: guide temperature facts are resolved by gameplay as Fahrenheit strings ("32 °F",
 * "0–35 °F", "+15 °C (+27 °F)"). Show them in the player's chosen unit through hud-temp: °F keeps the
 * resolved string as is; °C converts back to the Celsius reading (the Fahrenheit rounding is exactly
 * invertible for the guide's values) and formats it with formatTemp / formatTempDelta.
 */
export function localizeGuideTemp(value: string, unit: "C" | "F" = loadTempUnit()): string {
  if (unit === "F") return value;
  const delta = /^\+(\d+(?:\.\d+)?) °C \(\+\d+(?:\.\d+)? °F\)$/.exec(value);
  if (delta) return `+${formatTempDelta(Number(delta[1]), "C", 0)}`;
  const range = /^(-?\d+)–(-?\d+) °F$/.exec(value);
  if (range) return `${formatTemp(fToC(Number(range[1])), "C")}–${formatTemp(fToC(Number(range[2])), "C")}`;
  const one = /^(-?\d+) °F$/.exec(value);
  if (one) return formatTemp(fToC(Number(one[1])), "C");
  return value;
}
const fToC = (f: number): number => ((f - 32) * 5) / 9;

/** ADR-870: wrap every case-insensitive occurrence of `q` inside the text nodes under `root` in <mark>. */
export function highlightGuideMatches(root: HTMLElement, q: string): number {
  const needle = q.trim().toLowerCase();
  if (!needle) return 0;
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */);
  const nodes: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const parent = (n as Text).parentElement;
    if (parent && !parent.closest("mark")) nodes.push(n as Text);
  }
  let count = 0;
  for (const node of nodes) {
    const text = node.data; const lower = text.toLowerCase();
    let i = lower.indexOf(needle);
    if (i < 0) continue;
    const frag = doc.createDocumentFragment();
    let last = 0;
    while (i >= 0) {
      if (i > last) frag.append(text.slice(last, i));
      const m = doc.createElement("mark"); m.className = "guide-mark"; m.textContent = text.slice(i, i + needle.length);
      frag.append(m); count++;
      last = i + needle.length;
      i = lower.indexOf(needle, last);
    }
    if (last < text.length) frag.append(text.slice(last));
    node.replaceWith(frag);
  }
  return count;
}

/** ADR-870: every searchable line of a resolved chapter (title, intro, glance, tip, body text). */
function sectionLines(s: ResolvedGuideSection): string[] {
  const lines: string[] = [s.intro, ...s.glance];
  if (s.tip) lines.push(s.tip);
  for (const it of s.items) {
    if (it.kind === "text") lines.push(it.text);
    else if (it.kind === "fact") lines.push(`${it.label}: ${localizeGuideTemp(it.value)}`);
    else if (it.kind === "image") lines.push(it.caption);
    else lines.push(`${it.keys.join(" ")} ${it.label}`);
  }
  return lines;
}

function matchesQuery(hay: string, q: string): boolean {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const h = hay.toLowerCase();
  return words.length > 0 && words.every((w) => h.includes(w));
}

function renderGuideSection(s: ResolvedGuideSection, has: (k: string) => boolean, jump?: (id: string) => void, chapterNo?: { n: number; total: number }): Node[] {
  const out: Node[] = [];
  // ADR-870: themed chapter banner — icon medallion, "Chapter n of N" kicker and the title.
  const banner = document.createElement("div"); banner.className = "guide-chapter"; banner.dataset["role"] = "guide-chapter";
  const icon = guideIconKey(s.icon, has);
  if (icon) {
    const med = document.createElement("span"); med.className = "guide-chapter-icon"; med.setAttribute("aria-hidden", "true");
    const ic = document.createElement("span"); ic.className = "guide-icon"; ic.dataset["role"] = "ic"; ic.dataset["icon"] = icon;
    med.append(ic); banner.append(med);
  }
  const ct = document.createElement("div"); ct.className = "guide-chapter-text";
  if (chapterNo) {
    const k = document.createElement("span"); k.className = "guide-chapter-kicker"; k.dataset["role"] = "guide-kicker";
    k.textContent = `Chapter ${chapterNo.n} of ${chapterNo.total}`; ct.append(k);
  }
  const h = document.createElement("h3"); h.dataset["role"] = "guide-title";
  h.append(s.title);
  ct.append(h); banner.append(ct);
  const intro = document.createElement("p"); intro.className = "guide-intro"; intro.dataset["role"] = "guide-intro"; intro.textContent = s.intro;
  out.push(banner, intro);
  // ADR-870: "At a glance" card — the chapter's key points in short plain-English lines.
  if (s.glance.length) {
    const g = document.createElement("div"); g.className = "guide-glance"; g.dataset["role"] = "guide-glance";
    const gh = document.createElement("h4"); gh.textContent = "At a glance";
    const ul = document.createElement("ul");
    for (const line of s.glance) { const li = document.createElement("li"); li.dataset["role"] = "guide-glance-line"; li.textContent = line; ul.append(li); }
    g.append(gh, ul); out.push(g);
  }
  for (const item of s.items) {
    if (item.kind === "text") {
      const p = document.createElement("p"); p.className = "guide-text"; p.dataset["role"] = "guide-text"; p.textContent = item.text; out.push(p);
    } else if (item.kind === "fact") {
      const row = document.createElement("div"); row.className = "guide-fact"; row.dataset["role"] = "guide-fact";
      // ADR-387: the row's icon immediately before its label — the broken-leg status icon before
      // "Broken Leg", the pet before its treats, the piece before its numbers. No icon, no node.
      const l = document.createElement("span"); l.className = "guide-fact-label";
      const ic = item.icon ? factIconNode(item.icon, has, item.label) : undefined;
      if (ic) l.append(ic);
      l.append(document.createTextNode(item.label));
      const v = document.createElement("b"); v.textContent = localizeGuideTemp(item.value);
      row.append(l, v);
      // ADR-870: consecutive fact rows render together as a grid of small stat cards.
      const prev = out[out.length - 1] as HTMLElement | undefined;
      if (prev && prev instanceof HTMLElement && prev.classList.contains("guide-facts")) prev.append(row);
      else { const grid = document.createElement("div"); grid.className = "guide-facts"; grid.dataset["role"] = "guide-facts"; grid.append(row); out.push(grid); }
    } else if (item.kind === "image") {
      // An action image: a row of [data-icon] tiles from the ADR-364 registry plus its caption. Tiles
      // are spans (never <img>); a tile with no art yet shows as an empty box, never a broken image.
      const img = guideActionImage(item.image);
      const fig = document.createElement("figure"); fig.className = "guide-image"; fig.dataset["role"] = "guide-image"; fig.dataset["image"] = item.image;
      if (img) {
        img.tiles.forEach((key, i) => {
          if (i > 0) {
            const join = document.createElement("span"); join.className = "guide-img-join"; join.setAttribute("aria-hidden", "true");
            join.textContent = img.join; fig.append(join);
          }
          const tile = document.createElement("span"); tile.className = "guide-img-tile"; tile.dataset["role"] = "guide-img-tile";
          tile.dataset["icon"] = key; tile.setAttribute("aria-hidden", "true"); fig.append(tile);
        });
      }
      const cap = document.createElement("figcaption"); cap.textContent = item.caption; fig.append(cap);
      out.push(fig);
    } else {
      const row = document.createElement("div"); row.className = "guide-keys"; row.dataset["role"] = "guide-keys";
      for (const k of item.keys) { const chip = document.createElement("kbd"); chip.textContent = k; row.append(chip); }
      const l = document.createElement("span"); l.textContent = item.label; row.append(l); out.push(row);
    }
  }
  // ADR-870: tip callout, then "See also" jump links to related chapters.
  if (s.tip) {
    const tip = document.createElement("div"); tip.className = "guide-tip"; tip.dataset["role"] = "guide-tip";
    const b = document.createElement("span"); b.className = "guide-tip-badge"; b.textContent = "Tip";
    const t = document.createElement("span"); t.textContent = s.tip;
    tip.append(b, t); out.push(tip);
  }
  if (jump && s.related.length) {
    const rel = document.createElement("div"); rel.className = "guide-related"; rel.dataset["role"] = "guide-related";
    const rh = document.createElement("h4"); rh.textContent = "See also";
    const links = document.createElement("div"); links.className = "guide-related-links";
    for (const id of s.related) {
      const target = resolvedGuideSection(id);
      if (!target) continue;
      const b = document.createElement("button"); b.type = "button"; b.className = "alt";
      b.dataset["guideRelated"] = id; b.dataset["key"] = `guide-related-${id}`;
      const ric = guideIconKey(target.icon, has);
      if (ric) { const ic = document.createElement("span"); ic.className = "guide-icon"; ic.dataset["role"] = "ic"; ic.dataset["icon"] = ric; ic.setAttribute("aria-hidden", "true"); b.append(ic); }
      b.append(document.createTextNode(target.title));
      b.addEventListener("click", () => jump(id));
      links.append(b);
    }
    rel.append(rh, links); out.push(rel);
  }
  return out;
}

/**
 * ADR-498: render the journal detail — the player's discoveries, most recent first. A row is the
 * discovery's label with its chunk coords; an empty journal gets an invitation, not a blank page.
 * Uses the same .guide-fact rows as the static sections, so no new stylesheet is needed.
 */
function renderJournal(journal: Discovery[], seed?: number): Node[] {
  const out: Node[] = [];
  const h = document.createElement("h3"); h.dataset["role"] = "guide-title"; h.append("Discoveries");
  const intro = document.createElement("p"); intro.className = "guide-intro"; intro.dataset["role"] = "guide-intro";
  intro.textContent = journal.length
    ? "Places you have found — the journal grows as you explore new ground."
    : "No discoveries yet — explore new ground and the places you find will be written here.";
  out.push(h, intro);
  for (const d of journal) {
    const row = document.createElement("div"); row.className = "guide-fact"; row.dataset["role"] = "guide-discovery";
    const l = document.createElement("span"); l.className = "guide-fact-label";
    // ADR-806: with the world seed, the row carries the place's procedural name (a pure
    // hash — nothing stored); without one (boot panel) the generic label stands.
    l.append(document.createTextNode(seed !== undefined ? discoveryName(seed, d) : discoveryLabel(d.kind)));
    const v = document.createElement("b"); v.textContent = `(${d.cx}, ${d.cy})`;
    row.append(l, v); out.push(row);
  }
  return out;
}

/**
 * ADR-727: render the chronicle detail — the survivor's story, oldest first (it reads like a
 * story). An empty chronicle gets an invitation, not a blank page. Same .guide-fact rows as
 * the static sections, so no new stylesheet is needed.
 */
function renderChronicle(entries: ChronicleEntry[]): Node[] {
  const out: Node[] = [];
  const h = document.createElement("h3"); h.dataset["role"] = "guide-title"; h.append("Your story so far");
  const intro = document.createElement("p"); intro.className = "guide-intro"; intro.dataset["role"] = "guide-intro";
  intro.textContent = entries.length
    ? "The story of this survivor, written as it happened."
    : "Your story is just beginning — survive, build, tame and explore, and it will be written here.";
  out.push(h, intro);
  for (const e of entries) {
    const row = document.createElement("div"); row.className = "guide-fact"; row.dataset["role"] = "guide-chronicle";
    const l = document.createElement("span"); l.className = "guide-fact-label";
    l.append(document.createTextNode(chronicleLine(e)));
    row.append(l); out.push(row);
  }
  return out;
}

/**
 * Build the guide body: the section list (quick-jump; `[data-tabs=tab]` so gamepad LB/RB cycles it like
 * other tabbed panels) above the selected section's detail. Works inside a gm-modal and inside a boot
 * panel; the caller owns the shell, the close button and the pause flow.
 *
 * ADR-498: when `journal` is supplied (the in-game Guide, from the local player's Discoveries), a
 * 16th "Discoveries" section is appended — a dynamic section, not a guide.json entry (the Guide
 * model is static data; a per-player journal cannot live there). The boot panel passes no journal,
 * so the main-menu Guide keeps its 15 static sections.
 */
export function buildGuidePanel(initialId?: string, journal?: Discovery[], chronicle?: ChronicleEntry[], seed?: number): HTMLElement {
  installGuideCss();
  // ADR-387: opening the Guide ensures its book icon exists — the boot menu can show the Guide
  // before the view runs its startup installs, and this is idempotent (same pattern as installGuideCss).
  const sections = getGuideSections();
  const known = guideIconKeysFromDom();
  const has = (k: string): boolean => hasGuideIcon(k, known);
  const el = document.createElement("div"); el.className = "guide"; el.dataset["role"] = "guide";
  const list = document.createElement("div"); list.className = "guide-sections"; list.dataset["tabs"] = "tab";
  list.setAttribute("aria-label", "Guide sections");
  const detail = document.createElement("div"); detail.className = "guide-detail"; detail.dataset["role"] = "guide-detail";
  let selectedId = (initialId === "discoveries" && journal !== undefined ? "discoveries" : sections.find((s) => s.id === initialId)?.id) ?? sections[0]!.id;
  let query = "";
  const resolved = new Map(sections.map((s) => [s.id, resolvedGuideSection(s.id)!] as const));
  const chapterNo = (id: string): { n: number; total: number } => ({ n: sections.findIndex((s) => s.id === id) + 1, total: sections.length });

  // ADR-870: search bar — filters the chapter list live and highlights matches in the open chapter.
  const top = document.createElement("div"); top.className = "guide-top"; top.dataset["role"] = "guide-top";
  const search = document.createElement("div"); search.className = "guide-search"; search.dataset["role"] = "guide-search";
  const box = document.createElement("label"); box.className = "guide-search-box";
  const input = document.createElement("input"); input.type = "search"; input.placeholder = "Search the guide…";
  input.setAttribute("aria-label", "Search the guide"); input.dataset["role"] = "guide-search-input"; input.dataset["key"] = "guide-search";
  input.autocomplete = "off"; input.spellcheck = false;
  const clear = document.createElement("button"); clear.type = "button"; clear.className = "alt guide-search-clear";
  clear.textContent = "✕"; clear.setAttribute("aria-label", "Clear search"); clear.dataset["role"] = "guide-search-clear"; clear.dataset["key"] = "guide-search-clear";
  clear.hidden = true;
  box.append(input, clear);
  const status = document.createElement("span"); status.className = "guide-search-status"; status.dataset["role"] = "guide-search-status";
  status.setAttribute("aria-live", "polite");
  search.append(box, status);

  // ADR-870: "Start here" quick-start strip — one tap to the chapters a new survivor needs first.
  const quick = document.createElement("div"); quick.className = "guide-quick"; quick.dataset["role"] = "guide-quick";
  quick.setAttribute("aria-label", "Start here");
  const ql = document.createElement("span"); ql.className = "guide-quick-label"; ql.textContent = "Start here";
  quick.append(ql);
  for (const q of getGuideQuickStart()) {
    if (!resolved.has(q.section)) continue;
    const b = document.createElement("button"); b.type = "button"; b.className = "alt";
    b.dataset["guideQuick"] = q.section; b.dataset["key"] = `guide-quick-${q.section}`;
    const ic = guideIconKey(q.icon, has);
    if (ic) { const s = document.createElement("span"); s.className = "guide-icon"; s.dataset["role"] = "ic"; s.dataset["icon"] = ic; s.setAttribute("aria-hidden", "true"); b.append(s); }
    b.append(document.createTextNode(q.label));
    b.addEventListener("click", () => jumpTo(q.section));
    quick.append(b);
  }
  top.append(search, quick);

  const markSelected = (id: string): void => {
    for (const b of Array.from(list.querySelectorAll<HTMLButtonElement>("button"))) {
      const on = b.dataset["guideSection"] === id;
      // Same tab convention as the chat channels: selected is the plain (green) button, the rest are "alt" —
      // cycleTabs (gamepad LB/RB) reads the current tab from aria-pressed / the missing "alt" class.
      b.className = (on ? "" : "alt") + (b.classList.contains("guide-hit") ? " guide-hit" : ""); b.setAttribute("aria-pressed", String(on));
    }
  };
  const highlight = (): void => { if (query.trim()) highlightGuideMatches(detail, query); };
  const render = (id: string): void => {
    if (id === "discoveries" && journal !== undefined) {
      selectedId = id;
      markSelected(id);
      detail.replaceChildren(...renderJournal(journal, seed));
      highlight();
      return;
    }
    if (id === "chronicle" && chronicle !== undefined) {
      selectedId = id;
      markSelected(id);
      detail.replaceChildren(...renderChronicle(chronicle));
      highlight();
      return;
    }
    const s = resolved.get(id);
    if (!s) return;
    selectedId = id;
    markSelected(id);
    detail.replaceChildren(...renderGuideSection(s, has, jumpTo, chapterNo(id)));
    detail.scrollTop = 0;
    highlight();
  };
  /** ADR-870: open a chapter from a See also link, a Start here button or a search result (clears nothing unless hidden). */
  function jumpTo(id: string): void {
    if (query.trim()) { query = ""; input.value = ""; applyFilter(); }
    render(id);
    const b = list.querySelector<HTMLButtonElement>(`[data-guide-section="${id}"]`);
    b?.focus();
    b?.scrollIntoView?.({ block: "nearest" });
  }

  /** ADR-870: live filter. Chapters with no match are hidden (and skipped by gamepad LB/RB); matching
   *  chapters show a hit count. If the open chapter drops out, the first matching chapter opens. */
  function applyFilter(): void {
    const q = query.trim();
    clear.hidden = q.length === 0;
    quick.hidden = q.length > 0;
    let chapters = 0; let hits = 0; let firstMatch: string | undefined;
    for (const b of Array.from(list.querySelectorAll<HTMLButtonElement>("button"))) {
      const id = b.dataset["guideSection"] ?? "";
      b.classList.remove("guide-hit"); delete b.dataset["hits"];
      if (!q) { b.hidden = false; b.disabled = false; continue; }
      const sec = resolved.get(id);
      const lines = sec ? [sec.title, ...sectionLines(sec)] : [b.textContent ?? ""];
      // lines[0] is the intro; the title is matched too, and a title-only match counts as one hit.
      const n = lines.filter((l) => matchesQuery(l, q)).length;
      const titleHit = matchesQuery(sec?.title ?? b.textContent ?? "", q);
      const total = Math.max(n, titleHit ? 1 : 0);
      if (total > 0) {
        b.hidden = false; b.disabled = false; chapters++; hits += total;
        b.classList.add("guide-hit"); b.dataset["hits"] = String(total);
        firstMatch ??= id;
      } else { b.hidden = true; b.disabled = true; }
    }
    if (!q) { status.textContent = ""; render(selectedId); return; }
    status.textContent = chapters === 0 ? "No matches" : `${hits} match${hits === 1 ? "" : "es"} in ${chapters} chapter${chapters === 1 ? "" : "s"}`;
    const cur = list.querySelector<HTMLButtonElement>(`[data-guide-section="${selectedId}"]`);
    if (chapters === 0) {
      const empty = document.createElement("p"); empty.className = "guide-empty"; empty.dataset["role"] = "guide-empty";
      empty.textContent = "Nothing in the guide matches that search. Try a shorter word, like sandbag, flood, pet or boat.";
      detail.replaceChildren(empty);
      markSelected("");
      return;
    }
    if (cur?.hidden && firstMatch) render(firstMatch);
    else render(selectedId);
  }
  input.addEventListener("input", () => { query = input.value; applyFilter(); });
  clear.addEventListener("click", () => { query = ""; input.value = ""; applyFilter(); input.focus(); });

  for (const s of sections) {
    const b = document.createElement("button"); b.type = "button";
    b.dataset["guideSection"] = s.id; b.dataset["key"] = `guide-${s.id}`;
    // ADR-387: the quick-jump buttons show the section's own icon, like the section headers do.
    const bic = guideIconKey(s.icon, has);
    if (bic) {
      const ic = document.createElement("span"); ic.className = "guide-icon"; ic.dataset["role"] = "ic"; ic.dataset["icon"] = bic;
      ic.setAttribute("aria-hidden", "true"); b.append(ic);
    }
    b.append(document.createTextNode(s.title)); b.setAttribute("aria-pressed", "false");
    b.addEventListener("click", () => render(s.id));
    list.append(b);
  }
  // ADR-498: the dynamic journal section — appended after the 15 static sections, only when the
  // caller supplied a journal (the in-game Guide). No icon: it renders text-only, like a section
  // whose stylesheet has no art for its key.
  if (journal !== undefined) {
    const b = document.createElement("button"); b.type = "button";
    b.dataset["guideSection"] = "discoveries"; b.dataset["key"] = "guide-discoveries";
    b.append(document.createTextNode("Discoveries")); b.setAttribute("aria-pressed", "false");
    b.addEventListener("click", () => render("discoveries"));
    list.append(b);
  }
  // ADR-727: the chronicle section sits next to Discoveries when supplied (in-game Guide).
  if (chronicle !== undefined) {
    const b = document.createElement("button"); b.type = "button";
    b.dataset["guideSection"] = "chronicle"; b.dataset["key"] = "guide-chronicle";
    b.append(document.createTextNode("Your story")); b.setAttribute("aria-pressed", "false");
    b.addEventListener("click", () => render("chronicle"));
    list.append(b);
  }
  el.append(top, list, detail);
  render(selectedId);
  // ADR-870 / ADR-282: re-render the open chapter when the player switches °F / °C.
  if (typeof window !== "undefined") {
    const onUnit = (): void => { if (!el.isConnected) { window.removeEventListener(TEMP_UNIT_EVENT, onUnit); return; } render(selectedId); };
    window.addEventListener(TEMP_UNIT_EVENT, onUnit);
  }
  return el;
}
