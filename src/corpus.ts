/**
 * Run the schemas over the sessions stored on this machine.
 *
 * Read-only: SQLite stores are opened with `readonly`, files are only read.
 * The report holds key names, types, counts, CLI versions and file paths;
 * it never holds field values.
 */
import { Database } from "bun:sqlite";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { CatalogEntry } from "./catalog-types";
import { schemaFor, validateRecord, type Violation } from "./validate";

/** Corpus groups, selectable with `only`. */
export const SOURCES = ["claude", "codex", "antigravity", "cursor", "opencode"] as const;
export type Source = (typeof SOURCES)[number];

export type CheckOptions = {
  /** Home directory to read stores from. Default: the current user's. */
  home?: string;
  /** Check one source only. */
  only?: Source;
  /** Max files (JSONL) or stores (Cursor) per source; 0 = no limit. */
  limit?: number;
  /** Example locations kept per violation. */
  examples?: number;
  /** Time of the run. */
  now?: Date;
  /** A record is recent when its file or row changed within this many days. Default 7. */
  recentDays?: number;
};

export type ViolationStat = Violation & {
  count: number;
  /** Up to `examples` file paths where it occurred. */
  examples: string[];
  /** Distinct CLI versions seen with it (max 10), when the format records one. */
  versions: string[];
};

/** Something a run could not read. Nothing is skipped without being counted here. */
export type Unreadable = {
  source: Source;
  /** A directory, a file, a SQLite store, or one malformed line in the middle of a file. */
  kind: "dir" | "file" | "store" | "line";
  count: number;
  /** Up to `examples` paths. */
  examples: string[];
  /** Error class of the first occurrence, when there is one. */
  error?: string;
};

/** How many recent records of one kind were seen, and how many of them carried each declared key. */
export type Presence = { records: number; fields: Record<string, number> };

export type CheckReport = {
  totalRecords: number;
  /** Records checked per schema `cli`, in first-seen order. */
  records: Record<string, number>;
  /** Cursor JSON blobs without a role: not messages, skipped. */
  nonMessageBlobs: number;
  /** One entry per distinct violation, in first-seen order. */
  violations: ViolationStat[];
  unreadable: Unreadable[];
  /** Files and stores found per source. */
  stores: Record<string, number>;
  /** SQLite layout per store family: table name → column names. */
  layouts: Record<string, Record<string, string[]>>;
  /** Recent records only, so that a key the vendor stopped writing shows up as missing. */
  recent: Record<string, Record<string, Presence>>;
  /** True when `only` or `limit` left something out; disappearance is not judged then. */
  partial: boolean;
};

/** Stable identity of a violation, used to aggregate and to track drift. */
export const violationKey = (v: Violation) =>
  [v.cli, v.record, v.field, v.kind, v.got ?? ""].join("\u0000");

