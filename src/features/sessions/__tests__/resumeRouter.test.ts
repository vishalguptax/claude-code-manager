import { describe, it, expect, vi, beforeEach } from "vitest";
import * as vscode from "vscode";

// Stub config paths so importing commands doesn't reach into real dirs.
// The CLI's title settings live in the user's real ~/.claude; pin the default.
const cliTitlePolicy = vi.hoisted(() => ({ writesTitle: true, fromRename: true }));
vi.mock("../cliTitle", () => ({ readCliTitlePolicy: () => cliTitlePolicy }));

/** Ids the account question answers "copy" for; null = the user cancelled. */
const account = vi.hoisted(() => ({
  choose: vi.fn(async (_sessions: readonly unknown[]): Promise<ReadonlySet<string> | null> => new Set()),
}));
vi.mock("../accountGuard", () => ({ chooseSessionAccounts: account.choose }));

vi.mock("../../../core/config", () => ({
  CLAUDE_DIR: "/tmp/irrelevant",
  HISTORY_FILE: "/tmp/irrelevant/history.jsonl",
  PROJECTS_DIR: "/tmp/irrelevant/projects",
  SESSIONS_DIR: "/tmp/irrelevant/sessions",
  STATE_FILE: "/tmp/irrelevant/.state.json",
  SESSION_META_READ_BYTES: 4096,
}));

/**
 * Capture sendText calls so tests can assert "terminal path was taken".
 * The createTerminal mock returns a handle whose sendText appends to
 * this array; a fresh array is rebuilt in beforeEach.
 */
let sentText: string[] = [];
/** Terminal tab names passed to createTerminal, in call order. */
let termNames: Array<string | undefined> = [];
vi.mock("../../../extension/terminal", () => ({
  createTerminal: (name?: string) => {
    termNames.push(name);
    return {
      show: () => {},
      sendText: (t: string) => {
        sentText.push(t);
      },
    };
  },
  runInTerminal: (term: { sendText: (t: string) => void }, cmd: string) => term.sendText(cmd),
  validateGitRef: (name: string) => (/^[A-Za-z0-9._/-]+$/.test(name) ? name : null),
}));

// Worktree resolution spawns git; every routing test here is a plain
// main-checkout session, so stub it to report "no worktree". The dedicated
// worktree-aware branches are covered in resumeWorktree.test.ts.
vi.mock("../../../extension/worktrees", () => ({
  resolveWorktree: vi.fn(() => null),
  findWorktreeForBranch: vi.fn(() => null),
  clearWorktreeCache: vi.fn(),
}));

// Import under test AFTER mocks.
import { continueLastSession, resumeSession } from "../commands";
import type { Session } from "../types";

function makeSession(overrides: Partial<Session> = {}): Session {
  return {
    id: "sess-1",
    name: "",
    project: "claude-manager",
    projectPath: "/work/claude-manager",
    branch: "main",
    entrypoint: "cli",
    startTime: 1700000000000,
    endTime: 1700000010000,
    messageCount: 1,
    summary: "",
    prompts: [],
    projectKey: "claude-manager",
    searchHaystack: "",
    ...overrides,
  };
}

/** Pretend the workspace IS the session's project so no cross-window jump. */
function mockSameWorkspace(sess: Session): void {
  (vscode.workspace as { workspaceFolders: unknown }).workspaceFolders = [
    { uri: { fsPath: sess.projectPath }, name: sess.project, index: 0 },
  ];
}

/** Pretend the workspace matches git branch too, so no branch warning. */
function mockBranch(branch: string): void {
  // getCurrentBranch uses vscode.extensions.getExtension("vscode.git").
  // Stub it to return a repo with the requested branch.
  vi.spyOn(vscode.extensions, "getExtension").mockImplementation((id: string) => {
    if (id === "vscode.git") {
      return {
        isActive: true,
        exports: {
          getAPI: () => ({
            repositories: [{ state: { HEAD: { name: branch } } }],
          }),
        },
      } as never;
    }
    if (id === "anthropic.claude-code") {
      return extensionPresent
        ? ({ isActive: true } as never)
        : (undefined as never);
    }
    return undefined as never;
  });
}

let extensionPresent = false;

/**
 * Mock a specific config value. Returns the spy so the caller can
 * restore it; vi.restoreAllMocks() in beforeEach wipes all spies.
 */
