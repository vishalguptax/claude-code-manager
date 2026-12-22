/**
 * The session list: launch actions, search, tabs, the count/bulk header, a
 * virtualized list of session rows with section headers, and the
 * app footer.
 *
 * The list is virtualized (special-consideration B) so 5,000+ sessions scroll
 * in constant time. Section headers are interleaved into the same row array
 * the virtualizer renders — see `buildTimeRows` and `buildSavedRows` (sessions
 * `lib`) for the section order. `ITEM_HEIGHT` is only the pre-measure
 * estimate: VirtualList measures each rendered row, so the short header rows
 * and taller session rows coexist without offset drift.
 *
 * Headers are collapsible. Collapsing a section drops its rows from
 * the row array entirely, so the virtualizer never sees them — no
 * per-row hidden state, and the row count shrinks with the view.
 */
import { useEffect, useState } from "preact/hooks";
import { Button, ContextMenu, EmptyState, VirtualList } from "../../../../../webview/shared/ui";
import {
  applySearchQuery,
  bulkModeSignal,
  clearSelection,
  currentProjectSignal,
  currentRepoRootSignal,
  detailLoadingSignal,
  filterProjectSignal,
  filteredSignal,
  foldersSignal,
  fullTextSignal,
  openTerminalsSignal,
  otherAccountsSignal,
  otherProjectMatchesSignal,
  rowsSignal,
  tempSessionsSignal,
  pinnedSignal,
  searchQuerySignal,
  selectAll,
  selectedIdSignal,
  selectionSignal,
  archivedSignal,
  sessionsSignal,
  showArchivedSignal,
  tabSignal,
  toggleGroupCollapsed,
  toggleSelected,
  viewSignal,
  workspaceResolvedSignal,
  worktreesSignal,
} from "../../model";
import { normalizeSearchText } from "../../../../../core/searchText";
import { isOtherProject } from "../../lib";
import {
  sendGetSessionDetail,
  sendResumeSession,
  sendViewTerminal,
} from "../../api";
import { ActionsBar } from "../components/ActionsBar";
import { Filters } from "../components/Filters";
import { GroupHeader } from "../components/GroupHeader";
import { ListHeader } from "../components/ListHeader";
import { SessionItem } from "../components/SessionItem";
import { SessionTabs } from "../components/SessionTabs";
import { buildFolderMenuItems, buildSessionMenuItems } from "../components/sessionMenu";

/**
 * Estimated row height for the virtualizer. VirtualList measures each rendered
 * row, so short group headers and taller session rows coexist without drift —
 * this only sizes the scrollbar before the first measure.
 */
const ITEM_HEIGHT = 64;

/** The one open context menu: a session row's, or a folder header's. */
type MenuState = { x: number; y: number } & ({ sessionId: string } | { folder: string });

/** What an empty list means depends on why it is empty. */
function EmptyList() {
  if (searchQuerySignal.value) {
    const elsewhere = otherProjectMatchesSignal.value;
    return (
      <EmptyState
        icon="search-slash"
        title="No matching sessions"
        description={
          elsewhere > 0
            ? "Nothing matches in this project, but other projects have matches."
            : "Try fewer or different words."
        }
      >
        {elsewhere > 0 ? (
          <Button
            variant="primary"
            onClick={() => {
              filterProjectSignal.value = "all";
            }}
          >
            Search all projects
          </Button>
        ) : null}
        <Button onClick={() => applySearchQuery("")}>Clear search</Button>
      </EmptyState>
    );
  }
  if (showArchivedSignal.value) {
    return (
      <EmptyState
        icon="archive"
        title="Nothing archived"
        description="Right-click a session and choose Archive to move it out of the way."
      />
    );
  }
  if (tabSignal.value === "saved") {
    return (
      <EmptyState
        icon="pin"
        title="Nothing saved yet"
        description="Right-click a session to pin it or move it to a folder. It will stay here."
      />
    );
  }
  return (
    <EmptyState
      icon="inbox"
      title="No sessions yet"
      description="Start a new Claude Code session — your history will appear here."
    />
  );
}

