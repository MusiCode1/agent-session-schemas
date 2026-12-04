import { type } from "arktype";
import type { CatalogEntry } from "./catalog-types";
import { catalog } from "./generated/catalog";

export type FieldType = "string" | "number" | "boolean" | "object" | "array" | "null" | "other";

export type ViolationKind =
  /** A required key is absent. */
  | "missing-required"
  /** A declared key holds a value of a type the schema does not list. */
  | "wrong-type"
  /** A key the schema does not declare. */
  | "unknown-field"
  /** The discriminator value is neither modeled nor listed as known-unmodeled. */
  | "unknown-record";

export type Violation = {
  /** Catalog `cli` of the schema, e.g. `claude`. */
  cli: string;
  /** Record kind, `*` for single-kind schemas, `(empty)` when the discriminator is missing. */
  record: string;
  /** The key concerned (the discriminator for `unknown-record`). */
  field: string;
  kind: ViolationKind;
  /** Observed JSON type, for `wrong-type`. */
  got?: FieldType;
};

export const EMPTY_RECORD = "(empty)";

/** JSON type of a value, with arrays and null told apart from objects. */
export function typeOf(v: unknown): FieldType {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  const t = typeof v;
  return t === "string" || t === "number" || t === "boolean" || t === "object" ? t : "other";
}

/** Look up a schema by its report name (`claude`, `codex`, `cursor.blob`, ...). */
export function schemaFor(cli: string): CatalogEntry {
  const e = catalog.find((c) => c.cli === cli);
  if (!e) throw new Error(`no schema for ${cli}`);
  return e;
}

/**
 * Check one record against a schema. ArkType decides what is wrong; this
 * function only routes by discriminator and names each problem. Violations
 * come out in a stable order: missing required keys in schema order, then
 * problems with present keys in the record's own key order.
 */
export function validateRecord(entry: CatalogEntry, obj: unknown): Violation[] {
  const isObj = obj !== null && typeof obj === "object" && !Array.isArray(obj);
  const o = (isObj ? obj : {}) as Record<string, unknown>;
  const d = entry.discriminator;
  const kind = d ? String(o[d] ?? "") : "*";
  const rec = entry.records[kind];
  if (!isObj || !rec) {
    if (isObj && entry.knownUnmodeled.includes(kind)) return [];
    return [{ cli: entry.cli, record: (isObj && kind) || EMPTY_RECORD, field: d ?? "", kind: "unknown-record" }];
  }
  const result = rec.validator(o);
  if (!(result instanceof type.errors)) return [];

  const byKey = new Map<string, string>();
  for (const e of result) {
    const key = String(e.path[0] ?? "");
    if (!byKey.has(key)) byKey.set(key, e.code);
  }
  const declared = new Set(rec.declared);
  const out: Violation[] = [];
  const name = (key: string): Violation => {
    const base = { cli: entry.cli, record: kind, field: key };
    if (!declared.has(key)) return { ...base, kind: "unknown-field" };
    if (byKey.get(key) === "required") return { ...base, kind: "missing-required" };
    return { ...base, kind: "wrong-type", got: typeOf(o[key]) };
  };
  const done = new Set<string>();
  for (const key of rec.required) if (!(key in o) && byKey.has(key)) { out.push(name(key)); done.add(key); }
  for (const key of Object.keys(o)) if (byKey.has(key) && !done.has(key)) { out.push(name(key)); done.add(key); }
  // Anything ArkType reported that the two passes above did not reach.
  for (const key of byKey.keys()) if (!done.has(key)) out.push(name(key));
  return out;
}
