import { describe, it, expect, beforeEach, vi } from "vitest";
import * as vscode from "vscode";
import type { MockTerminal } from "../../__mocks__/vscode";
import {
  _fireShellExecutionEnd,
  _fireShellExecutionStart,
  _fireShellIntegrationChange,
} from "../../__mocks__/vscode";
import {
  chainCommands,
  createTerminal,
  initTerminalReuseGuard,
  runInTerminal,
  shellFamily,
  validateGitRef,
} from "../terminal";

/** Run `fn` with `vscode.env.shell` set to `shell`, restoring it after. */
function withShell(shell: string, fn: () => void): void {
  const original = vscode.env.shell;
  (vscode.env as { shell: string }).shell = shell;
  try {
    fn();
  } finally {
    (vscode.env as { shell: string }).shell = original;
  }
}

function makeTerminal(overrides: Partial<MockTerminal> = {}): MockTerminal {
  const t: MockTerminal = {
    name: "scratch",
    exitStatus: undefined,
    state: { isInteractedWith: false },
    sentText: [],
    sendText(text: string) {
      this.sentText.push(text);
    },
    show() {},
    dispose() {
      this.exitStatus = { code: 0 };
    },
    ...overrides,
  };
  return t;
}

function setConfig(values: Record<string, unknown>): void {
  vi.spyOn(vscode.workspace, "getConfiguration").mockReturnValue({
    get: (key: string, defaultValue?: unknown) =>
      key in values ? values[key] : defaultValue,
  } as unknown as ReturnType<typeof vscode.workspace.getConfiguration>);
}

beforeEach(() => {
  vi.restoreAllMocks();
  (vscode.window as { terminals: MockTerminal[] }).terminals = [];
  vscode.window.tabGroups.all = [];
});

describe("createTerminal — reuse", () => {
  it("creates a new terminal when no candidates exist", () => {
    const term = createTerminal("Claude");
    expect(vscode.window.terminals).toHaveLength(1);
    expect(term.name).toBe("Claude");
  });

  it("reuses an empty, non-interacted terminal that already carries the name", () => {
    const existing = makeTerminal({ name: "Claude" });
    vscode.window.terminals.push(existing);

    const term = createTerminal("Claude");

    expect(term).toBe(existing);
    expect(vscode.window.terminals).toHaveLength(1);
  });

  it("passes no name for an unnamed terminal, so the tab follows the CLI's title", () => {
    // With keepSessionNames on, any API name is a static title: a new chat
    // labelled "Claude" never picked up its session title.
    const spy = vi.spyOn(vscode.window, "createTerminal");

    createTerminal(undefined, "/repo");

    expect(spy.mock.calls[0][0]).not.toHaveProperty("name");
  });

  it("never reuses a terminal when no name is requested", () => {
    const idle = makeTerminal({ name: "zsh" });
    vscode.window.terminals.push(idle);

    const term = createTerminal();

    expect(term).not.toBe(idle);
    expect(vscode.window.terminals).toHaveLength(2);
  });

  it("does not adopt an idle terminal belonging to something else", () => {
    // The regression: VS Code cannot rename a terminal after creation, so
    // adopting the Claude Code extension's idle tab left the session
    // labelled "2.1.273 claude-code-manager" — and ran `claude --resume`
    // inside a terminal another extension owned.
    const foreign = makeTerminal({ name: "2.1.273 claude-code-manager" });
    vscode.window.terminals.push(foreign);

    const term = createTerminal("session abc1234");

    expect(term).not.toBe(foreign);
    expect(term.name).toBe("session abc1234");
    expect(foreign.sentText).toEqual([]);
    expect(vscode.window.terminals).toHaveLength(2);
  });

  it("does not reuse a terminal the user has typed in", () => {
    const touched = makeTerminal({
      name: "bash",
      state: { isInteractedWith: true },
    });
    vscode.window.terminals.push(touched);

    const term = createTerminal("Claude");

    expect(term).not.toBe(touched);
    expect(vscode.window.terminals).toHaveLength(2);
  });

  it("does not reuse an exited terminal", () => {
    const dead = makeTerminal({
      name: "bash",
      exitStatus: { code: 0 },
    });
    vscode.window.terminals.push(dead);

    const term = createTerminal("Claude");

    expect(term).not.toBe(dead);
    expect(vscode.window.terminals).toHaveLength(2);
  });

  it("does not reuse a terminal it has already handed out (WeakSet guard)", () => {
    const empty = makeTerminal({ name: "Claude" });
    vscode.window.terminals.push(empty);

    const first = createTerminal("Claude");
    const second = createTerminal("Claude");

    expect(first).toBe(empty);
    expect(second).not.toBe(empty);
    // isInteractedWith stays false in the mock because sendText doesn't flip
    // it — which is exactly the edge case the WeakSet guard exists for.
    expect(vscode.window.terminals).toHaveLength(2);
  });
});