function mockResumeIn(value: string): void {
  vi.spyOn(vscode.workspace, "getConfiguration").mockReturnValue({
    get: (_key: string, defaultValue?: unknown) => {
      if (_key === "resumeIn") return value;
      return defaultValue;
    },
  } as never);
}

beforeEach(() => {
  vi.restoreAllMocks();
  account.choose.mockReset().mockResolvedValue(new Set());
  sentText = [];
  termNames = [];
  extensionPresent = false;
});

describe("resumeSession routing", () => {
  it("auto + entrypoint=cli → terminal", async () => {
    const sess = makeSession({ entrypoint: "cli" });
    mockSameWorkspace(sess);
    mockBranch("main");
    mockResumeIn("auto");
    const openSpy = vi.spyOn(vscode.env, "openExternal");

    await resumeSession(sess.id, false, [sess]);

    expect(openSpy).not.toHaveBeenCalled();
    expect(sentText.some((t) => t.includes(`claude --resume ${sess.id}`))).toBe(true);
  });

  it("auto + entrypoint=vscode + extension installed → extension URI", async () => {
    const sess = makeSession({ entrypoint: "vscode" });
    extensionPresent = true;
    mockSameWorkspace(sess);
    mockBranch("main");
    mockResumeIn("auto");
    const openSpy = vi
      .spyOn(vscode.env, "openExternal")
      .mockResolvedValue(true as never);

    await resumeSession(sess.id, false, [sess]);

    expect(openSpy).toHaveBeenCalledTimes(1);
    const uri = openSpy.mock.calls[0][0] as { toString: () => string };
    expect(uri.toString()).toContain(`session=${sess.id}`);
    expect(sentText).toEqual([]);
  });

  it("auto + entrypoint=vscode but extension missing → terminal", async () => {
    const sess = makeSession({ entrypoint: "vscode" });
    extensionPresent = false;
    mockSameWorkspace(sess);
    mockBranch("main");
    mockResumeIn("auto");
    const openSpy = vi.spyOn(vscode.env, "openExternal");

    await resumeSession(sess.id, false, [sess]);

    expect(openSpy).not.toHaveBeenCalled();
    expect(sentText.length).toBeGreaterThan(0);
  });

  it("terminal mode → always terminal, ignoring entrypoint", async () => {
    const sess = makeSession({ entrypoint: "vscode" });
    extensionPresent = true;
    mockSameWorkspace(sess);
    mockBranch("main");
    mockResumeIn("terminal");
    const openSpy = vi.spyOn(vscode.env, "openExternal");

    await resumeSession(sess.id, false, [sess]);

    expect(openSpy).not.toHaveBeenCalled();
    expect(sentText.length).toBeGreaterThan(0);
  });

  it("extension mode + installed → URI", async () => {
    const sess = makeSession({ entrypoint: "cli" });
    extensionPresent = true;
    mockSameWorkspace(sess);
    mockBranch("main");
    mockResumeIn("extension");
    const openSpy = vi
      .spyOn(vscode.env, "openExternal")
      .mockResolvedValue(true as never);

    await resumeSession(sess.id, false, [sess]);

    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(sentText).toEqual([]);
  });

  it("extension mode but not installed → silent fallback to terminal", async () => {
    const sess = makeSession({ entrypoint: "cli" });
    extensionPresent = false;
    mockSameWorkspace(sess);
    mockBranch("main");
    mockResumeIn("extension");
    const openSpy = vi.spyOn(vscode.env, "openExternal");

    await resumeSession(sess.id, false, [sess]);

    expect(openSpy).not.toHaveBeenCalled();
    expect(sentText.length).toBeGreaterThan(0);
  });

  it("fork is always terminal even when extension is installed", async () => {
    const sess = makeSession({ entrypoint: "vscode" });
    extensionPresent = true;
    mockSameWorkspace(sess);
    mockBranch("main");
    mockResumeIn("extension");
    const openSpy = vi.spyOn(vscode.env, "openExternal");

    await resumeSession(sess.id, true /* fork */, [sess]);

    expect(openSpy).not.toHaveBeenCalled();
    expect(sentText.some((t) => t.includes("--fork-session"))).toBe(true);
  });

  it("forceTerminal overrides extension mode (multi-session restore)", async () => {
    // Restore Workspace resumes N sessions; the extension chat tab is
    // single-instance, so it must force terminals or only the last survives.
    const sess = makeSession({ entrypoint: "vscode" });
    extensionPresent = true;
    mockSameWorkspace(sess);
    mockBranch("main");
    mockResumeIn("extension");
    const openSpy = vi.spyOn(vscode.env, "openExternal");

    await resumeSession(sess.id, false, [sess], true /* forceTerminal */);

    expect(openSpy).not.toHaveBeenCalled();
    expect(sentText.some((t) => t.includes(`claude --resume ${sess.id}`))).toBe(true);
  });

  it("ask mode + user picks Extension → URI", async () => {
    const sess = makeSession({ entrypoint: "cli" });
    extensionPresent = true;
    mockSameWorkspace(sess);
    mockBranch("main");
    mockResumeIn("ask");
    vi.spyOn(vscode.window, "showQuickPick").mockResolvedValue({
      label: "Extension chat",
    } as never);
    const openSpy = vi
      .spyOn(vscode.env, "openExternal")
      .mockResolvedValue(true as never);

    await resumeSession(sess.id, false, [sess]);

    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(sentText).toEqual([]);
  });

  it("ask mode + user picks Terminal → terminal", async () => {
    const sess = makeSession({ entrypoint: "vscode" });
    extensionPresent = true;
    mockSameWorkspace(sess);
    mockBranch("main");
    mockResumeIn("ask");
    vi.spyOn(vscode.window, "showQuickPick").mockResolvedValue({
      label: "Terminal",
    } as never);
    const openSpy = vi.spyOn(vscode.env, "openExternal");

    await resumeSession(sess.id, false, [sess]);

    expect(openSpy).not.toHaveBeenCalled();
    expect(sentText.length).toBeGreaterThan(0);
  });

  it("different project + extension mode → opens project, then fires URI after delay", async () => {
    vi.useFakeTimers();
    try {
      const sess = makeSession({
        entrypoint: "cli",
        projectPath: "/some/other/proj",
      });
      extensionPresent = true;
      // Workspace is the *current* project, session is in a *different* one.
      (vscode.workspace as { workspaceFolders: unknown }).workspaceFolders = [
        { uri: { fsPath: "/work/claude-manager" }, name: "cm", index: 0 },
      ];
      mockBranch("main");
      mockResumeIn("extension");
      const openProjectSpy = vi
        .spyOn(vscode.commands, "executeCommand")
        .mockResolvedValue(undefined as never);
      const openSpy = vi
        .spyOn(vscode.env, "openExternal")
        .mockResolvedValue(true as never);

      await resumeSession(sess.id, false, [sess]);

      // Project opens synchronously; URI is deferred.
      expect(openProjectSpy).toHaveBeenCalled();
      expect(openSpy).not.toHaveBeenCalled();

      // Advance past the 3 s delay we use to let the new window
      // finish activating before routing the URI.
      vi.advanceTimersByTime(3100);
      await vi.runAllTimersAsync();

      expect(openSpy).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("no folder open → opens the session's project instead of resuming in place", async () => {
    const sess = makeSession({ entrypoint: "cli" });
    (vscode.workspace as { workspaceFolders: unknown }).workspaceFolders = [];
    mockResumeIn("terminal");
    const openProjectSpy = vi
      .spyOn(vscode.commands, "executeCommand")
      .mockResolvedValue(undefined as never);

    await resumeSession(sess.id, false, [sess]);

    expect(openProjectSpy).toHaveBeenCalledWith(
      "vscode.openFolder",
      expect.objectContaining({ fsPath: sess.projectPath }),
      { forceNewWindow: true },
    );
    expect(sentText).toEqual([]);
  });

  it("ask mode + cancelled → neither target fires (clean bail-out)", async () => {
    const sess = makeSession({ entrypoint: "cli" });
    extensionPresent = true;
    mockSameWorkspace(sess);
    mockBranch("main");
    mockResumeIn("ask");
    vi.spyOn(vscode.window, "showQuickPick").mockResolvedValue(undefined as never);
    const openSpy = vi.spyOn(vscode.env, "openExternal");

    await resumeSession(sess.id, false, [sess]);

    // Cancelling the QuickPick is a deliberate no-op — the user
    // backed out, so neither destination should be launched.
    expect(openSpy).not.toHaveBeenCalled();
    expect(sentText).toEqual([]);
  });
});

describe("terminal tab name", () => {
  async function resumeInTerminal(sess: Session): Promise<void> {
    mockSameWorkspace(sess);
    mockBranch("main");
    mockResumeIn("terminal");
    await resumeSession(sess.id, false, [sess]);
  }

  it("uses the session name", async () => {
    await resumeInTerminal(makeSession({ name: "fix auth bug" }));
    expect(termNames).toEqual(["fix auth bug"]);
  });

  // An unnamed session used to yield "" here, and VS Code treats an empty
  // name as no name at all — the tab fell back to the process name.
  it("falls back to the short id when the session has no name", async () => {
    await resumeInTerminal(makeSession({ id: "d78995d6-b8ff-e0d5-0f00-000000000000", name: "" }));
    expect(termNames).toEqual(["d78995d6"]);
  });

  it("truncates a long name to fit the tab", async () => {
    await resumeInTerminal(makeSession({ name: "a".repeat(40) }));
    expect(termNames[0]).toBe(`${"a".repeat(23)}…`);
  });

  describe("following the CLI's title", () => {
    beforeEach(() => {
      cliTitlePolicy.writesTitle = true;
      cliTitlePolicy.fromRename = true;
    });

    it("leaves the tab unnamed when the name is the CLI's ai-title", async () => {
      await resumeInTerminal(makeSession({ name: "Parser rewrite", nameSource: "ai-title" }));
      expect(termNames).toEqual([undefined]);
    });

    it("leaves the tab unnamed when the name is the CLI's custom title", async () => {
      await resumeInTerminal(makeSession({ name: "Parser rewrite", nameSource: "custom-title" }));
      expect(termNames).toEqual([undefined]);
    });

    it("names the tab when the CLI shows its ai-title over the custom title", async () => {
      cliTitlePolicy.fromRename = false;
      await resumeInTerminal(makeSession({ name: "Parser rewrite", nameSource: "custom-title" }));
      expect(termNames).toEqual(["Parser rewrite"]);
    });

    it("names the tab when the CLI writes no title at all", async () => {
      cliTitlePolicy.writesTitle = false;
      await resumeInTerminal(makeSession({ name: "Parser rewrite", nameSource: "ai-title" }));
      expect(termNames).toEqual(["Parser rewrite"]);
    });
  });
});

describe("account check", () => {
  function setup(resumeIn = "terminal"): Session {
    const sess = makeSession();
    mockSameWorkspace(sess);
    extensionPresent = resumeIn === "extension";
    mockBranch("main");
    mockResumeIn(resumeIn);
    return sess;
  }

  it("opens nothing when the user cancels", async () => {
    const sess = setup();
    account.choose.mockResolvedValue(null);
    await resumeSession(sess.id, false, [sess]);
    await continueLastSession([sess]);
    expect(sentText).toEqual([]);
  });

  it("forks when the user picks a copy, for Resume and Continue alike", async () => {
    const sess = setup();
    account.choose.mockResolvedValue(new Set([sess.id]));
    await resumeSession(sess.id, false, [sess]);
    await continueLastSession([sess]);
    const fork = "claude --resume sess-1 --fork-session";
    expect(sentText).toEqual([fork, fork]);
  });

  it("runs a copy in the terminal even when sessions open in the extension", async () => {
    const sess = setup("extension");
    account.choose.mockResolvedValue(new Set([sess.id]));
    await resumeSession(sess.id, false, [sess]);
    expect(sentText).toEqual(["claude --resume sess-1 --fork-session"]);
  });

  it("keeps plain --continue when nothing needs asking", async () => {
    const sess = setup();
    await continueLastSession([sess]);
    expect(sentText).toEqual(["claude --continue"]);
  });

  it("does not ask for a fork, or when the caller already settled it", async () => {
    const sess = setup();
    await resumeSession(sess.id, true, [sess]);
    await resumeSession(sess.id, false, [sess], true, true);
    expect(account.choose).not.toHaveBeenCalled();
  });

  it("asks after the branch question, so cancelling that never switches accounts", async () => {
    const sess = setup();
    mockBranch("other");
    vi.spyOn(vscode.window, "showWarningMessage").mockResolvedValue(undefined as never);
    await resumeSession(sess.id, false, [sess]);
    expect(account.choose).not.toHaveBeenCalled();
  });
});
