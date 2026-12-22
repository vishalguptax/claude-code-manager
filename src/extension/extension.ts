/**
 * Extension entry point — registers the webview view provider, open command,
 * and status bar item.
 */
import * as vscode from "vscode";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { ClaudeSessionViewProvider } from "../features/sessions/viewProvider";
import { setSessionStorage } from "../features/sessions/commands";
import { initTerminalReuseGuard } from "./terminal";
import {
  syncTerminalTitlePolicy,
  watchKeepSessionNamesSetting,
} from "./terminalTitlePolicy";
import {
  ACTIVITY_BAR_VIEW_ID,
  SECONDARY_SIDEBAR_VIEW_ID,
  SUPPORTS_SECONDARY_SIDEBAR_CONTEXT_KEY,
  supportsSecondarySidebar,
} from "./secondarySidebar";
import { setEphemeralStorage, sweepOrphans } from "../features/sessions/ephemeralSession";
import { getWorkspace } from "./workspace";
import {
  detectForeignProjectTap,
  installStatusline,
  isStatuslineInstalled,
  removeForeignProjectTap,
  selfHealStatusline,
} from "../features/account/statuslineInstall";
import { warmModelCache } from "../features/account/models";
import { startQuotaStatusBar } from "../features/account/quotaStatusBar";
import { warmUsageAggregate } from "../features/account/projectStats";
import {
  syncSessionTap,
  watchTerminalLinkingSetting,
} from "../features/sessions/sessionTapPolicy";
import { syncRenameHook, watchRenameSetting } from "../features/sessions/sessionRenamePolicy";
import { newSeparateAccountSession } from "../features/sessions/separateAccount";
import { startActiveSessionWatcher } from "../features/sessions/activeSessionWatcher";
import { exportBrain } from "../features/brain/exporter";
import { importBrain, previewConflicts, readManifest } from "../features/brain/importer";
import { reportIssueCommand, runDiagnosticsCommand } from "../features/diagnostics/commands";
import { CLAUDE_ENV } from "../core/config";
import { watchClaudeConfigDirSetting } from "./claudeConfigDir";

/**
 * Activate the Claude Manager extension.
 */
/**
 * Run one synchronous activation step, logging it when it exceeds the
 * same threshold as the message-handler tripwire. Activation runs on
 * the extension host's main thread — a slow step here delays every
 * webview message behind it, which the user experiences as tabs stuck
 * on skeletons. The log turns "the panel took minutes" reports into a
 * named culprit in Output → Extension Host.
 */
function timedStep(label: string, fn: () => void): void {
  const startedAt = Date.now();
  try {
    fn();
  } finally {
    const elapsedMs = Date.now() - startedAt;
    if (elapsedMs > 250) {
      console.warn(`[claude-manager] slow activation step: ${label} took ${elapsedMs}ms`);
    }
  }
}

