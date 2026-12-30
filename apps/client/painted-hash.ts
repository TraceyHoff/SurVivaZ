/**
 * ADR-900: build-time painted-group content hashes.
 *
 * The ADR-550 cache key hashed `Function.toString()` of the painters — the MINIFIED bundle
 * text. Any deploy that renamed a minified identifier inside (or near) a painter changed
 * every spec hash, so the first boot after every push was a full cache miss (~17.7 s of
 * repaint on the user's phone) even when no painter changed. The hash input is now the
 * painter SOURCE FILES, hashed here at build time and injected via Vite `define`
 * (__PAINTED_GROUP_HASHES__): unchanged when unrelated bundle code or minifier names move,
 * changed when any file a group's pixels depend on changes.
 *
 * Dependency coverage (no stale-art hole): per group, the entry art file plus its transitive
 * relative value imports (the shared `Px` rasterizer in task34-art.ts rides into every group
 * that imports it), minus the orchestration modules (painted-cache/core/parallel/groups —
 * they move bytes, they do not decide pixels; including them would repaint on plumbing
 * changes, excluding them cannot stale art because the paint functions themselves live in
 * the entry files). Type-only imports are erased at build and skipped. The one non-relative
 * value dependency, task410's GROUND_PRIORITY/groundSlopeKey from @engine/render, is listed
 * explicitly (PAINTED_GROUP_EXTRA_DEPS) and hashed by file content without recursing into
 * that file's own imports — the constants/functions used are defined in that file, and any
 * edit to it (including rewiring them to another module) changes its content hash.
 *
 * A new painter group must be added here AND in painted-groups.ts; the ADR-900 test pins
 * the two lists equal and every group's dependency set non-trivial.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

/** Painter group -> entry art files (relative to apps/client/src). Mirrors PAINTED_GROUP_NAMES. */
export const PAINTED_GROUP_FILES: Record<string, readonly string[]> = {
  task34: ["task34-art.ts"],
  task256: ["task256-art.ts"],
  task355: ["task355-art.ts"],
  task361: ["task361-art.ts"],
  task410: ["task410-art.ts"],
  task420: ["task420-art.ts"],
  task421: ["task421-art.ts"],
  task422: ["task421-art.ts"],
  task479: ["task421-art.ts"],
  task540: ["task540-art.ts"],
  adr608: ["adr608-art.ts"],
  adr636: ["adr636-art.ts"],
  adr702: ["adr702-art.ts"],
  adr707: ["adr707-art.ts"],
  adr763: ["adr763-art.ts"],
  adr784: ["adr784-art.ts"],
  adr790: ["adr790-art.ts"],
  footprint: ["footprints-art.ts"],
  track: ["footprints-art.ts"],
  blood: ["footprints-art.ts"],
  sky: ["sky-art.ts"],
  adr774: ["adr774-art.ts"],
  adr807: ["adr807-art.ts"],
};

/** Non-relative value dependencies, hashed by content (paths relative to the repo root). */
export const PAINTED_GROUP_EXTRA_DEPS: Record<string, readonly string[]> = {
  // GROUND_PRIORITY + groundSlopeKey (the slope atlas keys/order) live in groundArt.ts.
  task410: ["packages/render/src/groundArt.ts"],
};

/** Orchestration modules: byte-moving plumbing, never pixel-deciding (see header). */
const ORCHESTRATION = new Set(["painted-cache.ts", "painted-core.ts", "painted-parallel.ts", "painted-groups.ts", "paint-worker.ts"]);

const IMPORT_RE = /(?:^|\n)\s*(?:import|export)\s+(type\s+)?[^"']*?from\s*["']([^"']+)["']/g;
const SIDE_EFFECT_RE = /(?:^|\n)\s*import\s*["']([^"']+)["']/g;

/** Resolve a relative import specifier to a source file (.js -> .ts), or undefined. */
function resolveRelative(fromFile: string, spec: string): string | undefined {
  const base = resolve(dirname(fromFile), spec);
  for (const cand of [base, base.replace(/\.js$/, ".ts"), `${base}.ts`, join(base, "index.ts")]) {
    if (existsSync(cand) && cand.endsWith(".ts")) return cand;
  }
  return undefined;
}

/** Transitive relative value-import closure of an entry file (orchestration excluded). */
export function paintedFileDeps(entryAbs: string, read: (f: string) => string = (f) => readFileSync(f, "utf8")): string[] {
  const seen = new Set<string>();
  const stack = [entryAbs];
  while (stack.length) {
    const file = stack.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const src = read(file);
    for (const m of src.matchAll(IMPORT_RE)) {
      if (m[1]) continue; // import type: erased, cannot decide pixels
      const spec = m[2]!;
      if (!spec.startsWith(".")) continue; // package deps are listed in EXTRA_DEPS where they matter
      const dep = resolveRelative(file, spec);
      if (dep && !ORCHESTRATION.has(dep.split("/").pop()!)) stack.push(dep);
    }
    for (const m of src.matchAll(SIDE_EFFECT_RE)) {
      const spec = m[1]!;
      if (!spec.startsWith(".")) continue;
      const dep = resolveRelative(file, spec);
      if (dep && !ORCHESTRATION.has(dep.split("/").pop()!)) stack.push(dep);
    }
  }
  return [...seen].sort();
}

/** Every file whose content feeds one group's hash (absolute paths, sorted). */
export function paintedGroupDeps(group: string, clientDir: string, repoRoot: string): string[] {
  const files = new Set<string>();
  for (const entry of PAINTED_GROUP_FILES[group] ?? []) {
    for (const dep of paintedFileDeps(join(clientDir, "src", entry))) files.add(dep);
  }
  for (const extra of PAINTED_GROUP_EXTRA_DEPS[group] ?? []) files.add(join(repoRoot, extra));
  return [...files].sort();
}

/**
 * Per-group source hash (16 hex of SHA-256 over sorted `relpath\0content\0`).
 * `readOverride` lets tests prove change/stability without touching the tree.
 */
export function computePaintedGroupHashes(
  clientDir: string,
  repoRoot: string,
  readOverride?: (absPath: string) => string | undefined,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const group of Object.keys(PAINTED_GROUP_FILES)) {
    const h = createHash("sha256");
    for (const file of paintedGroupDeps(group, clientDir, repoRoot)) {
      h.update(relative(repoRoot, file));
      h.update("\0");
      h.update(readOverride?.(file) ?? readFileSync(file, "utf8"));
      h.update("\0");
    }
    out[group] = h.digest("hex").slice(0, 16);
  }
  return out;
}
