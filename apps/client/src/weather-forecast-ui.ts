/**
 * Compact, cross-platform Daily Weather Forecast card for the Tier 3 Powered Barometer.
 * Works cleanly on phone touch (Galaxy A16), Xbox Edge gamepad (A/B dismiss), and PC (Esc/E/click).
 * Never opens inventory; no overlapping or clipped text.
 */
import { formatTemp, loadTempUnit } from "./hud-temp.js";
import {
  barometerText,
  FORECAST_LABELS,
  RISK_LABELS,
  Tendency,
  WEATHER_KIND_SHORT,
  windDirLabel,
  windStageLabel,
  type DailyForecast,
} from "@engine/gameplay";

const KIND_EMOJI = ["☀️", "🌧️", "⛈️", "❄️", "🌫️", "☁️", "🌡️", "🌨️", "💨", "🥶", "⚡", "🌫️", "🌁"] as const;
const TENDENCY_BADGE = ["Steady", "Rising", "Falling", "Falling Fast"] as const;

const CSS = `
#weather-forecast-backdrop{position:fixed;inset:0;z-index:65;display:none;align-items:center;justify-content:center;padding:10px;background:rgba(10,12,16,.52);backdrop-filter:blur(2px)}
#weather-forecast-backdrop[data-open="true"]{display:flex}
#weather-forecast-card{width:min(94vw,420px);max-height:88vh;overflow-y:auto;background:rgba(22,20,18,.96);color:#F6EAD2;border:2px solid #D9B66C;border-radius:14px;padding:12px 14px;box-shadow:0 12px 32px rgba(0,0,0,.55);font:500 13px/1.35 Fredoka,system-ui,sans-serif;box-sizing:border-box}
#weather-forecast-card .wf-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px}
#weather-forecast-card .wf-title{font:700 15px/1.2 Fredoka,system-ui,sans-serif;color:#F2D27E;margin:0}
#weather-forecast-card .wf-close{min-width:44px;min-height:44px;border-radius:10px;border:1.5px solid rgba(242,210,126,.65);background:rgba(44,36,28,.9);color:#F6EAD2;font:700 14px Fredoka,system-ui,sans-serif;cursor:pointer;padding:0 10px;flex:none}
#weather-forecast-card .wf-close:focus-visible{outline:2px solid #F2D27E;outline-offset:2px}
#weather-forecast-card .wf-meta{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px;font-size:12px;color:#DDD0B6}
#weather-forecast-card .wf-pill{background:rgba(242,210,126,.14);border:1px solid rgba(242,210,126,.35);border-radius:999px;padding:2px 8px;white-space:nowrap}
#weather-forecast-card .wf-outlook{font-size:12px;color:#E7DAC0;margin:0 0 10px;overflow-wrap:anywhere}
#weather-forecast-card .wf-grid{display:flex;flex-direction:column;gap:6px}
#weather-forecast-card .wf-row{display:grid;grid-template-columns:minmax(78px,1.1fr) minmax(82px,1.2fr) minmax(70px,1fr) auto;align-items:center;gap:6px;padding:7px 8px;border-radius:10px;background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.08)}
#weather-forecast-card .wf-when{font-weight:700;color:#F2D27E;font-size:12px}
#weather-forecast-card .wf-cond{font-size:12px;overflow-wrap:anywhere}
#weather-forecast-card .wf-temp{font-weight:700;font-size:12px;white-space:nowrap}
#weather-forecast-card .wf-wind{font-size:11px;color:#CFC2A8;grid-column:1 / -1}
#weather-forecast-card .wf-risk{font:700 11px Fredoka,system-ui,sans-serif;border-radius:999px;padding:2px 7px;white-space:nowrap}
#weather-forecast-card .wf-risk[data-risk="0"]{background:rgba(92,168,110,.22);color:#9BE5AE}
#weather-forecast-card .wf-risk[data-risk="1"]{background:rgba(90,158,224,.24);color:#9CD0FF}
#weather-forecast-card .wf-risk[data-risk="2"]{background:rgba(232,166,64,.26);color:#FFD07A}
#weather-forecast-card .wf-risk[data-risk="3"]{background:rgba(224,78,78,.28);color:#FF9B9B}
#weather-forecast-card .wf-hint{margin-top:8px;font-size:11px;color:#B8AA90;text-align:right}
`;

export interface ForecastCardHandle {
  show(forecast: DailyForecast): void;
  close(): void;
  isOpen(): boolean;
  destroy(): void;
}