export function activate(context: vscode.ExtensionContext): void {
  // Claude paths were fixed when this bundle loaded; a later change to
  // where Claude Code keeps its files needs a reload to take effect.
  context.subscriptions.push(watchClaudeConfigDirSetting(CLAUDE_ENV));
  // Protect every terminal alive right now (restored running `claude`
  // sessions after a reload, pre-existing user terminals) from the
  // empty-terminal reuse heuristic, and keep protecting any terminal the
  // moment it runs a command. Without this, an action like MCP reconnect or
  // login could inject `claude` + a slash command into a live session.
  context.subscriptions.push(initTerminalReuseGuard());
  // Opt-in only: when `claudeManager.terminal.keepSessionNames` is on, hold
  // VS Code's terminal tab-title settings at the pair that lets our session
  // names survive a running `claude`; when it is off, put back what we found.
  void syncTerminalTitlePolicy(context.globalState);
  context.subscriptions.push(watchKeepSessionNamesSetting(context.globalState));

  // Wire persistent storage into the sessions commands module so the
  // export/import dialogs can remember the last folder the user chose.
  setSessionStorage(context.globalState);
  // Ephemeral (temp) session cleanup: wire storage, then reclaim pending
  // entries whose owning extension host died (crash, reload). The list is
  // shared by every window, so entries another open window owns are kept.
  setEphemeralStorage(context.globalState);
  timedStep("sweepOrphans", sweepOrphans);

  // Self-heal the statusline tap: if the user previously enabled live
  // quota but the project/local settings.json that holds our tap line
  // got reverted (a teammate's PR, a `git checkout`, a merge wipe), the
  // sidecar still says "installed" while Claude Code runs a stale (or
  // no) statusline → the Quota card freezes. Re-install silently so the
  // user never has to click Enable twice. No-op when sidecar is absent
  // or the tap is already wired. Failures must not block activation.
  try {
    timedStep("selfHealStatusline", () =>
      selfHealStatusline(
        path.join(__dirname, "statusline-tap.js"),
        getWorkspace() || undefined,
      ),
    );
  } catch (err) {
    console.warn("[claude-manager] statusline self-heal failed:", err);
  }

  // Poisoned shared settings: a tap command (ours or another machine's)
  // committed into the project's .claude/settings.json breaks the
  // statusline for every contributor. Self-heal repairs it only for
  // users who opted into quota; everyone else gets a one-click offer —
  // it is their git-tracked file, so never modify it silently.
  void offerForeignTapCleanup(getWorkspace() || undefined);

  // One-time nudge: quota needs the (opt-in) statusline tap. Surface
  // the choice once; the Quota card's Enable button remains for later.
  void offerQuotaNudge(context);

  // SessionStart hook tap: when the user has it enabled, Claude CLI
  // writes `{sessionId, ppid, cwd}` into our active-sessions registry on
  // every boot — bare `claude`, `--continue`, `--resume`, external
  // launches all included. The watcher matches PPID →
  // vscode.Terminal.processId so the row + detail action swap from
  // Resume to View for the terminal hosting that session, regardless of
  // how it was started. Gated on consent and idempotent; see
  // sessionTapPolicy. Failures must not block activation.
  timedStep("syncSessionTap", () => syncSessionTap(path.join(__dirname), "activation"));
  context.subscriptions.push(watchTerminalLinkingSetting(path.join(__dirname)));
  // The rename hook hands sidebar renames to Claude Code. Same consent and
  // failure rules as the tap above; see sessionRenamePolicy.
  timedStep("syncRenameHook", () => syncRenameHook(path.join(__dirname), "activation"));
  context.subscriptions.push(watchRenameSetting(path.join(__dirname)));

  const provider = new ClaudeSessionViewProvider(
    context.extensionUri,
    context.globalState,
  );

  // Warm the two expensive account inputs in the background at activation so
  // the account/settings panel is ready by the time the user opens it:
  //   - the CLI model scan (spawns + reads the ~236 MB CLI binary), and
  //   - the usage aggregate (reads every transcript under ~/.claude/projects).
  // Both used to run synchronously on the settings-handler click path and
  // froze the host for seconds. Re-push accountData once they resolve so a
  // panel opened mid-warm fills in.
  const warmStartedAt = Date.now();
  void Promise.allSettled([warmModelCache(), warmUsageAggregate()]).then(() => {
    const elapsedMs = Date.now() - warmStartedAt;
    if (elapsedMs > 2_000) {
      console.warn(`[claude-manager] slow activation warm took ${elapsedMs}ms`);
    }
    provider.refreshAccountData();
  });

  context.subscriptions.push(startActiveSessionWatcher(provider.terminals));

  // The container is contributed to BOTH the activity bar and the
  // secondary sidebar, so the panel can be opened from either side. The
  // secondary entry is gated on the contribution point existing at all
  // (VS Code 1.106+); the activity-bar entry carries no gate, so it is
  // there whatever the host and whatever this code decides.
  void vscode.commands.executeCommand(
    "setContext",
    SUPPORTS_SECONDARY_SIDEBAR_CONTEXT_KEY,
    supportsSecondarySidebar(vscode.version),
  );

  // Which panel a "show it" command should focus is a runtime question —
  // whichever the user actually has open — so it is asked per invocation
  // rather than decided once here.
  const focusViewId = (): string => provider.preferredFocusViewId(ACTIVITY_BAR_VIEW_ID);

  // One provider instance backs both ids: the `when` clauses guarantee
  // only one of them is ever contributed, so only one resolves and the
  // provider still sees a single webview lifecycle. Both are registered
  // up front because the placement can flip at runtime and a provider
  // cannot be registered for a view that is already being resolved.
  for (const viewId of [ACTIVITY_BAR_VIEW_ID, SECONDARY_SIDEBAR_VIEW_ID]) {
    context.subscriptions.push(
      vscode.window.registerWebviewViewProvider(viewId, provider, {
        webviewOptions: { retainContextWhenHidden: true },
      }),
    );
  }

  context.subscriptions.push(
    vscode.commands.registerCommand("claudeManager.open", () => {
      vscode.commands.executeCommand(`${focusViewId()}.focus`);
    }),
  );

  // The explorer is an editor tab with its own document, so unlike the
  // commands below it needs no sidebar focused first.
  context.subscriptions.push(
    vscode.commands.registerCommand("claudeManager.openExplorer", () => provider.openExplorer()),
  );

  // Command Palette entry for "Claude Manager: Switch Account". Opens
  // the sidebar first so the webview exists to receive the message,
  // then fires the native QuickPick switcher. Works whether or not
  // the panel was visible beforehand.
  context.subscriptions.push(
    vscode.commands.registerCommand("claudeManager.switchAccount", async () => {
      await vscode.commands.executeCommand(`${focusViewId()}.focus`);
      provider.openAccountSwitcher();
    }),
  );

  // Start Claude on a second account beside the current one. No panel needed:
  // the session runs in its own config folder, which the sidebar can't show.
  context.subscriptions.push(
    vscode.commands.registerCommand("claudeManager.newSeparateAccountSession", () =>
      newSeparateAccountSession(),
    ),
  );

  // Replay the welcome tour, which otherwise plays once per install. Also
  // reachable inside the panel (Config → Sidebar tabs, and the palette).
  // Focuses the sidebar first so there is a panel to show it in.
  context.subscriptions.push(
    vscode.commands.registerCommand("claudeManager.showWelcomeTour", async () => {
      await vscode.commands.executeCommand(`${focusViewId()}.focus`);
      provider.showWelcomeTour();
    }),
  );

  // Force a full re-parse of every tab and re-render the panel. Surfaces in
  // the command palette and as the refresh icon in the view's title bar.
  // Focuses the sidebar first so a freshly-opened panel still receives the
  // data push (no-op when the view is already visible), and shows VS Code's
  // own progress bar on that view while the re-parse runs.
  context.subscriptions.push(
    vscode.commands.registerCommand("claudeManager.reload", async () => {
      const viewId = focusViewId();
      await vscode.commands.executeCommand(`${viewId}.focus`);
      await vscode.window.withProgress({ location: { viewId } }, () => provider.reloadAll());
    }),
  );

  // Self-diagnostic — runs a battery of pre-flight checks and opens
  // the result in a markdown editor tab so the user can read, copy,
  // or paste it into a bug report. No webview surface needed; the
  // editor is the obvious medium for a one-shot text report.
  context.subscriptions.push(
    vscode.commands.registerCommand("claudeManager.runDiagnostics", () => runDiagnosticsCommand()),
  );

  // "Report a Problem" — the same report the crash surface offers, reachable
  // from the palette when the panel did not crash but something still looks
  // wrong. Assembles environment + diagnostics + this session's errors.
  context.subscriptions.push(
    vscode.commands.registerCommand("claudeManager.reportIssue", () => reportIssueCommand()),
  );

  // Re-push settings to the open webview whenever the user changes a
  // claudeManager.* setting. Without this they have to close and reopen the
  // panel for new defaults to take effect.
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("claudeManager")) {
        provider.refreshSettings();
      }
    }),
  );

  // Brain Export / Import — the "take my Claude setup somewhere else"
  // commands. Packaged as Command Palette entries rather than inline
  // UI because the action is rare and per-machine, not per-task.
  context.subscriptions.push(
    vscode.commands.registerCommand("claudeManager.exportBrain", async () => {
      try {
        const workspace = getWorkspace();
        const scopeOptions: Array<{
          label: string;
          description: string;
          value: "global" | "project" | "both";
        }> = [
          {
            label: "Global only",
            description: "~/.claude/ — skills, commands, agents, memory, settings",
            value: "global",
          },
          ...(workspace
            ? [
                {
                  label: "Project only",
                  description: "Current workspace — .claude/ + CLAUDE.md + .mcp.json",
                  value: "project" as const,
                },
                {
                  label: "Both",
                  description: "Global + current workspace",
                  value: "both" as const,
                },
              ]
            : []),
        ];
        const pick = await vscode.window.showQuickPick(scopeOptions, {
          title: "Export Brain — which scope?",
          placeHolder: "Pick the scope to archive",
        });
        if (!pick) return;

        const defaultName =
          pick.value === "global"
            ? `claude-brain-${new Date().toISOString().slice(0, 10)}.claudebrain.zip`
            : workspace
            ? `${path.basename(workspace)}.claudebrain.zip`
            : `claude-brain.claudebrain.zip`;
        const defaultDir = workspace || os.homedir();

        const target = await vscode.window.showSaveDialog({
          defaultUri: vscode.Uri.file(path.join(defaultDir, defaultName)),
          filters: { "Claude Brain archive (*.zip)": ["zip"] },
          saveLabel: "Export Brain",
        });
        if (!target) return;

        const buf = exportBrain(pick.value, workspace || undefined);
        fs.writeFileSync(target.fsPath, buf);
        const size = (buf.length / 1024).toFixed(1);
        vscode.window.showInformationMessage(
          `Brain exported to ${path.basename(target.fsPath)} (${size} KB).`,
        );
      } catch (err) {
        // Surface any silent failure — without this wrapping, a bad
        // import path, a missing home dir, or a Uri parse error
        // looked like "nothing happened" from the user's side.
        const msg = err instanceof Error ? err.message : String(err);
        console.error("[claude-manager] exportBrain failed:", err);
        vscode.window.showErrorMessage(`Export failed: ${msg}.`);
      }
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("claudeManager.importBrain", async () => {
     try {
      const workspace = getWorkspace();
      const picked = await vscode.window.showOpenDialog({
        canSelectMany: false,
        filters: { "Claude Brain archive (*.zip)": ["zip"] },
        openLabel: "Import Brain",
        title: "Import Brain — pick a .claudebrain.zip",
      });
      if (!picked || picked.length === 0) return;

      let buf: Buffer;
      try {
        buf = fs.readFileSync(picked[0].fsPath);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        vscode.window.showErrorMessage(`Couldn't read archive: ${msg}.`);
        return;
      }
      const manifest = readManifest(buf);
      if (!manifest) {
        vscode.window.showErrorMessage(
          "Not a valid Claude Brain archive (no manifest found).",
        );
        return;
      }

      // Offer the sections the archive actually contains, filtered by
      // whether a workspace is open. Pre-select everything.
      const sectionPicks: Array<{ label: string; section: "global" | "project"; picked: boolean }> = [];
      if (manifest.sections.includes("global")) {
        sectionPicks.push({ label: "Global (~/.claude/)", section: "global", picked: true });
      }
      if (manifest.sections.includes("project")) {
        if (workspace) {
          sectionPicks.push({
            label: `Project (current workspace: ${path.basename(workspace)})`,
            section: "project",
            picked: true,
          });
        } else {
          vscode.window.showWarningMessage(
            "Archive contains a Project section but no workspace is open. Only Global will be importable.",
          );
        }
      }
      if (sectionPicks.length === 0) {
        vscode.window.showErrorMessage("Archive has no importable sections.");
        return;
      }

      const chosen = await vscode.window.showQuickPick(
        sectionPicks.map((p) => ({
          label: p.label,
          picked: p.picked,
          description: "",
          sectionValue: p.section,
        })),
        {
          canPickMany: true,
          title: "Import Brain — which sections?",
        },
      );
      if (!chosen || chosen.length === 0) return;

      const chosenSections = chosen.map((c) =>
        (c as typeof chosen[number] & { sectionValue: "global" | "project" }).sectionValue,
      );

      const preview = previewConflicts(buf, workspace || undefined, chosenSections);
      const totalReplacements = preview.overwrites.length + preview.mcpReplacements.length;
      const detail = (() => {
        if (totalReplacements === 0) {
          return "No existing files conflict. New files will be written into place. `mcpServers` entries merge into ~/.claude.json.";
        }
        const samplePaths = preview.overwrites.slice(0, 5);
        const moreFiles = preview.overwrites.length > samplePaths.length
          ? `\n…and ${preview.overwrites.length - samplePaths.length} more`
          : "";
        const filesBlock = preview.overwrites.length
          ? `Files to overwrite (${preview.overwrites.length}):\n${samplePaths.join("\n")}${moreFiles}`
          : "";
        const sampleMcp = preview.mcpReplacements.slice(0, 5);
        const moreMcp = preview.mcpReplacements.length > sampleMcp.length
          ? `\n…and ${preview.mcpReplacements.length - sampleMcp.length} more`
          : "";
        const mcpBlock = preview.mcpReplacements.length
          ? `mcpServers entries to replace (${preview.mcpReplacements.length}):\n${sampleMcp.join("\n")}${moreMcp}`
          : "";
        return [filesBlock, mcpBlock].filter(Boolean).join("\n\n");
      })();

      const confirmLabel = totalReplacements === 0 ? "Import" : "Replace & Import";
      const confirm = await vscode.window.showWarningMessage(
        totalReplacements === 0
          ? "Import this Brain archive?"
          : `Replace ${totalReplacements} existing item${totalReplacements === 1 ? "" : "s"}?`,
        { modal: true, detail },
        confirmLabel,
      );
      if (confirm !== confirmLabel) return;

      try {
        const summary = importBrain(buf, workspace || undefined, chosenSections);
        const parts: string[] = [];
        if (summary.written.length) parts.push(`${summary.written.length} written`);
        if (summary.overwritten.length) parts.push(`${summary.overwritten.length} replaced`);
        if (summary.mergedMcpServers.length) parts.push(`${summary.mergedMcpServers.length} MCP merged`);
        if (summary.skipped.length) parts.push(`${summary.skipped.length} skipped`);
        const body = parts.length > 0 ? parts.join(" · ") : "Nothing to import";
        vscode.window.showInformationMessage(`Brain import complete — ${body}.`);
        // Surface warnings (hook commands naming paths missing here, an
        // MCP merge ~/.claude.json refused) separately so users can act
        // on them without re-reading the summary toast.
        if (summary.warnings.length > 0) {
          const lines = summary.warnings.slice(0, 5);
          const extra =
            summary.warnings.length > 5
              ? `\n(+${summary.warnings.length - 5} more)`
              : "";
          vscode.window.showWarningMessage(
            "Brain import finished with warnings.",
            {
              modal: true,
              detail: lines.join("\n") + extra,
            },
            "OK",
          );
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        vscode.window.showErrorMessage(`Import failed: ${msg}.`);
      }
     } catch (err) {
       // Outer guard for any failure BEFORE the importBrain try — a
       // corrupt zip, a cancelled dialog interaction that still
       // throws, etc. Without this the command looked silent on
       // error paths we hadn't anticipated.
       const msg = err instanceof Error ? err.message : String(err);
       console.error("[claude-manager] importBrain failed:", err);
       vscode.window.showErrorMessage(`Import failed: ${msg}.`);
     }
    }),
  );

  // Status bar item — click to open the sidebar; shows live quota when
  // the statusline tap has data.
  startQuotaStatusBar(context);
}

/**
 * Offer to remove a tap command committed into the shared project
 * settings (the machine-absolute-path bug). Fires only when the entry
 * is still present after self-heal — i.e. for users who never enabled
 * quota themselves and inherited a teammate's entry via git. Their
 * declining is remembered per workspace so the prompt doesn't nag.
 */
async function offerForeignTapCleanup(workspacePath?: string): Promise<void> {
  try {
    if (!workspacePath || !detectForeignProjectTap(workspacePath)) return;
    const pick = await vscode.window.showWarningMessage(
      "This project's shared .claude/settings.json contains a machine-specific " +
        "statusline entry (written by Claude Code Manager on another machine). " +
        "It breaks the statusline for other contributors. Remove it?",
      "Remove",
      "Not now",
    );
    if (pick === "Remove") {
      removeForeignProjectTap(workspacePath);
      vscode.window.showInformationMessage(
        "Removed the statusline entry from .claude/settings.json — remember to commit the change.",
      );
    }
  } catch (err) {
    console.warn("[claude-manager] foreign tap cleanup failed:", err);
  }
}

/** globalState key for the one-time quota nudge. */
const QUOTA_NUDGE_KEY = "quotaNudge.shown";

/**
 * One-time offer to enable live quota. Quota data only exists via the
 * opt-in statusline tap, and the Enable button lives inside a tab the
 * user may never open — surface the choice once at first activation.
 */
async function offerQuotaNudge(context: vscode.ExtensionContext): Promise<void> {
  try {
    if (context.globalState.get<boolean>(QUOTA_NUDGE_KEY)) return;
    if (isStatuslineInstalled(getWorkspace() || undefined)) return;
    // Mark before prompting: whatever the user picks (including
    // dismissing the toast), we ask exactly once.
    await context.globalState.update(QUOTA_NUDGE_KEY, true);
    const pick = await vscode.window.showInformationMessage(
      "Claude Code Manager can show your live 5h/7d quota — read locally from " +
        "Claude Code's statusline, no network calls. Enable it? (One click to " +
        "undo in the Account tab; your existing statusline keeps working.)",
      "Enable",
      "Not now",
    );
    if (pick === "Enable") {
      const res = installStatusline(
        path.join(__dirname, "statusline-tap.js"),
        getWorkspace() || undefined,
      );
      if (res.ok) {
        vscode.window.showInformationMessage(
          "Live quota enabled — data appears after your next Claude Code turn.",
        );
      } else if (res.error === "managed-by-org") {
        vscode.window.showWarningMessage(
          "Can't enable live quota: your organization's managed settings define the statusline.",
        );
      } else {
        vscode.window.showErrorMessage(`Enabling live quota failed: ${res.error}`);
      }
    }
  } catch (err) {
    console.warn("[claude-manager] quota nudge failed:", err);
  }
}

/**
 * Deactivate the extension. Currently a no-op.
 */
export function deactivate(): void {
  // No cleanup needed
}
