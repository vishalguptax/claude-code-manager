/**
 * Pure list-shaping helpers for the sessions feature. No JSX, no signal reads —
 * every function takes its inputs explicitly so it stays trivially unit-testable
 * and reusable across the model and ui segments.
 */
import type { Session, SessionGroup } from "../../types";

/**
 * Flatten the host's grouped session payload back into a flat array. The host
 * still groups by date for the legacy contract; the virtualized list wants a
 * single ordered array, so we concat the groups (which already arrive in
 * display order).
 */
export function flattenGroups(data: SessionGroup[]): Session[] {
  const out: Session[] = [];
  for (const g of data) out.push(...g.sessions);
  return out;
}

/**
 * A virtualized row is either a section header or a session.
 *
 * `key` identifies the section for collapsing and is distinct from `label`
 * because a folder may be named anything — including "Today". Date sections
 * key by their label, so collapse state persisted before folders existed
 * still applies; folders key as `folder:<name>`. `folder` is set only on a
 * folder's header, which is what makes that header offer folder actions.
 */
export type Row =
  | {
      kind: "header";
      key: string;
      label: string;
      count: number;
      collapsed: boolean;
      folder?: string;
    }
  /** `key` is unique in the list: a session both pinned and filed has two rows. */
  | { kind: "session"; key: string; session: Session };

const ACTIVE_LABEL = "Active";
const TODAY_LABEL = "Today";
const PINNED_LABEL = "Pinned";
const YESTERDAY_LABEL = "Yesterday";

/** Collapse key of a folder's section. See {@link Row}. */
export function folderKey(folder: string): string {
  return `folder:${folder}`;
}

/** Whole days from `ts`'s local calendar date back to `now`'s. Same day = 0. */
function dayDiff(ts: number, now: number): number {
  const a = new Date(ts);
  const b = new Date(now);
  const dayA = new Date(a.getFullYear(), a.getMonth(), a.getDate()).getTime();
  const dayB = new Date(b.getFullYear(), b.getMonth(), b.getDate()).getTime();
  // Divide the difference of two local midnights, so DST shifts (a 23- or
  // 25-hour day) still round to a whole day count.
  return Math.round((dayB - dayA) / 86400000);
}

/** "Sep 8" — month and day, no year. */
function monthDay(ts: number): string {
  return new Date(ts).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** Local midnight `n` days before `ts`. */
function midnightBefore(ts: number, n: number): number {
  const d = new Date(ts);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - n).getTime();
}

/** Last day covered by per-day sections; beyond this, sessions bucket by week. */
const DAY_TIER_DAYS = 7;
/** Last day covered by per-week sections; beyond this, sessions bucket by month. */
const WEEK_TIER_DAYS = 35;

/**
 * Section label for a session's last-activity time, on a three-tier ladder:
 *
 *   Today · Yesterday · "Mon, Sep 8"   (per day, back 7 days)
 *   "Sep 1 – Sep 7"                    (per week, back 5 weeks)
 *   "August 2026"                      (per month, older)
 *
 * The coarsening is deliberate. A per-day section for every active day reads
 * well for the current week — which is what you actually navigate — but a
 * corpus spanning months turns into a wall of headers, most of them holding a
 * single row. Recent days get precision; history gets compactness.
 *
 * `now` is injected rather than read from the clock so the buckets are
 * testable and one render pass can never straddle midnight.
 */
