// Shared software rasterizer (Px) and 8-direction vectors used by the remaining P2/P3 procedural painters.
// ADR-916 retired the Task 34 bee / owl / apiary painters (now binary atlases under packages/assets/pack/task34/atlases/).
type RGBA = readonly [number, number, number, number?];
const OUTLINE: RGBA = [40, 30, 50];

export class Px {
  readonly w: number; readonly h: number; readonly data: Uint8ClampedArray;
  constructor(w: number, h: number) { this.w = w; this.h = h; this.data = new Uint8ClampedArray(w * h * 4); }
  set(x: number, y: number, c: RGBA): void {
    x |= 0; y |= 0; if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const i = (y * this.w + x) * 4; this.data[i] = c[0]; this.data[i + 1] = c[1]; this.data[i + 2] = c[2]; this.data[i + 3] = c[3] ?? 255;
  }
  get(x: number, y: number): readonly [number, number, number, number] {
    x |= 0; y |= 0; if (x < 0 || y < 0 || x >= this.w || y >= this.h) return [0, 0, 0, 0];
    const i = (y * this.w + x) * 4; return [this.data[i]!, this.data[i + 1]!, this.data[i + 2]!, this.data[i + 3]!];
  }
  /** Filled shape via predicate (absolute coords) with a 1px dark outline; outline null = no outline. */
  shape(x0: number, y0: number, w: number, h: number, inside: (x: number, y: number) => boolean, fill: RGBA, outline: RGBA | null = OUTLINE): void {
    for (let y = -2; y < h + 2; y++) for (let x = -2; x < w + 2; x++) {
      if (inside(x0 + x, y0 + y)) this.set(x0 + x, y0 + y, fill);
      else if (outline) {
        let near = false;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]] as const) if (inside(x0 + x + dx, y0 + y + dy)) { near = true; break; }
        if (near) this.set(x0 + x, y0 + y, outline);
      }
    }
  }
  ellipse(cx: number, cy: number, rx: number, ry: number, fill: RGBA, outline: RGBA | null = OUTLINE): void {
    this.shape(cx - rx, cy - ry, rx * 2, ry * 2, (x, y) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1, fill, outline);
  }
  /** Ellipse rotated by `ang` radians (screen space, y down). */
  ellipseRot(cx: number, cy: number, rx: number, ry: number, ang: number, fill: RGBA, outline: RGBA | null = OUTLINE): void {
    const c = Math.cos(ang), s = Math.sin(ang);
    this.shape(cx - rx - 2, cy - ry - 2, (rx + 2) * 2, (ry + 2) * 2, (x, y) => {
      const dx = x - cx, dy = y - cy; const u = dx * c + dy * s, v = -dx * s + dy * c;
      return (u / rx) ** 2 + (v / ry) ** 2 <= 1;
    }, fill, outline);
  }
  rect(x: number, y: number, w: number, h: number, fill: RGBA, outline: RGBA | null = OUTLINE): void {
    this.shape(x, y, w, h, (a, b) => a >= x && b >= y && a < x + w && b < y + h, fill, outline);
  }
  /** 1px line (DDA). */
  line(x0: number, y0: number, x1: number, y1: number, fill: RGBA): void {
    const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
    for (let i = 0; i <= n; i++) this.set(Math.round(x0 + ((x1 - x0) * i) / n), Math.round(y0 + ((y1 - y0) * i) / n), fill);
  }
  /** Filled triangle. */
  tri(x0: number, y0: number, x1: number, y1: number, x2: number, y2: number, fill: RGBA, outline: RGBA | null = OUTLINE): void {
    const minX = Math.min(x0, x1, x2), maxX = Math.max(x0, x1, x2), minY = Math.min(y0, y1, y2), maxY = Math.max(y0, y1, y2);
    const sign = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number => (ax - cx) * (by - cy) - (bx - cx) * (ay - cy);
    this.shape(minX, minY, maxX - minX + 1, maxY - minY + 1, (x, y) => {
      const d0 = sign(x, y, x0, y0, x1, y1), d1 = sign(x, y, x1, y1, x2, y2), d2 = sign(x, y, x2, y2, x0, y0);
      return !((d0 < 0 || d1 < 0 || d2 < 0) && (d0 > 0 || d1 > 0 || d2 > 0));
    }, fill, outline);
  }
}

const shade = (c: RGBA, k: number): RGBA => [Math.round(c[0] * k), Math.round(c[1] * k), Math.round(c[2] * k), c[3] ?? 255];

/**
 * Screen-space facing unit vectors for the 8 world facings (rows of the creature sheets). The renderer adds the
 * view rotation to the facing when picking a row (ADR-253), so rows are world facings; under the 2:1 dimetric
 * projection world (cos t, sin t) -> screen (cos t - sin t, (cos t + sin t) / 2), i.e. dir 0 (+x, east) reads
 * down-right at 26.6 deg, dir 1 (+x+y, south-east) straight down, dir 2 (+y, south) down-left, dir 3 straight left,
 * dir 5 straight up, dir 7 straight right. Same convention as the placeholder creature atlas (DIRS8).
 */
export const TASK34_DIR_VEC: readonly (readonly [number, number])[] = [
  [0.894, 0.447], [0, 1], [-0.894, 0.447], [-1, 0],
  [-0.894, -0.447], [0, -1], [0.894, -0.447], [1, 0],
];
