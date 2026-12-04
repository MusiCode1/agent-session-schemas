import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { catalog, schemaFor, validateRecord } from "../src";

/** Synthetic sample value for a JSON Schema property. Never taken from a real session. */
function sample(p: { type?: string | string[]; const?: string }): unknown {
  if (p.const !== undefined) return p.const;
  const t = Array.isArray(p.type) ? p.type[0] : p.type;
  switch (t) {
    case "string": return "x";
    case "number": return 1;
    case "boolean": return true;
    case "object": return {};
    case "array": return [];
    case "null": return null;
    default: return "anything";
  }
}

const DIR = join(import.meta.dir, "..", "schemas");
const files = readdirSync(DIR).filter((f) => f.endsWith(".json"));

describe("every modeled record accepts its minimal synthetic instance", () => {
  for (const f of files) {
    const s = JSON.parse(readFileSync(join(DIR, f), "utf8"));
    const entry = catalog.find((c) => c.id === f.replace(/\.json$/, ""))!;
    const defs: Record<string, any> = s["x-discriminator"] ? s.$defs : { "*": s };
    for (const [name, def] of Object.entries(defs)) {
      test(`${entry.id}#${name}`, () => {
        const minimal = Object.fromEntries((def.required ?? []).map((k: string) => [k, sample(def.properties[k])]));
        expect(validateRecord(entry, minimal)).toEqual([]);
        const full = Object.fromEntries(Object.entries(def.properties).map(([k, p]) => [k, sample(p as any)]));
        expect(validateRecord(entry, full)).toEqual([]);
      });
    }
  }
});

describe("violations", () => {
  const claude = schemaFor("claude");
  const base = { type: "user", uuid: "u1", timestamp: "2026-01-01T00:00:00Z", sessionId: "s1" };

  test("unknown field", () => {
    expect(validateRecord(claude, { ...base, brandNew: 1 })).toEqual([
      { cli: "claude", record: "user", field: "brandNew", kind: "unknown-field" },
    ]);
  });

  test("missing required", () => {
    const { uuid: _uuid, ...rest } = base;
    expect(validateRecord(claude, rest)).toEqual([
      { cli: "claude", record: "user", field: "uuid", kind: "missing-required" },
    ]);
  });

  test("wrong type reports the observed JSON type once", () => {
    expect(validateRecord(claude, { ...base, uuid: 7 })).toEqual([
      { cli: "claude", record: "user", field: "uuid", kind: "wrong-type", got: "number" },
    ]);
  });

  test("an array is not an object", () => {
    expect(validateRecord(claude, { ...base, message: [] })).toEqual([
      { cli: "claude", record: "user", field: "message", kind: "wrong-type", got: "array" },
    ]);
  });

  test("union types and any", () => {
    expect(validateRecord(claude, { ...base, toolUseResult: [], parentUuid: null, queueSkipAttachments: 5 })).toEqual([]);
  });

  test("unknown record kind", () => {
    expect(validateRecord(claude, { type: "never-seen" })).toEqual([
      { cli: "claude", record: "never-seen", field: "type", kind: "unknown-record" },
    ]);
  });

  test("missing discriminator", () => {
    expect(validateRecord(claude, { uuid: "x" })).toEqual([
      { cli: "claude", record: "(empty)", field: "type", kind: "unknown-record" },
    ]);
  });

  test("known-unmodeled kinds pass silently", () => {
    expect(validateRecord(claude, { type: "summary", anything: 1 })).toEqual([]);
  });

  test("non-object input", () => {
    expect(validateRecord(claude, null)[0]?.kind).toBe("unknown-record");
    expect(validateRecord(claude, [1])[0]?.kind).toBe("unknown-record");
  });

  test("single-kind schema", () => {
    const oc = schemaFor("opencode.session");
    expect(validateRecord(oc, { id: "s", cost: "free", extra_col: 1 })).toEqual([
      { cli: "opencode.session", record: "*", field: "cost", kind: "wrong-type", got: "string" },
      { cli: "opencode.session", record: "*", field: "extra_col", kind: "unknown-field" },
    ]);
  });

  test("order: missing required first, then the record's own key order", () => {
    const { timestamp: _t, ...rest } = base;
    const v = validateRecord(claude, { zeta: 1, ...rest, uuid: 3 });
    expect(v.map((x) => `${x.field}:${x.kind}`)).toEqual(["timestamp:missing-required", "zeta:unknown-field", "uuid:wrong-type"]);
  });
});
