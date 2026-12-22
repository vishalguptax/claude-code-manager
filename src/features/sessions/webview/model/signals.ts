/**
 * Reactive feature state for the sessions webview, plus the pure selectors
 * that drive list rendering.
 *
 * All mutable view state lives in `@preact/signals` so components re-render
 * automatically on change. The derived selectors (`getFiltered`,
 * `getLastSessionGroup`) are pure functions of the current
 * signal values — they read `.value` and return a fresh array, so calling
 * them from inside a component body subscribes that component to every
 * input signal.
 */
import { computed, effect, signal } from "@preact/signals";
import { normPath } from "../../../../core/utils";
import { getPersisted, setPersisted } from "../../../../webview/persistence";
import type { View } from "../../../../webview/types";
import type { Session, SessionDetail, Stats, WorktreeRef } from "../../types";
import {
  type BranchOption,
  type ProjectOption,
  type Row,
  type WorktreeFilter,
  type WorktreeMap,
  type WorktreeOption,
  type FilterScope,
  buildBranchOptions,
  buildProjectOptions,
  buildSavedRows,
  buildTimeRows,
  buildWorktreeOptions,
  currentRepoRoot,
  hasWorktrees,
  listBranches,
  matchesProject,
  matchesScope,
} from "../lib";

// Re-export the option types so consumers can keep importing them from the
// model surface alongside the selectors that produce them.
export type { BranchOption, ProjectOption, WorktreeFilter, WorktreeOption };

const EMPTY_STATS: Stats = { totalSessions: 0, totalProjects: 0, thisWeek: 0, totalMessages: 0 };

// ── Raw signals ──

/**
 * Whether the first `sessions` (or terminating `error`) message has arrived.
 * Starts false so the tab shows the full-panel <Loading /> placeholder instead
 * of the "No sessions yet" empty-state during the cold-start round trip — an
 * empty list only reads as "no sessions" once we know the host has answered.
 */
export const loadedSignal = signal<boolean>(false);

/** Every session received from the host, unfiltered. */
export const sessionsSignal = signal<Session[]>([]);
/** Aggregate stats echoed by the host alongside the list. */
export const statsSignal = signal<Stats>(EMPTY_STATS);
/** Pinned session IDs from persisted user state. */
export const pinnedSignal = signal<Set<string>>(new Set());
/** Session IDs the user archived, from the host's userState message. */
export const archivedSignal = signal<Set<string>>(new Set());
/** Session ID -> folder name, for sessions the user filed into a folder. */
export const foldersSignal = signal<Map<string, string>>(new Map());
/** Every folder the user made, empty ones included, sorted for display. */
export const folderNamesSignal = signal<string[]>([]);
/**
 * The list's tabs. Recent is for picking work back up, Saved holds what the
 * user pinned or filed, All is the whole history.
 */
export type SessionTab = "recent" | "saved" | "all";
export const tabSignal = signal<SessionTab>("recent");
/** When on, the All tab shows the archive instead of the live sessions. */
export const showArchivedSignal = signal(false);
/** Currently open detail, or null when on the list. */
export const detailSignal = signal<SessionDetail | null>(null);
/** True while a detail request is in flight (shows the loading shell). */
export const detailLoadingSignal = signal<boolean>(false);
/** "list" or "detail" — which panel is visible. */
export const viewSignal = signal<View>("list");
/** Selected session id (highlights the row whose detail is open). */
export const selectedIdSignal = signal<string | null>(null);

/** The live query in the form search compares in. Empty = no search. */
export const searchQuerySignal = signal<string>("");
/**
 * What is typed in the search box, untouched. The box shows this rather than
 * the query: fed the trimmed query back, it lost the space you had just typed
 * whenever you paused mid-phrase, turning "fix login" into "fixlogin".
 */
export const searchTextSignal = signal<string>("");
/** Transcript hits for `query`, with the text around the first match in each. */
interface FullTextHits {
  query: string;
  ids: ReadonlySet<string>;
  /** Session id → matching line. */
  lines: Readonly<Record<string, string>>;
}
const NO_HITS: FullTextHits = { query: "", ids: new Set(), lines: {} };
/** Full-text (transcript) hits keyed to the query that produced them. */
export const fullTextSignal = signal<FullTextHits>(NO_HITS);
/**
 * True while a host transcript scan is in flight for the current query.
 * The list shows metadata (haystack) matches immediately; full-text hits
 * arrive a beat later, so this drives a small "searching" spinner so the
 * user knows more results may still be coming.
 */
