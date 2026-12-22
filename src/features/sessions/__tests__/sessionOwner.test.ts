import { beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

const mocks = vi.hoisted(() => ({
  claudeJson: null as Record<string, unknown> | null,
  settings: "",
}));
vi.mock("../../../core/claudeJsonCache", () => ({ readClaudeJsonParsed: () => mocks.claudeJson }));
vi.mock("../../../core/config", () => ({
  claudeSettingsPath: (scope: string) => (scope === "global" ? mocks.settings : null),
}));

import {
  accountPromptDisabled,
  otherAccountLabels,
  ownerFromEntry,
  postOtherAccounts,
} from "../sessionOwner";

const mine = { accountUuid: "me", organizationUuid: "org-1" };
const theirs = { accountUuid: "them", organizationUuid: "org-2" };

beforeEach(() => {
  mocks.settings = path.join(os.tmpdir(), "cm-owner-missing.json");
  mocks.claudeJson = {
    oauthAccount: { ...mine, emailAddress: "me@x.dev" },
    knownAccounts: {
      me: { emailAddress: "me@x.dev", organizations: { "org-1": "Home", "org-9": "Acme" } },
      them: { emailAddress: "them@x.dev", organizations: { "org-2": "Work" } },
    },
  };
});

describe("ownerFromEntry", () => {
  it("reads the record Claude Code writes, and nothing else", () => {
    expect(ownerFromEntry({ type: "session-owner", ...mine, via: "login", sessionId: "s" })).toEqual(mine);
    expect(ownerFromEntry({ type: "user", ...mine })).toBeUndefined();
    expect(ownerFromEntry({ type: "session-owner", accountUuid: 7 })).toBeUndefined();
  });

  it("keeps an owner whose organization is missing", () => {
    expect(ownerFromEntry({ type: "session-owner", accountUuid: "me" })).toEqual({
      accountUuid: "me",
      organizationUuid: "",
    });
  });
});

describe("otherAccountLabels", () => {
  it("names only the sessions the signed-in account does not own", () => {
    expect(
      otherAccountLabels([{ id: "a", owner: mine }, { id: "b", owner: theirs }, { id: "c" }]),
    ).toEqual({ b: "them@x.dev" });
  });

  it("names the organization when the same person owns it in another one", () => {
    expect(otherAccountLabels([{ id: "a", owner: { ...mine, organizationUuid: "org-9" } }])).toEqual({
      a: "Acme",
    });
  });

  it("does not guess when an organization is unknown", () => {
    expect(otherAccountLabels([{ id: "a", owner: { ...mine, organizationUuid: "" } }])).toEqual({});
  });

  it("falls back to a generic name for an account this machine never recorded", () => {
    mocks.claudeJson = { oauthAccount: mine };
    expect(otherAccountLabels([{ id: "b", owner: theirs }])).toEqual({ b: "another account" });
  });

  it("labels nothing while signed out", () => {
    mocks.claudeJson = null;
    expect(otherAccountLabels([{ id: "b", owner: theirs }])).toEqual({});
  });
});

it("posts an empty map too, which is what clears labels after a switch", () => {
  const postMessage = vi.fn();
  postOtherAccounts({ postMessage } as never, [{ id: "a", owner: mine } as never]);
  expect(postMessage).toHaveBeenCalledWith({ type: "otherAccountSessions", labels: {} });
});

describe("accountPromptDisabled", () => {
  it("follows the variable in the environment and in Claude Code's settings", () => {
    expect(accountPromptDisabled(undefined, {})).toBe(false);
    expect(accountPromptDisabled(undefined, { CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG: "1" })).toBe(true);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cm-owner-"));
    mocks.settings = path.join(dir, "settings.json");
    fs.writeFileSync(mocks.settings, '{"env":{"CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG":"1"}}');
    expect(accountPromptDisabled(undefined, {})).toBe(true);
    fs.rmSync(dir, { recursive: true });
  });
});
