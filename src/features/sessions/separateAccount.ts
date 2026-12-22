/**
 * Starts Claude on another account beside the current one.
 *
 * Switching profiles swaps the one login every session shares. Claude Code's
 * documented way to stay signed in to two accounts at once is a config folder
 * each, chosen by `CLAUDE_CONFIG_DIR`, so this opens a terminal with that set.
 *
 * The folder applies to that terminal only. This window's sidebar keeps
 * reading its own: every Claude path is fixed at activation, and the official
 * extension's environment setting is machine-scoped, so VS Code cannot give
 * one workspace a different folder.
 */
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";
import { CLAUDE_DIR } from "../../core/config";
import { asObject, readJsonObject } from "../../core/jsonFile";
import { claudeCli } from "../../extension/claudeCli";
import { createTerminal, runInTerminal } from "../../extension/terminal";
import { getWorkspace } from "../../extension/workspace";

/** `~/.claude-work` is the naming Claude Code's own docs use. */
const PREFIX = ".claude-";

export interface AccountFolder {
  /** The part after `.claude-`. */
  name: string;
  dir: string;
  /** Signed-in email, or "" when nobody has signed in there yet. */
  email: string;
}

/**
 * Account folders already set up in `home`. A folder counts once Claude Code
 * has written its config there; other tools also use `~/.claude-*` names.
 */
export function listAccountFolders(home: string = os.homedir()): AccountFolder[] {
  let names: string[];
  try {
    names = fs.readdirSync(home);
  } catch {
    return [];
  }
  const folders: AccountFolder[] = [];
  for (const entry of names.sort()) {
    const dir = path.join(home, entry);
    if (!entry.startsWith(PREFIX) || dir === CLAUDE_DIR) continue;
    const read = readJsonObject(path.join(dir, ".claude.json"));
    if (read.kind !== "ok") continue;
    const email = asObject(read.data.oauthAccount)?.emailAddress;
    folders.push({
      name: entry.slice(PREFIX.length),
      dir,
      email: typeof email === "string" ? email : "",
    });
  }
  return folders;
}

/** Why `name` can't become a new account folder, or null when it can. */
export function accountFolderNameError(name: string, home: string = os.homedir()): string | null {
  if (!/^[A-Za-z0-9_-]+$/.test(name)) return "Use letters, numbers, dashes and underscores only.";
  return fs.existsSync(path.join(home, PREFIX + name)) ? `~/${PREFIX}${name} already exists.` : null;
}

async function promptNewFolder(): Promise<{ name: string; dir: string } | undefined> {
  const input = await vscode.window.showInputBox({
    title: "New account folder",
    prompt: `Creates ~/${PREFIX}<name>. Claude Code asks you to sign in the first time.`,
    placeHolder: "work",
    validateInput: (value) => accountFolderNameError(value.trim()),
  });
  const name = input?.trim();
  return name ? { name, dir: path.join(os.homedir(), PREFIX + name) } : undefined;
}

/** Pick or name an account folder, then start Claude in it. */
export async function newSeparateAccountSession(): Promise<void> {
  const items: Array<vscode.QuickPickItem & { folder?: AccountFolder }> = [
    ...listAccountFolders().map((folder) => ({
      label: folder.name,
      description: folder.email || "Not signed in",
      detail: folder.dir,
      folder,
    })),
    { label: "New account folder…", detail: "Set up another account beside this one" },
  ];
  const pick = await vscode.window.showQuickPick(items, {
    title: "Start Claude on a separate account",
    placeHolder:
      "Runs beside your current account. Its sessions and settings are separate and don't appear in this sidebar.",
  });
  if (!pick) return;
  const folder = pick.folder ?? (await promptNewFolder());
  if (!folder) return;
  const term = createTerminal(`Claude (${folder.name})`, getWorkspace() || undefined, undefined, folder.dir);
  term.show();
  runInTerminal(term, claudeCli());
}
