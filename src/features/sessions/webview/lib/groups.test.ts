import { describe, expect, it } from "vitest";
import type { Session, SessionGroup } from "../../types";
import { type Row, buildSavedRows, buildTimeRows, flattenGroups, sessionDayLabel } from "./groups";

function session(id: string, over: Partial<Session> = {}): Session {
  return {
    id,
    name: "",
    project: "proj",
    projectPath: "/p",
    branch: "main",
    entrypoint: "cli",
    startTime: 0,
    endTime: 0,
    messageCount: 1,
    summary: "s",
    prompts: [`prompt ${id}`],
    projectKey: "proj",
    searchHaystack: `prompt ${id}`,
    ...over,
  };
}

describe("flattenGroups", () => {
  it("concatenates grouped sessions in display order", () => {
    const groups: SessionGroup[] = [
      { label: "Today", sessions: [session("a"), session("b")] },
      { label: "Yesterday", sessions: [session("c")] },
    ];
    expect(flattenGroups(groups).map((s) => s.id)).toEqual(["a", "b", "c"]);
  });

  it("returns an empty array for no groups", () => {
    expect(flattenGroups([])).toEqual([]);
  });
});

describe("sessionDayLabel", () => {
  // Fixed clock: Wed 2026-09-09 15:00 local. Every expectation below is
  // relative to it, so the ladder is asserted without depending on the day
  // the suite happens to run.
  const NOW = new Date(2026, 8, 9, 15, 0, 0).getTime();
  const daysAgo = (n: number, hour = 12): number =>
    new Date(2026, 8, 9 - n, hour, 0, 0).getTime();

  it("labels today and yesterday", () => {
    expect(sessionDayLabel(daysAgo(0), NOW)).toBe("Today");
    expect(sessionDayLabel(daysAgo(1), NOW)).toBe("Yesterday");
  });

  it("counts calendar days, not elapsed hours", () => {
    // 00:30 today is under an hour old at 15:00 only in elapsed terms; what
    // matters is that it falls on today's date.
    expect(sessionDayLabel(daysAgo(0, 0), NOW)).toBe("Today");
    // 23:30 yesterday is ~15h old — still Yesterday, never Today.
    expect(sessionDayLabel(daysAgo(1, 23), NOW)).toBe("Yesterday");
  });

  it("treats a future timestamp as today rather than an unlabelled bucket", () => {
    // Clock skew between the host writing the transcript and the webview
    // rendering it must not produce a negative-day label.
    expect(sessionDayLabel(NOW + 3600_000, NOW)).toBe("Today");
  });

  it("names each of the remaining days in the last week", () => {
    expect(sessionDayLabel(daysAgo(2), NOW)).toBe("Mon, Sep 7");
    expect(sessionDayLabel(daysAgo(6), NOW)).toBe("Thu, Sep 3");
  });

  it("buckets the next five weeks into ranges aligned to today", () => {
    // Day 7 opens the first week bucket, which spans days 7..13.
    expect(sessionDayLabel(daysAgo(7), NOW)).toBe("Aug 27 – Sep 2");
    expect(sessionDayLabel(daysAgo(13), NOW)).toBe("Aug 27 – Sep 2");
    // Day 14 opens the second.
    expect(sessionDayLabel(daysAgo(14), NOW)).toBe("Aug 20 – Aug 26");
  });

  it("falls back to month and year past the week tier", () => {
    expect(sessionDayLabel(daysAgo(35), NOW)).toBe("August 2026");
    expect(sessionDayLabel(daysAgo(400), NOW)).toBe("August 2025");
  });

  it("produces labels in recency order for a descending timeline", () => {
    // buildTimeRows relies on labels changing monotonically as it walks a
    // newest-first list; a bucket that reappeared later would split a section.
    const seen: string[] = [];
    for (let d = 0; d <= 40; d++) {
      const label = sessionDayLabel(daysAgo(d), NOW);
      if (label !== seen[seen.length - 1]) seen.push(label);
    }
    expect(new Set(seen).size).toBe(seen.length);
  });
});

