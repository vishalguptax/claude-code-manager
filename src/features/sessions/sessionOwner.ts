/**
 * Which account a session belongs to, and whether that is the one signed in.
 *
 * Claude Code (seen since 2.1.33x) appends `{type:"session-owner"}` records to
 * each transcript and stops before continuing a conversation on any other
 * account or organization. Reading the same record lets the sidebar say so
 * before a terminal opens. The record is undocumented, so everything here
 * treats a missing or malformed one as "unknown", never as "someone else's".
 */
import { asObject, readJsonObject } from "../../core/jsonFile";
import { claudeSettingsPath } from "../../core/config";
import { readClaudeJsonParsed } from "../../core/claudeJsonCache";
import { envTruthy } from "./cliTitle";
import type { PanelSink } from "../../extension/panelSink";
import type { Session, SessionOwner } from "./types";

const DISABLE_PROMPT_ENV = "CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG";

function toOwner(value: unknown): SessionOwner | undefined {
  const o = asObject(value);
  if (typeof o?.accountUuid !== "string" || !o.accountUuid) return undefined;
  return {
    accountUuid: o.accountUuid,
    organizationUuid: typeof o.organizationUuid === "string" ? o.organizationUuid : "",
  };
}

/** The owner a transcript record names, or undefined for any other record. */
export function ownerFromEntry(entry: Record<string, unknown>): SessionOwner | undefined {
  return entry.type === "session-owner" ? toOwner(entry) : undefined;
}

/** The signed-in account, or undefined when signed out or unreadable. */
function liveOwner(): SessionOwner | undefined {
  return toOwner(readClaudeJsonParsed()?.oauthAccount);
}

export function sameOwner(a: SessionOwner, b: SessionOwner): boolean {
  if (a.accountUuid !== b.accountUuid) return false;
  // One account can hold several organizations, and Claude Code asks between
  // those too. An organization missing on either side can't be compared.
  return !a.organizationUuid || !b.organizationUuid || a.organizationUuid === b.organizationUuid;
}

/**
 * A name for an account: its email, or its organization when the signed-in
 * account is the same person in another organization. `knownAccounts` is
 * Claude Code's own record of accounts signed in on this machine.
 */
function ownerLabel(owner: SessionOwner, live: SessionOwner): string {
  const known = asObject(asObject(readClaudeJsonParsed()?.knownAccounts)?.[owner.accountUuid]);
  if (owner.accountUuid === live.accountUuid) {
    const org = asObject(known?.organizations)?.[owner.organizationUuid];
    return typeof org === "string" && org ? org : "another organization";
  }
  return typeof known?.emailAddress === "string" && known.emailAddress
    ? known.emailAddress
    : "another account";
}

/** Session id → account name, for the sessions the signed-in account does not own. */
export function otherAccountLabels(
  sessions: readonly Pick<Session, "id" | "owner">[],
): Record<string, string> {
  const labels: Record<string, string> = {};
  const owned = sessions.filter((s) => s.owner);
  if (owned.length === 0) return labels;
  const live = liveOwner();
  if (!live) return labels;
  for (const { id, owner } of owned) {
    if (owner && !sameOwner(owner, live)) labels[id] = ownerLabel(owner, live);
  }
  return labels;
}

/**
 * Tell the list which rows belong to another account. Posted even when none
 * do: after a switch, the empty map is what clears the old labels.
 */
export function postOtherAccounts(wv: PanelSink, sessions: readonly Session[]): void {
  void wv.postMessage({ type: "otherAccountSessions", labels: otherAccountLabels(sessions) });
}

/**
 * Whether the user turned Claude Code's own account prompt off, in the
 * environment terminals inherit or in Claude Code's settings `env`.
 */
export function accountPromptDisabled(
  workspacePath: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (envTruthy(env[DISABLE_PROMPT_ENV])) return true;
  return (["global", "project", "local"] as const).some((scope) => {
    const file = claudeSettingsPath(scope, workspacePath);
    const read = file ? readJsonObject(file) : undefined;
    return read?.kind === "ok" && envTruthy(asObject(read.data.env)?.[DISABLE_PROMPT_ENV]);
  });
}
