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

### Portable source boundary

yam-db accepts a deliberately small YAML 1.2 profile. Mappings must have string keys;
anchors, aliases, tags, merge keys, and YAML directives are unsupported. Plain `null`,
booleans, and numbers must use lowercase JSON spellings and finite JSON decimal syntax;
integer values must also be safely representable by JavaScript. YAML 1.2 tokens such as
`yes` and date-looking text remain strings. Duplicate keys are rejected in both YAML and
the JSON `.yamrc`.

`.yamrc` accepts only `formatVersion` and a relative `dataDirectory`. Forward slashes are
required so the same config resolves consistently on every supported operating system,
and both lexical and symlink escapes from the project or data directory are rejected.
See the [hostile-input experiment](./design/yaml-schema-boundary.md) for the complete case
matrix and deliberate pre-alpha deferrals.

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

Inserts generate UUIDv4 IDs. IDs cannot be supplied or updated. Inserted and updated records are checked immediately for unknown or missing fields and invalid values, so a script may catch an operation error without retaining an invalid record. Catalog-wide uniqueness and reference checks remain deferred until the script completes, allowing one script to repair temporary cross-record or cross-table inconsistency. The final records are sorted and the entire in-memory result is validated before affected table files are rewritten deterministically. If the script throws or validation fails, no table file is written.

An `update` whose patch is already logically equal returns the existing record without incrementing the update count or rewriting the table. Equality follows yam-db's JSON value semantics: object key order is ignored, while array order is significant.

Script files, stdin, TypeScript, imports, async scripts, SQL, SQLite, sharding, caching, export commands, and production durability are intentionally unsupported.

## Materialize downstream

Use the package API to read a validated logical snapshot. With no options, discovery starts at `process.cwd()` and walks upward to the nearest `.yamrc`:

```ts
import { fingerprintContent, readCatalogSnapshot } from 'yam-db'

const snapshot = readCatalogSnapshot()
const prompt = snapshot.tables.prompts[0]
const promptRevision = fingerprintContent({
  text: prompt.text,
  options: prompt.options,
})
```

The snapshot contains the schema, logical tables, and a deterministic SHA-256 fingerprint. An application-owned importer can skip work when that fingerprint is already materialized. Otherwise, it should transactionally upsert every record by immutable ID, stamp each row with the current import ID, reactivate rows that reappear, and soft-delete managed rows not stamped by the current import. Scope soft deletion to the catalog source so application-owned rows are never affected.

Disposable development databases do not need content revisions; update their current projection in place. Before retaining production or production-like events whose exact historical content matters, the importer should choose the revision fields and pass only those fields to `fingerprintContent`. If unnecessary Postgres updates begin advancing timestamps or firing triggers, use `IS DISTINCT FROM` guards for domain fields while still updating the import marker required for absence detection. yam-db intentionally provides no Postgres driver, SQL generation, migrations, or materialization command. See the [downstream materialization convention](./design/downstream-materialization.md).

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
