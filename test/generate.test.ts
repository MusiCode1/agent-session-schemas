import { expect, test } from "bun:test";
import { join } from "node:path";

test("src/generated matches schemas/*.json", () => {
  const p = Bun.spawnSync(["bun", join(import.meta.dir, "..", "scripts", "generate.ts"), "--check"]);
  expect(p.stderr.toString()).toBe("");
  expect(p.exitCode).toBe(0);
});
