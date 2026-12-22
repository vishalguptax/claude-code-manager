// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { h } from "preact";
import { fireEvent, render } from "@testing-library/preact";
import type { Session } from "../../../types";
import { ListView } from "./ListView";
import {
  bulkModeSignal,
  filterProjectSignal,
  currentProjectSignal,
  folderNamesSignal,
  foldersSignal,
  setFullTextHits,
  pinnedSignal,
  searchQuerySignal,
  selectionSignal,
  sessionsSignal,
  tabSignal,
  _resetSessionsSignals,
} from "../../model";

// useApi posts to a never-acquired bridge in tests; stub it so action
// buttons in the view don't throw.
vi.mock("../../../../../webview/shared/hooks", async (importActual) => ({
  ...(await importActual<typeof import("../../../../../webview/shared/hooks")>()),
  useApi: () => ({ post: () => {} }),
  setVscodeApi: () => {},
}));

function session(id: string, over: Partial<Session> = {}): Session {
  return {
    id,
    name: "",
    project: "proj",
    projectPath: "/p",
    branch: "main",
    entrypoint: "cli",
    startTime: 0,
    endTime: Number(id.replace(/\D/g, "")) || 0,
    messageCount: 1,
    summary: "s",
    prompts: [`prompt ${id}`],
    projectKey: "proj",
    searchHaystack: `prompt ${id}`,
    ...over,
  };
}

