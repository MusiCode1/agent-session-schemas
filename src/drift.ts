/**
 * Record schema drift over time, without changing any schema.
 *
 * Each run compares the current report with the previous state and writes:
 *   latest.json      the full report of this run
 *   known.json       every violation still present, with first/last seen dates
 *   events.jsonl     appended: one line per violation that appeared or went away
 *   drift.md         a readable summary, newest first
 *
 * Updating schemas/ stays a manual step: the drift record says what to model.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { violationKey, type CheckReport, type ViolationStat } from "./corpus";

export type KnownViolation = ViolationStat & { firstSeen: string; lastSeen: string };
export type DriftResult = { added: KnownViolation[]; removed: KnownViolation[]; open: KnownViolation[] };

const label = (v: ViolationStat) =>
  `${v.cli} · ${v.record} · ${v.field} · ${v.kind}${v.got ? ` (${v.got})` : ""}`;

export function recordDrift(report: CheckReport, stateDir: string, now = new Date()): DriftResult {
  mkdirSync(stateDir, { recursive: true });
  const date = now.toISOString().slice(0, 10);
  const knownPath = join(stateDir, "known.json");
  const prev: Record<string, KnownViolation> = existsSync(knownPath)
    ? JSON.parse(readFileSync(knownPath, "utf8"))
    : {};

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

  writeFileSync(join(stateDir, "latest.json"), JSON.stringify({ date, ...report }, null, 2) + "\n");
  writeFileSync(knownPath, JSON.stringify(next, null, 2) + "\n");
  const events = [
    ...added.map((v) => ({ date, event: "appeared", ...strip(v) })),
    ...removed.map((v) => ({ date, event: "gone", ...strip(v) })),
  ];
  if (events.length) appendFileSync(join(stateDir, "events.jsonl"), events.map((e) => JSON.stringify(e)).join("\n") + "\n");

  const open = Object.values(next).sort((a, b) => b.firstSeen.localeCompare(a.firstSeen) || b.count - a.count);
  const lines = [
    `# Schema drift`,
    ``,
    `Last run: ${date}. Records checked: ${report.totalRecords}. Open violations: ${open.length}` +
      ` (new this run: ${added.length}, gone: ${removed.length}).`,
    ``,
    `| first seen | count | violation | versions |`,
    `|---|---:|---|---|`,
    ...open.map((v) => `| ${v.firstSeen} | ${v.count} | ${added.includes(v) ? "🆕 " : ""}${label(v)} | ${v.versions.join(", ")} |`),
  ];
  if (removed.length) lines.push(``, `## Gone this run`, ``, ...removed.map((v) => `- ${label(v)} (first seen ${v.firstSeen})`));
  writeFileSync(join(stateDir, "drift.md"), lines.join("\n") + "\n");
  return { added, removed, open };
}

/** Drop example paths from event lines; the state file keeps them. */
function strip(v: KnownViolation) {
  const { examples: _examples, ...rest } = v;
  return rest;
}
