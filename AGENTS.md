# AGENTS.md: agent-session-schemas

Public repository. Schemas for coding-agent session formats, ArkType validators derived from them, and a read-only drift checker.

## Rules

- `schemas/*.json` is the only source of truth. After any change run `bun run generate` and commit `src/generated/` with it.
- Never edit `src/generated/` by hand. CI runs `bun run check:generated`.
- Nothing from a real session enters this repository: no values, no paths from a real machine, no counts from a private corpus.
  Key names and JSON types are fine. Fixtures are synthetic.
- The checker never writes to a session store. SQLite is opened `readonly`.
- Changing a schema is a manual, reviewed step. `drift` records findings and must not edit `schemas/`.

## Commands

```sh
bun install
bun run generate
bun run check:generated
bun test
bun run typecheck
bun src/cli.ts check [--cli claude|codex|antigravity|cursor|opencode] [--limit N] [--json]
bun src/cli.ts drift --state-dir DIR
```

## Layout

See README.md. Report-facing violation kinds are `missing-required`, `wrong-type`, `unknown-field` and `unknown-record`.
Consumers may relabel them, but must not change what they mean.
