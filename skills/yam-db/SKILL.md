---
name: yam-db
description: Work with Git-tracked yam-db catalogs through the `yam` CLI. Use when a repository contains `.yamrc` and `schema.yaml`, or when asked to validate, query, inspect, or mutate a YAML catalog managed by yam-db. Covers catalog concepts, read-only SQL, and the exploratory inline-only `yam run` workflow.
---

# yam-db

Use `yam` to work with a small relational catalog whose durable state is YAML in Git. Treat SQLite as a disposable query projection and managed YAML as the source of truth.

Require Node.js 22.13 or newer. Use the repository's `examples/synthetic-catalog` when a concrete current-format reference is needed.

## Understand the model

- Find `.yamrc` from the working directory and read its configured data directory.
- Read the data directory's `schema.yaml` before assuming table or field names.
- Treat each `<table>.yaml` file beside `schema.yaml` as physical storage for one logical table.
- Treat `id` as generated immutable identity. Omit it on insert and never patch it.
- Treat `slug` as editable human-facing identity and `position` as explicit editable order when those fields exist.
- Follow schema nullability, enum, uniqueness, foreign-key, and ordering rules.
- Expect deterministic serialization so a semantic change produces a reviewable Git diff.

The exploratory CLI is intentionally small. Do not assume support for `yam init`, script files, standard input, TypeScript, sharding, export, fingerprinting, migrations, or remote synchronization.

## Follow the normal workflow

1. Inspect `.yamrc`, `schema.yaml`, relevant table definitions, and `git status`.
2. Run `yam validate` before changing data.
3. Use `yam query '<sql>'` to inspect relationships or select target IDs.
4. Use one `yam run '<code>'` invocation for the complete mutation.
5. Run `yam validate` again.
6. Inspect `git diff` and confirm only intended semantic changes occurred.

Do not directly edit managed table YAML unless the user asks or the CLI cannot express the experiment. Do not discard unrelated working-tree changes.

## Validate a catalog

```sh
yam validate
```

Use validation after direct Git conflict resolution and before trusting query or mutation results. Fix reported schema, type, uniqueness, foreign-key, or ordering errors at their source.

## Query with read-only SQL

Pass one SQL string:

```sh
yam query '
SELECT i.id, i.slug, COUNT(p.id) AS prompt_count
FROM items AS i
LEFT JOIN prompts AS p ON p.item_id = i.id
GROUP BY i.id, i.slug
ORDER BY i.position, i.id
'
```

Use SQL only for reads. Mutate the in-memory catalog through `yam run`, not through SQLite.

Expect one JSON array on standard output. SQL writes, PRAGMAs, and additional statements are rejected.

## Run an inline mutation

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
- Expect successful runs to print inserted, updated, and deleted operation counts.
- If an exploratory write produces an unexpected diff, inspect it first. Use Git recovery only after confirming the exact files and preserving unrelated changes.

## Keep the scope narrow

Use synthetic records when testing new schema or SDK behavior. Prefer the simplest operation that validates the concept. Do not add production hardening, generated clients, cache layers, new CLI commands, or schema features unless the current task explicitly requires them.
