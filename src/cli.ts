#!/usr/bin/env bun
/**
 * agent-session-schemas CLI.
 *
 *   check [--cli claude|codex|antigravity|cursor|opencode] [--limit N] [--examples N] [--json] [--home DIR]
 *       Validate local sessions; exit 1 when anything does not match.
 *   drift --state-dir DIR [--cli ...] [--home DIR]
 *       Run check and record what appeared or went away since the last run.
 */
import { checkCorpus, SOURCES, type CheckReport, type Source } from "./corpus";
import { recordDrift } from "./drift";

const argv = process.argv.slice(2);
const cmd = argv[0];
const arg = (k: string) => {
  const i = argv.indexOf(`--${k}`);
  if (i >= 0) return argv[i + 1];
  return argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
};
const only = arg("cli") as Source | undefined;
if (only && !SOURCES.includes(only)) fail(`--cli must be one of: ${SOURCES.join(", ")}`);

function fail(msg: string): never {
  console.error(msg);
  process.exit(2);
}

function print(r: CheckReport) {
  console.log(`Checked ${r.totalRecords} records` + (r.nonMessageBlobs ? ` (${r.nonMessageBlobs} non-message JSON blobs skipped)` : ""));
  for (const [cli, n] of Object.entries(r.records).sort((a, b) => b[1] - a[1])) console.log(`  ${cli.padEnd(20)} ${n}`);
  for (const u of r.unreadable) console.log(`  unreadable ${u.source} ${u.kind}: ${u.count}${u.error ? ` (${u.error})` : ""}`);
  if (!r.violations.length) { console.log("\nNo violations: the schemas match every record."); return; }
  console.log(`\n${r.violations.length} kinds of violation:\n`);
  for (const v of [...r.violations].sort((a, b) => b.count - a.count)) {
    console.log(`  ${String(v.count).padStart(8)}  ${v.cli} · ${v.record} · ${v.field} · ${v.kind}${v.got ? ` (${v.got})` : ""}` +
      (v.versions.length ? `  [${v.versions.join(", ")}]` : ""));
    for (const ex of v.examples) console.log(`            ↳ ${ex}`);
  }
}

if (cmd === "check") {
  const r = checkCorpus({ home: arg("home"), only, limit: Number(arg("limit") ?? 0), examples: Number(arg("examples") ?? 2) });
  if (argv.includes("--json")) console.log(JSON.stringify(r, null, 2));
  else print(r);
  process.exit(r.violations.length ? 1 : 0);
} else if (cmd === "drift") {
  const dir = arg("state-dir") ?? fail("drift needs --state-dir DIR");
  const r = checkCorpus({ home: arg("home"), only, examples: 2 });
  const d = recordDrift(r, dir);
  console.log(`Checked ${r.totalRecords} records. Open: ${d.open.length}. New: ${d.added.length}. Gone: ${d.removed.length}. ` +
    `No longer written: ${d.missing.length}. Unreadable: ${r.unreadable.reduce((n, u) => n + u.count, 0)}. See ${dir}/drift.md`);
} else {
  fail("usage: agent-session-schemas check|drift [options]  (see src/cli.ts)");
}
