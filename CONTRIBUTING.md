# Contributing

## Report drift

Run `bun src/cli.ts check` on your machine and open an issue with the violation lines.
Include the agent and its version. The lines carry only key names, types and counts.
**Do not attach session files or field values.** Sessions hold private prompts, code, paths and secrets.

## Change a schema

1. Edit `schemas/<id>.json` only. Add the key with the JSON types you observed; use an array for several types.
2. A key that appears only sometimes is optional: leave it out of `required`.
3. A new record kind needs a `$defs` entry with a `const` discriminator, and a `$ref` in `oneOf`.
   A kind you have seen but do not want to model goes into `x-known-unmodeled`.
4. `bun run generate`, then `bun test` and `bun run typecheck`.
5. In the PR, say how you know: measured on N records of version X, vendor docs, or vendor source (link a commit).

## Add an agent

- Add `schemas/<agent>.<family>.json` with `x-cli`, `x-source` and `x-provenance`.
- Teach `src/corpus.ts` where the agent stores its sessions, and keep it read-only.
- Add a synthetic store to `test/corpus.test.ts`.

## Tests and fixtures

Fixtures are synthetic and written by hand. Never copy a real session, even a redacted one.
`test/validate.test.ts` builds a minimal and a full instance of every modeled kind from the schema itself,
so a new kind is covered without new fixtures.
