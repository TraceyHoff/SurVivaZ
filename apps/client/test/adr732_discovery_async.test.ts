// @vitest-environment jsdom
/**
 * ADR-732: the discovery feed never enumerates on the render thread. Windows are
 * enumerated once, asynchronously (the ADR-712 worker pool in production), cached
 * per centre chunk, and polled cheaply; the synchronous enumeration survives only
 * as the no-worker fallback. ADR-731's synchronous path froze for 4.2 s in a single
 * call into heavy terrain — the reported frame-rate collapse.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DiscoveryFeed, RUIN_DISCOVERY_RADIUS } from "../src/discovery.js";
import type { MapAbandonedSite } from "@engine/gameplay";

const site = (originX: number, originY: number): MapAbandonedSite =>
  ({ originX, originY, width: 6, height: 6, kind: 0 }) as MapAbandonedSite;

const flush = async (): Promise<void> => { await Promise.resolve(); await Promise.resolve(); };

describe("ADR-732 discovery feed", () => {
  beforeEach(() => localStorage.clear());

  it("enumerates a window once, asynchronously; polls before it lands discover nothing", async () => {
    const enumerate = vi.fn(async () => [site(40, 40)]);
    const feed = new DiscoveryFeed(enumerate, () => []);
    expect(feed.poll(9, 45, 45)).toEqual([]); // enumeration started, not landed
    expect(enumerate).toHaveBeenCalledTimes(1);
    expect(enumerate).toHaveBeenCalledWith(9, -1, 3, -1, 3); // centre chunk (1,1) ± 2
    await flush();
    const fresh = feed.poll(9, 45, 45);
    expect(fresh).toHaveLength(1); // within radius of the site's footprint edge
    expect(feed.poll(9, 45, 45)).toEqual([]); // already discovered: not reported twice
    expect(enumerate).toHaveBeenCalledTimes(1); // cached window: no re-enumeration
  });

  it("a site beyond the discovery radius is not discovered", async () => {
    const far = site(40 + RUIN_DISCOVERY_RADIUS + 30, 40);
    const feed = new DiscoveryFeed(async () => [far], () => []);
    feed.poll(10, 45, 45); await flush();
    expect(feed.poll(10, 45, 45)).toEqual([]);
  });

  it("crossing into a new centre chunk enumerates the new window", async () => {
    const enumerate = vi.fn(async () => [] as MapAbandonedSite[]);
    const feed = new DiscoveryFeed(enumerate, () => []);
    feed.poll(9, 45, 45); await flush(); feed.poll(9, 45, 45);
    feed.poll(9, 45 + 64, 45); await flush(); // two chunks east
    expect(enumerate).toHaveBeenCalledTimes(2);
  });

  it("falls back to the synchronous enumeration when the pool is unavailable", async () => {
    const fallback = vi.fn(() => [site(40, 40)]);
    const feed = new DiscoveryFeed(async () => undefined, fallback);
    feed.poll(11, 45, 45); await flush();
    expect(fallback).toHaveBeenCalledTimes(1);
    expect(feed.poll(11, 45, 45)).toHaveLength(1);
  });
});
