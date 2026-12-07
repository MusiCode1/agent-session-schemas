/**
 * Record schema drift over time, without changing any schema.
 *
 * Each run compares the current report with the previous state and writes:
 *   latest.json      the full report of this run
 *   known.json       every violation still present, with first/last seen dates
 *   baseline.json    what each vendor wrote last: SQLite layouts, record kinds, common keys
 *   missing.json     parts of the baseline that are gone, with the date it was noticed
 *   events.jsonl     appended: one line per thing that appeared, went away or came back
 *   drift.md         a readable summary, newest first
 *
 * Updating schemas/ stays a manual step: the drift record says what to model.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { violationKey, type CheckReport, type Presence, type ViolationStat } from "./corpus";

export type KnownViolation = ViolationStat & { firstSeen: string; lastSeen: string };
/** Something a vendor used to write and no longer does. */
export type Missing = { kind: "table" | "column" | "record" | "field"; name: string; since: string };
export type DriftResult = {
  added: KnownViolation[]; removed: KnownViolation[]; open: KnownViolation[];
  /** Tables and columns that were not there on the previous run. */
  newLayout: string[];
  missing: Missing[];
  /** The part of `missing` noticed on this run. */
  newlyMissing: Missing[];
};

type Baseline = {
  layouts: CheckReport["layouts"];
  /** Schema cli → record kind → keys that nearly every recent record carried. */
  common: Record<string, Record<string, string[]>>;
  /** Schema cli → kinds that made up a real share of the recent records. A rare kind may just not have happened. */
  kinds: Record<string, string[]>;
};

/** Fewer recent records than this say nothing about what a vendor stopped writing. */
const MIN_RECORDS = 50;
const COMMON = 0.95;
const KIND_SHARE = 0.02;

const label = (v: ViolationStat) =>
  `${v.cli} · ${v.record} · ${v.field} · ${v.kind}${v.got ? ` (${v.got})` : ""}`;
const missingKey = (m: Pick<Missing, "kind" | "name">) => `${m.kind} ${m.name}`;

/**
 * Compare a run with the baseline. Absence is only judged where the run had
 * data: a store that was not found or not used lately proves nothing.
 */
function compare(report: CheckReport, base: Baseline) {
  const missing: Omit<Missing, "since">[] = [];
  const newLayout: string[] = [];
  const next: Baseline = { layouts: { ...base.layouts }, common: structuredClone(base.common), kinds: { ...base.kinds } };

  for (const [family, tables] of Object.entries(report.layouts)) {
    const old = base.layouts[family];
    const merged: Record<string, string[]> = { ...old };
    for (const [t, cols] of Object.entries(tables)) {
      if (old && !old[t]) newLayout.push(`${family}.${t}`);
      for (const c of cols) if (old?.[t] && !old[t].includes(c)) newLayout.push(`${family}.${t}.${c}`);
      merged[t] = [...new Set([...(old?.[t] ?? []), ...cols])];
    }
    for (const [t, cols] of Object.entries(old ?? {})) {
      if (!tables[t]) missing.push({ kind: "table", name: `${family}.${t}` });
      else for (const c of cols) if (!tables[t].includes(c)) missing.push({ kind: "column", name: `${family}.${t}.${c}` });
    }
    next.layouts[family] = merged;
  }

  for (const [cli, kinds] of Object.entries(report.recent)) {
    const total = Object.values(kinds).reduce((n, p: Presence) => n + p.records, 0);
    const seen = (next.common[cli] ??= {});
    for (const [kind, p] of Object.entries(kinds)) {
      const name = kind === "*" ? cli : `${cli}.${kind}`;
      if (p.records < MIN_RECORDS) continue;
      for (const f of seen[kind] ?? []) if (!p.fields[f]) missing.push({ kind: "field", name: `${name}.${f}` });
      const common = Object.entries(p.fields).filter(([, n]) => n >= p.records * COMMON).map(([f]) => f);
      seen[kind] = [...new Set([...(seen[kind] ?? []), ...common])];
    }
    if (total < MIN_RECORDS * 20) continue;
    for (const kind of base.kinds[cli] ?? []) if (!kinds[kind]) missing.push({ kind: "record", name: `${cli}.${kind}` });
    const frequent = Object.entries(kinds).filter(([, p]) => p.records >= total * KIND_SHARE).map(([k]) => k);
    next.kinds[cli] = [...new Set([...(base.kinds[cli] ?? []), ...frequent])];
  }
  return { missing, newLayout, next };
}

/** Items of the previous list that this run had no data to judge stay as they were. */
function stillUnjudged(m: Missing, report: CheckReport): boolean {
  if (report.partial) return true;
  const families = m.kind === "table" || m.kind === "column" ? Object.keys(report.layouts) : Object.keys(report.recent);
  return !families.some((f) => m.name === f || m.name.startsWith(`${f}.`));
}