export const fullTextLoadingSignal = signal<boolean>(false);
/**
 * Minimum query length before asking the host for a transcript scan. Below
 * this, metadata matches from `searchHaystack` are enough and a host scan
 * returns thousands of low-value hits.
 *
 * Lives in the model because two callers must agree on it: the search box that
 * issues the scan, and the index-ready handler that re-issues it.
 */
export const FULLTEXT_MIN_CHARS = 2;
/**
 * False until the host reports its transcript index finished building. A scan
 * answered before this is true saw a partial corpus, so its result is not
 * final — {@link searchPendingSignal} keeps the spinner up to say so.
 */
export const searchIndexReadySignal = signal<boolean>(false);
/**
 * True while transcript results for the live query may still change: either a
 * scan is in flight, or the index behind it is still filling.
 */
export const searchPendingSignal = computed<boolean>(
  () =>
    fullTextLoadingSignal.value ||
    (searchQuerySignal.value.length >= FULLTEXT_MIN_CHARS && !searchIndexReadySignal.value),
);

/** Active project filter: "current", "all", or a concrete project name. */
export const filterProjectSignal = signal<string>("current");
/** Active branch filter: "all" or a concrete branch name. */
export const filterBranchSignal = signal<string>("all");
/** Active worktree-kind filter: "all", "main", "claude", or "user". */
export const filterWorktreeSignal = signal<WorktreeFilter>("all");

/**
 * Git-worktree metadata keyed by session id, from the host's `worktrees` push.
 * Arrives AFTER the `sessions` message, so it starts empty and the list groups
 * by project path exactly as before until it lands. Sessions absent from the
 * map are not inside a resolved worktree.
 */
export const worktreesSignal = signal<WorktreeMap>({});

/** Workspace folder path, used to derive the current project name. */
export const workspacePathSignal = signal<string>("");
/**
 * True once the host has posted the workspace path. Separates "not told yet"
 * (show everything rather than an empty list) from "told: no folder open"
 * (This Project matches nothing — another project's sessions are not this one).
 */
export const workspaceResolvedSignal = signal<boolean>(false);
/** projectKey of the open workspace (`normPath` of its path); "" when none. */
export const currentProjectSignal = signal<string>("");
/** Current git branch of the workspace ("" = unknown / no repo). */
export const currentBranchSignal = signal<string>("");

/** Bulk-select mode toggle. */
export const bulkModeSignal = signal<boolean>(false);
/** Bulk-selected session ids. */
export const selectionSignal = signal<Set<string>>(new Set());

/** How many recent sessions the Restore action reopens. */
export const restoreCountSignal = signal<number>(4);

/**
 * Section keys the user has collapsed in the list (see `Row` for how a key is
 * derived). Keyed by section rather than by index so the choice survives new
 * sessions arriving, a re-filter, and the day ladder re-bucketing overnight.
 */
export const collapsedGroupsSignal = signal<Set<string>>(new Set());

/** Collapse or expand one list section. */
export function toggleGroupCollapsed(key: string): void {
  const next = new Set(collapsedGroupsSignal.value);
  if (!next.delete(key)) next.add(key);
  collapsedGroupsSignal.value = next;
}

/**
 * Collapse or expand every section at once.
 *
 * Takes the keys explicitly rather than reading the rows itself: only the
 * sections currently on screen should be touched, and a section the filters have
 * hidden must keep whatever state the user last gave it. Collapsing everything
 * while a filter is narrow would otherwise silently collapse sections the user
 * cannot even see, and they would find them folded when the filter cleared.
 */
export function setGroupsCollapsed(keys: readonly string[], collapsed: boolean): void {
  const next = new Set(collapsedGroupsSignal.value);
  for (const key of keys) {
    if (collapsed) next.add(key);
    else next.delete(key);
  }
  collapsedGroupsSignal.value = next;
}

/** Session ids that currently have an open terminal in the editor/panel. */
export const openTerminalsSignal = signal<Set<string>>(new Set());

