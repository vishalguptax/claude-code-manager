import { describe, expect, it } from "vitest";
import type { Session } from "../../types";
import { matchesProject, matchesScope, type FilterScope } from "./scope";
import type { WorktreeMap } from "./worktrees";

function session(over: Partial<Session> & { id: string }): Session {
  return {
    name: "",
    project: "proj",
    projectPath: "/repo/proj",
    branch: "main",
    entrypoint: "cli",
    startTime: 1000,
    endTime: 1000,
    messageCount: 1,
    summary: "",
    prompts: [],
    projectKey: "proj",
    searchHaystack: "",
    ...over,
  };
}

function scope(over: Partial<FilterScope> = {}): FilterScope {
  return {
    pinned: new Set(),
    folders: new Map(),
    project: "all",
    currentProject: "",
    workspaceResolved: false,
    savedOnly: false,
    branch: "all",
    worktree: "all",
    worktrees: {},
    repoRoot: null,
    archived: new Set<string>(),
    showArchived: false,
    ...over,
  };
}

const ref = (repoRoot: string): WorktreeMap[string] => ({
  path: repoRoot,
  branch: "main",
  kind: "main",
  exists: true,
  locked: false,
  repoRoot,
});

describe("matchesProject — This Project", () => {
  it("keeps a session whose folder matches even without a worktree ref", () => {
    // The `worktrees` map arrives in a deferred message, and git cannot
    // resolve every directory. Requiring a ref dropped those sessions from
    // their own project.
    const s = session({ id: "a", projectKey: "proj" });
    const sc = scope({
      project: "current",
      currentProject: "proj",
      repoRoot: "/repo",
      worktrees: {},
    });
    expect(matchesProject(s, sc)).toBe(true);
  });

  it("excludes another repo that merely shares the folder name", () => {
    const s = session({ id: "a", project: "api", projectKey: "/home/me/personal/api" });
    const sc = scope({
      project: "current",
      currentProject: "/home/me/work/api",
      workspaceResolved: true,
    });
    expect(matchesProject(s, sc)).toBe(false);
  });

  it("spans sibling worktrees of the same repo", () => {
    const s = session({ id: "a", projectKey: "other" });
    const sc = scope({
      project: "current",
      currentProject: "proj",
      repoRoot: "/repo",
      worktrees: { a: ref("/repo") },
    });
    expect(matchesProject(s, sc)).toBe(true);
  });

  it("excludes a different project", () => {
    const s = session({ id: "a", projectKey: "elsewhere", project: "elsewhere" });
    const sc = scope({ project: "current", currentProject: "proj", repoRoot: null });
    expect(matchesProject(s, sc)).toBe(false);
  });

  it("shows everything while the workspace is still unresolved", () => {
    const s = session({ id: "a" });
    expect(matchesProject(s, scope({ project: "current" }))).toBe(true);
  });

  it("matches nothing once the host reports no folder open", () => {
    const s = session({ id: "a", projectKey: "elsewhere", project: "elsewhere" });
    expect(matchesProject(s, scope({ project: "current", workspaceResolved: true }))).toBe(false);
    // "All Projects" still reaches every session.
    expect(matchesProject(s, scope({ project: "all", workspaceResolved: true }))).toBe(true);
  });

  it("accepts a concrete selection by repoRoot or by project name", () => {
    const s = session({ id: "a", project: "proj" });
    // Selection made after worktrees resolved (value is a repoRoot)…
    expect(
      matchesProject(s, scope({ project: "/repo", worktrees: { a: ref("/repo") } })),
    ).toBe(true);
    // …and one persisted before they did (value is the project name).
    expect(
      matchesProject(s, scope({ project: "proj", worktrees: { a: ref("/repo") } })),
    ).toBe(true);
  });
});

describe("matchesScope", () => {
  const recent = session({ id: "recent", branch: "main" });
  const old = session({ id: "old", branch: "dev" });

  it("skips only the named dimension", () => {
    const sc = scope({ branch: "main", project: "proj" });
    expect(matchesScope(recent, sc)).toBe(true);
    expect(matchesScope(old, sc)).toBe(false);
    expect(matchesScope(old, sc, "branch")).toBe(true);
    expect(matchesScope(old, { ...sc, project: "gone" }, "branch")).toBe(false);
  });

  it("savedOnly keeps pinned and filed sessions, still under the branch filter", () => {
    expect(matchesScope(old, scope({ savedOnly: true }))).toBe(false);
    const pinned = scope({ savedOnly: true, pinned: new Set(["old"]) });
    expect(matchesScope(old, pinned)).toBe(true);
    expect(matchesScope(old, { ...pinned, branch: "main" })).toBe(false);
    expect(matchesScope(old, scope({ savedOnly: true, folders: new Map([["old", "Work"]]) }))).toBe(true);
  });

  describe("archive", () => {
    it("hides an archived session from the default list", () => {
      expect(matchesScope(recent, scope({ archived: new Set(["recent"]) }))).toBe(false);
    });

    it("shows ONLY archived sessions once the toggle is on", () => {
      // The toggle swaps the list rather than widening it — an archived
      // row appearing next to live ones would make "Archived" read as
      // "show more", and the user could not tell the two apart.
      const sc = scope({ archived: new Set(["recent"]), showArchived: true });
      expect(matchesScope(recent, sc)).toBe(true);
      expect(matchesScope(old, sc)).toBe(false);
    });

    it("keeps applying the other filters inside the archive", () => {
      // `old` is archived and on branch "dev": viewing the archive must
      // not smuggle it past an unrelated branch filter.
      const sc = scope({ archived: new Set(["old"]), showArchived: true });
      expect(matchesScope(old, { ...sc, branch: "main" })).toBe(false);
      expect(matchesScope(old, { ...sc, branch: "dev" })).toBe(true);
    });
  });
});
