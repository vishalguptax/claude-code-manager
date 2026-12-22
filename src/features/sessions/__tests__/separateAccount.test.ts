import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";

const t = vi.hoisted(() => ({
  home: "",
  create: vi.fn((..._a: unknown[]) => ({ show: () => {} })),
  run: vi.fn(),
}));
vi.mock("os", async (actual) => {
  const real = await actual<typeof import("os")>();
  return { ...real, homedir: () => t.home || real.homedir() };
});
vi.mock("../../../core/config", () => ({ CLAUDE_DIR: "/elsewhere/.claude" }));
vi.mock("../../../extension/claudeCli", () => ({ claudeCli: () => "claude" }));
vi.mock("../../../extension/workspace", () => ({ getWorkspace: () => "/repo" }));
vi.mock("../../../extension/terminal", () => ({ createTerminal: t.create, runInTerminal: t.run }));

import { accountFolderNameError, listAccountFolders, newSeparateAccountSession } from "../separateAccount";

function folder(name: string, config?: unknown): string {
  const dir = path.join(t.home, name);
  fs.mkdirSync(dir);
  if (config) fs.writeFileSync(path.join(dir, ".claude.json"), JSON.stringify(config));
  return dir;
}

beforeEach(() => {
  t.home = fs.mkdtempSync(path.join(os.tmpdir(), "cm-separate-"));
  t.create.mockClear();
  t.run.mockClear();
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(t.home, { recursive: true, force: true });
});

describe("listAccountFolders", () => {
  it("lists folders Claude Code has used, not other tools' ~/.claude-* folders", () => {
    const work = folder(".claude-work", { oauthAccount: { emailAddress: "w@x.dev" } });
    const fresh = folder(".claude-new", { numStartups: 1 });
    folder(".claude-mem");
    folder(".claude", { oauthAccount: {} });
    expect(listAccountFolders(t.home)).toEqual([
      { name: "new", dir: fresh, email: "" },
      { name: "work", dir: work, email: "w@x.dev" },
    ]);
  });
});

describe("accountFolderNameError", () => {
  it("rejects names that escape the home folder or are taken", () => {
    folder(".claude-mem");
    expect(accountFolderNameError("../x", t.home)).toContain("letters");
    expect(accountFolderNameError("", t.home)).toContain("letters");
    expect(accountFolderNameError("mem", t.home)).toContain("already exists");
    expect(accountFolderNameError("work", t.home)).toBeNull();
  });
});

describe("newSeparateAccountSession", () => {
  const pick = (index: number) =>
    vi
      .spyOn(vscode.window, "showQuickPick")
      .mockImplementation((async (items: unknown[]) => items[index]) as never);

  it("starts claude in the picked folder", async () => {
    const work = folder(".claude-work", {});
    pick(0);
    await newSeparateAccountSession();
    expect(t.create).toHaveBeenCalledWith("Claude (work)", "/repo", undefined, work);
    expect(t.run).toHaveBeenCalledWith(expect.anything(), "claude");
  });

  it("starts claude in a newly named folder", async () => {
    pick(0);
    vi.spyOn(vscode.window, "showInputBox").mockResolvedValue(" client " as never);
    await newSeparateAccountSession();
    expect(t.create.mock.calls[0][3]).toBe(path.join(t.home, ".claude-client"));
  });

  it("does nothing when either step is dismissed", async () => {
    pick(5);
    await newSeparateAccountSession();
    pick(0);
    vi.spyOn(vscode.window, "showInputBox").mockResolvedValue(undefined as never);
    await newSeparateAccountSession();
    expect(t.create).not.toHaveBeenCalled();
  });
});