const NOW = new Date(2026, 8, 9, 15, 0, 0).getTime();
const daysAgo = (n: number): number => new Date(2026, 8, 9 - n, 12, 0, 0).getTime();
const at = (id: string, days: number, over: Partial<Session> = {}): Session =>
  session(id, { endTime: daysAgo(days), ...over });
const labels = (rows: Row[]): string[] => rows.flatMap((r) => (r.kind === "header" ? [r.label] : []));
const ids = (rows: Row[]): string[] => rows.flatMap((r) => (r.kind === "session" ? [r.session.id] : []));

describe("buildTimeRows", () => {
  const rowsOf = (list: Session[], activeFirst = false, collapsed = new Set<string>()): Row[] =>
    buildTimeRows(list, activeFirst, collapsed, NOW);

  it("gives each recent day its own section, with a count", () => {
    const rows = rowsOf([at("a", 0), at("b", 0), at("c", 1), at("d", 2), at("e", 3)]);
    expect(labels(rows)).toEqual(["Today", "Yesterday", "Mon, Sep 7", "Sun, Sep 6"]);
    expect(rows[0]).toMatchObject({ label: "Today", count: 2 });
    expect(ids(rows)).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("lifts running sessions into Active when asked, once each", () => {
    const rows = rowsOf([at("a", 0), at("live", 1, { isLive: true }), at("c", 2)], true);
    expect(labels(rows)).toEqual(["Active", "Today", "Mon, Sep 7"]);
    expect(ids(rows)).toEqual(["live", "a", "c"]);
  });

  it("otherwise leaves a running session under its date", () => {
    const rows = rowsOf([at("a", 0), at("live", 1, { isLive: true })]);
    expect(labels(rows)).toEqual(["Today", "Yesterday"]);
  });

  it("collapses one section, keeping its header and count", () => {
    const rows = rowsOf([at("a", 0), at("b", 1), at("c", 2)], false, new Set(["Yesterday"]));
    expect(labels(rows)).toEqual(["Today", "Yesterday", "Mon, Sep 7"]);
    expect(ids(rows)).toEqual(["a", "c"]);
    expect(rows[2]).toMatchObject({ count: 1, collapsed: true });
  });

  it("emits nothing for an empty list", () => {
    expect(rowsOf([], true)).toEqual([]);
  });
});

describe("buildSavedRows", () => {
  it("lists Pinned, then each folder in the given order", () => {
    const rows = buildSavedRows(
      [at("a", 0), at("p", 3), at("z", 9)],
      new Set(["p"]),
      new Map([
        ["a", "Alpha"],
        ["z", "zeta"],
      ]),
      ["Alpha", "zeta"],
    );
    expect(labels(rows)).toEqual(["Pinned", "Alpha", "zeta"]);
    expect(ids(rows)).toEqual(["p", "a", "z"]);
  });

  it("shows a pinned and filed session in both places, under distinct keys", () => {
    const rows = buildSavedRows([at("a", 0)], new Set(["a"]), new Map([["a", "Work"]]), ["Work"]);
    expect(ids(rows)).toEqual(["a", "a"]);
    expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length);
  });

  it("lists an empty folder but not one whose sessions are filtered out", () => {
    const rows = buildSavedRows([], new Set(), new Map([["elsewhere", "Other"]]), ["New", "Other"]);
    expect(rows).toEqual([
      { kind: "header", key: "folder:New", label: "New", count: 0, collapsed: false, folder: "New" },
    ]);
  });

  it("keys a folder named Pinned apart from the Pinned section", () => {
    const rows = buildSavedRows(
      [at("p", 0), at("f", 1)],
      new Set(["p"]),
      new Map([["f", "Pinned"]]),
      ["Pinned"],
      new Set(["Pinned"]),
    );
    expect(rows.filter((r) => r.kind === "header")).toMatchObject([
      { key: "Pinned", collapsed: true },
      { key: "folder:Pinned", collapsed: false, folder: "Pinned" },
    ]);
    expect(ids(rows)).toEqual(["f"]);
  });
});
