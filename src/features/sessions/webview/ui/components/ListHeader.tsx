/**
 * The strip above the session list. At rest it shows the session count, the
 * current tab's own action (New folder on Saved, the archive on All), a
 * collapse/expand-all toggle, the way into the sessions explorer, and a
 * "Select" toggle. While searching it counts matches and offers the ones the
 * project filter is hiding. In bulk mode it becomes a
 * toolbar with pin/unpin, folder, export, delete, and cancel actions scoped to the
 * current selection.
 */
import { useRef } from "preact/hooks";
import { useEdgeAutoScroll } from "../../../../../webview/shared/hooks";
import { Button, Icon } from "../../../../../webview/shared/ui";
import { cx } from "../../../../../webview/shared/lib";
import {
  sendBulkDeleteSessions,
  sendBulkExportSessions,
  sendBulkPinSessions,
  sendCreateFolder,
  sendMoveToFolder,
  sendOpenExplorer,
} from "../../api";
import {
  allGroupsCollapsed,
  archivedCountSignal,
  bulkModeSignal,
  filterProjectSignal,
  groupKeysSignal,
  setGroupsCollapsed,
  clearSelection,
  otherProjectMatchesSignal,
  pinnedSignal,
  searchQuerySignal,
  selectionSignal,
  setBulkMode,
  showArchivedSignal,
  tabSignal,
  toggleArchive,
} from "../../model";

export interface ListHeaderProps {
  totalCount: number;
}

/** "3 sessions", "1 match", "12 archived" — what the count is counting. */
function countLabel(n: number, searching: boolean, archive: boolean): string {
  if (searching) return `${n} ${n === 1 ? "match" : "matches"}`;
  if (archive) return `${n} archived`;
  return `${n} session${n === 1 ? "" : "s"}`;
}

export function ListHeader({ totalCount }: ListHeaderProps) {
  // In bulk mode this strip holds four actions and a count, and it scrolls
  // sideways with its scrollbar hidden — same problem the tab strip has.
  const stripRef = useRef<HTMLDivElement>(null);
  useEdgeAutoScroll(stripRef);
  const bulk = bulkModeSignal.value;
  const selection = selectionSignal.value;
  const pinned = pinnedSignal.value;
  const count = selection.size;

  if (!bulk) {
    const keys = groupKeysSignal.value;
    const allCollapsed = allGroupsCollapsed.value;
    const searching = searchQuerySignal.value !== "";
    const archive = showArchivedSignal.value;
    const tab = tabSignal.value;
    const elsewhere = otherProjectMatchesSignal.value;
    return (
      <div ref={stripRef} class="list-header" role="toolbar" aria-label="Session list header">
        <span class="list-header-label">
          {countLabel(totalCount, searching, archive)}
        </span>
        {/* With no matches at all, the empty state below makes this offer. */}
        {elsewhere > 0 && totalCount > 0 ? (
          <Button
            variant="ghost"
            title="Also show matches from other projects"
            onClick={() => {
              filterProjectSignal.value = "all";
            }}
          >
            +{elsewhere} elsewhere
          </Button>
        ) : null}
        {!searching && tab === "saved" ? (
          <Button
            variant="icon-outline"
            iconName="folder-plus"
            title="New folder"
            ariaLabel="New folder"
            onClick={() => sendCreateFolder()}
          />
        ) : null}
        {/* Archived rows leave the list entirely, so without a way back in they
            read as deleted. Kept while viewing an emptied archive: it is also
            the way out. */}
        {!searching && tab === "all" && (archive || archivedCountSignal.value > 0) ? (
          <Button
            variant="icon-outline"
            iconName={archive ? "archive-restore" : "archive"}
            title={
              archive
                ? "Back to all sessions"
                : `Show archived sessions (${archivedCountSignal.value})`
            }
            ariaLabel={archive ? "Back to all sessions" : "Show archived sessions"}
            onClick={toggleArchive}
          />
        ) : null}
        {/* Only offered when there is more than one section: with a single
            section the control does exactly what that section's own header
            already does, one row below. */}
        {/* Icon-only, deliberately. A label that swapped "Collapse" for "Expand"
            resized the button on every press and shoved Select sideways with
            it. The glyph already carries the direction — its chevrons converge
            to fold and diverge to unfold — and this is the form VS Code gives
            the same control in its own tree toolbars. */}
        {keys.length > 1 ? (
          <Button
            variant="icon-outline"
            iconName={allCollapsed ? "chevrons-up-down" : "chevrons-down-up"}
            title={allCollapsed ? "Expand all sections" : "Collapse all sections"}
            ariaLabel={allCollapsed ? "Expand all sections" : "Collapse all sections"}
            onClick={() => setGroupsCollapsed(keys, !allCollapsed)}
          />
        ) : null}
        {/* Here rather than in the view's title bar: the explorer is a sessions
            tool, so it belongs with the session list, not with the panel's
            global actions. */}
        <Button
          variant="icon-outline"
          iconName="folder-tree"
          title="Open the sessions explorer — folders, every session, and a preview, in an editor tab"
          ariaLabel="Open sessions explorer"
          onClick={() => sendOpenExplorer()}
        />
        <Button
          variant="outline"
          iconName="check"
          title="Enter bulk-select mode"
          onClick={() => setBulkMode(true)}
        >
          Select
        </Button>
      </div>
    );
  }

  let allPinned = count > 0;
  for (const id of selection) {
    if (!pinned.has(id)) {
      allPinned = false;
      break;
    }
  }
  const pinLabel = allPinned ? "Unpin" : "Pin";
  const pinIcon = allPinned ? "pin-off" : "pin";
  const ids = (): string[] => Array.from(selection);

  return (
    <div
      ref={stripRef}
      class={cx("list-header", "list-header-bulk")}
      role="toolbar"
      aria-label="Bulk actions"
    >
      <span class="list-header-label">{count} selected</span>
      <Button
        variant="ghost"
        class="bulk-btn"
        iconName={pinIcon}
        disabled={count === 0}
        onClick={() => count > 0 && sendBulkPinSessions(ids(), !allPinned)}
      >
        {pinLabel}
      </Button>
      <Button
        variant="ghost"
        class="bulk-btn"
        iconName="folder"
        disabled={count === 0}
        onClick={() => count > 0 && sendMoveToFolder(ids())}
      >
        Folder
      </Button>
      <Button
        variant="ghost"
        class="bulk-btn"
        iconName="download"
        disabled={count === 0}
        onClick={() => count > 0 && sendBulkExportSessions(ids())}
      >
        Export
      </Button>
      <Button
        variant="ghost"
        class="bulk-btn bulk-btn--danger"
        iconName="trash-2"
        disabled={count === 0}
        onClick={() => count > 0 && sendBulkDeleteSessions(ids())}
      >
        Delete
      </Button>
      <Button
        variant="ghost"
        class="bulk-btn"
        iconName="x"
        title="Exit bulk mode"
        onClick={() => clearSelection()}
      >
        Cancel
      </Button>
    </div>
  );
}
