/**
 * ADR-603: the tripwire and the security camera get alarm sounds. Both already fired the client's alarm
 * animation (Working / the Defense ready edge) but the audio director mapped their ready-tick jump to a
 * turret shot. Now the tripwire rings a bell and the camera sounds a two-tone alarm, positionally, on the
 * same ready edge turrets and traps use. The sounds are synth-only bank entries (no audio files to ship).
 */
import { describe, expect, test } from "vitest";
import { AudioDirector, type EntSnap } from "../src/audio/events.js";
import { profileOf } from "../src/audio/distance.js";
import { SoundBank, type SoundBankJson } from "../src/audio/bank.js";
import { synthesize } from "../src/audio/synth.js";
import bank from "../src/audio/bank.json";

const L = { x: 0, y: 0 };
const piece = (sub: string, ready: number): EntSnap => ({ id: 7, kind: "piece", x: 2, y: 0, z: 0, sub, ready, material: "wood" });
function fired(sub: string): string[] {
  const d = new AudioDirector(); d.settleSec = 0;
  d.step([piece(sub, 0)], { now: 0, listener: L });
  return d.step([piece(sub, 500)], { now: 0.1, listener: L }).events.map((e) => e.key);
}

describe("ADR-603 sensor alarm sounds", () => {
  test("a firing tripwire rings the bell alarm, not a turret shot", () => {
    expect(fired("tripwire_alarm")).toContain("alarm.tripwire");
    expect(fired("tripwire_alarm")).not.toContain("turret.fire");
  });
  test("a firing security camera sounds the two-tone alarm", () => {
    expect(fired("security_camera")).toContain("alarm.camera");
    expect(fired("security_camera")).not.toContain("turret.fire");
  });
  test("turrets and traps keep their own sounds", () => {
    expect(fired("arrow_turret")).toContain("turret.fire");
    expect(fired("bear_trap")).toContain("trap.snap");
  });
  test("the alarm bank entries resolve to delivered recordings with synth fallback (ADR-824)", () => {
    const b = new SoundBank(bank as unknown as SoundBankJson);
    const tw = b.resolve("alarm.tripwire", "")!; expect(tw.variant).toBeGreaterThanOrEqual(0); expect(tw.def.files?.length).toBeGreaterThan(0); expect(profileOf("alarm.tripwire", tw.def.bus).maxDistance).toBeGreaterThanOrEqual(32); /* ADR-828: alarms are loud-tier */
    const cam = b.resolve("alarm.camera", "")!; expect(cam.variant).toBeGreaterThanOrEqual(0); expect(cam.def.files?.length).toBeGreaterThan(0);
  });
  test("the two-tone alarm synth renders audible, alternating tones", () => {
    const sr = 22050; const buf = synthesize({ r: "alarm", f: 880, len: 1.6 }, sr);
    expect(buf.length).toBeGreaterThan(sr);
    const rms = (a: number, b: number): number => { let s = 0; for (let i = a; i < b; i++) s += buf[i]! * buf[i]!; return Math.sqrt(s / (b - a)); };
    expect(rms(0, Math.floor(sr * 0.1))).toBeGreaterThan(0.05); // first tone sounds
    expect(rms(Math.floor(sr * 0.2), Math.floor(sr * 0.3))).toBeGreaterThan(0.05); // second tone sounds
    const crossings = (a: number, b: number): number => { let n = 0; for (let i = a + 1; i < b; i++) if ((buf[i]! >= 0) !== (buf[i - 1]! >= 0)) n++; return n; };
    expect(crossings(Math.floor(sr * 0.2), Math.floor(sr * 0.3))).toBeGreaterThan(crossings(0, Math.floor(sr * 0.1))); // the second tone is higher
  });
});