export function mountForecastCard(root: HTMLElement): ForecastCardHandle {
  const style = document.createElement("style");
  style.textContent = CSS;
  document.head.append(style);

  const backdrop = document.createElement("div");
  backdrop.id = "weather-forecast-backdrop";
  backdrop.dataset["open"] = "false";
  backdrop.setAttribute("role", "dialog");
  backdrop.setAttribute("aria-modal", "true");
  backdrop.setAttribute("aria-label", "Powered Barometer Daily Weather Forecast");

  const card = document.createElement("div");
  card.id = "weather-forecast-card";
  backdrop.append(card);
  root.append(backdrop);

  let open = false;
  let padRaf = 0;
  let prevPadBtn = false;

  const stopPad = (): void => {
    if (padRaf) { cancelAnimationFrame(padRaf); padRaf = 0; }
    prevPadBtn = false;
  };

  const close = (): void => {
    if (!open) return;
    open = false;
    backdrop.dataset["open"] = "false";
    stopPad();
  };

  const pollPad = (): void => {
    if (!open) { stopPad(); return; }
    const pads = navigator.getGamepads?.() ?? [];
    let pressed = false;
    for (const p of pads) {
      if (!p) continue;
      if (p.buttons[1]?.pressed || p.buttons[0]?.pressed) { pressed = true; break; }
    }
    if (prevPadBtn && !pressed) { close(); return; }
    prevPadBtn = pressed;
    padRaf = requestAnimationFrame(pollPad);
  };

  const onKey = (ev: KeyboardEvent): void => {
    if (!open) return;
    if (ev.key === "Escape" || ev.key === "e" || ev.key === "E" || ev.key === "Enter" || ev.key === " ") {
      ev.preventDefault();
      ev.stopPropagation();
      close();
    }
  };
  window.addEventListener("keydown", onKey, true);
  backdrop.addEventListener("click", (ev) => { if (ev.target === backdrop) close(); });

  const show = (f: DailyForecast): void => {
    card.textContent = "";

    const head = document.createElement("div");
    head.className = "wf-head";
    const title = document.createElement("h2");
    title.className = "wf-title";
    title.textContent = "Powered Barometer · Today's Forecast";
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "wf-close";
    closeBtn.textContent = "Close";
    closeBtn.addEventListener("click", close);
    head.append(title, closeBtn);

    const meta = document.createElement("div");
    meta.className = "wf-meta";
    const pPill = document.createElement("span");
    pPill.className = "wf-pill";
    const tIdx = Math.max(0, Math.min(3, f.tendency === Tendency.Rising ? 1 : f.tendency === Tendency.Falling ? 2 : f.tendency === Tendency.FallingFast ? 3 : 0));
    pPill.textContent = `${f.pressureHpa} hPa · ${TENDENCY_BADGE[tIdx]}`;
    meta.append(pPill);

    const outlook = document.createElement("p");
    outlook.className = "wf-outlook";
    outlook.textContent = barometerText({
      tendency: f.tendency,
      frontKind: f.frontKind,
      dir: f.frontDir,
      span: f.frontSpan,
      spellKind: f.spellKind,
      spellSpan: f.spellSpan,
    });

    const grid = document.createElement("div");
    grid.className = "wf-grid";
    for (let i = 0; i < f.segments.length; i++) {
      const seg = f.segments[i]!;
      const row = document.createElement("div");
      row.className = "wf-row";

      const when = document.createElement("span");
      when.className = "wf-when";
      when.textContent = FORECAST_LABELS[i] ?? `+${seg.offsetHours}h`;

      const cond = document.createElement("span");
      cond.className = "wf-cond";
      cond.textContent = `${KIND_EMOJI[seg.kind] ?? "🌤️"} ${WEATHER_KIND_SHORT[seg.kind] ?? "Clear"}`;

      const temp = document.createElement("span");
      temp.className = "wf-temp";
      const unit = loadTempUnit();
      temp.textContent = `${formatTemp(((seg.tempLowF - 32) * 5) / 9, unit)}–${formatTemp(((seg.tempHighF - 32) * 5) / 9, unit)}`;

      const risk = document.createElement("span");
      risk.className = "wf-risk";
      risk.dataset["risk"] = String(seg.risk);
      risk.textContent = seg.risk === 0 ? "Low risk" : `${RISK_LABELS[seg.risk]} risk`;

      const wind = document.createElement("span");
      wind.className = "wf-wind";
      wind.textContent = `Wind: ${windStageLabel(seg.windStage)} (${windDirLabel(seg.windDir)})`;

      row.append(when, cond, temp, risk, wind);
      grid.append(row);
    }

    const hint = document.createElement("div");
    hint.className = "wf-hint";
    hint.textContent = "Tap outside, press Esc/E, or press B to close";

    card.append(head, meta, outlook, grid, hint);
    open = true;
    backdrop.dataset["open"] = "true";
    closeBtn.focus();
    stopPad();
    padRaf = requestAnimationFrame(pollPad);
  };

  return {
    show,
    close,
    isOpen: () => open,
    destroy: () => {
      close();
      window.removeEventListener("keydown", onKey, true);
      backdrop.remove();
      style.remove();
    },
  };
}
