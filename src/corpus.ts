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
};

export type ViolationStat = Violation & {
  count: number;
  /** Up to `examples` file paths where it occurred. */
  examples: string[];
  /** Distinct CLI versions seen with it (max 10), when the format records one. */
  versions: string[];
};

export type CheckReport = {
  totalRecords: number;
  /** Records checked per schema `cli`, in first-seen order. */
  records: Record<string, number>;
  /** Cursor JSON blobs without a role: not messages, skipped. */
  nonMessageBlobs: number;
  /** One entry per distinct violation, in first-seen order. */
  violations: ViolationStat[];
};

/** Stable identity of a violation, used to aggregate and to track drift. */
export const violationKey = (v: Violation) =>
  [v.cli, v.record, v.field, v.kind, v.got ?? ""].join("\u0000");

export function checkCorpus(opts: CheckOptions = {}): CheckReport {
  const home = opts.home ?? homedir();
  const limit = opts.limit ?? 0;
  const maxExamples = opts.examples ?? 2;
  const report: CheckReport = { totalRecords: 0, records: {}, nonMessageBlobs: 0, violations: [] };
  const index = new Map<string, ViolationStat>();

  const check = (entry: CatalogEntry, o: unknown, where: string, version?: string) => {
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
  const readJsonl = (p: string, cb: OnLine) => {
    let text: string; try { text = readFileSync(p, "utf8"); } catch { return; }
    const state: { version?: string } = {};
    for (const line of text.split("\n")) {
      const s = line.trim(); if (!s) continue;
      let o: unknown;
      try { o = JSON.parse(s); } catch { continue; } // a truncated last line is normal in a live file
      cb(o, p, state);
    }
  };
  const walkJsonl = (root: string, cb: OnLine) => {
    if (!existsSync(root)) return;
    const stack = [root];
    let files = 0;
    while (stack.length) {
      const d = stack.pop()!;
      let entries: string[];
      try { entries = readdirSync(d); } catch { continue; }
      for (const e of entries) {
        const p = join(d, e);
        let st; try { st = statSync(p); } catch { continue; }
        if (st.isDirectory()) { stack.push(p); continue; }
        if (!e.endsWith(".jsonl")) continue;
        if (limit && ++files > limit) return;
        readJsonl(p, cb);
      }
    }
  };
  const field = (o: unknown, k: string): unknown =>
    o && typeof o === "object" && !Array.isArray(o) ? (o as Record<string, unknown>)[k] : undefined;

  if (!opts.only || opts.only === "claude") {
    const records = schemaFor("claude");
    const blocks = schemaFor("claude.block");
    walkJsonl(join(home, ".claude", "projects"), (o, where) => {
      const version = typeof field(o, "version") === "string" ? (field(o, "version") as string) : undefined;
      check(records, o, where, version);
      const c = field(field(o, "message"), "content");
      if (Array.isArray(c)) for (const b of c) if (b && typeof b === "object") check(blocks, b, where, version);
    });
  }

  if (!opts.only || opts.only === "codex") {
    const codex = schemaFor("codex");
    for (const name of ["sessions", "archived_sessions"]) walkJsonl(join(home, ".codex", name), (o, where, state) => {
      if (field(o, "type") === "session_meta") {
        const v = field(field(o, "payload"), "cli_version");
        if (typeof v === "string") state.version = v;
      }
      check(codex, o, where, state.version);
    });
  }

  if (!opts.only || opts.only === "antigravity") {
    const step = schemaFor("antigravity");
    const list = (d: string): string[] => { try { return readdirSync(d); } catch { return []; } };
    const t3 = join(home, ".t3", "userdata", "providers", "antigravity");
    const roots = [join(home, ".gemini", "antigravity-cli"), ...list(t3).map((i) => join(t3, i, "antigravity-acp"))];
    const transcripts = roots.flatMap((r) => list(join(r, "brain")).map((id) =>
      join(r, "brain", id, ".system_generated", "logs", "transcript_full.jsonl"))).filter((p) => existsSync(p));
    for (const p of limit ? transcripts.slice(0, limit) : transcripts) readJsonl(p, (o, where) => check(step, o, where));
  }

  if (!opts.only || opts.only === "cursor") {
    const meta = schemaFor("cursor.meta");
    const blob = schemaFor("cursor.blob");
    const stores: string[] = [];
    for (const r of [join(home, ".cursor", "acp-sessions"), join(home, ".cursor", "chats")]) {
      if (!existsSync(r)) continue;
      const stack = [r];
      while (stack.length) {
        const d = stack.pop()!;
        let entries: string[]; try { entries = readdirSync(d); } catch { continue; }
        for (const e of entries) {
          const p = join(d, e);
          let st; try { st = statSync(p); } catch { continue; }
          if (st.isDirectory()) stack.push(p);
          else if (e === "store.db") stores.push(p);
        }
      }
    }
    for (const [i, sp] of stores.entries()) {
      if (limit && i >= limit) break;
      let db: Database; try { db = new Database(sp, { readonly: true }); } catch { continue; }
      try {
        db.exec("pragma busy_timeout=3000");
        for (const row of db.query("select value from meta").iterate() as Iterable<{ value: unknown }>) {
          try {
            const b = typeof row.value === "string" ? Buffer.from(row.value, "hex") : Buffer.from(row.value as Uint8Array);
            const o = JSON.parse(b.toString("utf8"));
            if (o && typeof o === "object") check(meta, o, sp);
          } catch { /* not JSON: not a schema violation */ }
        }
        // .iterate() streams; .all() on a large store exhausted memory.
        for (const row of db.query("select data from blobs").iterate() as Iterable<{ data: Uint8Array }>) {
          const buf = Buffer.from(row.data);
          if (buf[0] !== 0x7b) continue; // JSON blobs only; protobuf is not modeled
          try {
            const o = JSON.parse(buf.toString("utf8"));
            if (!o || typeof o !== "object" || Array.isArray(o)) continue;
            // A blob without a role is an arbitrary payload, not a message.
            if (!(o as Record<string, unknown>).role) { report.nonMessageBlobs++; continue; }
            check(blob, o, sp);
          } catch { /* invalid JSON */ }
        }
      } catch { /* locked or damaged store */ }
      finally { try { db.close(); } catch { /* ignore */ } }
    }
  }

  if (!opts.only || opts.only === "opencode") {
    const p = join(home, ".local", "share", "opencode", "opencode.db");
    if (existsSync(p)) {
      const session = schemaFor("opencode.session");
      const db = new Database(p, { readonly: true });
      try {
        db.exec("pragma busy_timeout=3000");
        for (const row of db.query("select * from session").iterate() as Iterable<Record<string, unknown>>) {
          check(session, row, p, typeof row.version === "string" ? row.version : undefined);
        }
      } catch { /* ignore */ }
      finally { try { db.close(); } catch { /* ignore */ } }
    }
  }

  return report;
}
