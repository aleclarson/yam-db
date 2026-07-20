# yam-db

yam-db is an exploratory CLI for querying and editing small, Git-tracked YAML catalogs. YAML is durable state; SQLite is rebuilt in memory for each query.

Requires Node.js 22.13 or newer.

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

Validation covers the schema, values, UUIDv4 IDs, uniqueness, references, and record order without using SQLite.

## Query

Pass one read-only SQL statement. A new in-memory SQLite projection is built for every invocation, and results are printed as one JSON array.

```sh
yam query '
SELECT i.slug, COUNT(p.id) AS prompt_count
FROM items AS i
LEFT JOIN prompts AS p ON p.item_id = i.id
GROUP BY i.id
ORDER BY i.position, i.id
'
```

SQL writes, PRAGMAs, and additional statements are rejected.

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

Script files, stdin, TypeScript, imports, async scripts, SQL mutation, sharding, caching, exports, and production durability are intentionally unsupported.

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