export function ListView() {
  const filtered = filteredSignal.value;
  const total = filtered.length;
  const pinned = pinnedSignal.value;
  const selectedId = selectedIdSignal.value;
  const selection = selectionSignal.value;
  const bulk = bulkModeSignal.value;
  const query = searchQuerySignal.value;
  const searching = query !== "";
  // Hits for an older query stay around until the new ones land; not their lines.
  const matchLines = fullTextSignal.value.query === query ? fullTextSignal.value.lines : {};
  const folders = foldersSignal.value;
  const allProjects = filterProjectSignal.value === "all";
  const openTerminals = openTerminalsSignal.value;
  const tempSessions = tempSessionsSignal.value;
  const otherAccounts = otherAccountsSignal.value;
  const archived = archivedSignal.value;
  const worktrees = worktreesSignal.value;
  const workspace = {
    currentProject: currentProjectSignal.value,
    repoRoot: currentRepoRootSignal.value,
    worktrees,
    workspaceResolved: workspaceResolvedSignal.value,
  };
  const [menu, setMenu] = useState<MenuState | null>(null);

  const rows = rowsSignal.value;

  // Bulk-mode keyboard shortcuts, scoped to bulk mode so they're inert
  // otherwise. Ignored when focus is in an input/textarea (verbatim v1 listView
  // guard) so the search field keeps native behaviour:
  //   - Ctrl/Cmd+A selects every visible session (native select-all elsewhere);
  //   - Escape exits bulk mode (clearing the selection) — the same dismiss-on-
  //     Escape gesture every other transient surface uses, applied to this
  //     transient mode for consistency.
  useEffect(() => {
    if (!bulk) return;
    const onKey = (e: KeyboardEvent): void => {
      const tag = (e.target as HTMLElement | null)?.tagName ?? "";
      const inField = tag === "INPUT" || tag === "TEXTAREA";
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
        if (inField) return;
        e.preventDefault();
        selectAll(filteredSignal.value.map((s) => s.id));
      } else if (e.key === "Escape") {
        if (inField) return;
        clearSelection();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [bulk]);

  const openDetail = (id: string): void => {
    selectedIdSignal.value = id;
    detailLoadingSignal.value = true;
    viewSignal.value = "detail";
    sendGetSessionDetail(id);
  };

  const resume = (id: string): void => {
    const s = sessionsSignal.value.find((x) => x.id === id);
    if (s) sendResumeSession(id, s.entrypoint, s.projectPath);
  };

  const view = (id: string): void => {
    sendViewTerminal(id);
  };

  const onToggleSelect = (id: string): void => {
    toggleSelected(id);
  };

  const openMenu = (id: string, x: number, y: number): void => {
    setMenu({ sessionId: id, x, y });
  };

  return (
    <div class="panel" id="listView">
      <ActionsBar />
      <Filters />
      <SessionTabs />
      <ListHeader totalCount={total} />
      {/* Rows, not the session count: Saved can hold only empty folders. */}
      {rows.length === 0 ? (
        <EmptyList />
      ) : (
        <VirtualList
          // Remount per list, so each tab opens at its top.
          key={`${tabSignal.value}:${showArchivedSignal.value}`}
          label="Sessions"
          class="list"
          items={rows}
          itemHeight={ITEM_HEIGHT}
          renderItem={(row) =>
            row.kind === "header" ? (
              <GroupHeader
                key={`h:${row.key}`}
                sectionKey={row.key}
                label={row.label}
                count={row.count}
                collapsed={row.collapsed}
                onToggle={toggleGroupCollapsed}
                onFolderMenu={
                  row.folder === undefined
                    ? undefined
                    : (x, y) => setMenu({ folder: row.folder!, x, y })
                }
              />
            ) : (
              <SessionItem
                key={row.key}
                session={row.session}
                isActive={row.session.id === selectedId}
                isPinned={pinned.has(row.session.id)}
                isSelected={selection.has(row.session.id)}
                bulkMode={bulk}
                hasOpenTerminal={openTerminals.has(row.session.id)}
                isTemp={tempSessions.has(row.session.id)}
                otherAccount={otherAccounts[row.session.id]}
                worktree={worktrees[row.session.id]}
                // Search also matches project names, so show the one that did.
                showProject={
                  allProjects ||
                  (searching && normalizeSearchText(row.session.project).includes(query))
                }
                match={
                  matchLines[row.session.id]
                    ? { line: matchLines[row.session.id], query }
                    : undefined
                }
                folder={searching ? folders.get(row.session.id) : undefined}
                isDiffProject={isOtherProject(row.session, workspace)}
                onSelect={openDetail}
                onResume={resume}
                onView={view}
                onToggleSelect={onToggleSelect}
                onContextMenu={openMenu}
              />
            )
          }
        />
      )}
      <ContextMenu
        open={menu !== null}
        x={menu?.x ?? 0}
        y={menu?.y ?? 0}
        items={
          !menu
            ? []
            : "folder" in menu
              ? buildFolderMenuItems(menu.folder)
              : buildSessionMenuItems(
                menu.sessionId,
                pinned.has(menu.sessionId),
                tempSessions.has(menu.sessionId),
                archived.has(menu.sessionId),
              )
        }
        onClose={() => setMenu(null)}
      />
    </div>
  );
}
