/**
 * ADR-835: rod-tip lookup for the held fishing rod (atlas held_fishing_rod, 18 columns x 8 facing rows of 48x48 cells).
 * GENERATED from the artist's fishing_rod_tips.json (Art & Assets pack 2): for every cell (cell = facing * 18 + column =
 * ResolvedFrame.frame) the rod-tip pixel minus the grip pixel (21, 31), in 1x cell pixels (x, y), top-left origin y down.
 * The tip pixel centre is +0.5. apps/client/test/adr835_fishing_anim.test.ts re-derives every entry from the atlas PNG
 * (the unique #f0a840 pixel of the cell), so this table cannot drift from the art.
 */
export const ROD_CELL_COLUMNS = 18;
/** Grip pixel inside every 48x48 cell (the frameMeta grip anchor (-3, -5) from the (24, 36) pivot). */
export const ROD_GRIP_PX = [21, 31] as const;
/** Per-cell (x, y) tip offset from the grip pixel, 2 numbers per cell, 144 cells. */
export const ROD_TIP_REL_GRIP: readonly number[] = [
  -9, -12, -9, -12, -10, -10, -10, -11, -2, -21, 11, -23, 6, -24, -9, -13, -13, -4, -13, -5, -11, -10, -10, -9, -11, -9, -9, -9, -8, -14, -3, -20, 3, -24, 0, -23,  // facing 0
  -9, -20, -9, -19, -11, -18, -10, -19, 4, -23, 22, -14, 15, -19, -8, -20, -18, -12, -17, -14, -12, -17, -12, -16, -12, -17, -12, -16, -7, -20, 1, -22, 10, -22, 7, -23,  // facing 1
  -15, -19, -15, -19, -17, -18, -16, -18, -3, -23, 19, -14, 10, -19, -14, -20, -18, -16, -18, -17, -17, -17, -17, -16, -17, -17, -17, -16, -13, -19, -5, -22, 4, -22, 1, -22,  // facing 2
  -15, -21, -15, -21, -16, -20, -16, -20, -4, -23, 16, -12, 8, -19, -14, -21, -18, -18, -18, -18, -16, -19, -17, -17, -17, -18, -17, -17, -13, -21, -6, -23, 2, -22, -1, -23,  // facing 3
  -6, -25, -6, -25, -7, -24, -7, -24, -2, -25, 16, -14, 2, -18, -6, -25, -9, -18, -8, -20, -6, -23, -8, -22, -6, -22, -8, -21, -5, -24, -3, -25, 1, -22, -1, -24,  // facing 4
  8, -24, 8, -24, 8, -24, 8, -24, 3, -25, 10, -10, -3, -18, 7, -25, 10, -17, 10, -20, 9, -22, 8, -22, 9, -22, 7, -22, 7, -24, 4, -25, 0, -22, 1, -24,  // facing 5
  17, -19, 17, -19, 18, -18, 18, -19, 6, -23, -9, -10, -7, -20, 16, -20, 23, -11, 22, -14, 19, -16, 18, -16, 19, -16, 18, -16, 15, -20, 8, -22, 0, -22, 3, -23,  // facing 6
  15, -14, 15, -14, 16, -12, 16, -13, 4, -21, -16, -20, -8, -22, 14, -15, 22, -3, 20, -6, 16, -10, 17, -10, 17, -10, 17, -10, 13, -15, 6, -20, -2, -23, 1, -22,  // facing 7
];