/**
 * The `claude` we launch must write where we read. The config dir can come
 * from the official extension's setting, which no terminal inherits, so it
 * is passed explicitly — and only then, so the default launch is unchanged.
 */
describe("createTerminal — Claude config dir", () => {
  it("passes no env for the default ~/.claude", () => {
    const term = createTerminal("Claude");
    expect((term.createOptions as Record<string, unknown>).env).toBeUndefined();
  });

  it("passes the custom CLAUDE_CONFIG_DIR this window resolved", async () => {
    process.env.CLAUDE_CONFIG_DIR = "/work/claude";
    try {
      vi.resetModules();
      const fresh = await import("../terminal");
      const term = fresh.createTerminal("Claude");
      expect((term as unknown as MockTerminal).createOptions).toMatchObject({
        env: { CLAUDE_CONFIG_DIR: "/work/claude" },
      });
    } finally {
      delete process.env.CLAUDE_CONFIG_DIR;
    }
  });

  /** Load terminal.ts with a custom config dir, bound to a fresh vscode mock. */
  async function withCustomDir(
    run: (fresh: typeof import("../terminal"), freshVscode: typeof vscode) => void,
  ): Promise<void> {
    process.env.CLAUDE_CONFIG_DIR = "/work/claude";
    try {
      vi.resetModules();
      const freshVscode = await import("vscode");
      (freshVscode.window as { terminals: MockTerminal[] }).terminals = [];
      run(await import("../terminal"), freshVscode);
    } finally {
      delete process.env.CLAUDE_CONFIG_DIR;
    }
  }

  it("does not reuse a hand-opened terminal that lacks the custom dir", async () => {
    await withCustomDir((fresh, freshVscode) => {
      const handOpened = makeTerminal({ name: "Claude" });
      freshVscode.window.terminals.push(handOpened);
      const term = fresh.createTerminal("Claude");
      expect(term).not.toBe(handOpened);
      expect((term as unknown as MockTerminal).createOptions).toMatchObject({
        env: { CLAUDE_CONFIG_DIR: "/work/claude" },
      });
    });
  });

  it("reuses an idle terminal created with the same custom dir", async () => {
    await withCustomDir((fresh, freshVscode) => {
      const ours = makeTerminal({
        name: "Claude",
        creationOptions: { name: "Claude", env: { CLAUDE_CONFIG_DIR: "/work/claude" } },
      });
      freshVscode.window.terminals.push(ours);
      expect(fresh.createTerminal("Claude")).toBe(ours);
    });
  });

  it("does not reuse one created with a different dir", async () => {
    await withCustomDir((fresh, freshVscode) => {
      const other = makeTerminal({
        name: "Claude",
        creationOptions: { name: "Claude", env: { CLAUDE_CONFIG_DIR: "/elsewhere" } },
      });
      freshVscode.window.terminals.push(other);
      expect(fresh.createTerminal("Claude")).not.toBe(other);
    });
  });
});

describe("createTerminal — separate account folder", () => {
  it("runs on that folder in a new terminal, without the inherited login override", () => {
    const spy = vi.spyOn(vscode.window, "createTerminal");
    const first = createTerminal("Claude (work)", undefined, undefined, "/home/.claude-work");
    const second = createTerminal("Claude (work)", undefined, undefined, "/home/.claude-work");
    expect(second).not.toBe(first);
    expect(spy.mock.calls[0][0]).toMatchObject({
      env: { CLAUDE_CONFIG_DIR: "/home/.claude-work", CLAUDE_SECURESTORAGE_CONFIG_DIR: null },
    });
  });
});