export function setOpenTerminals(ids: string[]): void {
  openTerminalsSignal.value = new Set(ids);
}

/** Session ids backed by a temp (ephemeral) run — rendered with a Temp badge. */
export const tempSessionsSignal = signal<Set<string>>(new Set());

export function setTempSessions(ids: string[]): void {
  tempSessionsSignal.value = new Set(ids);
}

/** Session id → account name, for rows the signed-in account does not own. */
export const otherAccountsSignal = signal<Record<string, string>>({});

export function setOtherAccounts(labels: Record<string, string>): void {
  otherAccountsSignal.value = labels;
}

/** Replace the worktree map from a host `worktrees` push. */
export function setWorktrees(map: WorktreeMap): void {
  worktreesSignal.value = map;
}

/** The resolved worktree for a session, or undefined when it isn't in one. */
export function getWorktree(sessionId: string): WorktreeRef | undefined {
  return worktreesSignal.value[sessionId];
}

/**
 * repoRoot of the worktree the workspace itself lives in, or null. Single
 * source of truth for the repo-scoped "This Project" behaviour — read by
 * getFiltered, getProjectOptions, and the list/detail views so a worktree
 * session resolves the same way everywhere.
 */
export const currentRepoRootSignal = computed<string | null>(() =>
  currentRepoRoot(worktreesSignal.value, workspacePathSignal.value),
);

// ── Setters with derived side effects ──

/**
 * Set the workspace path and derive the current project key.
 * When no workspace is open the derived name is empty and "This Project"
 * matches nothing — the filter selection itself is left untouched.
 */
export function setWorkspacePath(p: string): void {
  workspacePathSignal.value = p;
  workspaceResolvedSignal.value = true;
  // Same normalisation the host applies to Session.projectKey, so a session
  // is this project only when it ran in this exact folder.
  currentProjectSignal.value = p ? normPath(p) : "";
  // Do NOT mutate filterProjectSignal here. An empty workspace needs no
  // filter change: "This Project" simply matches nothing until a folder
  // arrives. Flipping "current" -> "all" would be captured by the persistence effect and
  // durably corrupt the user's "This Project" choice on the common cold-start
  // race where workspaceFolders reads empty for one tick before resolving.
}

/** Replace pinned ids from a host userState message. */
export function setPinned(ids: string[]): void {
  pinnedSignal.value = new Set(ids);
}

/** Replace archived ids from a host userState message. */
export function setArchived(ids: string[]): void {
  archivedSignal.value = new Set(ids);
}

/** Replace folder assignments from a host userState message. */
export function setFolders(folders: Record<string, string>): void {
  foldersSignal.value = new Map(Object.entries(folders));
}

/** Replace the folder list from a host userState message. */
export function setFolderNames(names: string[]): void {
  folderNamesSignal.value = [...names].sort((a, b) =>
    a.localeCompare(b, undefined, { sensitivity: "base" }),
  );
}

/**
 * Apply a fresh full-text result set only if it still matches the live
 * query. Replies for a superseded query are dropped so a slow host scan
 * cannot resurrect stale matches after the user has typed further.
 */
export function setFullTextHits(
  query: string,
  ids: string[],
  lines: Record<string, string> = {},
): void {
  if (query !== searchQuerySignal.value) return;
  fullTextSignal.value = { query, ids: new Set(ids), lines };
  // The scan for the live query has landed — stop the spinner. Stale replies
  // (guarded out above) leave the spinner running for the newer query.
  fullTextLoadingSignal.value = false;
}

/** Drop pending full-text hits — called when the query falls below the scan threshold. */
export function clearFullTextHits(): void {
  fullTextSignal.value = NO_HITS;
  fullTextLoadingSignal.value = false;
}

/** Signal that a host transcript scan has been dispatched for `query`. */
export function markFullTextLoading(): void {
  fullTextLoadingSignal.value = true;
}

/** Record that the host's transcript index finished building. */
export function markSearchIndexReady(): void {
  searchIndexReadySignal.value = true;
}

/** Enter or leave bulk mode, clearing the selection on exit. */
export function setBulkMode(on: boolean): void {
  bulkModeSignal.value = on;
  if (!on) selectionSignal.value = new Set();
}

