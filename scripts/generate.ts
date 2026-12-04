#!/usr/bin/env bun
/**
 * generate.ts: derive the TypeScript types and ArkType validators from schemas/*.json.
 *
 *   bun scripts/generate.ts           write src/generated/*
 *   bun scripts/generate.ts --check   exit 1 when src/generated/* is out of date
 *
 * The JSON files are the source of truth. Everything under src/generated/ is
 * derived from them and must not be edited by hand.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const SCHEMAS = join(ROOT, "schemas");
const OUT = join(ROOT, "src", "generated");
const CHECK = process.argv.includes("--check");

type Prop = { type?: string | string[]; const?: string };
type ObjectSchema = { type: "object"; properties: Record<string, Prop>; required?: string[]; additionalProperties?: boolean };
type SchemaFile = ObjectSchema & {
  title: string;
  "x-cli": string;
  "x-discriminator"?: string;
  "x-known-unmodeled"?: string[];
  $defs?: Record<string, ObjectSchema>;
  oneOf?: { $ref: string }[];
};

const JSON_TYPES = new Set(["string", "number", "boolean", "object", "array", "null"]);
const SAFE_NAME = /^[A-Za-z0-9_.-]+$/;

const camel = (s: string) => s.replace(/[^A-Za-z0-9]+(.)/g, (_, c: string) => c.toUpperCase());
const pascal = (s: string) => camel(s).replace(/^./, (c) => c.toUpperCase());

function typesOf(p: Prop, where: string): string[] | "any" {
  if (p.const !== undefined) return [];
  if (p.type === undefined) return "any";
  const ts = Array.isArray(p.type) ? p.type : [p.type];
  for (const t of ts) if (!JSON_TYPES.has(t)) throw new Error(`${where}: unsupported type ${t}`);
  return ts;
}

function arkOf(p: Prop, where: string): string {
  if (p.const !== undefined) {
    if (!SAFE_NAME.test(p.const)) throw new Error(`${where}: unsupported const ${p.const}`);
    return `'${p.const}'`;
  }
  const ts = typesOf(p, where);
  if (ts === "any") return "unknown";
  return ts.map((t) => (t === "object" ? "record" : t === "array" ? "unknown[]" : t)).join(" | ");
}

function tsOf(p: Prop, where: string): string {
  if (p.const !== undefined) return JSON.stringify(p.const);
  const ts = typesOf(p, where);
  if (ts === "any") return "unknown";
  return ts.map((t) => (t === "object" ? "Record<string, unknown>" : t === "array" ? "unknown[]" : t)).join(" | ");
}

function recordOut(name: string, s: ObjectSchema, where: string) {
  if (s.type !== "object" || s.additionalProperties !== false) {
    throw new Error(`${where}: records must be objects with additionalProperties: false`);
  }
  const required = s.required ?? [];
  for (const r of required) if (!(r in s.properties)) throw new Error(`${where}: required ${r} has no property`);
  const keys = Object.keys(s.properties);
  const ark = [`"+": "reject"`, ...keys.map((k) => `${JSON.stringify(required.includes(k) ? k : `${k}?`)}: ${JSON.stringify(arkOf(s.properties[k]!, `${where}.${k}`))}`)];
  const ts = keys.map((k) => `  ${JSON.stringify(k)}${required.includes(k) ? "" : "?"}: ${tsOf(s.properties[k]!, `${where}.${k}`)};`);
  return { name, required, keys, ark, ts };
}

const files = readdirSync(SCHEMAS).filter((f) => f.endsWith(".json")).sort();
const validators: string[] = [];
const types: string[] = [];
const catalog: string[] = [];

for (const file of files) {
  const id = basename(file, ".json");
  const s = JSON.parse(readFileSync(join(SCHEMAS, file), "utf8")) as SchemaFile;
  const cli = s["x-cli"];
  if (!cli) throw new Error(`${file}: missing x-cli`);
  const disc = s["x-discriminator"];
  const recs = disc
    ? Object.entries(s.$defs ?? {}).map(([name, def]) => {
        if (!SAFE_NAME.test(name)) throw new Error(`${file}: unsupported record name ${name}`);
        if (def.properties[disc]?.const !== name) throw new Error(`${file}: $defs.${name}.${disc} must be const "${name}"`);
        return recordOut(name, def, `${file}#${name}`);
      })
    : [recordOut("*", s, file)];
  if (disc) {
    const refs = (s.oneOf ?? []).map((r) => r.$ref.replace("#/$defs/", "")).sort();
    const names = recs.map((r) => r.name).sort();
    if (JSON.stringify(refs) !== JSON.stringify(names)) throw new Error(`${file}: oneOf must list every $defs entry`);
  }

  const v = camel(id);
  const T = pascal(id);
  validators.push(`/** ${s.title} (\`schemas/${file}\`) */`);
  validators.push(`export const ${v} = {`);
  for (const r of recs) validators.push(`  ${JSON.stringify(r.name)}: $.type({ ${r.ark.join(", ")} }),`);
  validators.push(`} as const;`, ``);

  const typeNames: string[] = [];
  for (const r of recs) {
    const n = r.name === "*" ? T : `${T}${pascal(r.name)}`;
    typeNames.push(n);
    types.push(`/** ${s.title}${r.name === "*" ? "" : `: \`${r.name}\``} */`, `export interface ${n} {`, ...r.ts, `}`, ``);
  }
  if (disc) types.push(`/** ${s.title} (any modeled kind) */`, `export type ${T} = ${typeNames.join(" | ")};`, ``);

  catalog.push(`  {`);
  catalog.push(`    id: ${JSON.stringify(id)},`);
  catalog.push(`    cli: ${JSON.stringify(cli)},`);
  catalog.push(`    title: ${JSON.stringify(s.title)},`);
  catalog.push(`    discriminator: ${JSON.stringify(disc ?? null)},`);
  catalog.push(`    knownUnmodeled: ${JSON.stringify(s["x-known-unmodeled"] ?? [])},`);
  catalog.push(`    records: {`);
  for (const r of recs) {
    catalog.push(`      ${JSON.stringify(r.name)}: { validator: v.${v}[${JSON.stringify(r.name)}], required: ${JSON.stringify(r.required)}, declared: ${JSON.stringify(r.keys)} },`);
  }
  catalog.push(`    },`, `  },`);
}

const HEADER = "// GENERATED by scripts/generate.ts from schemas/*.json. Do not edit by hand.\n";
const out: Record<string, string> = {
  "validators.ts": `${HEADER}import { $ } from "../scope";\n\n${validators.join("\n")}`,
  "types.ts": `${HEADER}\n${types.join("\n")}`,
  "catalog.ts": `${HEADER}import type { CatalogEntry } from "../catalog-types";\nimport * as v from "./validators";\n\nexport const catalog: readonly CatalogEntry[] = [\n${catalog.join("\n")}\n];\n`,
};

let stale = 0;
if (!CHECK) mkdirSync(OUT, { recursive: true });
for (const [name, body] of Object.entries(out)) {
  const p = join(OUT, name);
  const cur = existsSync(p) ? readFileSync(p, "utf8") : null;
  if (cur === body) continue;
  if (CHECK) { console.error(`stale: src/generated/${name}`); stale++; }
  else { writeFileSync(p, body); console.log(`wrote src/generated/${name}`); }
}
if (CHECK && stale) { console.error("run: bun run generate"); process.exit(1); }
if (CHECK) console.log(`src/generated is up to date (${files.length} schema files)`);