export function checkCorpus(opts: CheckOptions = {}): CheckReport {
  const home = opts.home ?? homedir();
  const limit = opts.limit ?? 0;
  const maxExamples = opts.examples ?? 2;
  const cutoff = (opts.now ?? new Date()).getTime() - (opts.recentDays ?? 7) * 86_400_000;
  const report: CheckReport = {
    totalRecords: 0, records: {}, nonMessageBlobs: 0, violations: [],
    unreadable: [], stores: {}, layouts: {}, recent: {}, partial: Boolean(opts.only || limit),
  };
  const index = new Map<string, ViolationStat>();
  let source: Source = "claude";
  let recent = false;

  const unreadable = (kind: Unreadable["kind"], where: string, e?: unknown) => {
    let u = report.unreadable.find((x) => x.source === source && x.kind === kind);
    if (!u) report.unreadable.push(u = { source, kind, count: 0, examples: [] });
    u.count++;
    if (u.examples.length < maxExamples && !u.examples.includes(where)) u.examples.push(where);
    if (e && !u.error) u.error = String((e as { code?: unknown }).code ?? (e as Error).name ?? "error");
  };
  const gone = (e: unknown) => (e as { code?: string }).code === "ENOENT";
  const present = (entry: CatalogEntry, o: unknown) => {
    if (!o || typeof o !== "object") return;
    const kind = entry.discriminator ? String((o as Record<string, unknown>)[entry.discriminator] ?? "") : "*";
    const rec = entry.records[kind];
    if (!rec) return;
    const p = ((report.recent[entry.cli] ??= {})[kind] ??= { records: 0, fields: {} });
    p.records++;
    for (const k of rec.declared) if (k in o) p.fields[k] = (p.fields[k] ?? 0) + 1;
  };

  const check = (entry: CatalogEntry, o: unknown, where: string, version?: string) => {
    if (recent) present(entry, o);
    report.records[entry.cli] = (report.records[entry.cli] ?? 0) + 1;
    report.totalRecords++;
    for (const v of validateRecord(entry, o)) {
      const k = violationKey(v);
      let s = index.get(k);
      if (!s) { s = { ...v, count: 0, examples: [], versions: [] }; index.set(k, s); report.violations.push(s); }
      s.count++;
      if (s.examples.length < maxExamples) s.examples.push(where);
      if (version && s.versions.length < 10 && !s.versions.includes(version)) s.versions.push(version);
    }
  };

  type OnLine = (o: unknown, where: string, state: { version?: string }) => void;
  const listDir = (d: string): string[] => {
    try { return readdirSync(d); } catch (e) { if (!gone(e)) unreadable("dir", d, e); return []; }
  };
  const store = () => { report.stores[source] = (report.stores[source] ?? 0) + 1; };
  const readJsonl = (p: string, cb: OnLine) => {
    store();
    let text: string;
    try { recent = statSync(p).mtimeMs >= cutoff; text = readFileSync(p, "utf8"); }
    catch (e) { if (!gone(e)) unreadable("file", p, e); return; }
    const state: { version?: string } = {};
    const lines = text.split("\n");
    for (const [i, line] of lines.entries()) {
      const s = line.trim(); if (!s) continue;
      let o: unknown;
      try { o = JSON.parse(s); }
      catch { if (i < lines.length - 1) unreadable("line", p); continue; } // a truncated last line is normal in a live file
      cb(o, p, state);
    }
  };
  /** Every file below `root` whose name matches. A file that goes away during the walk is not an error. */
  const walk = (root: string, match: (name: string) => boolean): string[] => {
    const out: string[] = [];
    const stack = existsSync(root) ? [root] : [];
    while (stack.length) {
      const d = stack.pop()!;
      for (const e of listDir(d)) {
        const p = join(d, e);
        let st; try { st = statSync(p); } catch (err) { if (!gone(err)) unreadable("file", p, err); continue; }
        if (st.isDirectory()) stack.push(p);
        else if (match(e)) out.push(p);
      }
    }
    return out.sort(); // the same order on every file system
  };
  const capped = <T>(xs: T[]): T[] => (limit ? xs.slice(0, limit) : xs);
  const walkJsonl = (root: string, cb: OnLine) => {
    for (const p of capped(walk(root, (e) => e.endsWith(".jsonl")))) readJsonl(p, cb);
  };
  /** Open a store read-only and run `cb`; a store that cannot be read is counted, never ignored. */
  const readStore = (p: string, cb: (db: Database, tables: Record<string, string[]>) => void) => {
    store();
    let db: Database | undefined;
    try {
      recent = statSync(p).mtimeMs >= cutoff;
      db = new Database(p, { readonly: true });
      db.exec("pragma busy_timeout=3000");
      const tables: Record<string, string[]> = {};
      const names = db.query("select name from sqlite_master where type='table' and name not like 'sqlite_%' order by name").all() as { name: string }[];
      for (const { name } of names) {
        tables[name] = (db.query(`pragma table_info("${name.replaceAll('"', '""')}")`).all() as { name: string }[]).map((c) => c.name);
      }
      cb(db, tables);
    } catch (e) { if (!gone(e)) unreadable("store", p, e); }
    finally { try { db?.close(); } catch { /* already closed */ } }
  };
  const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
  const json = (v: unknown): Record<string, unknown> | undefined => {
    try { const o = JSON.parse(String(v)); return object(o) ? o : undefined; } catch { return undefined; }
  };
  const field = (o: unknown, k: string): unknown => (object(o) ? o[k] : undefined);

  const want = (x: Source) => { source = x; return !opts.only || opts.only === x; };

  if (want("claude")) {
    const records = schemaFor("claude");
    const blocks = schemaFor("claude.block");
    const message = schemaFor("claude.message");
    const usage = schemaFor("claude.usage");
    walkJsonl(join(home, ".claude", "projects"), (o, where) => {
      const version = typeof field(o, "version") === "string" ? (field(o, "version") as string) : undefined;
      check(records, o, where, version);
      const m = field(o, "message");
      const type = field(o, "type");
      if (object(m) && (type === "user" || type === "assistant")) {
        check(message, m, where, version);
        if (object(m.usage)) check(usage, m.usage, where, version);
      }
      const c = field(m, "content");
      if (Array.isArray(c)) for (const b of c) if (b && typeof b === "object") check(blocks, b, where, version);
    });
  }

  if (want("codex")) {
    const codex = schemaFor("codex");
    const payload = schemaFor("codex.payload");
    const item = schemaFor("codex.item");
    const block = schemaFor("codex.block");
    const typed: Record<string, CatalogEntry> = {};
    for (const t of ["response_item", "event_msg", "realtime_item"]) typed[t] = schemaFor(`codex.${t}`);
    for (const name of ["sessions", "archived_sessions"]) walkJsonl(join(home, ".codex", name), (o, where, state) => {
      const type = String(field(o, "type") ?? "");
      const p = field(o, "payload");
      if (type === "session_meta" && typeof field(p, "cli_version") === "string") state.version = field(p, "cli_version") as string;
      const v = state.version;
      check(codex, o, where, v);
      if (!object(p)) return;
      if (typed[type]) check(typed[type], p, where, v);
      else if (payload.records[type]) check(payload, { envelope: type, ...p }, where, v);
      if (type === "event_msg" && object(p.item)) check(item, p.item, where, v);
      if (type === "response_item") for (const list of [p.content, p.output]) {
        if (Array.isArray(list)) for (const b of list) if (object(b)) check(block, b, where, v);
      }
    });
  }

  if (want("antigravity")) {
    const step = schemaFor("antigravity");
    const t3 = join(home, ".t3", "userdata", "providers", "antigravity");
    const roots = [join(home, ".gemini", "antigravity-cli"), ...listDir(t3).map((i) => join(t3, i, "antigravity-acp"))];
    const transcripts = roots.flatMap((r) => listDir(join(r, "brain")).map((id) =>
      join(r, "brain", id, ".system_generated", "logs", "transcript_full.jsonl"))).filter((p) => existsSync(p));
    for (const p of capped(transcripts)) readJsonl(p, (o, where) => check(step, o, where));
  }

  if (want("cursor")) {
    const meta = schemaFor("cursor.meta");
    const blob = schemaFor("cursor.blob");
    const sdk = schemaFor("cursor.sdk");
    const stores = [join(home, ".cursor", "acp-sessions"), join(home, ".cursor", "chats")].flatMap((r) => walk(r, (e) => e === "store.db"));
    for (const sp of capped(stores)) readStore(sp, (db, tables) => {
      if (recent) merge(report.layouts, "cursor.store", tables);
      for (const row of db.query("select value from meta").iterate() as Iterable<{ value: unknown }>) {
        const b = typeof row.value === "string" ? Buffer.from(row.value, "hex") : Buffer.from(row.value as Uint8Array);
        const o = json(b.toString("utf8")); // not JSON: not a schema violation
        if (o) check(meta, o, sp);
      }
      // .iterate() streams; .all() on a large store exhausted memory.
      for (const row of db.query("select data from blobs").iterate() as Iterable<{ data: Uint8Array }>) {
        const buf = Buffer.from(row.data);
        if (buf[0] !== 0x7b) continue; // JSON blobs only; protobuf is not modeled
        const o = json(buf.toString("utf8"));
        if (!o) continue;
        // A blob without a role is an arbitrary payload, not a message.
        if (!o.role) { report.nonMessageBlobs++; continue; }
        check(blob, o, sp);
      }
    });
    const projects = join(home, ".cursor", "projects");
    const indexes = listDir(projects).flatMap((p) => {
      const root = join(projects, p, "sdk-agent-store");
      return existsSync(root) ? listDir(root).map((id) => join(root, id, "index.db")) : [];
    }).filter((p) => existsSync(p));
    for (const sp of capped(indexes)) readStore(sp, (db, tables) => {
      if (recent) merge(report.layouts, "cursor.sdk", tables);
      for (const table of Object.keys(sdk.records)) {
        if (!(table in tables)) continue;
        for (const row of db.query(`select * from ${table}`).iterate() as Iterable<Record<string, unknown>>) check(sdk, { table, ...row }, sp);
      }
    });
  }

  if (want("opencode")) {
    const p = join(home, ".local", "share", "opencode", "opencode.db");
    const [message, part, partState] = ["opencode.message", "opencode.part", "opencode.part.state"].map(schemaFor) as [CatalogEntry, CatalogEntry, CatalogEntry];
    const [entry, entryBlock, entryState] = ["opencode.entry", "opencode.entry.block", "opencode.entry.state"].map(schemaFor) as [CatalogEntry, CatalogEntry, CatalogEntry];
    if (existsSync(p)) readStore(p, (db, tables) => {
      report.layouts.opencode = tables;
      // One database holds every session, so a row's own time says whether it is recent.
      const rows = function* (table: string): Iterable<Record<string, unknown>> {
        if (!(table in tables)) return;
        for (const row of db.query(`select * from ${table}`).iterate() as Iterable<Record<string, unknown>>) {
          recent = Number(row.time_updated ?? row.time_created ?? 0) >= cutoff;
          yield row;
        }
      };
      for (const table of ["session", "session_v2"]) for (const row of rows(table)) {
        check(schemaFor(`opencode.${table}`), row, p, typeof row.version === "string" ? row.version : undefined);
      }
      for (const row of rows("message")) { const d = json(row.data); if (d) check(message, d, p); else unreadable("line", p); }
      for (const row of rows("part")) {
        const d = json(row.data);
        if (!d) { unreadable("line", p); continue; }
        check(part, d, p);
        if (d.type === "tool" && object(d.state)) check(partState, d.state, p);
      }
      for (const row of rows("session_message")) {
        const d = json(row.data);
        if (!d) { unreadable("line", p); continue; }
        check(entry, { ...d, type: row.type }, p);
        if (row.type === "assistant" && Array.isArray(d.content)) for (const b of d.content) {
          if (!object(b)) continue;
          check(entryBlock, b, p);
          if (b.type === "tool" && object(b.state)) check(entryState, b.state, p);
        }
      }
    });
  }

  return report;
}

/** Union of the tables and columns seen in several stores of one family. */
function merge(layouts: CheckReport["layouts"], family: string, tables: Record<string, string[]>) {
  const into = (layouts[family] ??= {});
  for (const [t, cols] of Object.entries(tables)) into[t] = [...new Set([...(into[t] ?? []), ...cols])];
}