/** Toggle a single id in the bulk selection. */
export function toggleSelected(id: string): void {
  const next = new Set(selectionSignal.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  selectionSignal.value = next;
}

/** Replace the bulk selection with an explicit id set. */
export function selectAll(ids: string[]): void {
  selectionSignal.value = new Set(ids);
}

/**
 * Switch tabs. Leaves the archive, and drops the bulk selection with it: rows
 * selected on the tab you left would still be there for Delete to act on.
 */
export function selectTab(tab: SessionTab): void {
  tabSignal.value = tab;
  showArchivedSignal.value = false;
  clearSelection();
}

/** Swap the All tab between live and archived sessions. */
export function toggleArchive(): void {
  showArchivedSignal.value = !showArchivedSignal.value;
  clearSelection();
}

/** Drop the bulk selection and exit bulk mode. */
export function clearSelection(): void {
  selectionSignal.value = new Set();
  bulkModeSignal.value = false;
}

// ── Pure selectors ──

/** How many sessions Recent shows below the running ones. */
const RECENT_LIMIT = 20;

/** True when the session matches the live query, by its fields or its transcript. */
function matchesQuery(s: Session): boolean {
  const query = searchQuerySignal.value;
  if (!query) return true;
  const ft = fullTextSignal.value;
  return s.searchHaystack.includes(query) || (ft.query === query && ft.ids.has(s.id));
}

/**
 * The sessions the list shows, newest first: the current tab's, or, while
 * searching, every match in the filtered project / branch / worktree.
 */
export function getFiltered(): Session[] {
  // `matchesScope` is what the filter dropdowns read too. Keeping one
  // definition is what stops the counts in those dropdowns from describing a
  // different list than this one.
  const scope = currentScope();
  const list = sessionsSignal.value
    .filter((s) => matchesScope(s, scope) && matchesQuery(s))
    .sort((a, b) => b.endTime - a.endTime);

  // Not while searching: silently dropping the 21st match reads as "search
  // can't find it".
  if (tabSignal.value === "recent" && !searchQuerySignal.value) {
    let room = RECENT_LIMIT;
    return list.filter((s) => s.isLive || room-- > 0);
  }
  return list;
}

/**
 * Snapshot every filter dimension into the shared {@link FilterScope} the
 * list and the dropdowns both evaluate against.
 */
export function currentScope(): FilterScope {
  return {
    pinned: pinnedSignal.value,
    folders: foldersSignal.value,
    archived: archivedSignal.value,
    showArchived: showArchivedSignal.value,
    project: filterProjectSignal.value,
    currentProject: currentProjectSignal.value,
    workspaceResolved: workspaceResolvedSignal.value,
    // A search looks everywhere, whatever tab it was started from.
    savedOnly: tabSignal.value === "saved" && !searchQuerySignal.value,
    branch: filterBranchSignal.value,
    worktree: filterWorktreeSignal.value,
    worktrees: worktreesSignal.value,
    repoRoot: currentRepoRootSignal.value,
  };
}

/**
 * The last working set — the `restoreCount` most recently active sessions in
 * the current scope, oldest-first so terminals reopen in start order. Backs
 * the Restore action.
 *
 * Count-based, not time-based: the previous rule kept only sessions ending
 * within `restoreWindowMinutes` of the *newest* one, so a normal workday (one
 * session this morning, the rest yesterday evening) collapsed to a single
 * session and Restore opened one terminal. A fixed count always reopens a
 * usable working set.
 *
 * Scope matches getFiltered's "This Project": when the workspace is a
 * worktree, the whole repo (every sibling worktree) counts; otherwise the
 * workspace project. Restore used a bare projectKey match, which silently
 * excluded sibling-worktree sessions the list was showing.
 */
export function getLastSessionGroup(): Session[] {
  const currentProject = currentProjectSignal.value;
  const repoRoot = currentRepoRootSignal.value;
  const worktrees = worktreesSignal.value;

  let candidates = sessionsSignal.value;
  if (repoRoot) {
    candidates = candidates.filter((s) => worktrees[s.id]?.repoRoot === repoRoot);
  } else if (currentProject) {
    candidates = candidates.filter((s) => s.projectKey === currentProject);
  } else if (workspaceResolvedSignal.value) {
    // No folder open: restoring another project's terminals is not "this
    // project". The host reports the empty group as "nothing to restore".
    candidates = [];
  }

  return candidates
    .slice()
    .sort((a, b) => b.endTime - a.endTime)
    .slice(0, Math.max(1, restoreCountSignal.value))
    .reverse();
}

/**
 * Distinct branch names present in the session list, sorted
 * alphabetically with the "(no branch)" sentinel last. Thin
 * signal-reading wrapper over the pure `listBranches` lib helper.
 */
export function getBranches(): string[] {
  return listBranches(sessionsSignal.value);
}

/**
 * Project-filter options with per-project session counts. Thin signal-reading
 * wrapper over the pure `buildProjectOptions` lib helper.
 */
export function getProjectOptions(): ProjectOption[] {
  return buildProjectOptions(sessionsSignal.value, currentScope());
}

/**
 * Worktree-kind filter options with per-kind counts. Thin signal-reading
 * wrapper over the pure `buildWorktreeOptions` lib helper.
 */
export function getWorktreeOptions(): WorktreeOption[] {
  const scope = currentScope();
  return buildWorktreeOptions(sessionsSignal.value, scope.worktrees, (s) =>
    matchesScope(s, scope, "worktree"),
  );
}

/**
 * Whether the worktree filter is worth showing — true only when a Claude- or
 * user-created worktree session is present (mirrors the branch dropdown's
 * hide-when-nothing-to-filter rule).
 */
export function hasWorktreeSessions(): boolean {
  return hasWorktrees(sessionsSignal.value, worktreesSignal.value);
}

/**
 * Branch-filter options scoped to the active project filter. Thin
 * signal-reading wrapper over the pure `buildBranchOptions` lib helper.
 */
export function getBranchOptions(): BranchOption[] {
  return buildBranchOptions(
    sessionsSignal.value,
    currentBranchSignal.value,
    currentScope(),
  );
}

/**
 * Memoized filtered list. `computed` recomputes only when a signal `getFiltered`
 * actually reads changes (session data + the filter/search signals) — NOT on
 * selection, bulk-mode, or context-menu re-renders, which don't touch those
 * inputs. Before this, ListView called getFiltered() in its render body, so
 * every checkbox click re-ran the full filter+sort over all N sessions.
 */
export const filteredSignal = computed(getFiltered);

/**
 * Matches for the live query that only the project filter is hiding. Search
 * stays in the chosen project, so without this a session from another one looks
 * like it does not exist.
 */
export const otherProjectMatchesSignal = computed<number>(() => {
  if (!searchQuerySignal.value || filterProjectSignal.value === "all") return 0;
  const scope = { ...currentScope(), project: "all" };
  const everywhere = sessionsSignal.value.filter((s) => matchesScope(s, scope) && matchesQuery(s));
  return everywhere.length - filteredSignal.value.length;
});

/** Archived sessions the current filters would show. */
export const archivedCountSignal = computed<number>(() => {
  const scope = { ...currentScope(), showArchived: true, savedOnly: false };
  return sessionsSignal.value.filter((s) => matchesScope(s, scope)).length;
});

/**
 * Memoized header+session rows for the virtual list, sectioned for the tab.
 *
 * A search produces a FLAT list: sections answer "what have I been working
 * on", which is a question the user stopped asking the moment they typed a
 * query. Under search they only fragment the result set, and a collapsed
 * section would silently hide a match.
 */
export const rowsSignal = computed<Row[]>(() => {
  const list = filteredSignal.value;
  if (searchQuerySignal.value) {
    return list.map((session): Row => ({ kind: "session", key: session.id, session }));
  }
  const collapsed = collapsedGroupsSignal.value;
  if (tabSignal.value === "saved") {
    return buildSavedRows(
      list,
      pinnedSignal.value,
      foldersSignal.value,
      folderNamesSignal.value,
      collapsed,
    );
  }
  return buildTimeRows(list, tabSignal.value === "recent", collapsed);
});

/** Reactive count of the filtered list — handy for headers. */
export const filteredCount = computed(() => filteredSignal.value.length);

/** Keys of the sections currently on screen, in display order. */
export const groupKeysSignal = computed<string[]>(() =>
  rowsSignal.value.flatMap((r) => (r.kind === "header" ? [r.key] : [])),
);

/**
 * True when every section on screen is collapsed, so one control can both
 * fold and unfold. Vacuously false with no sections at all — there is nothing
 * to unfold, and the control hides in that case anyway.
 */
export const allGroupsCollapsed = computed<boolean>(() => {
  const keys = groupKeysSignal.value;
  if (keys.length === 0) return false;
  const collapsed = collapsedGroupsSignal.value;
  return keys.every((k) => collapsed.has(k));
});

// ── Filter persistence ──
//
// The tab and the project / branch filter choices survive a webview reload via the
// shared setState/getState-backed persistence bridge (initialised in main.tsx).
// Keys are namespaced under "sessions." so other features can share the same
// vscode.setState bag without colliding. Restoring the branch name itself (not
// a "current-branch" flag) is deliberate: the user can deliberately park on a
// named branch and keep that view after a checkout — the named-dropdown
// behaviour they expect (verbatim v1 rationale).

const PERSIST_KEY_FILTER_PROJECT = "sessions.filterProject";
const PERSIST_KEY_TAB = "sessions.tab";
const PERSIST_KEY_FILTER_BRANCH = "sessions.filterBranch";
const PERSIST_KEY_COLLAPSED = "sessions.collapsedGroups";

/**
 * Restore persisted filter choices into the signals. Call once during the
 * feature's mount, after initPersistence() has run in main.tsx, so the user's
 * last in-app selection wins over the default. Returns whether a project filter
 * was restored so the caller can skip the workspace-derived default.
 */
export function loadPersistedFilters(): void {
  const project = getPersisted<string>(PERSIST_KEY_FILTER_PROJECT);
  if (project !== undefined) filterProjectSignal.value = project;

  const tab = getPersisted<string>(PERSIST_KEY_TAB);
  if (tab === "recent" || tab === "saved" || tab === "all") tabSignal.value = tab;

  const branch = getPersisted<string>(PERSIST_KEY_FILTER_BRANCH);
  if (typeof branch === "string") filterBranchSignal.value = branch;

  const collapsed = getPersisted<string[]>(PERSIST_KEY_COLLAPSED);
  if (Array.isArray(collapsed)) collapsedGroupsSignal.value = new Set(collapsed);
}

/**
 * The user's default project filter, from `claudeManager.sessions.defaultProject`.
 * The active-filter chips compare against this, not against "all": a chip means
 * "you have narrowed past your own default", so nothing shows at rest.
 */
export const defaultProjectSignal = signal<string>("current");

/**
 * Apply the host's configured `sessions.defaultFilter` / `defaultProject` as
 * the INITIAL tab and project — but only where the user has not already
 * persisted a choice (a persisted one always wins). Safe regardless of arrival
 * order vs loadPersistedFilters: the guard checks persisted state, not the live
 * signal.
 *
 * `defaultFilter` predates the tabs and still takes its old values: "recent" is
 * the Recent tab, and "week" / "month" / "all" open All, whose sections run by
 * date.
 */
export function applyDefaultFilters(defaultFilter?: string, defaultProject?: string): void {
  if (defaultProject) defaultProjectSignal.value = defaultProject;
  // Snapshot BOTH "unset" checks before mutating either signal. The active
  // persistence effect fires synchronously on the first mutation and writes
  // every key, so checking the project after setting the tab would see a
  // freshly-persisted "current" and wrongly skip the configured defaultProject.
  const tabUnset = getPersisted<string>(PERSIST_KEY_TAB) === undefined;
  const projectUnset = getPersisted<string>(PERSIST_KEY_FILTER_PROJECT) === undefined;
  if (defaultFilter && tabUnset) {
    tabSignal.value = defaultFilter === "recent" ? "recent" : "all";
  }
  if (defaultProject && projectUnset) {
    filterProjectSignal.value = defaultProject;
  }
}

/**
 * Drop a persisted project / branch selection that no longer matches anything.
 *
 * Both are stored verbatim and survive reloads, so a selection can outlive the
 * data behind it: a branch that only existed in another repo, or — because the
 * project dropdown keys its options by repoRoot once the deferred `worktrees`
 * message resolves, and by plain project name before that — a project value
 * chosen in the window before resolution. The list then renders empty with no
 * indication why, and no amount of reopening fixes it because the dead value
 * is what gets restored.
 *
 * Called after sessions and worktrees land. "current"/"all" are always valid.
 */
export function pruneUnmatchedFilters(): void {
  const sessions = sessionsSignal.value;
  if (sessions.length === 0) return;

  const project = filterProjectSignal.value;
  if (project !== "current" && project !== "all") {
    const scope = { ...currentScope(), project };
    if (!sessions.some((s) => matchesProject(s, scope))) {
      filterProjectSignal.value = "current";
    }
  }

  const branch = filterBranchSignal.value;
  if (branch !== "all") {
    const inScope = { ...currentScope(), branch: "all" };
    const reachable = sessions.some(
      (s) =>
        matchesScope(s, inScope, "branch") &&
        (s.branch || "(no branch)") === branch,
    );
    if (!reachable) filterBranchSignal.value = "all";
  }
}

let _persistDisposer: (() => void) | null = null;

/**
 * Begin persisting filter-signal changes. Wires a single `effect` that writes
 * the list signals back to persisted state whenever any of them
 * changes. Idempotent — calling twice disposes the previous subscription so a
 * remount (e.g. tab switch) never stacks duplicate writers.
 */
export function initFilterPersistence(): void {
  _persistDisposer?.();
  let primed = false;
  _persistDisposer = effect(() => {
    // Read every one up front so the effect subscribes to each signal — a
    // signals effect only tracks what it reads on the run that returns.
    const project = filterProjectSignal.value;
    const tab = tabSignal.value;
    const branch = filterBranchSignal.value;
    const collapsed = collapsedGroupsSignal.value;
    // Skip the eager first run. `effect` invokes its body immediately on
    // creation; writing the current (default) values into persisted state
    // before the host's `settings` message arrives would make every key
    // "defined", defeating applyDefaultFilters's "persisted wins" guard and
    // silently killing the `sessions.defaultFilter` / `defaultProject`
    // settings. Only genuine user changes (subsequent runs) get persisted.
    if (!primed) {
      primed = true;
      return;
    }
    setPersisted(PERSIST_KEY_FILTER_PROJECT, project);
    setPersisted(PERSIST_KEY_TAB, tab);
    setPersisted(PERSIST_KEY_FILTER_BRANCH, branch);
    // Every label, including the relative ones ("Active", "Today",
    // "Yesterday"). Collapsing a section states a preference about the section,
    // not about the sessions in it today, so it outlives them.
    setPersisted(PERSIST_KEY_COLLAPSED, [...collapsed]);
  });
}

/** Stop persisting filter changes. Returns the signals to non-persisting state. */
export function stopFilterPersistence(): void {
  _persistDisposer?.();
  _persistDisposer = null;
}

/** Reset all signals to defaults. Test-only helper. */
export function _resetSessionsSignals(): void {
  loadedSignal.value = false;
  sessionsSignal.value = [];
  statsSignal.value = EMPTY_STATS;
  pinnedSignal.value = new Set();
  archivedSignal.value = new Set();
  foldersSignal.value = new Map();
  folderNamesSignal.value = [];
  showArchivedSignal.value = false;
  detailSignal.value = null;
  detailLoadingSignal.value = false;
  viewSignal.value = "list";
  selectedIdSignal.value = null;
  searchQuerySignal.value = "";
  searchTextSignal.value = "";
  fullTextSignal.value = NO_HITS;
  fullTextLoadingSignal.value = false;
  searchIndexReadySignal.value = false;
  filterProjectSignal.value = "current";
  tabSignal.value = "recent";
  filterBranchSignal.value = "all";
  filterWorktreeSignal.value = "all";
  worktreesSignal.value = {};
  workspacePathSignal.value = "";
  workspaceResolvedSignal.value = false;
  currentProjectSignal.value = "";
  currentBranchSignal.value = "";
  bulkModeSignal.value = false;
  selectionSignal.value = new Set();
  collapsedGroupsSignal.value = new Set();
  restoreCountSignal.value = 4;
  openTerminalsSignal.value = new Set();
  tempSessionsSignal.value = new Set();
  otherAccountsSignal.value = {};
}
