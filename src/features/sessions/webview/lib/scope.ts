/**
 * The single definition of "which sessions are in scope", shared by the list
 * itself and by every filter dropdown that reports a count.
 *
 * Why it exists: getFiltered and each option builder used to re-implement this
 * independently, and they drifted. The builders applied the project scope but
 * ignored the other filters, so the branch dropdown advertised counts for a
 * different list — on a real profile it offered "(no branch) 71" against a
 * list showing 2. Picking a branch then looked broken.
 *
 * Faceted-filter convention: a dropdown's counts apply every OTHER active
 * filter but not its own dimension, so the user can see what switching to each
 * option would give. `except` names the dimension to skip.
 */
import type { Session } from "../../types";
import {
  matchesWorktreeFilter,
  type WorktreeFilter,
  type WorktreeMap,
} from "./worktrees";

/** One filter dimension, as named by the dropdown that owns it. */
export type FilterDimension = "project" | "branch" | "worktree";

/** Every input the scope rules read. Passed explicitly — no signal access. */
export interface FilterScope {
  pinned: Set<string>;
  /** Session id → folder. */
  folders: ReadonlyMap<string, string>;
  /**
   * Session IDs the user archived. Excluded from the list unless
   * {@link FilterScope.showArchived} is on — archiving means "out of my
   * way", not "gone", so the rows stay reachable behind a toggle.
   */
  archived: Set<string>;
  /** When true the archived rows are shown instead of hidden. */
  showArchived: boolean;
  /** "current" | "all" | a repoRoot | a projectKey. */
  project: string;
  /** projectKey of the open workspace, "" when unresolved or none open. */
  currentProject: string;
  /** True once the host has reported the workspace, even as "no folder". */
  workspaceResolved: boolean;
  /** The Saved tab: only sessions the user pinned or filed in a folder. */
  savedOnly: boolean;
  /** "all" or an exact branch label, with "(no branch)" for unset. */
  branch: string;
  /** "all" or a worktree kind. */
  worktree: WorktreeFilter;
  worktrees: WorktreeMap;
  /** repoRoot of the workspace when it sits in a git repo, else null. */
  repoRoot: string | null;
}

/** True when the session belongs to the scope's project selection. */
export function matchesProject(s: Session, scope: FilterScope): boolean {
  const { project, worktrees, repoRoot, currentProject, workspaceResolved } = scope;
  if (project === "all") return true;
  if (project === "current") {
    // Not told the workspace yet: show everything rather than an empty list
    // that reads as "no sessions". Told there is no folder: nothing is this
    // project, so another project's sessions must not leak in.
    if (!repoRoot && !currentProject) return !workspaceResolved;
    // A session with no worktree ref still belongs to the project when its
    // folder matches. Comparing only the ref dropped sessions whose directory
    // git could not resolve, and every session in the window between the list
    // painting and the deferred `worktrees` message landing.
    if (repoRoot && worktrees[s.id]?.repoRoot === repoRoot) return true;
    return Boolean(currentProject) && s.projectKey === currentProject;
  }
  // A concrete selection is a repoRoot (the dropdown collapses each repo's
  // worktrees under one option) or a projectKey. Accept either, so a
  // selection persisted before worktree refs resolved still matches. A
  // selection persisted as a bare folder name (before projects were keyed by
  // path) matches nothing and is reset by pruneUnmatchedFilters.
  const ref = worktrees[s.id];
  if (ref && ref.repoRoot === project) return true;
  return s.projectKey === project;
}

/** True when the user saved the session: pinned it or filed it in a folder. */
export function isSaved(id: string, scope: Pick<FilterScope, "pinned" | "folders">): boolean {
  return scope.pinned.has(id) || scope.folders.has(id);
}

/** True when the session matches the scope's branch selection. */
export function matchesBranch(s: Session, scope: FilterScope): boolean {
  if (scope.branch === "all") return true;
  // A pin does not bypass this: a pinned session on a different branch leaking
  // into a branch view made the row count exceed the dropdown's badge.
  return (s.branch || "(no branch)") === scope.branch;
}

/** True when the session matches the scope's worktree-kind selection. */
export function matchesWorktree(s: Session, scope: FilterScope): boolean {
  if (scope.worktree === "all") return true;
  return matchesWorktreeFilter(s, scope.worktrees, scope.worktree);
}

/**
 * True when the session passes every dimension of the scope except `except`.
 */
export function matchesScope(
  s: Session,
  scope: FilterScope,
  except?: FilterDimension,
): boolean {
  // Archived rows are hidden by default and shown EXCLUSIVELY when the
  // toggle is on: mixing them back into the ordinary list would make the
  // toggle read as "show more" rather than "show the archive".
  if (scope.showArchived !== scope.archived.has(s.id)) return false;
  if (except !== "project" && !matchesProject(s, scope)) return false;
  if (scope.savedOnly && !isSaved(s.id, scope)) return false;
  if (except !== "branch" && !matchesBranch(s, scope)) return false;
  if (except !== "worktree" && !matchesWorktree(s, scope)) return false;
  return true;
}
