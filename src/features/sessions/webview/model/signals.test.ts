import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Session, WorktreeRef } from "../../types";
import { initPersistence } from "../../../../webview/persistence";
import type { VSCodeAPI } from "../../../../webview/types";
import {
  applyDefaultFilters,
  clearSelection,
  currentBranchSignal,
  currentProjectSignal,
  filterBranchSignal,
  filterProjectSignal,
  filterWorktreeSignal,
  filteredSignal,
  foldersSignal,
  fullTextLoadingSignal,
  clearFullTextHits,
  markFullTextLoading,
  getBranches,
  getBranchOptions,
  getFiltered,
  getLastSessionGroup,
  getProjectOptions,
  getWorktree,
  getWorktreeOptions,
  hasWorktreeSessions,
  allGroupsCollapsed,
  collapsedGroupsSignal,
  groupKeysSignal,
  setFolders,
  setGroupsCollapsed,
  initFilterPersistence,
  pruneUnmatchedFilters,
  loadPersistedFilters,
  toggleGroupCollapsed,
  pinnedSignal,
  rowsSignal,
  searchQuerySignal,
  selectAll,
  selectTab,
  selectionSignal,
  sessionsSignal,
  setFolderNames,
  showArchivedSignal,
  tabSignal,
  toggleArchive,
  archivedCountSignal,
  archivedSignal,
  bulkModeSignal,
  otherProjectMatchesSignal,
  setBulkMode,
  setFullTextHits,
  setPinned,
  setWorkspacePath,
  setWorktrees,
  stopFilterPersistence,
  toggleSelected,
  workspacePathSignal,
  restoreCountSignal,
  worktreesSignal,
  _resetSessionsSignals,
} from "./signals";

function ref(over: Partial<WorktreeRef> = {}): WorktreeRef {
  return {
    path: "/repo/.claude/worktrees/feat",
    branch: "worktree-feat",
    kind: "claude",
    exists: true,
    locked: false,
    repoRoot: "/repo",
    ...over,
  };
}

function session(over: Partial<Session> & { id: string }): Session {
  const base: Session = {
    id: over.id,
    name: "",
    project: "proj",
    projectPath: "/repo/proj",
    branch: "main",
    entrypoint: "cli",
    startTime: 1000,
    endTime: 1000,
    messageCount: 1,
    summary: "summary",
    prompts: ["first prompt"],
    projectKey: "proj",
    searchHaystack: "\nproj\nmain\nsummary",
  };
  return { ...base, ...over };
}