export function sessionDayLabel(ts: number, now: number = Date.now()): string {
  const diff = dayDiff(ts, now);
  if (diff <= 0) return TODAY_LABEL;
  if (diff === 1) return YESTERDAY_LABEL;
  if (diff < DAY_TIER_DAYS) {
    return new Date(ts).toLocaleDateString("en-US", {
      weekday: "short",
      month: "short",
      day: "numeric",
    });
  }
  if (diff < WEEK_TIER_DAYS) {
    // Week buckets are aligned to today, not to the calendar week: the tier
    // starts at DAY_TIER_DAYS, so bucket k spans days [7+7k, 13+7k]. Anchoring
    // to Sunday instead would make the first bucket a 1-to-7-day stub whose
    // length changed with the weekday you happened to open the panel on.
    const k = Math.floor((diff - DAY_TIER_DAYS) / 7);
    const newest = midnightBefore(now, DAY_TIER_DAYS + 7 * k);
    const oldest = midnightBefore(now, DAY_TIER_DAYS + 7 * k + 6);
    return `${monthDay(oldest)} – ${monthDay(newest)}`;
  }
  return new Date(ts).toLocaleDateString("en-US", { month: "long", year: "numeric" });
}

type AddSection = (label: string, group: readonly Session[], folder?: string) => void;

/**
 * Collects sections into rows. A collapsed section contributes its header
 * only — the header still reports the true count, so collapsing hides rows
 * without hiding information.
 */
function rowBuilder(collapsed: ReadonlySet<string>): { rows: Row[]; section: AddSection } {
  const rows: Row[] = [];
  const section: AddSection = (label, group, folder) => {
    const key = folder === undefined ? label : folderKey(folder);
    const isCollapsed = collapsed.has(key);
    rows.push({
      kind: "header",
      key,
      label,
      count: group.length,
      collapsed: isCollapsed,
      ...(folder === undefined ? {} : { folder }),
    });
    if (isCollapsed) return;
    for (const session of group) {
      rows.push({ kind: "session", key: `${key}/${session.id}`, session });
    }
  };
  return { rows, section };
}

/**
 * Rows for the Recent and All tabs: sections on the day/week/month ladder (see
 * {@link sessionDayLabel}). Pins and folders do not move a session here — they
 * have their own tab, so time is the only thing that decides where a row sits.
 *
 * `activeFirst` lifts running sessions into an Active section on top. Recent
 * wants that, being where you pick work back up; All is the plain history.
 *
 * `sessions` must be newest-first: labels then change monotonically, so one
 * pass emitting a section per run of equal labels keeps them in order.
 */
export function buildTimeRows(
  sessions: readonly Session[],
  activeFirst: boolean,
  collapsed: ReadonlySet<string> = new Set(),
  now: number = Date.now(),
): Row[] {
  const { rows, section } = rowBuilder(collapsed);
  const active = activeFirst ? sessions.filter((s) => s.isLive) : [];
  if (active.length > 0) section(ACTIVE_LABEL, active);

  let runLabel = "";
  let run: Session[] = [];
  for (const s of sessions) {
    if (activeFirst && s.isLive) continue;
    const label = sessionDayLabel(s.endTime, now);
    if (label !== runLabel) {
      if (run.length > 0) section(runLabel, run);
      runLabel = label;
      run = [];
    }
    run.push(s);
  }
  if (run.length > 0) section(runLabel, run);
  return rows;
}

/**
 * Rows for the Saved tab: Pinned, then every folder in `folderNames` order.
 *
 * A session both pinned and filed shows in both places. Each section answers
 * "what did I put here", and one that left a session out because it is also
 * somewhere else would look like it had lost it.
 *
 * An empty folder is listed, so one you just made is visible. A folder whose
 * sessions are all filtered out (another project's, usually) is not: folders
 * are shared by every project and would otherwise pile up here as empty rows.
 */
export function buildSavedRows(
  sessions: readonly Session[],
  pinned: ReadonlySet<string>,
  folders: ReadonlyMap<string, string>,
  folderNames: readonly string[],
  collapsed: ReadonlySet<string> = new Set(),
): Row[] {
  const { rows, section } = rowBuilder(collapsed);
  const pinnedRows = sessions.filter((s) => pinned.has(s.id));
  if (pinnedRows.length > 0) section(PINNED_LABEL, pinnedRows);

  const inUse = new Set(folders.values());
  for (const name of folderNames) {
    const group = sessions.filter((s) => folders.get(s.id) === name);
    if (group.length > 0 || !inUse.has(name)) section(name, group, name);
  }
  return rows;
}