describe("createTerminal — reuse guard (running sessions)", () => {
  it("does not reuse a terminal that was alive at activation (reload-restored session)", () => {
    // Simulate a window reload: VS Code restores a terminal whose `claude`
    // process is still running. `isInteractedWith` is false (the user drove
    // it through the REPL, not by typing at the shell) and the in-memory
    // sentTo WeakSet was wiped by the reload — so the old heuristic would
    // hijack it. The activation guard must mark it ineligible.
    const restored = makeTerminal({ name: "Claude" });
    vscode.window.terminals.push(restored);

    const guard = initTerminalReuseGuard();
    const term = createTerminal("mcp");

    expect(term).not.toBe(restored);
    expect(restored.sentText).toEqual([]); // nothing injected into the session
    expect(vscode.window.terminals).toHaveLength(2);
    guard.dispose();
  });

  it("does not reuse a terminal once it has run a foreground command", () => {
    // A session started after activation without user keystrokes (script/task
    // launched `claude`). isInteractedWith stays false, but the shell
    // execution marks the terminal not-empty.
    const guard = initTerminalReuseGuard(); // no terminals yet
    const running = makeTerminal({ name: "mcp" });
    vscode.window.terminals.push(running);
    _fireShellExecutionStart(running);

    const term = createTerminal("login");

    expect(term).not.toBe(running);
    expect(running.sentText).toEqual([]);
    expect(vscode.window.terminals).toHaveLength(2);
    guard.dispose();
  });

  it("still reuses a genuinely empty terminal opened after activation", () => {
    const guard = initTerminalReuseGuard(); // seeds nothing
    const scratch = makeTerminal({ name: "mcp" });
    vscode.window.terminals.push(scratch);

    const term = createTerminal("mcp");

    expect(term).toBe(scratch); // the reuse optimization still works
    expect(vscode.window.terminals).toHaveLength(1);
    guard.dispose();
  });
});

describe("createTerminal — cwd handling", () => {
  it("sends `cd` to a reused terminal when cwd is provided", () => {
    const empty = makeTerminal({ name: "Claude" });
    vscode.window.terminals.push(empty);

    createTerminal("Claude", "/home/user/project");

    expect(empty.sentText).toEqual([`cd "/home/user/project"`]);
  });

  it("normalizes Windows backslashes to forward slashes before `cd`", () => {
    const empty = makeTerminal({ name: "Claude" });
    vscode.window.terminals.push(empty);

    createTerminal("Claude", "C:\\Users\\Me\\project");

    // Backslashes would be interpreted as escapes in git-bash; forward
    // slashes work in bash, zsh, cmd, powershell, and git-bash alike.
    expect(empty.sentText).toEqual([`cd "C:/Users/Me/project"`]);
  });

  it("uses `cd /d` on cmd so a reused terminal also switches drive", () => {
    const empty = makeTerminal({ name: "Claude" });
    vscode.window.terminals.push(empty);

    withShell("C:\\Windows\\System32\\cmd.exe", () => {
      createTerminal("Claude", "D:\\work\\project");
    });

    expect(empty.sentText).toEqual([`cd /d "D:/work/project"`]);
  });

  it("does not send `cd` when no cwd is provided", () => {
    const empty = makeTerminal();
    vscode.window.terminals.push(empty);

    createTerminal("Claude");

    expect(empty.sentText).toEqual([]);
  });

  it("forwards cwd to createTerminal options for a newly-created terminal", () => {
    const term = createTerminal("Claude", "/home/user/project");
    expect(term.createOptions?.cwd).toBe("/home/user/project");
  });
});

