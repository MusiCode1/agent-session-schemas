import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkCorpus, recordDrift, type CheckReport } from "../src";
import { minimal } from "./sample";

const EMPTY: CheckReport = { totalRecords: 0, records: {}, nonMessageBlobs: 0, violations: [], unreadable: [], stores: {}, layouts: {}, recent: {}, partial: false };

// A synthetic home directory: every store holds handcrafted records only.
let home: string;
let state: string;

beforeAll(() => {
  home = mkdtempSync(join(process.env.TEST_TMPDIR ?? tmpdir(), "ass-home-"));
  state = mkdtempSync(join(process.env.TEST_TMPDIR ?? tmpdir(), "ass-state-"));

  const proj = join(home, ".claude", "projects", "-demo");
  mkdirSync(proj, { recursive: true });
  const user = { type: "user", uuid: "u1", timestamp: "t", sessionId: "s", version: "9.9.9", message: { role: "user", content: [{ type: "text", text: "s3cr3t" }] } };
  const asst = { type: "assistant", uuid: "u2", timestamp: "t", sessionId: "s", version: "9.9.9", message: { ...minimal("claude.message", "assistant"), usage: { ...minimal("claude.usage"), new_tokens: 1 }, content: [{ type: "text", text: "yo", extra: 1 }] }, newField: true };
  writeFileSync(join(proj, "s.jsonl"), [user, asst, { type: "summary" }].map((o) => JSON.stringify(o)).join("\n") + "\n{\"truncated");

  const payload = (kind: string) => { const { envelope: _e, ...rest } = minimal("codex.payload", kind); return rest; };
  const cx = join(home, ".codex", "sessions", "2026", "01", "01");
  mkdirSync(cx, { recursive: true });
  writeFileSync(join(cx, "rollout-x.jsonl"), [
    { type: "session_meta", timestamp: "t", payload: { ...payload("session_meta"), cli_version: "0.1.0" } },
    { type: "response_item", timestamp: "t", payload: { ...minimal("codex.response_item", "message"), content: [{ type: "output_smell" }] } },
    { type: "event_msg", timestamp: "t", payload: { ...minimal("codex.event_msg", "item_completed"), item: { ...minimal("codex.item", "Reasoning"), mood: 1 } } },
    { type: "brand_new_kind", timestamp: "t", payload: {} },
  ].map((o) => JSON.stringify(o)).join("\n"));

  const archived = join(home, ".codex", "archived_sessions");
  mkdirSync(archived, { recursive: true });
  writeFileSync(join(archived, "rollout-y.jsonl"), JSON.stringify({ type: "realtime_item", timestamp: "t", payload: minimal("codex.realtime_item", "transcript_segment") }));

  for (const root of [join(home, ".gemini", "antigravity-cli"), join(home, ".t3", "userdata", "providers", "antigravity", "i", "antigravity-acp")]) {
    const logs = join(root, "brain", "c", ".system_generated", "logs");
    mkdirSync(join(logs, "chunks"), { recursive: true });
    const base = { source: "MODEL", status: "DONE", created_at: "t" };
    const lines = [
      { ...base, step_index: 1, type: "PLANNER_RESPONSE", content: "s3cr3t", tool_calls: [] },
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
  db.query("insert into blobs values ('1', ?)").run(Buffer.from(JSON.stringify({ role: "user", content: "s3cr3t" })));
  db.query("insert into blobs values ('2', ?)").run(Buffer.from(JSON.stringify({ queue: [] })));
  db.query("insert into blobs values ('3', ?)").run(Buffer.from([0x0a, 0x01]));
  db.close();

  const broken = join(home, ".cursor", "chats", "h", "b");
  mkdirSync(broken, { recursive: true });
  writeFileSync(join(broken, "store.db"), "this is not a database, only text that pretends to be one");

  const oc = join(home, ".local", "share", "opencode");
  mkdirSync(oc, { recursive: true });
  const odb = new Database(join(oc, "opencode.db"));
  odb.exec("create table session (id text, title text, version text, cost real)");
  odb.query("insert into session values ('s1', 't', '1.0', 0.5)").run();
  odb.exec("create table part (id text, time_updated integer, data text); create table session_message (id text, type text, time_updated integer, data text)");
  odb.query("insert into part values ('p', 1, ?)").run(JSON.stringify({ ...minimal("opencode.part", "tool"), state: { status: "running", input: {}, time: {}, odd: 1 } }));
  odb.query("insert into part values ('q', 1, 'not json')").run();
  odb.query("insert into session_message values ('m', 'assistant', 1, ?)").run(JSON.stringify({ ...minimal("opencode.entry", "assistant"), content: [{ type: "text", text: "yo" }, { type: "hologram" }] }));
  odb.close();
});

afterAll(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(state, { recursive: true, force: true });
});

describe("checkCorpus", () => {
  test("walks every source and reports only names, types and counts", () => {
    const r = checkCorpus({ home });
    expect(r.unreadable.map((u) => `${u.source}|${u.kind}|${u.count}`)).toEqual(["cursor|store|1", "opencode|line|1"]);
    expect(r.layouts.opencode?.session_message).toEqual(["id", "type", "time_updated", "data"]);
    expect(r.recent.claude?.user).toEqual({ records: 1, fields: { type: 1, uuid: 1, timestamp: 1, sessionId: 1, version: 1, message: 1 } });
    expect(r.recent["opencode.entry"]).toBeUndefined();
    expect(r.records).toEqual({
      "claude": 3, "claude.message": 2, "claude.usage": 1, "claude.block": 2,
      "codex": 5, "codex.payload": 1, "codex.response_item": 1, "codex.block": 1, "codex.event_msg": 1, "codex.item": 1, "codex.realtime_item": 1,
      "antigravity": 4, "cursor.meta": 1, "cursor.blob": 1,
      "opencode.session": 1, "opencode.part": 1, "opencode.part.state": 1, "opencode.entry": 1, "opencode.entry.block": 2,
    });
    expect(r.nonMessageBlobs).toBe(1);
    const got = r.violations.map((v) => `${v.cli}|${v.record}|${v.field}|${v.kind}|${v.count}|${v.versions.join(",")}`);
    expect(got).toEqual([
      "claude|assistant|newField|unknown-field|1|9.9.9",
      "claude.usage|*|new_tokens|unknown-field|1|9.9.9",
      "claude.block|text|extra|unknown-field|1|9.9.9",
      "codex.block|output_smell|type|unknown-record|1|0.1.0",
      "codex.item|Reasoning|mood|unknown-field|1|0.1.0",
      "codex|brand_new_kind|type|unknown-record|1|0.1.0",
      "antigravity|VIEW_FILE|surprise|unknown-field|2|",
      "opencode.part.state|running|odd|unknown-field|1|",
      "opencode.entry.block|hologram|type|unknown-record|1|",
    ]);
    expect(JSON.stringify(r)).not.toContain("s3cr3t");
  });

  test("only and limit", () => {
    expect(Object.keys(checkCorpus({ home, only: "codex" }).records).every((k) => k.split(".")[0] === "codex")).toBe(true);
    expect(checkCorpus({ home, only: "cursor", limit: 1 }).totalRecords).toBe(2);
  });
});

describe("recordDrift", () => {
  test("records appearance once and disappearance later", () => {
    const first = recordDrift(checkCorpus({ home }), state, new Date("2026-01-01T00:00:00Z"));
    expect(first.added.length).toBe(9);
    const again = recordDrift(checkCorpus({ home }), state, new Date("2026-01-02T00:00:00Z"));
    expect(again.added.length).toBe(0);
    expect(again.open.every((v) => v.firstSeen === "2026-01-01" && v.lastSeen === "2026-01-02")).toBe(true);

    const gone = recordDrift(EMPTY, state, new Date("2026-01-03T00:00:00Z"));
    expect(gone.removed.length).toBe(9);
    const events = readFileSync(join(state, "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    const count = (name: string) => events.filter((e) => e.event === name).length;
    expect([count("appeared"), count("gone"), count("unreadable"), events.length]).toEqual([9, 9, 2, 20]);
    expect(events.some((e) => "examples" in e)).toBe(false);
    expect(readFileSync(join(state, "drift.md"), "utf8")).toContain("Gone this run");
  });

  const layout = (tables: Record<string, string[]>): CheckReport => ({ ...EMPTY, layouts: { opencode: tables } });
  const recent = (kinds: Record<string, Record<string, number>>): CheckReport => ({
    ...EMPTY, recent: { codex: Object.fromEntries(Object.entries(kinds).map(([k, { n, ...fields }]) => [k, { records: n!, fields }])) },
  });
  const fresh = () => mkdtempSync(join(state, "d-"));

  test("a table or column that goes away is reported until it comes back", () => {
    const dir = fresh();
    expect(recordDrift(layout({ a: ["x", "y"], b: ["z"] }), dir).newLayout).toEqual([]);
    const lost = recordDrift(layout({ a: ["x"], c: ["w"] }), dir, new Date("2026-01-02T00:00:00Z"));
    expect(lost.newlyMissing.map((m) => `${m.kind} ${m.name}`)).toEqual(["column opencode.a.y", "table opencode.b"]);
    expect(lost.newLayout).toEqual(["opencode.c"]);
    // A run without the store, or a partial one, proves nothing.
    expect(recordDrift(EMPTY, dir).missing.length).toBe(2);
    expect(recordDrift({ ...EMPTY, partial: true }, dir).missing.length).toBe(2);
    expect(readFileSync(join(dir, "drift.md"), "utf8")).toContain("table `opencode.b` (since 2026-01-02)");
    const back = recordDrift(layout({ a: ["x", "y"], b: ["z"], c: ["w"] }), dir);
    expect(back.missing).toEqual([]);
    expect(readFileSync(join(dir, "events.jsonl"), "utf8")).toContain('"event":"back"');
  });

  test("a common key or kind that vendors stop writing is reported; a rare one is not", () => {
    const dir = fresh();
    recordDrift(recent({ m: { n: 2000, id: 2000, rare: 10 }, e: { n: 500, id: 500 }, odd: { n: 5, id: 5 } }), dir);
    expect(recordDrift(recent({ m: { n: 20 } }), dir).missing).toEqual([]);
    const d = recordDrift(recent({ m: { n: 2000 } }), dir);
    expect(d.missing.map((m) => `${m.kind} ${m.name}`)).toEqual(["field codex.m.id", "record codex.e"]);
  });
});
