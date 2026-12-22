/**
 * Settles which account a session continues on before a terminal opens.
 *
 * Claude Code stops and asks when a conversation started on another account.
 * Asking here first adds what the CLI cannot offer (switching to a saved
 * profile) and lets Restore ask once rather than once per terminal. It never
 * suppresses the CLI's prompt: sharing history with another account is the
 * user's decision, so "Resume Anyway" leaves Claude Code to ask.
 */
import * as vscode from "vscode";
import { getWorkspace } from "../../extension/workspace";
import { findProfileForAccount, getActiveProfileSlug, switchProfile } from "../account/profiles";
import type { SavedProfile } from "../account/profiles";
import { isLoginExpired, switchFailureMessage } from "./accountSwitcher";
import { accountPromptDisabled, otherAccountLabels, sameOwner } from "./sessionOwner";
import type { Session } from "./types";

const SWITCH = "Switch & Resume";
const ANYWAY = "Resume Anyway";

/**
 * The saved profile that makes every one of `sessions` resumable as is.
 * None when they span accounts (switching would only move the problem), when
 * its login has expired, or when the current account is not saved: switching
 * would then overwrite the only copy of its login.
 */
function profileToSwitchTo(sessions: readonly Session[]): SavedProfile | null {
  const owner = sessions[0].owner;
  if (!owner || !sessions.every((s) => s.owner && sameOwner(s.owner, owner))) return null;
  if (!getActiveProfileSlug()) return null;
  const profile = findProfileForAccount(owner.accountUuid, owner.organizationUuid);
  return profile && !isLoginExpired(profile.refreshTokenExpiresAt) ? profile : null;
}

/**
 * Ask how to continue the `sessions` that belong to another account.
 *
 * Returns the ids to continue as a copy (`--fork-session`), empty when all
 * resume as they are, or null when the user cancelled. Switches the account
 * itself when that is the choice.
 */
export async function chooseSessionAccounts(
  sessions: readonly Session[],
): Promise<ReadonlySet<string> | null> {
  const labels = otherAccountLabels(sessions);
  const others = Object.keys(labels);
  if (others.length === 0) return new Set();
  const enabled = vscode.workspace
    .getConfiguration("claudeManager.sessions")
    .get<boolean>("checkAccountOnResume", true);
  if (!enabled || accountPromptDisabled(getWorkspace() || undefined)) return new Set();

  const single = sessions.length === 1;
  const copy = single ? "Resume a Copy" : "Resume Copies";
  const profile = profileToSwitchTo(sessions);
  const names = [...new Set(Object.values(labels))].join(", ");
  const detail = [
    profile
      ? `${SWITCH}: sign in as ${profile.email || profile.label} first. Other running Claude sessions may stop and ask which account to use.`
      : "",
    `${copy}: continue in a new session on your current account, which shares the conversation's history with it.`,
    `${ANYWAY}: open ${single ? "it" : "them"} as is. Claude Code may ask what to do.`,
  ]
    .filter(Boolean)
    .join("\n\n");
  const choice = await vscode.window.showWarningMessage(
    single
      ? `This session belongs to ${names}.`
      : `${others.length} of these ${sessions.length} sessions belong to ${names}.`,
    { modal: true, detail },
    ...(profile ? [SWITCH] : []),
    copy,
    ANYWAY,
  );
  if (!choice) return null;
  if (choice === copy) return new Set(others);
  if (choice === SWITCH && profile) {
    const result = switchProfile(profile.slug);
    if (!result.ok) {
      vscode.window.showErrorMessage(switchFailureMessage(result.detail ?? result.error));
      return null;
    }
  }
  return new Set();
}