describe("createTerminal — location", () => {
  it("uses undefined location (panel) when setting is 'panel'", () => {
    setConfig({ location: "panel" });

    const term = createTerminal("Claude");

    expect(term.createOptions?.location).toBeUndefined();
  });

  it("uses configured editorPosition when no existing terminal column is found", () => {
    setConfig({ location: "editor", editorPosition: "two" });

    const term = createTerminal("Claude");

    expect(term.createOptions?.location).toEqual({
      viewColumn: vscode.ViewColumn.Two,
    });
  });

  it("defaults to Beside when editorPosition is unknown", () => {
    setConfig({ location: "editor", editorPosition: "weird-value" });

    const term = createTerminal("Claude");

    expect(term.createOptions?.location).toEqual({
      viewColumn: vscode.ViewColumn.Beside,
    });
  });

  it("reuses an editor column that already hosts one of our terminals", () => {
    setConfig({ location: "editor", editorPosition: "beside" });
    // Create one of our terminals first so it's tracked in the sentTo set,
    // then mount a tab whose label matches its name in column Two.
    const existing = createTerminal("abc123");
    vscode.window.tabGroups.all = [
      {
        viewColumn: vscode.ViewColumn.Two,
        tabs: [{ label: existing.name, input: new vscode.TabInputTerminal() }],
      },
    ];

    const term = createTerminal("xyz");

    expect(term.createOptions?.location).toEqual({
      viewColumn: vscode.ViewColumn.Two,
    });
  });

  it("prefers our terminal's column over an unrelated terminal column", () => {
    setConfig({ location: "editor", editorPosition: "beside" });
    const existing = createTerminal("abc123");
    vscode.window.tabGroups.all = [
      {
        viewColumn: vscode.ViewColumn.One,
        tabs: [{ label: "bash", input: new vscode.TabInputTerminal() }],
      },
      {
        viewColumn: vscode.ViewColumn.Three,
        tabs: [{ label: existing.name, input: new vscode.TabInputTerminal() }],
      },
    ];

    const term = createTerminal("xyz");

    expect(term.createOptions?.location).toEqual({
      viewColumn: vscode.ViewColumn.Three,
    });
  });

  it("falls back to any terminal column when no Claude column exists", () => {
    setConfig({ location: "editor", editorPosition: "beside" });
    vscode.window.tabGroups.all = [
      {
        viewColumn: vscode.ViewColumn.Two,
        tabs: [{ label: "bash", input: new vscode.TabInputTerminal() }],
      },
    ];

    const term = createTerminal("Claude");

    expect(term.createOptions?.location).toEqual({
      viewColumn: vscode.ViewColumn.Two,
    });
  });

  it("ignores non-terminal tabs when scanning tab groups", () => {
    setConfig({ location: "editor", editorPosition: "beside" });
    vscode.window.tabGroups.all = [
      {
        viewColumn: vscode.ViewColumn.Two,
        tabs: [{ label: "README.md", input: {} }],
      },
    ];

    const term = createTerminal("Claude");

    expect(term.createOptions?.location).toEqual({
      viewColumn: vscode.ViewColumn.Beside,
    });
  });
});

describe("validateGitRef", () => {
  it("accepts a feature branch with slash", () => {
    expect(validateGitRef("feature/foo")).toBe("feature/foo");
  });

  it("accepts a release branch with dash and dot", () => {
    expect(validateGitRef("release-1.2")).toBe("release-1.2");
  });

  it("accepts main", () => {
    expect(validateGitRef("main")).toBe("main");
  });

  it("accepts a name containing a dot", () => {
    expect(validateGitRef("hotfix.urgent")).toBe("hotfix.urgent");
  });

  it("rejects a shell-injection payload with quotes and meta chars", () => {
    expect(validateGitRef('x" && rm -rf /')).toBeNull();
  });

  it("rejects a leading semicolon-style injection", () => {
    expect(validateGitRef("; cat /etc/passwd")).toBeNull();
  });

  it("rejects a newline embedded in the name", () => {
    expect(validateGitRef("branch\nname")).toBeNull();
  });

  it("rejects a space in the name", () => {
    expect(validateGitRef("branch name")).toBeNull();
  });

  it("rejects a leading dash", () => {
    expect(validateGitRef("-evil")).toBeNull();
  });

  it("rejects a leading slash", () => {
    expect(validateGitRef("/evil")).toBeNull();
  });

  it("rejects a name containing `..`", () => {
    expect(validateGitRef("..secret")).toBeNull();
  });

  it("rejects a tilde", () => {
    expect(validateGitRef("branch~1")).toBeNull();
  });

  it("rejects a `.lock` suffix", () => {
    expect(validateGitRef("branch.lock")).toBeNull();
  });

  it("rejects the empty string", () => {
    expect(validateGitRef("")).toBeNull();
  });

  it("rejects a NUL control character", () => {
    expect(validateGitRef("\x00null")).toBeNull();
  });
});

