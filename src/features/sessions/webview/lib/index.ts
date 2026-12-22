/**
 * Barrel for the sessions `lib` segment — pure, signal-free list/option shaping
 * helpers. No JSX, no signal reads.
 */
export {
  buildSavedRows,
  buildTimeRows,
  folderKey,
  flattenGroups,
  sessionDayLabel,
  type Row,
} from "./groups";
export {
  isSaved,
  matchesScope,
  matchesProject,
  matchesBranch,
  matchesWorktree,
  type FilterDimension,
  type FilterScope,
} from "./scope";
export {
  buildBranchOptions,
  buildProjectOptions,
  listBranches,
  type BranchOption,
  type ProjectOption,
} from "./options";
export {
  buildWorktreeOptions,
  currentRepoRoot,
  hasWorktrees,
  isOtherProject,
  isSameRepo,
  matchesWorktreeFilter,
  pathTail,
  projectGroupValue,
  type WorktreeFilter,
  type WorktreeMap,
  type WorktreeOption,
  type WorkspaceScope,
} from "./worktrees";
export {
  type ExplorerInput,
  type ExplorerItem,
  type ExplorerLocation,
  type ExplorerSort,
  type SortKey,
  HOME,
  buildItems,
  chunk,
  locationCounts,
  locationKey,
  locationLabel,
  rangeKeys,
  sameLocation,
  sessionKey,
  sessionTitle,
} from "./explorer";
