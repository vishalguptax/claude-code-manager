import { beforeEach, describe, expect, it, vi } from "vitest";
import * as vscode from "vscode";
import type { Session, SessionOwner } from "../types";

const m = vi.hoisted(() => ({
  disabled: false,
  active: "home" as string | null,
  find: vi.fn(),
  switchProfile: vi.fn(),
}));
vi.mock("../../account/profiles", () => ({
  findProfileForAccount: m.find,
  getActiveProfileSlug: () => m.active,
  switchProfile: m.switchProfile,
}));
vi.mock("../accountSwitcher", () => ({
  isLoginExpired: (at: number) => at === 1,
  switchFailureMessage: (d: string) => `Switch failed: ${d}.`,
}));
vi.mock("../sessionOwner", () => ({
  accountPromptDisabled: () => m.disabled,
  otherAccountLabels: (sessions: Session[]) =>
    Object.fromEntries(
      sessions
        .filter((s) => s.owner && s.owner.accountUuid !== "me")
        .map((s) => [s.id, `${s.owner!.accountUuid}@x.dev`]),
    ),
  sameOwner: (a: SessionOwner, b: SessionOwner) => a.accountUuid === b.accountUuid,
}));

import { chooseSessionAccounts } from "../accountGuard";

const of = (id: string, accountUuid?: string): Session =>
  ({ id, ...(accountUuid ? { owner: { accountUuid, organizationUuid: "o" } } : {}) }) as Session;

function answer(choice: string | undefined) {
  return vi.spyOn(vscode.window, "showWarningMessage").mockResolvedValue(choice as never);
}

function setCheck(enabled: boolean): void {
  vi.spyOn(vscode.workspace, "getConfiguration").mockReturnValue({ get: () => enabled } as never);
}

beforeEach(() => {
  vi.restoreAllMocks();
  m.disabled = false;
  m.active = "home";
  m.find.mockReset().mockReturnValue({ slug: "work", email: "them@x.dev", refreshTokenExpiresAt: 0 });
  m.switchProfile.mockReset().mockReturnValue({ ok: true, data: {} });
  setCheck(true);
});

describe("chooseSessionAccounts", () => {
  it("stays quiet for the signed-in account's sessions and unknown owners", async () => {
    const ask = answer(undefined);
    expect(await chooseSessionAccounts([of("a", "me"), of("b")])).toEqual(new Set());
    expect(ask).not.toHaveBeenCalled();
  });

  it("stays quiet when the setting or Claude Code's own prompt is off", async () => {
    const ask = answer(undefined);
    setCheck(false);
    expect(await chooseSessionAccounts([of("a", "them")])).toEqual(new Set());
    setCheck(true);
    m.disabled = true;
    expect(await chooseSessionAccounts([of("a", "them")])).toEqual(new Set());
    expect(ask).not.toHaveBeenCalled();
  });

  it("offers all three ways on, and cancelling returns null", async () => {
    const ask = answer(undefined);
    expect(await chooseSessionAccounts([of("a", "them")])).toBeNull();
    expect(ask).toHaveBeenCalledWith(
      "This session belongs to them@x.dev.",
      expect.objectContaining({ modal: true }),
      "Switch & Resume",
      "Resume a Copy",
      "Resume Anyway",
    );
  });

  it("switches, then resumes as is", async () => {
    answer("Switch & Resume");
    expect(await chooseSessionAccounts([of("a", "them")])).toEqual(new Set());
    expect(m.find).toHaveBeenCalledWith("them", "o");
    expect(m.switchProfile).toHaveBeenCalledWith("work");
  });

  it("resumes nothing when the switch fails", async () => {
    answer("Switch & Resume");
    m.switchProfile.mockReturnValue({ ok: false, error: "locked" });
    const err = vi.spyOn(vscode.window, "showErrorMessage");
    expect(await chooseSessionAccounts([of("a", "them")])).toBeNull();
    expect(err).toHaveBeenCalledWith("Switch failed: locked.");
  });

  it("copies only the other account's sessions, asking once for the batch", async () => {
    const ask = answer("Resume Copies");
    const chosen = await chooseSessionAccounts([of("a", "me"), of("b", "them"), of("c", "them")]);
    expect(chosen).toEqual(new Set(["b", "c"]));
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask.mock.calls[0][0]).toBe("2 of these 3 sessions belong to them@x.dev.");
  });

  it("leaves everything as is on Resume Anyway", async () => {
    answer("Resume Anyway");
    expect(await chooseSessionAccounts([of("a", "them")])).toEqual(new Set());
    expect(m.switchProfile).not.toHaveBeenCalled();
  });

  it.each([
    ["the sessions span accounts", () => {}, [of("a", "them"), of("b", "me")]],
    ["the account has no saved profile", () => m.find.mockReturnValue(null), [of("a", "them")]],
    ["its saved login expired", () => m.find.mockReturnValue({ refreshTokenExpiresAt: 1 }), [of("a", "them")]],
    ["the current account is not saved and would be lost", () => (m.active = null), [of("a", "them")]],
  ])("does not offer a switch when %s", async (_why, arrange, sessions) => {
    arrange();
    const ask = answer(undefined);
    await chooseSessionAccounts(sessions);
    expect(ask.mock.calls[0]).not.toContain("Switch & Resume");
  });
});
