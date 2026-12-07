import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Synthetic sample value for a JSON Schema property. Never taken from a real session. */
export function sample(p: { type?: string | string[]; const?: string }): unknown {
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

/** The smallest synthetic record a schema accepts. */
export function minimal(cli: string, kind = "*"): Record<string, any> {
  const file = readdirSync(DIR).map((f) => JSON.parse(readFileSync(join(DIR, f), "utf8"))).find((s) => s["x-cli"] === cli);
  const def = kind === "*" ? file : file.$defs[kind];
  return Object.fromEntries((def.required ?? []).map((k: string) => [k, sample(def.properties[k])]));
}