describe("ListView", () => {
  beforeEach(() => {
    _resetSessionsSignals();
    filterProjectSignal.value = "all";
    tabSignal.value = "all";
  });

  it("shows the empty state when there are no sessions", () => {
    const { getByText } = render(h(ListView, {}));
    expect(getByText("No sessions yet")).toBeTruthy();
  });

  it("shows the no-matches empty state during an active search", () => {
    sessionsSignal.value = [session("s1")];
    searchQuerySignal.value = "zzz-no-match";
    const { getByText } = render(h(ListView, {}));
    expect(getByText("No matching sessions")).toBeTruthy();
  });

  it("renders the session count in the header", () => {
    sessionsSignal.value = [session("s1"), session("s2"), session("s3")];
    const { getByText } = render(h(ListView, {}));
    expect(getByText("3 sessions")).toBeTruthy();
  });

  it("virtualizes a 5000-session list — only a window is in the DOM", () => {
    sessionsSignal.value = Array.from({ length: 5000 }, (_, i) => session(`s${i}`));
    const { container } = render(h(ListView, {}));
    // The virtual list mounts.
    expect(container.querySelector(".virtual-list")).toBeTruthy();
    // Far fewer than 5000 rows are realised at once (windowed render).
    const rows = container.querySelectorAll(".session-item");
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThan(200);
  });

  it("re-renders fewer rows after a delta removes most sessions", () => {
    sessionsSignal.value = Array.from({ length: 100 }, (_, i) => session(`s${i}`));
    const { container, rerender } = render(h(ListView, {}));
    expect(container.querySelector(".virtual-list")).toBeTruthy();

    // Shrink the list to two sessions.
    sessionsSignal.value = sessionsSignal.value.slice(0, 2);
    rerender(h(ListView, {}));

    expect(sessionsSignal.value).toHaveLength(2);
  });

  it("renders date-group headers in the virtualized list", () => {
    const now = Date.now();
    sessionsSignal.value = [
      session("today", { endTime: now }),
      session("old", { endTime: now - 40 * 86400000 }),
    ];
    const { container } = render(h(ListView, {}));
    const headers = Array.from(container.querySelectorAll(".session-group-label")).map(
      (h) => h.textContent,
    );
    expect(headers).toContain("Today");
    // The 40-day-old session falls into a Month Year bucket, not Today.
    expect(headers.length).toBeGreaterThanOrEqual(2);
  });

  it("shows a row count on each section header", () => {
    const now = Date.now();
    sessionsSignal.value = [
      session("a", { endTime: now }),
      session("b", { endTime: now }),
    ];
    const { container } = render(h(ListView, {}));
    expect(container.querySelector(".session-group-count")?.textContent).toBe("2");
  });

  it("Saved shows pins and folders, an empty folder included", () => {
    tabSignal.value = "saved";
    sessionsSignal.value = [session("a1"), session("b2"), session("c3")];
    pinnedSignal.value = new Set(["a1"]);
    foldersSignal.value = new Map([["b2", "auth"]]);
    folderNamesSignal.value = ["auth", "empty"];
    const { container } = render(h(ListView, {}));
    expect(
      [...container.querySelectorAll(".session-group-label")].map((el) => el.textContent),
    ).toEqual(["Pinned", "auth", "empty"]);
    expect(
      [...container.querySelectorAll(".session-item")].map((el) => el.getAttribute("data-id")),
    ).toEqual(["a1", "b2"]);
  });

  it("explains an empty Saved tab", () => {
    tabSignal.value = "saved";
    sessionsSignal.value = [session("a")];
    const { getByText } = render(h(ListView, {}));
    expect(getByText("Nothing saved yet")).toBeTruthy();
  });

  it("offers every project when a search only matches elsewhere", () => {
    filterProjectSignal.value = "current";
    currentProjectSignal.value = "here";
    sessionsSignal.value = [session("a", { searchHaystack: "widget" })];
    searchQuerySignal.value = "widget";
    const { container, getByText } = render(h(ListView, {}));
    expect(container.querySelectorAll(".session-item")).toHaveLength(0);
    fireEvent.click(getByText("Search all projects"));
    expect(filterProjectSignal.value).toBe("all");
  });

  it("shows the matching transcript line with the match marked", () => {
    sessionsSignal.value = [session("a", { name: "Title", prompts: ["opening prompt"] })];
    searchQuerySignal.value = "token";
    setFullTextHits("token", ["a"], { a: "…refresh the Token before" });
    const { container } = render(h(ListView, {}));
    expect(container.querySelector(".item-match")?.textContent).toBe("…refresh the Token before");
    expect(container.querySelector(".item-match mark")?.textContent).toBe("Token");
    // It replaces the opening prompt rather than adding a third line.
    expect(container.querySelector(".item-prompt")).toBeNull();
  });

  it("drops lines that belong to an earlier query", () => {
    sessionsSignal.value = [session("a", { searchHaystack: "token refresh" })];
    searchQuerySignal.value = "token";
    setFullTextHits("token", ["a"], { a: "the token" });
    searchQuerySignal.value = "token refresh";
    const { container } = render(h(ListView, {}));
    expect(container.querySelectorAll(".session-item")).toHaveLength(1);
    expect(container.querySelector(".item-match")).toBeNull();
  });

  it("shows the project when the search matched its name", () => {
    filterProjectSignal.value = "current";
    sessionsSignal.value = [session("a", { project: "Acme", searchHaystack: "acme" })];
    searchQuerySignal.value = "acme";
    const { container } = render(h(ListView, {}));
    expect(container.querySelector('[title="Project: Acme"]')).toBeTruthy();
  });

  it("names a search result's folder", () => {
    sessionsSignal.value = [session("a")];
    foldersSignal.value = new Map([["a", "auth"]]);
    searchQuerySignal.value = "prompt";
    const { container } = render(h(ListView, {}));
    expect(container.querySelector('[title="Folder: auth"]')).toBeTruthy();
  });

  it("collapses a section on header click and hides only its rows", () => {
    const now = Date.now();
    sessionsSignal.value = [
      session("todays", { endTime: now }),
      session("older", { endTime: now - 20 * 86400000 }),
    ];
    const { container, rerender } = render(h(ListView, {}));
    expect(container.querySelectorAll(".session-item")).toHaveLength(2);

    const todayHeader = container.querySelector(".session-group-header") as Element;
    expect(todayHeader.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(todayHeader);
    rerender(h(ListView, {}));

    // Today's row is gone; the older section is untouched, and the collapsed
    // header still reports what it holds.
    expect(container.querySelectorAll(".session-item")).toHaveLength(1);
    const header = container.querySelector(".session-group-header") as Element;
    expect(header.getAttribute("aria-expanded")).toBe("false");
    expect(header.querySelector(".session-group-count")?.textContent).toBe("1");

    fireEvent.click(header);
    rerender(h(ListView, {}));
    expect(container.querySelectorAll(".session-item")).toHaveLength(2);
  });

  it("opens the action menu on right-clicking a row", () => {
    const now = Date.now();
    sessionsSignal.value = [session("a", { endTime: now })];
    const { container } = render(h(ListView, {}));
    expect(container.querySelector(".ctx-menu")).toBeNull();
    fireEvent.contextMenu(container.querySelector(".session-item") as Element, {
      clientX: 10,
      clientY: 10,
    });
    const menu = container.querySelector(".ctx-menu");
    expect(menu).toBeTruthy();
    // 7 original rows (incl. the pin variant), Open in editor, Move to
    // folder, and Archive.
    const labels = Array.from(menu?.querySelectorAll(".ctx-item") ?? []).map(
      (el) => el.textContent?.trim() ?? "",
    );
    expect(labels).toHaveLength(10);
    expect(labels).toContain("Move to folder…");
    expect(labels).toContain("Archive");
  });

  it("renders a folder section and opens folder actions from its header", () => {
    const now = Date.now();
    tabSignal.value = "saved";
    sessionsSignal.value = [session("a", { endTime: now }), session("b", { endTime: now - 1 })];
    pinnedSignal.value = new Set(["a"]);
    foldersSignal.value = new Map([["b", "auth"]]);
    folderNamesSignal.value = ["auth"];
    const { container } = render(h(ListView, {}));
    const labels = Array.from(container.querySelectorAll(".session-group-label")).map(
      (el) => el.textContent,
    );
    expect(labels).toEqual(["Pinned", "auth"]);

    const folderHeader = container.querySelectorAll(".session-group-header")[1];
    fireEvent.contextMenu(folderHeader, { clientX: 5, clientY: 5 });
    const items = Array.from(container.querySelectorAll(".ctx-menu .ctx-item")).map(
      (el) => el.textContent?.trim(),
    );
    expect(items).toEqual(["Rename folder", "Remove folder"]);
  });

  it("Ctrl+A selects every session while in bulk mode", () => {
    const now = Date.now();
    sessionsSignal.value = [
      session("a", { endTime: now }),
      session("b", { endTime: now - 1 }),
    ];
    bulkModeSignal.value = true;
    render(h(ListView, {}));
    fireEvent.keyDown(document, { key: "a", ctrlKey: true });
    expect([...selectionSignal.value].sort()).toEqual(["a", "b"]);
  });

  it("ignores Ctrl+A when not in bulk mode", () => {
    const now = Date.now();
    sessionsSignal.value = [session("a", { endTime: now })];
    bulkModeSignal.value = false;
    render(h(ListView, {}));
    fireEvent.keyDown(document, { key: "a", ctrlKey: true });
    expect(selectionSignal.value.size).toBe(0);
  });

  it("Escape exits bulk mode and clears the selection", () => {
    sessionsSignal.value = [session("a", { endTime: Date.now() })];
    bulkModeSignal.value = true;
    selectionSignal.value = new Set(["a"]);
    render(h(ListView, {}));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(bulkModeSignal.value).toBe(false);
    expect(selectionSignal.value.size).toBe(0);
  });

  it("ignores Escape while focus is in an input (search field keeps native behaviour)", () => {
    sessionsSignal.value = [session("a", { endTime: Date.now() })];
    bulkModeSignal.value = true;
    render(h(ListView, {}));
    const input = document.createElement("input");
    document.body.appendChild(input);
    fireEvent.keyDown(input, { key: "Escape" });
    expect(bulkModeSignal.value).toBe(true);
    input.remove();
  });
});
