/**
 * The session list's tabs. Disabled while searching, because a search covers
 * every tab: an active tab above its results would claim they came from there.
 */
import { Segmented, type SegmentedOption } from "../../../../../webview/shared/ui";
import { type SessionTab, searchQuerySignal, selectTab, tabSignal } from "../../model";

const TABS: SegmentedOption<SessionTab>[] = [
  { value: "recent", label: "Recent", title: "Running sessions, then your 20 latest" },
  { value: "saved", label: "Saved", title: "Pinned sessions and your folders" },
  { value: "all", label: "All", title: "Every session, by date" },
];

export function SessionTabs() {
  return (
    <div class="session-tabs">
      <Segmented
        ariaLabel="Session list"
        value={tabSignal.value}
        options={TABS}
        onChange={selectTab}
        disabled={searchQuerySignal.value !== ""}
      />
    </div>
  );
}
