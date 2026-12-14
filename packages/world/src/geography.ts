/** ADR-780 (supersedes the ADR-273 basis): ONE geographic north for movement, compass, world map and
 * everything else — north is the tile axis (0,-1), east is (+1,0). Map axes are east/right and
 * north/up, in tile units, so the world map and minimap draw the tile grid straight (no 45°
 * rotation) with north at up-centre. ADR-273's diagonal north ((-1,-1)) made the iso view's
 * screen-up exactly north but forced every map to rotate the tile field into diamonds; the user
 * ruled for the straight grid and a single axis-aligned north (2026-12-13). The north-up frame
 * is therefore the world frame itself: the transforms below are the identity, kept as the single
 * source of truth so every consumer (world map, seed preview, survey) stays on these axes. */
export const NORTH_FACING = -Math.PI / 2;
export function worldToNorthUp(x: number, y: number): { x: number; y: number } {
  return { x, y };
}
export function northUpToWorld(x: number, y: number): { x: number; y: number } {
  return { x, y };
}
