/**
 * Tests for the hash router that powers the web PWA.
 *
 * The router is intentionally environment-tolerant: `matchRoute` and
 * `normalizeHash` are pure functions of the hash string, so we can
 * exercise them without booting `jsdom` or `happy-dom`. The mounted
 * `mountRouter` wrapper interacts with `window` and is covered by the
 * page-level integration test rather than here, keeping this suite
 * runnable in the default vitest node environment.
 */
import { describe, it, expect } from "vitest";

import { matchRoute, normalizeHash } from "./router";

describe("normalizeHash", () => {
  it("treats the empty / bare hash as root", () => {
    expect(normalizeHash("")).toBe("/");
    expect(normalizeHash("#")).toBe("/");
    expect(normalizeHash("#/")).toBe("/");
  });

  it("strips a leading hash and ensures a leading slash", () => {
    expect(normalizeHash("#/dashboard")).toBe("/dashboard");
    expect(normalizeHash("dashboard")).toBe("/dashboard");
  });

  it("collapses a single trailing slash", () => {
    expect(normalizeHash("#/friends/")).toBe("/friends");
    expect(normalizeHash("#/friends/battle/")).toBe("/friends/battle");
  });
});

describe("matchRoute", () => {
  it("maps `/` and `/dashboard` to the dashboard route", () => {
    expect(matchRoute("").route).toBe("dashboard");
    expect(matchRoute("#/dashboard").route).toBe("dashboard");
  });

  it("maps `/friends` to the friends list route", () => {
    expect(matchRoute("#/friends").route).toBe("friends");
  });

  it("maps `/friends/battle` to the battle deep-link route", () => {
    // Sub-AC 4: this is the dashboard's "Start a battle" target and the
    // shareable URL that auto-opens the battle invitation modal.
    const match = matchRoute("#/friends/battle");
    expect(match.route).toBe("friends-battle");
    expect(match.path).toBe("/friends/battle");
  });

  it("ignores a trailing slash on the battle deep-link route", () => {
    expect(matchRoute("#/friends/battle/").route).toBe("friends-battle");
  });

  it("falls back to the not-found route for unknown paths", () => {
    expect(matchRoute("#/nope").route).toBe("not-found");
    expect(matchRoute("#/friends/wat").route).toBe("not-found");
  });
});