describe("terminal tab icon", () => {
  // Deliberately none: our terminals should look and behave like one the user
  // opened by hand, stock icon and all.
  it("sets no icon, leaving VS Code's default in place", () => {
    const term = createTerminal("Claude");

    expect(term.createOptions).not.toHaveProperty("iconPath");
  });
});

describe("runInTerminal", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    return () => vi.useRealTimers();
  });

  it("sends immediately when shellIntegration is already active", () => {
    const term = makeTerminal({ shellIntegration: {} });
    runInTerminal(term as unknown as vscode.Terminal, "claude");
    expect(term.sentText).toEqual(["claude"]);
  });

  it("waits for shell integration, then a quiet settle window, before sending", () => {
    const term = makeTerminal();
    runInTerminal(term as unknown as vscode.Terminal, "claude");
    expect(term.sentText).toEqual([]);

    _fireShellIntegrationChange(term);
    vi.advanceTimersByTime(499);
    expect(term.sentText).toEqual([]);

    vi.advanceTimersByTime(1);
    expect(term.sentText).toEqual(["claude"]);
  });

  it("ignores the event firing for a different terminal", () => {
    const term = makeTerminal();
    const other = makeTerminal({ name: "other" });
    runInTerminal(term as unknown as vscode.Terminal, "claude");

    _fireShellIntegrationChange(other);
    vi.advanceTimersByTime(500);
    expect(term.sentText).toEqual([]);

    _fireShellIntegrationChange(term);
    vi.advanceTimersByTime(500);
    expect(term.sentText).toEqual(["claude"]);
  });

  it("holds the command until a venv activation running at terminal open finishes", () => {
    // The Python Environments extension waits for the same integration event,
    // then runs `source .venv/bin/activate` via executeCommand. Sending while
    // that runs types one command into the other.
    const term = makeTerminal();
    runInTerminal(term as unknown as vscode.Terminal, "claude");
    _fireShellIntegrationChange(term);

    vi.advanceTimersByTime(200);
    _fireShellExecutionStart(term);
    vi.advanceTimersByTime(3000);
    expect(term.sentText).toEqual([]);

    _fireShellExecutionEnd(term);
    vi.advanceTimersByTime(499);
    expect(term.sentText).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(term.sentText).toEqual(["claude"]);
  });

  it("restarts the settle window when an activator chains a second command", () => {
    const term = makeTerminal();
    runInTerminal(term as unknown as vscode.Terminal, "claude");
    _fireShellIntegrationChange(term);

    _fireShellExecutionStart(term);
    _fireShellExecutionEnd(term);
    vi.advanceTimersByTime(300);
    _fireShellExecutionStart(term);
    vi.advanceTimersByTime(300);
    expect(term.sentText).toEqual([]);

    _fireShellExecutionEnd(term);
    vi.advanceTimersByTime(500);
    expect(term.sentText).toEqual(["claude"]);
  });

  it("ignores shell executions in other terminals while settling", () => {
    const term = makeTerminal();
    const other = makeTerminal({ name: "other" });
    runInTerminal(term as unknown as vscode.Terminal, "claude");
    _fireShellIntegrationChange(term);

    _fireShellExecutionStart(other);
    vi.advanceTimersByTime(500);
    expect(term.sentText).toEqual(["claude"]);
  });

  it("sends anyway once the idle cap elapses, if an execution never ends", () => {
    const term = makeTerminal();
    runInTerminal(term as unknown as vscode.Terminal, "claude");
    _fireShellIntegrationChange(term);
    _fireShellExecutionStart(term);

    vi.advanceTimersByTime(9999);
    expect(term.sentText).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(term.sentText).toEqual(["claude"]);

    // Late end event after the cap must not re-send.
    _fireShellExecutionEnd(term);
    vi.advanceTimersByTime(500);
    expect(term.sentText).toEqual(["claude"]);
  });

  it("sends anyway just after VS Code's 5 s integration timeout, if integration never activates", () => {
    const term = makeTerminal();
    runInTerminal(term as unknown as vscode.Terminal, "claude");

    // Python Envs falls back to sendText at 5000 ms; we must come after it.
    vi.advanceTimersByTime(5499);
    expect(term.sentText).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(term.sentText).toEqual(["claude"]);
  });

  it("falls back after the user's own shellIntegration.timeout", () => {
    setConfig({ "shellIntegration.timeout": 8000 });
    const term = makeTerminal();
    runInTerminal(term as unknown as vscode.Terminal, "claude");

    vi.advanceTimersByTime(8499);
    expect(term.sentText).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(term.sentText).toEqual(["claude"]);
  });

  it("floors a tiny configured timeout at 500 ms, as VS Code does", () => {
    setConfig({ "shellIntegration.timeout": 0 });
    const term = makeTerminal();
    runInTerminal(term as unknown as vscode.Terminal, "claude");

    vi.advanceTimersByTime(999);
    expect(term.sentText).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(term.sentText).toEqual(["claude"]);
  });

  it("falls back after 2 s (+ margin) when shell integration is turned off", () => {
    setConfig({ "shellIntegration.enabled": false });
    const term = makeTerminal();
    runInTerminal(term as unknown as vscode.Terminal, "claude");

    vi.advanceTimersByTime(2499);
    expect(term.sentText).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(term.sentText).toEqual(["claude"]);
  });

  it("falls back after 3 s (+ margin) with integration off over a remote", () => {
    setConfig({ "shellIntegration.enabled": false });
    (vscode.env as { remoteName?: string }).remoteName = "ssh-remote";
    try {
      const term = makeTerminal();
      runInTerminal(term as unknown as vscode.Terminal, "claude");

      vi.advanceTimersByTime(3499);
      expect(term.sentText).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(term.sentText).toEqual(["claude"]);
    } finally {
      (vscode.env as { remoteName?: string }).remoteName = undefined;
    }
  });

  it("waits only briefly on a shell VS Code cannot integrate with", () => {
    withShell("C:\\Windows\\System32\\cmd.exe", () => {
      const term = makeTerminal();
      runInTerminal(term as unknown as vscode.Terminal, "claude");

      vi.advanceTimersByTime(2500);
      expect(term.sentText).toEqual(["claude"]);
    });
  });

  it("does not send twice if the integration event fires before the timeout", () => {
    const term = makeTerminal();
    runInTerminal(term as unknown as vscode.Terminal, "claude");

    _fireShellIntegrationChange(term);
    vi.advanceTimersByTime(5500);

    expect(term.sentText).toEqual(["claude"]);
  });

  it("does not send twice if the event fires again after the timeout already sent", () => {
    const term = makeTerminal();
    runInTerminal(term as unknown as vscode.Terminal, "claude");

    vi.advanceTimersByTime(5500);
    expect(term.sentText).toEqual(["claude"]);

    _fireShellIntegrationChange(term);
    vi.advanceTimersByTime(500);
    expect(term.sentText).toEqual(["claude"]);
  });

  it("stops listening once settled, so later events for the terminal are ignored", () => {
    // Both subscriptions must be disposed on settle — otherwise a later,
    // unrelated runInTerminal call sharing a listener array would leak.
    const term = makeTerminal();
    runInTerminal(term as unknown as vscode.Terminal, "claude");
    _fireShellIntegrationChange(term);
    vi.advanceTimersByTime(500);
    expect(term.sentText).toEqual(["claude"]);

    _fireShellIntegrationChange(term);
    _fireShellExecutionStart(term);
    _fireShellExecutionEnd(term);
    vi.advanceTimersByTime(10_000);
    expect(term.sentText).toEqual(["claude"]);
  });

  it("sends right after integration on a host without shell execution events", () => {
    const w = vscode.window as unknown as { onDidEndTerminalShellExecution?: unknown };
    const original = w.onDidEndTerminalShellExecution;
    w.onDidEndTerminalShellExecution = undefined;
    try {
      const term = makeTerminal();
      runInTerminal(term as unknown as vscode.Terminal, "claude");
      _fireShellIntegrationChange(term);
      expect(term.sentText).toEqual(["claude"]);
    } finally {
      w.onDidEndTerminalShellExecution = original;
    }
  });

  it("sends immediately on a host that predates onDidChangeTerminalShellIntegration", () => {
    const original = (
      vscode.window as unknown as { onDidChangeTerminalShellIntegration?: unknown }
    ).onDidChangeTerminalShellIntegration;
    // Simulate a host old enough to predate the event entirely.
    (
      vscode.window as unknown as { onDidChangeTerminalShellIntegration?: unknown }
    ).onDidChangeTerminalShellIntegration = undefined;
    try {
      const term = makeTerminal();
      runInTerminal(term as unknown as vscode.Terminal, "claude");
      expect(term.sentText).toEqual(["claude"]);
    } finally {
      (
        vscode.window as unknown as { onDidChangeTerminalShellIntegration?: unknown }
      ).onDidChangeTerminalShellIntegration = original;
    }
  });
});

