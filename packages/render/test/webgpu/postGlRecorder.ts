/** ADR-657 test kit: BloomPass / WeatherPass on the recording GL. */
import { BloomPass } from "../../src/bloom.js";
import { WeatherPass } from "../../src/weather.js";
import type { FrameStats } from "../../src/gl/util.js";
const named = (n: string): WebGLTexture => ({ __n: n }) as unknown as WebGLTexture;
export const POST_TEX = { scene: named("SceneTex"), emis: named("EmisTex") };
const uProxy = (o: unknown, field: string): void => { const p = (o as Record<string, { u: unknown }>)[field]!; p.u = new Proxy({}, { get: (_x, k: string) => ({ __n: `u:${k}` }) }); };
export function preparedBloom(gl: WebGL2RenderingContext): BloomPass { const b = new BloomPass(gl); uProxy(b, "extract"); uProxy(b, "blur"); return b; }
export function preparedWeather(gl: WebGL2RenderingContext): WeatherPass { const w = new WeatherPass(gl); uProxy(w, "prog"); return w; }
export const stats0 = (): FrameStats => ({ drawCalls: 0, sprites: 0, lights: 0, tiles: 0, chunks: 0, particles: 0, staticChunks: 0, staticInstances: 0, cpuMs: 0 });
export const WEATHER_CASES = [
  { w: 412, h: 914, levels: { rain: 0.8, snow: 0, fog: 0.2, wind: 0.4, storm: 0.3 }, density: 0.4 },
  { w: 1920, h: 1080, levels: { rain: 0, snow: 0.6, fog: 0, wind: 0.7, storm: 0 }, density: 1 },
  { w: 800, h: 600, levels: { rain: 0.005, snow: 0.002, fog: 0, wind: 0, storm: 0 }, density: 1 },
] as const;
