---
name: yam-db
description: Work with Git-tracked yam-db catalogs through the `yam` CLI. Use when a repository contains `.yamrc` and `schema.yaml`, or when asked to validate, inspect, query, or mutate a YAML catalog managed by yam-db. Covers catalog concepts and the inline-only `yam run` JavaScript workflow.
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

The exploratory CLI is intentionally small. Do not assume support for `yam init`, a query command, SQL, SQLite, script files, standard input, TypeScript, sharding, export, fingerprinting, migrations, or remote synchronization.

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

Confirm exact field names and required values from `schema.yaml`. Use IDs returned by `insert` for related records created in the same invocation.

## Handle shell and execution limits

- Treat inline code as trusted local execution with the current user's permissions.
- Assume the command may be stored in shell history. Never place credentials or private values in it.
- Prefer a single-quoted shell argument and double-quoted JavaScript strings, as in the examples.
- Keep the script cohesive. If quoting becomes difficult, simplify the code rather than switching to an unsupported file or stdin form.
- If the script throws or the resulting catalog fails validation, expect no YAML write.
- Expect returned YAML data first by default, followed by inserted, updated, and deleted operation counts after a successful mutation. Pass `--json` when a machine-readable JSON result is more useful. Read-only runs print only returned data and incidental `console.log` output.
- If an exploratory write produces an unexpected diff, inspect it first. Use Git recovery only after confirming the exact files and preserving unrelated changes.

## Keep the scope narrow

Use synthetic records when testing new schema or SDK behavior. Prefer the simplest operation that validates the concept. Do not add production hardening, generated clients, cache layers, new CLI commands, or schema features unless the current task explicitly requires them.
