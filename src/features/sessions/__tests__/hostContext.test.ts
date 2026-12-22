import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SavedProfile } from "../../account/profiles";
import { buildSwitchConfirmDetail, identityKey } from "../hostContext";

const NOW = Date.parse("2026-09-14T12:00:00.000Z");
const DAY = 86_400_000;

const withTokenExpiry = (tokenExpiresAt: number): SavedProfile =>
  ({ tokenExpiresAt }) as SavedProfile;

describe("buildSwitchConfirmDetail", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("warns about running terminals and the CLI's account prompt, naming its opt-out", () => {
    const detail = buildSwitchConfirmDetail(undefined);
    expect(detail).toContain("Close any running Claude terminals first");
    expect(detail).toContain("may ask before continuing an existing conversation");
    expect(detail).toContain("shares its history with the new account");
    expect(detail).toContain("CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG=1");
  });

  it("adds no stale-token notice while the token is valid or its expiry is unrecorded", () => {
    const base = buildSwitchConfirmDetail(undefined);
    expect(buildSwitchConfirmDetail(withTokenExpiry(0))).toBe(base);
    expect(buildSwitchConfirmDetail(withTokenExpiry(NOW + DAY))).toBe(base);
  });

  it.each([
    [1, "recently"],
    [DAY, "yesterday"],
    [3 * DAY, "3 days ago"],
  ])("puts the stale-token notice ahead of the warnings (%d ms past expiry)", (age, when) => {
    const detail = buildSwitchConfirmDetail(withTokenExpiry(NOW - age));
    expect(detail.startsWith(`⚠ The saved access token expired ${when}.`)).toBe(true);
    expect(detail.endsWith(buildSwitchConfirmDetail(undefined))).toBe(true);
  });
});

describe("identityKey", () => {
  it("prefers the account uuid, then a lowercased email, then no identity", () => {
    expect(identityKey("uuid", "A@x.com")).toBe("uuid");
    expect(identityKey("", "A@x.com")).toBe("email:a@x.com");
    expect(identityKey("", "")).toBe("");
  });
});
