# agent-session-schemas

Schemas for the files that coding agents write to disk: Claude Code, Codex, Antigravity, Cursor and OpenCode so far.
They are measured against real session stores, not copied from documentation.
They come with strict [ArkType](https://arktype.io) validators and a checker that tells you when a vendor changes its format.

Every tool that reads agent sessions keeps its own parsers, and they break the same way whenever a vendor adds a field.
This repository is meant to be the shared part.

## What is here

| Path | What |
|---|---|
| `schemas/*.json` | **Source of truth.** JSON Schema (2020-12), one file per record family, plus `x-` annotations |
| `src/generated/` | Derived from the JSON: ArkType validators, TypeScript types, a runtime catalog. Never edited by hand |
| `src/validate.ts` | `validateRecord()`: routes a record by its discriminator and names each problem |
| `src/corpus.ts` | `checkCorpus()`: runs every schema over the stores in a home directory, read-only |
| `src/drift.ts` | `recordDrift()`: remembers what appeared, what went away, and what vendors stopped writing between runs |

| Schema file | Agent | Store | Unit |
|---|---|---|---|
| `claude-code.records` | Claude Code | `~/.claude/projects/**/*.jsonl` | one line |
| `claude-code.message` | Claude Code | same | `message` of a user or assistant line |
| `claude-code.usage` | Claude Code | same | `message.usage` |
| `claude-code.blocks` | Claude Code | same | one element of `message.content` |
| `codex.records` | Codex | `~/.codex/{sessions,archived_sessions}/**/rollout-*.jsonl` | one line (the envelope) |
| `codex.response-items`, `codex.events`, `codex.realtime` | Codex | same | the `payload` of a `response_item`, `event_msg` or `realtime_item` line |
| `codex.payloads` | Codex | same | the `payload` of the other line types |
| `codex.items` | Codex | same | `payload.item` of an `item_completed` event |
| `codex.blocks` | Codex | same | one element of a message's or tool output's content |
| `antigravity.steps` | Antigravity CLI | `~/.gemini/antigravity-cli/brain/*/.system_generated/logs/transcript_full.jsonl` | one line |
| `cursor.blobs` | Cursor CLI | `~/.cursor/{chats,acp-sessions}/**/store.db` | a JSON blob with a `role` |
| `cursor.meta` | Cursor CLI | same | the hex-encoded JSON in table `meta` |
| `cursor.sdk` | Cursor SDK | `~/.cursor/projects/*/sdk-agent-store/*/index.db` | one row of `agents`, `runs` or `run_events` |
| `opencode.session` | OpenCode | `~/.local/share/opencode/opencode.db` | one row of table `session` |
| `opencode.messages`, `opencode.parts`, `opencode.part-states` | OpenCode | same | `data` in tables `message` and `part`, and a tool part's `state` |
| `opencode.session-v2` | OpenCode 2 | same | one row of table `session_v2` |
| `opencode.entries`, `opencode.entry-blocks`, `opencode.entry-states` | OpenCode 2 | same | `data` in table `session_message`, its content blocks, and a tool block's `state` |

## Schema conventions

- Each record kind is an object schema with `additionalProperties: false`. An undeclared key is a finding, not noise.
- Files with several kinds set `x-discriminator` (e.g. `type`), list each kind under `$defs` with a `const` discriminator, and reference all of them from `oneOf`.
- `x-known-unmodeled` lists kinds that exist but are not modeled. They are counted, not reported.
- A payload that does not name its own kind is checked together with the name its container gives it: `envelope` in `codex.payloads`, `type` in `opencode.entries`, `table` in `cursor.sdk`. Each file's `description` says so.
- A key is `required` only when every measured record had it and there were enough of them to tell.
- A property without `type` accepts any value. `"object"` means a non-array object, as in JSON Schema.
- `x-source` says where the data lives. `x-provenance` says how the schema was derived (`measured`, `docs` or `source`).
- Only keys and types are recorded. Never put values from a real session in a schema, a test or an issue.

## Use

```ts
import { validators, validateRecord, schemaFor, type ClaudeCodeRecordsUser } from "agent-session-schemas";

// Authoritative ArkType validator for one kind
const out = validators.claudeCodeRecords.user(record);

// Or route by discriminator and get named violations
validateRecord(schemaFor("claude"), record);
// → [{ cli: "claude", record: "user", field: "newField", kind: "unknown-field" }]
```

Install from GitHub, pinned to a tag:

```sh
bun add github:MusiCode1/agent-session-schemas#v0.4.0
```

The package ships TypeScript sources and targets Bun (`checkCorpus` uses `bun:sqlite`).
The validators and types work in any TypeScript runtime.

## Check your own sessions

```sh
bun src/cli.ts check                      # all sources under $HOME
bun src/cli.ts check --cli claude --limit 50
bun src/cli.ts check --json > report.json
bun src/cli.ts drift --state-dir ~/.local/state/agent-session-schemas
```

`check` exits 1 when anything does not match.
The report contains key names, JSON types, counts, CLI versions and file paths, never field values.
`drift` keeps `known.json`, `events.jsonl` and `drift.md` in the state directory, so you can see when a field first showed up.

It also reports:

- **No longer written**: a SQLite table or column, a frequent record kind, or a key nearly every recent record carried, that was there on an earlier run and is absent now. This is judged only where the run had recent data.
- **Unreadable**: every directory, file, store or line that could not be read. Nothing is skipped silently.

It only records drift: changing `schemas/` stays a reviewed, manual step.

## Develop

```sh
bun install
bun run generate          # after editing schemas/*.json
bun run check:generated   # CI fails if src/generated is stale
bun test
bun run typecheck
```

See [CONTRIBUTING.md](CONTRIBUTING.md) to add a field, a record kind or a new agent.

## License

[MIT](LICENSE)