describe("runInTerminal — follow-up typed into the REPL", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    return () => vi.useRealTimers();
  });

  it("types the follow-up 1800 ms after the command itself goes out", () => {
    const term = makeTerminal({ shellIntegration: {} });
    runInTerminal(term as unknown as vscode.Terminal, "claude", "/login");
    expect(term.sentText).toEqual(["claude"]);

    vi.advanceTimersByTime(1799);
    expect(term.sentText).toEqual(["claude"]);
    vi.advanceTimersByTime(1);
    expect(term.sentText).toEqual(["claude", "/login"]);
  });

  it("counts the delay from the send, not the call, when startup waits", () => {
    // Slow shell + a venv activation: the follow-up must still land after
    // `claude`, never in the shell ahead of it.
    const term = makeTerminal();
    runInTerminal(term as unknown as vscode.Terminal, "claude", "/hooks");
    vi.advanceTimersByTime(4000);
    _fireShellIntegrationChange(term);
    _fireShellExecutionStart(term);
    vi.advanceTimersByTime(1000);
    expect(term.sentText).toEqual([]);

    _fireShellExecutionEnd(term);
    vi.advanceTimersByTime(500);
    expect(term.sentText).toEqual(["claude"]);
    vi.advanceTimersByTime(1800);
    expect(term.sentText).toEqual(["claude", "/hooks"]);
  });

  it("types the follow-up after the integration timeout path too", () => {
    const term = makeTerminal();
    runInTerminal(term as unknown as vscode.Terminal, "claude", "/config");
    vi.advanceTimersByTime(5500);
    expect(term.sentText).toEqual(["claude"]);
    vi.advanceTimersByTime(1800);
    expect(term.sentText).toEqual(["claude", "/config"]);
  });
});

