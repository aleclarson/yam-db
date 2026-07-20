# Minimal pre-alpha first steps

Status: exploratory V1 implemented
Last reviewed: 2026-07-20

[Back to design overview](./README.md)

## Implementation outcome

The V1 loop is implemented with Node.js 22.13+, `@alloc/cmd-ts`, `yaml`, and built-in `node:sqlite`:

- `yam validate` validates the YAML catalog independently of SQLite.
- `yam query '<sql>'` rebuilds an in-memory projection, rejects non-read-only or additional statements, and prints a JSON array.
- `yam run '<code>'` applies the automatic synchronous default-function wrapper and exposes `all`, `get`, `insert`, `update`, and `delete`.
- The experimental format is frozen by the [synthetic catalog](../examples/synthetic-catalog), containing 2 categories, 4 groupings, 12 items, and 60 prompts.
- Automated and manual workflow trials cover deterministic round-trips, relational joins, multi-table inserts, presentation edits, ordering changes, slug renames, generated IDs, restricted deletion, and validation-before-write.

The trial confirmed that the three-command loop works without adding init, file/stdin scripts, TypeScript execution, sharding, caching, exports, or production hardening. The remaining sections preserve the roadmap and stopping criteria that produced this implementation.

## Goal

Find the simplest useful shape for inspecting, querying, and changing a Git-tracked YAML catalog. V1 is an exploration, not a production-ready professional tool. It should optimize for a short implementation, a small mental model, and fast learning.

Git is the recovery mechanism during this phase. Generate synthetic proof data and commit it before experiments, so an incorrect write can be inspected and reverted. Do not make yam-db the only copy of valuable data until the identity and serialization contracts have settled.

## Working principles

- Build one thin vertical slice before designing every schema feature.
- Prefer fewer concepts even when that means repeating work or replacing code later.
- Prefer obvious, replaceable implementation choices over extensible frameworks.
- Keep YAML as the only durable input and SQLite as a disposable projection.
- Use one file per table. Do not implement sharding until a real conflict or file-size problem appears.
- Rebuild SQLite on demand. Do not implement cache invalidation.
- Treat one script invocation as one mutation unit. Do not expose nested or multi-transaction behavior.
- Support one inline JavaScript string only. Do not load a file or standard input.
- Treat exact CLI, schema, and SDK syntax as experimental until the proof catalog has gone through several edits.
- Preserve the cheap, defining invariants: generated IDs, read-only SQL, validation before serialization, deterministic output, and managed paths staying inside the catalog directory.

## First usable slice

The first slice should support this loop:

```text
YAML files -> validate -> query -> scripted mutation -> deterministic YAML diff
```

It needs only three commands:

| Command            | Pre-alpha behavior                                                                                                                                                                              |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `yam validate`     | Load `.yamrc`, `schema.yaml`, and one YAML file per table; report schema, type, uniqueness, and foreign-key errors.                                                                             |
| `yam query <sql>`  | Rebuild an in-memory or temporary SQLite projection and execute one read-only query.                                                                                                            |
| `yam run '<code>'` | Wrap one trusted function-body string in `export default function ({ db }) { … }`, invoke it with the catalog context, validate the result, and rewrite affected table files deterministically. |

Create `.yamrc`, `schema.yaml`, and proof data manually at first. `yam init`, script files, standard input, TypeScript, export commands, and fingerprint commands should wait until the core loop is demonstrably useful.

### Minimal schema surface

Implement only what the representative proof catalog needs:

- tables and ordered fields;
- one generated immutable `id` per record;
- `string`, `boolean`, safe `integer`, `enum`, and JSON-compatible values;
- required versus nullable fields;
- single-field and composite unique constraints;
- foreign keys targeting `id`, with delete restricted;
- explicit `orderBy`, with `id` as the final tie-breaker;
- one file per table.

Defaults, dates, timestamps, portable check expressions, cascades, alternate-key references, reusable schema fragments, and physical storage options are not part of the first slice.

### Minimal mutation API

Treat the inline string as the unit of work. The user supplies only the function body. yam-db constructs and invokes this module shape automatically:

```js
export default function ({ db }) {
  // inline code is inserted here
}
```

The exploratory wrapper is synchronous; async execution does not earn its place until the API needs it. An explicit `transaction` API does not earn its place either:

```sh
yam run '
const item = db.table("items").insert({
  category_id: "...",
  slug: "playing-piano",
  label: "Playing piano",
  position: 10,
  presentation: null,
})

db.table("prompts").insert({
  item_id: item.id,
  intent: "origin_story",
  text: "How did you first get interested in playing piano?",
  position: 10,
})
'
```

The initial table API can be limited to `all`, `get`, `insert`, `update`, and `delete`. Runtime validation is sufficient; do not generate TypeScript types yet. If the script returns normally, validate and write its in-memory result. If it throws, write nothing. This is enough transaction behavior for the exploration.

