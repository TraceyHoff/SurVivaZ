/**
 * ADR-650: the client's light-travel provider. The renderers' light floods ask two
 * questions — how much light ENTERS a tile (passageAt) and how much passes UP between
 * floors in a column (verticalPassageAt) — and this index answers them from the building
 * replica the view already maintains. IsoView feeds it once per frame from the same
 * GPiece pass that rebuilds the deck set (ADR-433); the answers follow the transmission
 * table the user ruled for light, mirroring shelter.ts's ADR-440 heat/vent tables:
 *
 *   solid wall ......... blocks (the tile is lit, light goes no further)
 *   closed door / gate . blocks          open door / gate .... passes
 *   empty doorway ...... passes          window hole ......... passes
 *   glass .............. PASSES (user ruling — glass lets light through, closed or not)
 *   bars ............... passes          closed shutters ..... leaks 0.15 (slatted wood)
 *   open shutters ...... passes          low wall / fence .... 0.5 (spills over / through)
 *   floors, roofs ...... block vertically; stairwells, stairs and open hatches pass.
 *
 * SocketKind values (gameplay defs.ts): Door = 2, Window = 3, Hatch = 4.
 */
import type { LightOcclusionProvider } from "@engine/render";

const SOCK_DOOR = 2, SOCK_WINDOW = 3, SOCK_HATCH = 4;
/** Passage value for a fully blocking tile (the flood treats < 0 as solid/terminal). */
export const LIGHT_SOLID = -1;

/** The def fields the classifier reads (a structural subset of gameplay's PieceDef). */
export interface PassageDef {
  key: string; layer: number; solid: boolean; family?: string | undefined;
  opening: number; fits: number; door: boolean;
  footprint?: { w: number; h: number } | undefined;
}

interface TileRec {
  wallOpening: number; // SocketKind the wall piece offers (0 = no opening wall)
  doorInsert: number; // doorway's door: -1 none, 0 closed, 1 open
  shutter: number; // window's shutter insert: -1 none, 0 closed, 1 open
  doorAlone: number; // standalone door/gate on the tile: -1 none, 0 closed, 1 open
  solidWall: boolean; lowOrFence: boolean;
  deck: boolean; stairwell: boolean; stair: boolean;
  hatchDoor: number; // hatch_wood covering the boundary below this level: -1 none, 0 closed, 1 open
  shaftHatch: number; // shaft_hatch at this level: -1 none, 0 closed, 1 open
}
const newRec = (): TileRec => ({ wallOpening: 0, doorInsert: -1, shutter: -1, doorAlone: -1, solidWall: false, lowOrFence: false, deck: false, stairwell: false, stair: false, hatchDoor: -1, shaftHatch: -1 });

/** Whether a piece can affect light travel at all (the per-frame feed skips the rest). */
export function isLightRelevant(def: PassageDef): boolean {
  return def.door || def.opening !== 0
    || def.family === "foundation" || def.family === "floor" || def.family === "roof"
    || def.key === "wall_low" || def.key === "fence" || def.key === "fence_corner"
    || def.key === "stairs" || def.key === "shaft_hatch"
    || (def.layer === 1 && def.solid);
}

/** Numeric tile key (same packing as view.ts's deckTileKey: exact for |x|,|y| < 2^20). */
export function lightTileKey(tx: number, ty: number, level: number): number {
  const OFF = 1 << 20;
  return (tx + OFF) + (ty + OFF) * (1 << 21) + level * (1 << 42);
}

/** Horizontal passage of one tile from its record (LIGHT_SOLID < 0 blocks). */
export function passageOf(rec: TileRec | undefined): number {
  if (!rec) return 1;
  if (rec.wallOpening === SOCK_WINDOW) {
    if (rec.shutter === 0) return 0.15; // closed shutters leak a sliver
    return 1; // open shutters, glass, bars, planter or the bare hole: light passes
  }
  if (rec.wallOpening === SOCK_DOOR) {
    if (rec.doorInsert === 0) return LIGHT_SOLID;
    return 1; // open door, or no door hung in the doorway
  }
  if (rec.doorAlone === 0) return LIGHT_SOLID; // a closed standalone door / gate
  if (rec.doorAlone === 1) return 1;
  if (rec.solidWall) return LIGHT_SOLID;
  if (rec.lowOrFence) return 0.5;
  return 1;
}

/** Vertical passage UP from `level` in a column, from the records at level and level + 1. */
export function verticalPassageOf(here: TileRec | undefined, above: TileRec | undefined): number {
  if (above) {
    if (above.hatchDoor === 0) return 0; // a closed floor hatch seals the boundary
    if (above.hatchDoor === 1) return 1;
    if (above.shaftHatch === 0) return 0;
    if (above.shaftHatch === 1) return 1;
    if (above.stairwell) return 1; // the hole a stair climbs through
    if (above.deck) return 0; // a floor / foundation / roof spans the boundary
  }
  if (here?.stair) return 1; // stairs climb: the column connects the floors
  return 1; // nothing spans the boundary (open air, a void, outdoors)
}

