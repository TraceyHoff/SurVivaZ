/**
 * ADR-656: WGSL port of SEASON_GROUND_GLSL (season.ts) — seasonGround / seasonSnow / seasonIce, line for line. Like the
 * GLSL it needs h21() and vnoise() from the including shader.
 */
export const SEASON_GROUND_WGSL = /* wgsl */ `
fn seasonGround(c0: vec3f, w: vec2f, s: vec3f) -> vec3f {
  var c = c0;
  if (s.x + s.y < 0.002) { return c; }
  let lum = dot(c, vec3f(0.299, 0.587, 0.114));
  let green = smoothstep(0.01, 0.09, c.g - max(c.r, c.b) * 0.92);
  let n = vnoise(w * 0.35 + 5.0) * 0.7 + h21(floor(w * 3.0)) * 0.3;
  var fall = mix(vec3f(0.80, 0.60, 0.22), vec3f(0.78, 0.40, 0.16), smoothstep(0.35, 0.75, n)) * (0.45 + 1.05 * lum);
  fall = mix(fall, vec3f(0.55, 0.52, 0.22) * (0.5 + lum), 0.35 * (1.0 - smoothstep(0.2, 0.6, n)));
  let dead = mix(vec3f(0.62, 0.56, 0.42), vec3f(0.50, 0.46, 0.38), n) * (0.55 + 0.9 * lum);
  c = mix(c, fall, green * s.x * 0.85);
  c = mix(c, dead, green * s.y * 0.9);
  let g2 = dot(c, vec3f(0.299, 0.587, 0.114));
  c = mix(c, vec3f(g2) * vec3f(0.92, 0.97, 1.08), s.y * 0.28); // winter: cold, desaturated light
  return c;
}
fn seasonSnow(c: vec3f, w: vec2f, m: f32, snow: f32) -> vec3f {
  if (snow < 0.001) { return c; }
  let cover = smoothstep(1.0 - snow, 1.0 - snow + 0.15, m * 0.6 + 0.2 * h21(floor(w * 6.0)) + 0.2);
  return mix(c, vec3f(0.9, 0.93, 0.98) * (0.94 + 0.06 * h21(floor(w * 16.0))), cover);
}
fn seasonIce(c: vec3f, w: vec2f, ice: f32, shore: f32) -> vec3f {
  if (ice < 0.001) { return c; }
  let n = vnoise(w * 0.6) * 0.6 + vnoise(w * 2.3 + 3.0) * 0.4;
  let cover = smoothstep(1.0 - ice * 1.15, 1.0 - ice * 1.15 + 0.12, n * 0.55 + shore * 0.45 + 0.05);
  let g = fract(w * 1.7 + vnoise(w * 4.0) * 0.4) - 0.5; let crack = 1.0 - smoothstep(0.0, 0.035, min(abs(g.x), abs(g.y)));
  let icec = mix(vec3f(0.70, 0.84, 0.93), vec3f(0.88, 0.94, 0.98), n) * (1.0 - 0.12 * crack);
  return mix(c, icec, cover);
}
`;