## Milestones

### 1. Representative fixture and format spike

- Create a disposable generic fixture with 2 categories, 4 groupings, 12 items, and 60 prompts.
- Write the smallest proposed `.yamrc` and `schema.yaml` that describe it.
- Choose a YAML parser/emitter based on duplicate-key handling, deterministic output, and usable diagnostics.
- Use UUIDv4 from the platform during the spike if it avoids a dependency; decide the permanent ID format before managing real catalog data.

Exit condition: one process can load the fixture into a normalized in-memory catalog and emit stable YAML twice without a second diff.

### 2. Validation and deterministic serialization

- Validate IDs, supported scalar values, nullability, enums, uniqueness, foreign keys, and ordering.
- Normalize fields into schema order and records into declared order.
- Rewrite only affected table files.
- Produce errors that identify the table, record, and field.

Exit condition: intentional malformed fixtures fail clearly, and a one-record edit produces an understandable Git diff.

### 3. Read-only SQL

- Recreate SQLite for every `yam query` invocation.
- Project all supported tables and values.
- Allow one read-only SQL statement and print JSON rows initially.
- Keep SQLite schema construction local to the projection code; do not treat SQLite validation as authoritative.

Exit condition: joins across categories, items, and prompts answer questions that are awkward to answer by reading YAML.

### 4. Scripted mutation and workflow trial

- Accept one required inline-code positional argument and reject extra positionals.
- Wrap the string in `export default function ({ db }) { … }`, evaluate the generated module, and invoke its default export with the experimental `db` binding.
- Expose the minimal table API on one in-memory catalog.
- Generate IDs on insert and reject supplied or updated IDs.
- Validate the complete in-memory result before writing deterministic YAML.
- Print a short summary of inserted, updated, and deleted IDs.
- Recreate a few real catalog edits against the representative fixture: add five prompts, revise localized presentation data, move an item, rename a slug, and delete a restricted parent.
- Have an agent perform the changes through `yam run`, then review only the Git diff.
- Record friction in SDK calls, diagnostics, schema expression, and YAML layout.
- Decide whether the basic product shape is useful before adding another capability.

Exit condition: a throwaway script can complete the representative edits, and the team can say whether yam-db is materially better than editing the YAML directly.

Stop V1 here. Export, fingerprinting, Postgres materialization, TypeScript execution, script files, standard input, bulk helpers, and sharding belong to a later experiment only if the basic authoring loop proves useful.

## Safety and hardening deliberately deferred

The pre-alpha may use a simple write strategy: serialize to temporary files, then rename each affected table file. Validation occurs before replacement, but a crash between multiple renames may leave a mixed checkout. Git and the committed fixture are the recovery path.

Defer all of the following until the core loop proves valuable or real usage demands them:

- durable journals, preimage backups, fsync, and automatic crash recovery;
- cross-file atomic visibility;
- an explicit transaction API or multiple transactions per script;
- catalog locks, stale-input digests, and concurrent-writer support;
- Git merge-base identity checks and destructive-change approval policy;
- automatic detection of delete-and-recreate mistakes;
- dedicated re-key, rename, reshard, diff, and bulk CLI commands;
- comment preservation;
- YAML sharding and shard migration;
- SQLite caching and cache invalidation;
- TypeScript generation and generated clients;
- sandboxing, subprocess isolation, or execution of untrusted scripts;
- script-file and standard-input loading, module imports, and source maps;
- shell-history and quoting mitigations beyond clearly documenting that inline code is passed through the user's shell;
- deterministic export and catalog fingerprint commands;
- Postgres migrations or production index recommendations;
- cross-platform crash guarantees and exhaustive fault injection.

These are deferrals, not claims that the risks do not exist. Before yam-db manages valuable data without an independently verified Git restore path, the durability and concurrency contract must be revisited.

## Tests worth keeping from day one

Even in a functionality-first spike, a small test suite prevents misleading experiments:

- parse and re-emit produces identical bytes;
- field and record ordering is deterministic;
- inserts generate IDs and normal updates cannot change them;
- invalid foreign keys and duplicate unique values fail;
- SQL cannot modify the projection or YAML;
- a failed validation writes no table files;
- one representative script produces the expected semantic result and Git-shaped YAML diff.

Avoid broad platform matrices, recovery fault injection, performance suites, API snapshots, and compatibility promises until the interfaces begin to settle.

## Decision checkpoint

After the workflow trial, stop and review the evidence. Continue only if scripted catalog edits and SQL queries are clearly easier to use and review than ad hoc YAML/JSON changes. At that point, choose at most one next investment from observed pressure:

1. TypeScript, script-file, or standard-input ergonomics for agents;
2. export and downstream materialization;
3. sharding for Git contention;
4. durability and concurrency hardening;
5. richer schema semantics.

Do not pursue all five in parallel. The first roadmap succeeds by finding the package's useful core, not by approximating the full architecture quickly.