/**
 * The per-frame-fed tile index. Feed protocol per frame: begin(), addPiece(...) for every
 * relevant piece, end(). end() swaps the built map in and sets the epoch to a rolling
 * fingerprint of everything fed — the renderers' flood caches key on it, so floods only
 * recompute when a piece, door or hatch actually changed.
 */
export class LightPassageIndex implements LightOcclusionProvider {
  private cur = new Map<number, TileRec>();
  private next = new Map<number, TileRec>();
  private fp = 0; private nextFp = 0;
  private building = false;
  // ADR-911: tile records pooled across frames — the per-frame rebuild allocated a
  // fresh TileRec per lit tile per frame (GC churn inside the sync spike window).
  // Answers and epoch are byte-identical; only object lifetime changes.
  private pool: TileRec[] = [];

  begin(): void {
    for (const rec of this.next.values()) this.pool.push(rec);
    this.next.clear(); this.nextFp = 0; this.building = true;
  }
  end(): void {
    this.building = false;
    const t = this.cur; this.cur = this.next; this.next = t;
    this.fp = this.nextFp;
  }
  epoch(): number { return this.fp; }

  /**
   * Feed one placed piece. (x, y) is its anchor (Transform position), z its replica height,
   * levelHeight the story height in the same units; doorOpen is the piece's DoorState
   * (undefined = no door attachment — doors read closed), hatchOpen the shaft-hatch state.
   */
  addPiece(def: PassageDef, x: number, y: number, z: number, rot: number, levelHeight: number, doorOpen?: boolean, hatchOpen?: boolean): void {
    if (!this.building) return;
    const lh = levelHeight || 1;
    const level = Math.round(z / lh);
    const fw0 = def.footprint?.w ?? 1, fh0 = def.footprint?.h ?? 1;
    const fw = (rot & 1) ? fh0 : fw0, fh = (rot & 1) ? fw0 : fh0;
    const ax = Math.floor(x), ay = Math.floor(y);
    const open = doorOpen ? 1 : 0;
    for (let j = 0; j < fh; j++) for (let i = 0; i < fw; i++) {
      const tx = ax + i, ty = ay + j, k = lightTileKey(tx, ty, level);
      let rec = this.next.get(k);
      if (!rec) { rec = this.pool.pop() ?? newRec();
        rec.wallOpening = 0; rec.doorInsert = -1; rec.shutter = -1; rec.doorAlone = -1;
        rec.solidWall = false; rec.lowOrFence = false; rec.deck = false; rec.stairwell = false;
        rec.stair = false; rec.hatchDoor = -1; rec.shaftHatch = -1;
        this.next.set(k, rec); }
      this.applyDef(rec, def, open, hatchOpen);
      this.nextFp = (Math.imul(this.nextFp, 31) ^ k ^ this.recCode(rec)) >>> 0;
    }
  }

  private recCode(r: TileRec): number {
    return r.wallOpening * 3 + (r.doorInsert + 1) * 5 + (r.shutter + 1) * 7 + (r.doorAlone + 1) * 11
      + (r.solidWall ? 13 : 0) + (r.lowOrFence ? 17 : 0) + (r.deck ? 19 : 0) + (r.stairwell ? 23 : 0)
      + (r.stair ? 29 : 0) + (r.hatchDoor + 1) * 31 + (r.shaftHatch + 1) * 37;
  }

  private applyDef(rec: TileRec, def: PassageDef, open: number, hatchOpen?: boolean): void {
    const key = def.key;
    if (def.family === "foundation" || def.family === "floor" || def.family === "roof") {
      if (key === "floor_stairwell") rec.stairwell = true;
      else if (key !== "floor_hatch_frame") rec.deck = true; // the frame alone is a hole; its hatch door decides
    }
    if (key === "stairs") rec.stair = true;
    if (key === "shaft_hatch") { rec.shaftHatch = hatchOpen ? 1 : 0; return; }
    if (def.door && def.fits === SOCK_HATCH) { rec.hatchDoor = open; return; } // hatch_wood: a floor hatch, not a wall
    if (def.opening === SOCK_DOOR || def.opening === SOCK_WINDOW) { rec.wallOpening = def.opening; return; }
    if (def.door && def.fits === SOCK_WINDOW) { rec.shutter = open; return; }
    if (def.door && def.fits === SOCK_DOOR) { rec.doorInsert = open; return; }
    if (def.door) { rec.doorAlone = open; return; } // standalone doors and gates (fence_gate, gate_clan, powered gates)
    if (key === "wall_low" || key === "fence" || key === "fence_corner") { rec.lowOrFence = true; return; }
    if (def.layer === 1 && def.solid && def.opening === 0) rec.solidWall = true;
  }

  passageAt = (x: number, y: number, level: number): number => passageOf(this.cur.get(lightTileKey(x, y, level)));
  verticalPassageAt = (x: number, y: number, level: number): number =>
    verticalPassageOf(this.cur.get(lightTileKey(x, y, level)), this.cur.get(lightTileKey(x, y, level + 1)));
}
