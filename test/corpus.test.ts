import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkCorpus, recordDrift } from "../src";

// A synthetic home directory: every store holds handcrafted records only.
let home: string;
let state: string;

beforeAll(() => {
  home = mkdtempSync(join(process.env.TEST_TMPDIR ?? tmpdir(), "ass-home-"));
  state = mkdtempSync(join(process.env.TEST_TMPDIR ?? tmpdir(), "ass-state-"));

  const proj = join(home, ".claude", "projects", "-demo");
  mkdirSync(proj, { recursive: true });
  const user = { type: "user", uuid: "u1", timestamp: "t", sessionId: "s", version: "9.9.9", message: { role: "user", content: [{ type: "text", text: "hi" }] } };
  const asst = { type: "assistant", uuid: "u2", timestamp: "t", sessionId: "s", version: "9.9.9", message: { content: [{ type: "text", text: "yo", extra: 1 }] }, newField: true };
  writeFileSync(join(proj, "s.jsonl"), [user, asst, { type: "summary" }].map((o) => JSON.stringify(o)).join("\n") + "\n{\"truncated");

  const cx = join(home, ".codex", "sessions", "2026", "01", "01");
  mkdirSync(cx, { recursive: true });
  writeFileSync(join(cx, "rollout-x.jsonl"), [
    { type: "session_meta", timestamp: "t", payload: { cli_version: "0.1.0" } },
    { type: "response_item", timestamp: "t", payload: {} },
    { type: "brand_new_kind", timestamp: "t", payload: {} },
  ].map((o) => JSON.stringify(o)).join("\n"));

  const archived = join(home, ".codex", "archived_sessions");
  mkdirSync(archived, { recursive: true });
  writeFileSync(join(archived, "rollout-y.jsonl"), JSON.stringify({ type: "realtime_item", timestamp: "t", payload: {} }));

  for (const root of [join(home, ".gemini", "antigravity-cli"), join(home, ".t3", "userdata", "providers", "antigravity", "i", "antigravity-acp")]) {
    const logs = join(root, "brain", "c", ".system_generated", "logs");
    mkdirSync(join(logs, "chunks"), { recursive: true });
    const base = { source: "MODEL", status: "DONE", created_at: "t" };
    const lines = [
      { ...base, step_index: 1, type: "PLANNER_RESPONSE", content: "hi", tool_calls: [] },
      { ...base, step_index: 2, type: "VIEW_FILE", surprise: 1 },
    ].map((o) => JSON.stringify(o)).join("\n");
    // The other copies of the same steps must not be counted again.
    for (const f of ["transcript_full.jsonl", "transcript.jsonl", "chunks/0.jsonl"]) writeFileSync(join(logs, f), lines);
  }

  const cur = join(home, ".cursor", "chats", "h", "a");
  mkdirSync(cur, { recursive: true });
  const db = new Database(join(cur, "store.db"));
  db.exec("create table meta (key text, value text); create table blobs (id text, data blob)");
  db.query("insert into meta values ('0', ?)").run(Buffer.from(JSON.stringify({ agentId: "a", name: "n" })).toString("hex"));
  db.query("insert into blobs values ('1', ?)").run(Buffer.from(JSON.stringify({ role: "user", content: "hi" })));
  db.query("insert into blobs values ('2', ?)").run(Buffer.from(JSON.stringify({ queue: [] })));
  db.query("insert into blobs values ('3', ?)").run(Buffer.from([0x0a, 0x01]));
  db.close();

  const oc = join(home, ".local", "share", "opencode");
  mkdirSync(oc, { recursive: true });
  const odb = new Database(join(oc, "opencode.db"));
  odb.exec("create table session (id text, title text, version text, cost real)");
  odb.query("insert into session values ('s1', 't', '1.0', 0.5)").run();
  odb.close();
});

afterAll(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(state, { recursive: true, force: true });
});

describe("checkCorpus", () => {
  test("walks every source and reports only names, types and counts", () => {
    const r = checkCorpus({ home });
    expect(r.records).toEqual({ "claude": 3, "claude.block": 2, "codex": 4, "antigravity": 4, "cursor.meta": 1, "cursor.blob": 1, "opencode.session": 1 });
    expect(r.nonMessageBlobs).toBe(1);
    const got = r.violations.map((v) => `${v.cli}|${v.record}|${v.field}|${v.kind}|${v.count}|${v.versions.join(",")}`);
    expect(got).toEqual([
      "claude|assistant|newField|unknown-field|1|9.9.9",
      "claude.block|text|extra|unknown-field|1|9.9.9",
      "codex|brand_new_kind|type|unknown-record|1|0.1.0",
      "antigravity|VIEW_FILE|surprise|unknown-field|2|",
    ]);
    expect(JSON.stringify(r)).not.toContain("hi");
  });

  test("only and limit", () => {
    expect(Object.keys(checkCorpus({ home, only: "codex" }).records)).toEqual(["codex"]);
    expect(checkCorpus({ home, only: "cursor", limit: 1 }).totalRecords).toBe(2);
  });
});

describe("recordDrift", () => {
  test("records appearance once and disappearance later", () => {
    const first = recordDrift(checkCorpus({ home }), state, new Date("2026-01-01T00:00:00Z"));
    expect(first.added.length).toBe(4);
    const again = recordDrift(checkCorpus({ home }), state, new Date("2026-01-02T00:00:00Z"));
    expect(again.added.length).toBe(0);
    expect(again.open.every((v) => v.firstSeen === "2026-01-01" && v.lastSeen === "2026-01-02")).toBe(true);

    const gone = recordDrift({ totalRecords: 0, records: {}, nonMessageBlobs: 0, violations: [] }, state, new Date("2026-01-03T00:00:00Z"));
    expect(gone.removed.length).toBe(4);
    const events = readFileSync(join(state, "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(events.map((e) => e.event)).toEqual(["appeared", "appeared", "appeared", "appeared", "gone", "gone", "gone", "gone"]);
    expect(events.some((e) => "examples" in e)).toBe(false);
    expect(readFileSync(join(state, "drift.md"), "utf8")).toContain("Gone this run");
  });
});