describe("sessions signals", () => {
  beforeEach(() => _resetSessionsSignals());

  describe("getFiltered", () => {

    it("narrows to current project when known", () => {
      sessionsSignal.value = [
        session({ id: "a", projectKey: "alpha", project: "alpha" }),
        session({ id: "b", projectKey: "beta", project: "beta" }),
      ];
      currentProjectSignal.value = "alpha";
      filterProjectSignal.value = "current";
      tabSignal.value = "all";
      expect(getFiltered().map((s) => s.id)).toEqual(["a"]);
    });

    it("shows everything when current project unresolved", () => {
      sessionsSignal.value = [session({ id: "a" }), session({ id: "b" })];
      currentProjectSignal.value = "";
      filterProjectSignal.value = "current";
      tabSignal.value = "all";
      expect(getFiltered()).toHaveLength(2);
    });

    it("shows nothing for This Project when the window has no folder open", () => {
      sessionsSignal.value = [
        session({ id: "a", projectKey: "alpha", project: "alpha" }),
        session({ id: "b", projectKey: "beta", project: "beta" }),
      ];
      setWorkspacePath("");
      filterProjectSignal.value = "current";
      tabSignal.value = "all";
      expect(getFiltered()).toEqual([]);
      filterProjectSignal.value = "all";
      expect(getFiltered()).toHaveLength(2);
    });

    it("sorts by most recent activity, pinned or not", () => {
      sessionsSignal.value = [
        session({ id: "old", endTime: 100 }),
        session({ id: "new", endTime: 900 }),
        session({ id: "pinnedOld", endTime: 50 }),
      ];
      pinnedSignal.value = new Set(["pinnedOld"]);
      filterProjectSignal.value = "all";
      tabSignal.value = "all";
      expect(getFiltered().map((s) => s.id)).toEqual(["new", "old", "pinnedOld"]);
    });

    it("Recent is the 20 newest plus everything running — pins and folders earn no place", () => {
      sessionsSignal.value = [
        ...Array.from({ length: 30 }, (_, i) => session({ id: `s${i}`, endTime: i + 10 })),
        session({ id: "pin", endTime: 1 }),
        session({ id: "filed", endTime: 2 }),
        session({ id: "live", endTime: 3, isLive: true }),
      ];
      pinnedSignal.value = new Set(["pin"]);
      foldersSignal.value = new Map([["filed", "Work"]]);
      filterProjectSignal.value = "all";
      const out = getFiltered().map((s) => s.id);
      expect(out).toHaveLength(21);
      expect(out[0]).toBe("s29");
      expect(out).toContain("live");
      expect(out).not.toContain("pin");
      expect(out).not.toContain("filed");
    });

    it("Saved holds pinned and filed sessions of any age", () => {
      sessionsSignal.value = [
        session({ id: "plain", endTime: 3 }),
        session({ id: "pin", endTime: 2 }),
        session({ id: "filed", endTime: 1 }),
      ];
      pinnedSignal.value = new Set(["pin"]);
      foldersSignal.value = new Map([["filed", "Work"]]);
      filterProjectSignal.value = "all";
      tabSignal.value = "saved";
      expect(getFiltered().map((s) => s.id)).toEqual(["pin", "filed"]);
    });

    it("a search covers every session, whatever tab it starts from", () => {
      sessionsSignal.value = [
        session({ id: "plain", searchHaystack: "widget", endTime: 2 }),
        session({ id: "pin", searchHaystack: "widget", endTime: 1 }),
      ];
      pinnedSignal.value = new Set(["pin"]);
      filterProjectSignal.value = "all";
      tabSignal.value = "saved";
      searchQuerySignal.value = "widget";
      expect(getFiltered().map((s) => s.id)).toEqual(["plain", "pin"]);
    });

    it("counts matches the project filter hides", () => {
      sessionsSignal.value = [
        session({ id: "here", projectKey: "alpha", searchHaystack: "widget" }),
        session({ id: "there", projectKey: "beta", searchHaystack: "widget" }),
        session({ id: "no", projectKey: "beta", searchHaystack: "gadget" }),
      ];
      currentProjectSignal.value = "alpha";
      expect(otherProjectMatchesSignal.value).toBe(0);
      searchQuerySignal.value = "widget";
      expect(otherProjectMatchesSignal.value).toBe(1);
      filterProjectSignal.value = "all";
      expect(otherProjectMatchesSignal.value).toBe(0);
    });

    it("bypasses the recent-20 cap while a search query is active", () => {
      const many = Array.from({ length: 30 }, (_, i) =>
        session({ id: `s${i}`, endTime: i, searchHaystack: "widget" }),
      );
      sessionsSignal.value = many;
      filterProjectSignal.value = "all";
      tabSignal.value = "recent";
      searchQuerySignal.value = "widget";
      // Without the search-bypass this would clamp to 20; every match must show.
      expect(getFiltered()).toHaveLength(30);
      searchQuerySignal.value = "";
    });

    it("branch filter is literal — a pinned session on another branch is hidden (matches badge)", () => {
      sessionsSignal.value = [
        session({ id: "onX", branch: "x", endTime: 100 }),
        session({ id: "pinnedOnY", branch: "y", endTime: 200 }),
      ];
      pinnedSignal.value = new Set(["pinnedOnY"]);
      filterProjectSignal.value = "all";
      tabSignal.value = "all";
      filterBranchSignal.value = "x";
      expect(getFiltered().map((s) => s.id)).toEqual(["onX"]);
    });

    it("filters by branch with the (no branch) sentinel", () => {
      sessionsSignal.value = [
        session({ id: "a", branch: "feature" }),
        session({ id: "b", branch: "" }),
      ];
      filterProjectSignal.value = "all";
      tabSignal.value = "all";
      filterBranchSignal.value = "(no branch)";
      expect(getFiltered().map((s) => s.id)).toEqual(["b"]);
    });

    it("matches the search haystack", () => {
      sessionsSignal.value = [
        session({ id: "a", searchHaystack: "refactor parser" }),
        session({ id: "b", searchHaystack: "unrelated" }),
      ];
      filterProjectSignal.value = "all";
      tabSignal.value = "all";
      searchQuerySignal.value = "parser";
      expect(getFiltered().map((s) => s.id)).toEqual(["a"]);
    });

    it("unions full-text hits with metadata matches for the live query", () => {
      sessionsSignal.value = [
        session({ id: "meta", searchHaystack: "deploy script" }),
        session({ id: "body", searchHaystack: "nothing here" }),
      ];
      filterProjectSignal.value = "all";
      tabSignal.value = "all";
      searchQuerySignal.value = "deploy";
      setFullTextHits("deploy", ["body"]);
      expect(getFiltered().map((s) => s.id).sort()).toEqual(["body", "meta"]);
    });

    it("full-text loading: set on dispatch, cleared when the live query's result lands", () => {
      searchQuerySignal.value = "deploy";
      markFullTextLoading();
      expect(fullTextLoadingSignal.value).toBe(true);
      // A stale reply keeps the spinner running for the newer query.
      setFullTextHits("old", []);
      expect(fullTextLoadingSignal.value).toBe(true);
      // The reply for the live query stops it.
      setFullTextHits("deploy", ["x"]);
      expect(fullTextLoadingSignal.value).toBe(false);
      searchQuerySignal.value = "";
    });

    it("full-text loading: cleared when the query drops below the scan threshold", () => {
      markFullTextLoading();
      clearFullTextHits();
      expect(fullTextLoadingSignal.value).toBe(false);
    });

    it("ignores stale full-text hits for a superseded query", () => {
      sessionsSignal.value = [session({ id: "body", searchHaystack: "x" })];
      filterProjectSignal.value = "all";
      tabSignal.value = "all";
      searchQuerySignal.value = "current";
      // Reply for an old query must not leak in.
      setFullTextHits("old", ["body"]);
      expect(getFiltered()).toHaveLength(0);
    });
  });

  describe("filteredSignal / rowsSignal memoization", () => {
    it("reuses the cached filtered list across a non-filter signal change", () => {
      sessionsSignal.value = [session({ id: "a" }), session({ id: "b" })];
      filterProjectSignal.value = "all";
      tabSignal.value = "all";
      const first = filteredSignal.value;
      // selection is not read by getFiltered → must NOT recompute (same ref).
      selectionSignal.value = new Set(["a"]);
      expect(filteredSignal.value).toBe(first);
      // A data/filter change DOES recompute (new ref).
      sessionsSignal.value = [session({ id: "a" })];
      expect(filteredSignal.value).not.toBe(first);
    });

    it("drops section headers while a search is active", () => {
      const now = Date.now();
      sessionsSignal.value = [
        session({ id: "a", searchHaystack: "widget", endTime: now, isLive: true }),
        session({ id: "b", searchHaystack: "widget", endTime: now - 5 * 86400000 }),
      ];
      filterProjectSignal.value = "all";
      tabSignal.value = "all";
      searchQuerySignal.value = "widget";
      const rows = rowsSignal.value;
      expect(rows.every((r) => r.kind === "session")).toBe(true);
      expect(rows).toHaveLength(2);
      // Clearing the query restores the sectioned view.
      searchQuerySignal.value = "";
      expect(rowsSignal.value.some((r) => r.kind === "header")).toBe(true);
    });

    it("rowsSignal is memoized against non-filter changes too", () => {
      sessionsSignal.value = [session({ id: "a", endTime: Date.now() })];
      filterProjectSignal.value = "all";
      tabSignal.value = "all";
      const rows1 = rowsSignal.value;
      selectionSignal.value = new Set(["a"]);
      expect(rowsSignal.value).toBe(rows1);
    });
  });

  describe("getBranches", () => {
    it("lists distinct branches with (no branch) last", () => {
      sessionsSignal.value = [
        session({ id: "a", branch: "main" }),
        session({ id: "b", branch: "" }),
        session({ id: "c", branch: "dev" }),
      ];
      expect(getBranches()).toEqual(["dev", "main", "(no branch)"]);
    });
  });

  describe("getLastSessionGroup", () => {
    it("restores nothing when the window has no folder open", () => {
      sessionsSignal.value = [session({ id: "a", projectKey: "alpha", project: "alpha" })];
      setWorkspacePath("");
      expect(getLastSessionGroup()).toEqual([]);
    });

    it("returns the N most recent sessions, oldest first", () => {
      const now = Date.now();
      sessionsSignal.value = [
        session({ id: "newest", endTime: now }),
        session({ id: "mid", endTime: now - 5 * 60_000 }),
        session({ id: "old", endTime: now - 60 * 60_000 }),
      ];
      currentProjectSignal.value = "";
      restoreCountSignal.value = 2;
      expect(getLastSessionGroup().map((s) => s.id)).toEqual(["mid", "newest"]);
    });

    it("ignores the gap between sessions — a long break must not shrink the set", () => {
      // The old time-window rule anchored on the newest session, so one session
      // today plus yesterday's work collapsed to a single terminal.
      const now = Date.now();
      sessionsSignal.value = [
        session({ id: "today", endTime: now }),
        session({ id: "yesterday1", endTime: now - 12 * 3600_000 }),
        session({ id: "yesterday2", endTime: now - 13 * 3600_000 }),
      ];
      currentProjectSignal.value = "";
      restoreCountSignal.value = 3;
      expect(getLastSessionGroup().map((s) => s.id)).toEqual([
        "yesterday2",
        "yesterday1",
        "today",
      ]);
    });

    it("narrows to the current project by projectKey outside a worktree", () => {
      sessionsSignal.value = [
        session({ id: "mine", projectKey: "alpha", endTime: 30 }),
        session({ id: "other", projectKey: "beta", endTime: 40 }),
      ];
      currentProjectSignal.value = "alpha";
      restoreCountSignal.value = 4;
      expect(getLastSessionGroup().map((s) => s.id)).toEqual(["mine"]);
    });

    it("spans the whole repo when the workspace is a worktree", () => {
      // Matches getFiltered's "This Project" rule; the old projectKey-only
      // match dropped sibling-worktree sessions the list was showing.
      sessionsSignal.value = [
        session({ id: "main", projectKey: "repo", endTime: 10 }),
        session({ id: "wt", projectKey: "feature-x", endTime: 20 }),
        session({ id: "elsewhere", projectKey: "other", endTime: 30 }),
      ];
      setWorktrees({
        main: {
          repoRoot: "/repo",
          path: "/repo",
          branch: "main",
          kind: "main",
          exists: true,
          locked: false,
        },
        wt: {
          repoRoot: "/repo",
          path: "/repo/.claude/worktrees/feature-x",
          branch: "feature-x",
          kind: "claude",
          exists: true,
          locked: false,
        },
      });
      setWorkspacePath("/repo/.claude/worktrees/feature-x");
      restoreCountSignal.value = 4;
      expect(getLastSessionGroup().map((s) => s.id)).toEqual(["main", "wt"]);
    });

    it("returns empty when there are no candidates", () => {
      sessionsSignal.value = [];
      expect(getLastSessionGroup()).toEqual([]);
    });
  });

  describe("selection helpers", () => {
    it("toggles selection membership", () => {
      toggleSelected("x");
      expect(selectionSignal.value.has("x")).toBe(true);
      toggleSelected("x");
      expect(selectionSignal.value.has("x")).toBe(false);
    });

    it("selectAll replaces the selection set", () => {
      selectAll(["a", "b"]);
      expect([...selectionSignal.value].sort()).toEqual(["a", "b"]);
    });

    it("clearSelection empties selection and leaves bulk mode", () => {
      setBulkMode(true);
      selectAll(["a"]);
      clearSelection();
      expect(selectionSignal.value.size).toBe(0);
    });

    it("leaving bulk mode clears the selection", () => {
      setBulkMode(true);
      selectAll(["a"]);
      setBulkMode(false);
      expect(selectionSignal.value.size).toBe(0);
    });
  });

  describe("setWorkspacePath", () => {
    it("derives the projectKey from the full workspace path", () => {
      setWorkspacePath("C:\\Users\\me\\Projects\\MyApp\\");
      expect(currentProjectSignal.value).toBe("c:/users/me/projects/myapp");
    });

    it("leaves the project filter untouched when no workspace", () => {
      // Regression: flipping "current" -> "all" here was captured by the
      // persistence effect and durably corrupted the user's "This Project"
      // choice on the cold-start race where the workspace reads empty for one
      // tick. The filter must stay "current"; the folder arriving a tick
      // later re-scopes the list on its own.
      filterProjectSignal.value = "current";
      setWorkspacePath("");
      expect(filterProjectSignal.value).toBe("current");
      expect(currentProjectSignal.value).toBe("");
    });
  });

  describe("setPinned", () => {
    it("replaces the pinned set", () => {
      setPinned(["a", "b"]);
      expect([...pinnedSignal.value].sort()).toEqual(["a", "b"]);
    });
  });

  describe("getProjectOptions", () => {
    it("leads with the two scopes and tallies per-project counts", () => {
      sessionsSignal.value = [
        session({ id: "a", project: "alpha", projectKey: "alpha", endTime: 100 }),
        session({ id: "b", project: "alpha", projectKey: "alpha", endTime: 200 }),
        session({ id: "c", project: "beta", projectKey: "beta", endTime: 300 }),
      ];
      currentProjectSignal.value = "alpha";
      const opts = getProjectOptions();
      expect(opts[0]).toMatchObject({ value: "current", count: 2 });
      expect(opts[1]).toMatchObject({ value: "all", count: 3 });
      const alpha = opts.find((o) => o.value === "alpha");
      expect(alpha?.count).toBe(2);
    });
  });

  describe("getBranchOptions", () => {
    it("leads with All Branches, scopes counts, and marks the current branch", () => {
      sessionsSignal.value = [
        session({ id: "a", branch: "main", endTime: 100 }),
        session({ id: "b", branch: "main", endTime: 200 }),
        session({ id: "c", branch: "dev", endTime: 300 }),
      ];
      currentBranchSignal.value = "main";
      filterProjectSignal.value = "all";
      const opts = getBranchOptions();
      expect(opts[0]).toMatchObject({ value: "all", count: 3 });
      // current branch sorts ahead of the others and is flagged.
      expect(opts[1]).toMatchObject({ value: "main", count: 2, isCurrent: true });
      expect(opts.find((o) => o.value === "dev")?.isCurrent).toBe(false);
    });

    it("buckets empty branches under (no branch)", () => {
      sessionsSignal.value = [session({ id: "a", branch: "" })];
      filterProjectSignal.value = "all";
      const opts = getBranchOptions();
      expect(opts.some((o) => o.value === "(no branch)")).toBe(true);
    });
  });

  describe("worktrees", () => {
    it("setWorktrees / getWorktree round-trip a ref by session id", () => {
      setWorktrees({ a: ref({ repoRoot: "/repo" }) });
      expect(getWorktree("a")?.repoRoot).toBe("/repo");
      expect(getWorktree("missing")).toBeUndefined();
    });

    it("current-scope collapses every sibling worktree of the workspace's repo", () => {
      // Three checkouts of /repo (feat, hotfix, main) plus an unrelated project.
      sessionsSignal.value = [
        session({ id: "feat", project: "feat", projectKey: "feat" }),
        session({ id: "hotfix", project: "hotfix", projectKey: "hotfix" }),
        session({ id: "main", project: "repo", projectKey: "repo" }),
        session({ id: "other", project: "other", projectKey: "other" }),
      ];
      setWorktrees({
        feat: ref({ path: "/repo/feat", repoRoot: "/repo", kind: "claude" }),
        hotfix: ref({ path: "/repo/hotfix", repoRoot: "/repo", kind: "user" }),
        main: ref({ path: "/repo", repoRoot: "/repo", kind: "main" }),
      });
      // Workspace is the feat worktree → "current" spans the whole repo.
      workspacePathSignal.value = "/repo/feat";
      filterProjectSignal.value = "current";
      tabSignal.value = "all";
      expect(getFiltered().map((s) => s.id).sort()).toEqual(["feat", "hotfix", "main"]);
    });

    it("selecting a repoRoot value matches all its worktrees, excluding others", () => {
      sessionsSignal.value = [
        session({ id: "feat", project: "feat", projectKey: "feat" }),
        session({ id: "other", project: "other", projectKey: "other" }),
      ];
      setWorktrees({ feat: ref({ path: "/repo/feat", repoRoot: "/repo" }) });
      filterProjectSignal.value = "/repo";
      tabSignal.value = "all";
      expect(getFiltered().map((s) => s.id)).toEqual(["feat"]);
    });

    it("worktree-kind filter narrows the list by ref kind", () => {
      sessionsSignal.value = [
        session({ id: "c", endTime: 3 }),
        session({ id: "u", endTime: 2 }),
        session({ id: "plain", endTime: 1 }),
      ];
      setWorktrees({
        c: ref({ kind: "claude" }),
        u: ref({ kind: "user" }),
      });
      filterProjectSignal.value = "all";
      tabSignal.value = "all";
      filterWorktreeSignal.value = "claude";
      expect(getFiltered().map((s) => s.id)).toEqual(["c"]);
      filterWorktreeSignal.value = "user";
      expect(getFiltered().map((s) => s.id)).toEqual(["u"]);
      // A session with no ref never matches a concrete kind.
      filterWorktreeSignal.value = "main";
      expect(getFiltered()).toHaveLength(0);
    });

    it("behaviour is unchanged with an empty worktree map", () => {
      // Byte-for-byte with the pre-worktree path: no map, no workspace repo.
      sessionsSignal.value = [
        session({ id: "a", projectKey: "alpha", project: "alpha" }),
        session({ id: "b", projectKey: "beta", project: "beta" }),
      ];
      currentProjectSignal.value = "alpha";
      filterProjectSignal.value = "current";
      tabSignal.value = "all";
      expect(getFiltered().map((s) => s.id)).toEqual(["a"]);
    });

    it("getProjectOptions collapses worktrees into one repo entry", () => {
      sessionsSignal.value = [
        session({ id: "feat", project: "feat", projectKey: "feat", endTime: 100 }),
        session({ id: "main", project: "repo", projectKey: "repo", endTime: 200 }),
      ];
      setWorktrees({
        feat: ref({ path: "/repo/feat", repoRoot: "/repo", kind: "claude" }),
        main: ref({ path: "/repo", repoRoot: "/repo", kind: "main" }),
      });
      const repo = getProjectOptions().find((o) => o.value === "/repo");
      expect(repo).toMatchObject({ label: "repo", count: 2 });
    });

    it("hasWorktreeSessions is true only for claude/user worktrees", () => {
      sessionsSignal.value = [session({ id: "m" })];
      setWorktrees({ m: ref({ kind: "main" }) });
      expect(hasWorktreeSessions()).toBe(false);
      setWorktrees({ m: ref({ kind: "claude" }) });
      expect(hasWorktreeSessions()).toBe(true);
    });

    it("getWorktreeOptions leads with All and counts present kinds", () => {
      sessionsSignal.value = [session({ id: "c" }), session({ id: "u" })];
      setWorktrees({ c: ref({ kind: "claude" }), u: ref({ kind: "user" }) });
      const opts = getWorktreeOptions();
      expect(opts[0]).toMatchObject({ value: "all", count: 2 });
      expect(opts.find((o) => o.value === "claude")?.count).toBe(1);
      expect(opts.find((o) => o.value === "user")?.count).toBe(1);
    });

    it("_resetSessionsSignals clears worktree state", () => {
      setWorktrees({ a: ref() });
      filterWorktreeSignal.value = "claude";
      _resetSessionsSignals();
      expect(worktreesSignal.value).toEqual({});
      expect(filterWorktreeSignal.value).toBe("all");
    });
  });

  describe("tabs and the archive", () => {
    it("switching tabs leaves the archive and drops the bulk selection", () => {
      tabSignal.value = "all";
      toggleArchive();
      expect(showArchivedSignal.value).toBe(true);
      setBulkMode(true);
      selectAll(["a"]);
      selectTab("recent");
      expect(tabSignal.value).toBe("recent");
      expect(showArchivedSignal.value).toBe(false);
      expect(bulkModeSignal.value).toBe(false);
      expect(selectionSignal.value.size).toBe(0);
    });

    it("counts archived sessions without showing them", () => {
      sessionsSignal.value = [session({ id: "a" }), session({ id: "b" })];
      archivedSignal.value = new Set(["b"]);
      filterProjectSignal.value = "all";
      tabSignal.value = "all";
      expect(archivedCountSignal.value).toBe(1);
      expect(getFiltered().map((s) => s.id)).toEqual(["a"]);
      toggleArchive();
      expect(getFiltered().map((s) => s.id)).toEqual(["b"]);
    });
  });

  describe("toggleGroupCollapsed", () => {
    it("collapses then expands the same label", () => {
      toggleGroupCollapsed("Pinned");
      expect(collapsedGroupsSignal.value.has("Pinned")).toBe(true);
      toggleGroupCollapsed("Pinned");
      expect(collapsedGroupsSignal.value.has("Pinned")).toBe(false);
    });

    it("tracks sections independently", () => {
      toggleGroupCollapsed("Pinned");
      toggleGroupCollapsed("August 2026");
      expect([...collapsedGroupsSignal.value].sort()).toEqual(["August 2026", "Pinned"]);
      toggleGroupCollapsed("Pinned");
      expect([...collapsedGroupsSignal.value]).toEqual(["August 2026"]);
    });

    it("replaces the Set rather than mutating it, so computed rows re-derive", () => {
      const before = collapsedGroupsSignal.value;
      toggleGroupCollapsed("Pinned");
      expect(collapsedGroupsSignal.value).not.toBe(before);
      expect(before.has("Pinned")).toBe(false);
    });
  });

  describe("setGroupsCollapsed", () => {
    it("collapses and expands every label it is given", () => {
      setGroupsCollapsed(["Today", "Pinned"], true);
      expect([...collapsedGroupsSignal.value].sort()).toEqual(["Pinned", "Today"]);
      setGroupsCollapsed(["Today", "Pinned"], false);
      expect(collapsedGroupsSignal.value.size).toBe(0);
    });

    it("leaves sections the filters are hiding exactly as the user left them", () => {
      // Collapsing "everything" must mean everything on SCREEN. A label that
      // is filtered out would otherwise come back folded once the filter
      // cleared, having been changed while the user could not see it.
      toggleGroupCollapsed("August 2026");
      setGroupsCollapsed(["Today"], true);
      expect([...collapsedGroupsSignal.value].sort()).toEqual(["August 2026", "Today"]);

      setGroupsCollapsed(["Today"], false);
      expect([...collapsedGroupsSignal.value]).toEqual(["August 2026"]);
    });

    it("replaces the Set rather than mutating it", () => {
      const before = collapsedGroupsSignal.value;
      setGroupsCollapsed(["Today"], true);
      expect(collapsedGroupsSignal.value).not.toBe(before);
    });

    it("is a no-op for an empty label list", () => {
      const before = collapsedGroupsSignal.value;
      setGroupsCollapsed([], true);
      expect([...collapsedGroupsSignal.value]).toEqual([...before]);
    });
  });

  describe("allGroupsCollapsed", () => {
    it("is false while any section on screen is still open", () => {
      tabSignal.value = "all";
      filterProjectSignal.value = "all";
      sessionsSignal.value = [
        session({ id: "a", endTime: Date.now() }),
        session({ id: "b", endTime: Date.now() - 3 * 86400000 }),
      ];
      expect(groupKeysSignal.value.length).toBe(2);
      setGroupsCollapsed([groupKeysSignal.value[0]], true);
      expect(allGroupsCollapsed.value).toBe(false);

      setGroupsCollapsed(groupKeysSignal.value, true);
      expect(allGroupsCollapsed.value).toBe(true);
    });

    it("tracks a folder section by its key, apart from a same-named section", () => {
      tabSignal.value = "saved";
      filterProjectSignal.value = "all";
      sessionsSignal.value = [session({ id: "a" }), session({ id: "b" })];
      setPinned(["a"]);
      setFolders({ b: "Pinned" });
      setFolderNames(["Pinned"]);
      expect(groupKeysSignal.value).toEqual(["Pinned", "folder:Pinned"]);
      setGroupsCollapsed(["folder:Pinned"], true);
      expect(allGroupsCollapsed.value).toBe(false);
    });

    it("is false with no sections at all — there is nothing to unfold", () => {
      filterProjectSignal.value = "all";
      sessionsSignal.value = [];
      expect(groupKeysSignal.value).toEqual([]);
      expect(allGroupsCollapsed.value).toBe(false);
    });
  });

  describe("filter persistence", () => {
    function makeApi(): VSCodeAPI {
      let state: Record<string, unknown> = {};
      return {
        postMessage: vi.fn(),
        getState: () => state,
        setState: (s) => {
          state = s as Record<string, unknown>;
        },
      };
    }

    it("round-trips project/tab/branch across a simulated reload", () => {
      initPersistence(makeApi());
      initFilterPersistence();
      // User changes filters — the effect writes them through.
      filterProjectSignal.value = "all";
      tabSignal.value = "saved";
      filterBranchSignal.value = "feature/x";
      stopFilterPersistence();

      // Simulate a reload: signals reset to defaults, then restore.
      _resetSessionsSignals();
      expect(filterProjectSignal.value).toBe("current");
      loadPersistedFilters();
      expect(filterProjectSignal.value).toBe("all");
      expect(tabSignal.value).toBe("saved");
      expect(filterBranchSignal.value).toBe("feature/x");
    });

    it("loadPersistedFilters leaves defaults intact when nothing was stored", () => {
      initPersistence(makeApi());
      loadPersistedFilters();
      expect(filterProjectSignal.value).toBe("current");
      expect(tabSignal.value).toBe("recent");
      expect(filterBranchSignal.value).toBe("all");
    });

    it("round-trips collapsed sections across a simulated reload", () => {
      initPersistence(makeApi());
      initFilterPersistence();
      toggleGroupCollapsed("Pinned");
      toggleGroupCollapsed("August 2026");
      stopFilterPersistence();

      _resetSessionsSignals();
      expect(collapsedGroupsSignal.value.size).toBe(0);
      loadPersistedFilters();
      expect([...collapsedGroupsSignal.value].sort()).toEqual(["August 2026", "Pinned"]);
    });

    it("persists every collapsed label, relative ones included", () => {
      // Collapsing "Today" states a preference about that section, not about
      // the sessions that happen to sit in it right now, so it outlives them.
      initPersistence(makeApi());
      initFilterPersistence();
      toggleGroupCollapsed("Today");
      toggleGroupCollapsed("Yesterday");
      toggleGroupCollapsed("Active");
      toggleGroupCollapsed("Mon, Sep 7");
      stopFilterPersistence();

      _resetSessionsSignals();
      loadPersistedFilters();
      expect([...collapsedGroupsSignal.value].sort()).toEqual([
        "Active",
        "Mon, Sep 7",
        "Today",
        "Yesterday",
      ]);
    });

    it("restores a relative label from stored state", () => {
      const api = makeApi();
      initPersistence(api);
      api.setState?.({ "sessions.collapsedGroups": ["Today", "Pinned"] });
      loadPersistedFilters();
      expect([...collapsedGroupsSignal.value].sort()).toEqual(["Pinned", "Today"]);
    });

    it("the eager first run does not persist defaults, so host defaultFilter/defaultProject still apply", () => {
      // Regression: `effect` runs its body immediately on creation. If that run
      // wrote the default signal values into persisted state, every key would
      // read as "defined" and applyDefaultFilters would skip — silently killing
      // the configured settings for a fresh user.
      initPersistence(makeApi());
      loadPersistedFilters(); // fresh user — nothing stored, signals at defaults
      initFilterPersistence(); // eager run must NOT write
      applyDefaultFilters("month", "all"); // host settings arrive after ready
      stopFilterPersistence();
      expect(tabSignal.value).toBe("all");
      expect(filterProjectSignal.value).toBe("all");
    });
  });

  describe("pruneUnmatchedFilters", () => {
    it("drops a project selection nothing matches", () => {
      // A value persisted before the deferred `worktrees` message re-keyed
      // the dropdown from project name to repoRoot would otherwise render an
      // empty list forever — reopening restores the same dead value.
      sessionsSignal.value = [session({ id: "a", project: "alpha", projectKey: "alpha" })];
      filterProjectSignal.value = "/gone/repo";
      pruneUnmatchedFilters();
      expect(filterProjectSignal.value).toBe("current");
    });

    it("keeps a project selection that still matches", () => {
      sessionsSignal.value = [session({ id: "a", project: "alpha", projectKey: "alpha" })];
      filterProjectSignal.value = "alpha";
      pruneUnmatchedFilters();
      expect(filterProjectSignal.value).toBe("alpha");
    });

    it("drops a branch that no in-scope session has", () => {
      sessionsSignal.value = [session({ id: "a", branch: "main" })];
      filterBranchSignal.value = "released-long-ago";
      pruneUnmatchedFilters();
      expect(filterBranchSignal.value).toBe("all");
    });

    it("keeps a branch that is reachable in the current scope", () => {
      sessionsSignal.value = [session({ id: "a", branch: "main" })];
      filterBranchSignal.value = "main";
      pruneUnmatchedFilters();
      expect(filterBranchSignal.value).toBe("main");
    });

    it("does nothing before any sessions have arrived", () => {
      sessionsSignal.value = [];
      filterProjectSignal.value = "alpha";
      pruneUnmatchedFilters();
      expect(filterProjectSignal.value).toBe("alpha");
    });
  });
});
