/** `owner` contract: a session carries the last account its transcript names. */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

const { CLAUDE_DIR, HISTORY_FILE, PROJECTS_DIR, SESSIONS_DIR } = vi.hoisted(() => {
  const _path = require("path") as typeof import("path");
  const _os = require("os") as typeof import("os");
  const dir = _path.join(_os.tmpdir(), ".claude-test-history-owner");
  return {
    CLAUDE_DIR: dir,
    HISTORY_FILE: _path.join(dir, "history.jsonl"),
    PROJECTS_DIR: _path.join(dir, "projects"),
    SESSIONS_DIR: _path.join(dir, "sessions"),
  };
});

vi.mock("../../../core/config", () => ({
  HISTORY_FILE,
  PROJECTS_DIR,
  SESSIONS_DIR,
  SESSION_META_READ_BYTES: 4096,
}));

import { parseSessions, clearOrphanCache } from "../historyParser";
import { clearMetaCaches } from "../metaParser";
import { clearPendingCache } from "../liveSessions";

const PROJECT_SLUG = "-Users-tester-project";
const SESSION_ID = "11111111-2222-3333-4444-555555555555";

function transcriptPath(id: string = SESSION_ID): string {
  return path.join(PROJECTS_DIR, PROJECT_SLUG, `${id}.jsonl`);
}

function line(entry: Record<string, unknown>): string {
  return JSON.stringify(entry) + "\n";
}

beforeEach(() => {
  fs.rmSync(CLAUDE_DIR, { recursive: true, force: true });
  fs.mkdirSync(path.join(PROJECTS_DIR, PROJECT_SLUG), { recursive: true });
  fs.mkdirSync(SESSIONS_DIR, { recursive: true });
  clearOrphanCache();
  clearMetaCaches();
  clearPendingCache();
});

afterEach(() => {
  fs.rmSync(CLAUDE_DIR, { recursive: true, force: true });
  clearOrphanCache();
  clearMetaCaches();
  clearPendingCache();
});

const user = line({
  type: "user",
  cwd: "/Users/tester/project",
  message: { role: "user", content: "rewrite the parser" },
  timestamp: "2026-01-01T00:00:00.000Z",
});

const owner = (accountUuid: string): string =>
  line({ type: "session-owner", accountUuid, organizationUuid: "org", sessionId: SESSION_ID, via: "login" });
const prompt = line({
  type: "user",
  cwd: "/Users/tester/project",
  timestamp: "2026-12-01T00:00:00.000Z",
  message: { role: "user", content: "hello" },
});

function addHistory(): void {
  fs.writeFileSync(
    HISTORY_FILE,
    line({ sessionId: SESSION_ID, display: "hello", timestamp: 1, project: "/Users/tester/project" }),
  );
}

describe.each([
  ["transcript-only", () => {}],
  ["history-backed", addHistory],
])("session owner — %s session", (_kind, arrange) => {
  beforeEach(arrange);

  it("takes the last record, since continuing on another account moves the session", () => {
    fs.writeFileSync(transcriptPath(), owner("first") + prompt + owner("second"));
    expect(parseSessions()[0].owner).toEqual({ accountUuid: "second", organizationUuid: "org" });
  });

  it("finds a record past the head window of a long transcript", () => {
    const filler = line({ type: "progress", text: "x".repeat(400 * 1024) });
    fs.writeFileSync(transcriptPath(), owner("first") + prompt + filler + owner("second") + prompt);
    expect(parseSessions()[0].owner?.accountUuid).toBe("second");
  });

  it("is absent on transcripts older than the record", () => {
    fs.writeFileSync(transcriptPath(), prompt);
    expect(parseSessions()[0]).not.toHaveProperty("owner");
  });
});