export function recordDrift(report: CheckReport, stateDir: string, now = new Date()): DriftResult {
  mkdirSync(stateDir, { recursive: true });
  const date = now.toISOString().slice(0, 10);
  const load = <T>(name: string, fallback: T): T => {
    const p = join(stateDir, name);
    return existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")) as T) : fallback;
  };
  const save = (name: string, v: unknown) => writeFileSync(join(stateDir, name), JSON.stringify(v, null, 2) + "\n");
  const prev = load<Record<string, KnownViolation>>("known.json", {});

  const next: Record<string, KnownViolation> = {};
  const added: KnownViolation[] = [];
  for (const v of report.violations) {
    const k = violationKey(v);
    const old = prev[k];
    const versions = [...new Set([...(old?.versions ?? []), ...v.versions])].slice(-10);
    next[k] = { ...v, versions, firstSeen: old?.firstSeen ?? date, lastSeen: date };
    if (!old) added.push(next[k]);
  }
  const removed = Object.entries(prev).filter(([k]) => !(k in next)).map(([, v]) => v);

  const wasMissing = load<Missing[]>("missing.json", []);
  const found = report.partial
    ? { missing: [], newLayout: [], next: undefined }
    : compare(report, load<Baseline>("baseline.json", { layouts: {}, common: {}, kinds: {} }));
  const missing: Missing[] = found.missing.map((m) => ({
    ...m, since: wasMissing.find((o) => missingKey(o) === missingKey(m))?.since ?? date,
  }));
  for (const m of wasMissing) if (stillUnjudged(m, report)) missing.push(m);
  const newlyMissing = missing.filter((m) => !wasMissing.some((o) => missingKey(o) === missingKey(m)));
  const back = wasMissing.filter((m) => !missing.some((o) => missingKey(o) === missingKey(m)));

  save("latest.json", { date, ...report });
  save("known.json", next);
  save("missing.json", missing);
  if (found.next) save("baseline.json", found.next);
  const events = [
    ...added.map((v) => ({ date, event: "appeared", ...strip(v) })),
    ...removed.map((v) => ({ date, event: "gone", ...strip(v) })),
    ...found.newLayout.map((name) => ({ date, event: "new-layout", name })),
    ...newlyMissing.map((m) => ({ date, event: "missing", kind: m.kind, name: m.name })),
    ...back.map((m) => ({ date, event: "back", kind: m.kind, name: m.name })),
    ...report.unreadable.filter((u) => u.kind !== "line").map((u) => ({ date, event: "unreadable", source: u.source, kind: u.kind, count: u.count, error: u.error })),
  ];
  if (events.length) appendFileSync(join(stateDir, "events.jsonl"), events.map((e) => JSON.stringify(e)).join("\n") + "\n");

  const open = Object.values(next).sort((a, b) => b.firstSeen.localeCompare(a.firstSeen) || b.count - a.count);
  const lines = [
    `# Schema drift`,
    ``,
    `Last run: ${date}. Records checked: ${report.totalRecords}. Open violations: ${open.length}` +
      ` (new this run: ${added.length}, gone: ${removed.length}).` +
      ` No longer written: ${missing.length}. Unreadable: ${report.unreadable.reduce((n, u) => n + u.count, 0)}.`,
    ``,
    `| first seen | count | violation | versions |`,
    `|---|---:|---|---|`,
    ...open.map((v) => `| ${v.firstSeen} | ${v.count} | ${added.includes(v) ? "🆕 " : ""}${label(v)} | ${v.versions.join(", ")} |`),
  ];
  if (removed.length) lines.push(``, `## Gone this run`, ``, ...removed.map((v) => `- ${label(v)} (first seen ${v.firstSeen})`));
  if (missing.length) lines.push(``, `## No longer written`, ``,
    `Present on an earlier run and absent now. A reader that depends on one of these may be losing data.`, ``,
    ...missing.map((m) => `- ${newlyMissing.includes(m) ? "🆕 " : ""}${m.kind} \`${m.name}\` (since ${m.since})`));
  if (found.newLayout.length) lines.push(``, `## New tables and columns this run`, ``, ...found.newLayout.map((n) => `- \`${n}\``));
  if (report.unreadable.length) lines.push(``, `## Unreadable`, ``, `| source | what | count | error | example |`, `|---|---|---:|---|---|`,
    ...report.unreadable.map((u) => `| ${u.source} | ${u.kind} | ${u.count} | ${u.error ?? ""} | ${u.examples[0] ?? ""} |`));
  writeFileSync(join(stateDir, "drift.md"), lines.join("\n") + "\n");
  return { added, removed, open, newLayout: found.newLayout, missing, newlyMissing };
}

/** Drop example paths from event lines; the state file keeps them. */
function strip(v: KnownViolation) {
  const { examples: _examples, ...rest } = v;
  return rest;
}
