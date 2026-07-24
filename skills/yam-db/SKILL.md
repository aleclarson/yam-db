---
name: yam-db
description: Work with Git-tracked yam-db catalogs through the `yam` CLI and package API. Use when a repository contains `.yamrc` and `schema.yaml`, or when asked to validate, inspect, query, mutate, fingerprint, or materialize a YAML catalog managed by yam-db. Covers the inline-only `yam run` workflow and downstream snapshot-import conventions.
---

# yam-db

Use `yam` to work with a small relational catalog whose durable state is YAML in Git. Use ordinary inline JavaScript for both reads and mutations.

Require Node.js 20.18 or newer. Use the repository's `examples/synthetic-catalog` when a concrete current-format reference is needed.

## Understand the model

- Find `.yamrc` from the working directory and read its configured data directory.
- Read the data directory's `schema.yaml` before assuming table or field names.
- Treat each `<table>.yaml` file beside `schema.yaml` as physical storage for one logical table.
- Treat `id` as generated immutable identity. Omit it on insert and never patch it.
- Treat `slug` as editable human-facing identity and `position` as explicit editable order when those fields exist.
- Follow schema nullability, enum, uniqueness, foreign-key, and ordering rules.
- Expect deterministic serialization so a semantic change produces a reviewable Git diff.

The exploratory CLI is intentionally small. Do not assume support for `yam init`, a query or export command, SQL, SQLite, script files, standard input, TypeScript, sharding, migrations, or remote synchronization. Use the package API for validated snapshots and fingerprints.

## Follow the normal workflow

1. Inspect `.yamrc`, `schema.yaml`, relevant table definitions, and `git status`.
2. Run `yam validate` before changing data.
3. Use one `yam run '<code>'` invocation to inspect records or perform the complete mutation.
4. Run `yam validate` again after mutation.
5. Inspect `git diff` and confirm only intended semantic changes occurred.

Do not directly edit managed table YAML unless the user asks or the CLI cannot express the experiment. Do not discard unrelated working-tree changes.

## Validate a catalog

```sh
yam validate
```

Use validation after direct Git conflict resolution and before trusting inline read or mutation results. Fix reported schema, type, uniqueness, foreign-key, or ordering errors at their source.

## Inspect with inline JavaScript

Use `all()` to filter, map, and join records in memory:

```sh
yam run '
const items = db.table("items").all()
const prompts = db.table("prompts").all()

const counts = items.map(item => ({
  slug: item.slug,
  prompt_count: prompts.filter(prompt => prompt.item_id === item.id).length,
}))

return counts
'
```

`all()` and `get(id)` return isolated copies. Return a JSON-serializable value to print it as YAML, or pass `--json` to print formatted JSON. Returning `undefined` prints nothing. A read-only run writes no YAML and prints no mutation summary; use `console.log` only for incidental output.

## Run inline code

Pass exactly one inline JavaScript function body:

```sh
yam run '
const item = db.table("items").insert({
  category_id: "01900000-0000-4000-8000-000000000001",
  slug: "playing-piano",
  label: "Playing piano",
  position: 10,
  presentation: null,
})

db.table("prompts").insert({
  item_id: item.id,
  intent: "origin_story",
  text: "How did you begin playing piano?",
  position: 10,
})
'
```

yam-db automatically constructs and invokes this module shape:

```js
export default function ({ db }) {
  // supplied inline code
}
```

Supply only the function body. Do not include `export default`, a surrounding function, a file path, `--stdin`, TypeScript syntax, or `await`.

The initial table API is:

- `db.table("name").all()`
- `db.table("name").get(id)`
- `db.table("name").insert(recordWithoutId)`
- `db.table("name").update(id, patchWithoutId)`
- `db.table("name").delete(id)`

Confirm exact field names and required values from `schema.yaml`. Use IDs returned by `insert` for related records created in the same invocation. Record-local field and value errors throw from `insert` or `update`; uniqueness and reference validation waits until the complete script returns so related multi-step changes can repair temporary inconsistency.

## Handle shell and execution limits

- Treat inline code as trusted local execution with the current user's permissions.
- Assume the command may be stored in shell history. Never place credentials or private values in it.
- Prefer a single-quoted shell argument and double-quoted JavaScript strings, as in the examples.
- Keep the script cohesive. If quoting becomes difficult, simplify the code rather than switching to an unsupported file or stdin form.
- If the script throws or the resulting catalog fails validation, expect no YAML write.
- Expect returned YAML data first by default, followed by inserted, updated, and deleted operation counts after a successful mutation. Pass `--json` when a machine-readable JSON result is more useful. Read-only runs print only returned data and incidental `console.log` output.
- If an exploratory write produces an unexpected diff, inspect it first. Use Git recovery only after confirming the exact files and preserving unrelated changes.
- Treat an `update` whose patch is already logically equal as a successful no-op: it returns the existing record, prints no mutation summary by itself, and rewrites no table. Object key order is ignored; array order is significant.

## Materialize a snapshot downstream

Use the package API from application-owned importer code; do not parse the managed YAML directly:

```ts
import { fingerprintContent, readCatalogSnapshot } from 'yam-db'

const snapshot = readCatalogSnapshot()
```

Let `readCatalogSnapshot()` discover the nearest `.yamrc` from `process.cwd()`, or pass `{ cwd }` to choose the discovery start. Treat `snapshot.fingerprint` as the identity of the complete validated catalog state.

Follow this full-snapshot convention:

1. Skip the import when the current downstream catalog fingerprint already equals `snapshot.fingerprint`.
2. Otherwise, begin one downstream transaction and create a new import ID.
3. Upsert every snapshot record by immutable `id`; stamp it with the import ID and clear its catalog-removal marker so restored IDs reactivate.
4. Soft-delete catalog-managed rows not stamped with the current import ID. Scope this operation by catalog source or equivalent ownership marker; never sweep application-owned rows.
5. Store `snapshot.fingerprint` as the materialized fingerprint and commit.

Skip content revisions for disposable development databases and events; update the current projection in place. Add immutable revisions before retaining production or production-like events whose exact historical content must remain auditable. Let the importer decide which fields create a revision and hash only that projection:

```ts
const prompt = snapshot.tables.prompts[0]
const revision = fingerprintContent({
  text: prompt.text,
  options: prompt.options,
})
```

Keep content revision policy separate from whole-catalog change detection. Do not add revision tables to a development workflow merely for production parity, but do not defer them until after meaningful retained events already exist. At this catalog scale, re-upsert the complete snapshot after a fingerprint change instead of comparing record sets. If repeated upserts cause timestamp or trigger churn, use Postgres `IS DISTINCT FROM` guards for domain fields while still stamping every present row with the current import ID. Keep database connections, mappings, transactions, migrations, SQL, and exact-content retention in the consuming application.

## Keep the scope narrow

Use synthetic records when testing new schema or SDK behavior. Prefer the simplest operation that validates the concept. Do not add production hardening, generated clients, cache layers, new CLI commands, or schema features unless the current task explicitly requires them.
