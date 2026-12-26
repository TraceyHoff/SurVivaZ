/**
 * ADR-873: the interactive tutorial is gone; the in-game Guide opens by itself once, the first time
 * this browser enters a world. The "seen" flag is saved in localStorage the moment the Guide opens,
 * so closing it (Esc / B / the close button) never brings it back on a later frame, pause/unpause,
 * reload or later session. Old saves that still carry ADR-144 tutorial keys are simply ignored.
 * QA / automated harnesses that want plain gameplay from the first frame pass ?guide=0.
 */
export const ENTRY_GUIDE_KEY = "survivaz-entry-guide-seen";

export interface EntryGuideStorage { getItem(k: string): string | null; setItem(k: string, v: string): void }

export function entryGuideSeen(store: EntryGuideStorage | undefined): boolean {
  try { return store?.getItem(ENTRY_GUIDE_KEY) === "1"; } catch { return false; }
}

export function markEntryGuideSeen(store: EntryGuideStorage | undefined): void {
  try { store?.setItem(ENTRY_GUIDE_KEY, "1"); } catch { /* private mode: the in-memory check still stops repeats */ }
}

/** True when the entry Guide should open now: not seen yet, and not suppressed with ?guide=0. */
export function shouldAutoOpenEntryGuide(store: EntryGuideStorage | undefined, guideParam: string | null): boolean {
  if (guideParam === "0") return false;
  return !entryGuideSeen(store);
}
