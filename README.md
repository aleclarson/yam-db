# yam-db

yam-db is an exploratory CLI for inspecting and editing small, Git-tracked YAML catalogs with inline JavaScript. YAML is durable state.

Requires Node.js 20.18 or newer.

```sh
pnpm add -D yam-db
```

## Catalog layout

Create `.yamrc` at the project root:

```json
{
  "formatVersion": 1,
  "dataDirectory": "catalog"
}
```

The data directory contains `schema.yaml` and one `<table>.yaml` file per declared table:

```text
catalog/
├── schema.yaml
├── categories.yaml
└── items.yaml
```

The experimental schema supports `id`, `string`, `boolean`, `integer`, `enum`, and `json` fields; nullability; unique field groups; ID references; and explicit ordering. See the complete [synthetic catalog](./examples/synthetic-catalog) for the current format.

## Validate

Run from the project or any directory beneath it:

```sh
yam validate
```

Validation covers the schema, values, UUIDv4 IDs, uniqueness, references, and record order.

## Inspect

Use `yam run` with ordinary JavaScript. `all()` and `get(id)` return isolated record copies, so reads cannot mutate the catalog accidentally. Return any JSON-serializable value to print it as YAML.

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

Pass `--json` to print the returned data as formatted JSON instead:

```sh
yam run --json 'return db.table("items").all()'
```

Returning `undefined` prints nothing. Read-only runs do not rewrite YAML or print a mutation summary. Scripts may still use `console.log` for incidental output.

## Mutate

Pass one synchronous inline JavaScript function body:

```sh
yam run '
const item = db.table("items").insert({
  grouping_id: "00000000-0000-4000-8000-000000000101",
  slug: "composing-music",
  label: "Composing music",
  active: true,
  presentation: null,
  position: 40,
})

db.table("prompts").insert({
  item_id: item.id,
  intent: "origin_story",
  text: "How did you begin composing music?",
  position: 10,
})
'
```

yam-db wraps the supplied body automatically:

```js
export default function ({ db }) {
  // supplied inline code
}
```

The table API is:

- `db.table("name").all()`
- `db.table("name").get(id)`
- `db.table("name").insert(recordWithoutId)`
- `db.table("name").update(id, patchWithoutId)`
- `db.table("name").delete(id)`

Inserts generate UUIDv4 IDs. IDs cannot be supplied or updated. The entire in-memory result is validated before affected table files are rewritten deterministically. If the script throws or validation fails, no table file is written.

Script files, stdin, TypeScript, imports, async scripts, SQL, SQLite, sharding, caching, exports, and production durability are intentionally unsupported.

## Agent workflow

The repository includes a [yam-db skill](./skills/yam-db/SKILL.md) that teaches agents to validate, inspect, mutate, revalidate, and review the Git diff.

## Development

```sh
pnpm typecheck
pnpm lint
pnpm test --run
pnpm build
```

The broader architecture remains documented under [design](./design/README.md).