describe("shellFamily", () => {
  it.each([
    ["/bin/zsh", "posix"],
    ["/usr/bin/fish", "posix"],
    ["C:\\Program Files\\Git\\bin\\bash.exe", "posix"],
    ["C:\\Program Files\\PowerShell\\7\\pwsh.exe", "powershell"],
    ["C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe", "powershell"],
    ["/usr/local/bin/pwsh", "powershell"],
    ["C:\\Windows\\System32\\cmd.exe", "cmd"],
    ["", "posix"],
  ])("%s → %s", (shell, family) => {
    expect(shellFamily(shell)).toBe(family);
  });
});

describe("chainCommands", () => {
  it("joins with && on posix shells", () => {
    withShell("/bin/zsh", () => {
      expect(chainCommands("git checkout main", "claude")).toBe("git checkout main && claude");
    });
  });

  it("joins with && on cmd", () => {
    withShell("C:\\Windows\\System32\\cmd.exe", () => {
      expect(chainCommands("git checkout main", "claude")).toBe("git checkout main && claude");
    });
  });

  it("uses the $? form on PowerShell, since Windows PowerShell 5.1 has no &&", () => {
    withShell("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe", () => {
      expect(chainCommands("git checkout main", "claude")).toBe(
        "git checkout main; if ($?) { claude }",
      );
    });
  });
});
