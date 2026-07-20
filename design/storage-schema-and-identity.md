# Storage, schema, identity, and YAML

Status: design proposal; not an implementation specification
Last reviewed: 2026-07-20

[Back to design overview](./README.md)

Exploratory V1 uses the smaller format captured by the [synthetic catalog](../examples/synthetic-catalog): `.yamrc` contains only `formatVersion` and `dataDirectory`, `schema.yaml` declares logical tables, and each table is stored beside it as `<table>.yaml`. Storage configuration, sharding, and alternative ID strategies below remain later proposals; V1 generates UUIDv4 IDs.

## Proposed on-disk model

The following layout is illustrative. Names and syntax are proposals to prototype, not frozen contracts.

```text
repository/
├── .yamrc
├── catalog/
│   ├── schema.yaml
│   └── tables/
│       ├── categories.yaml
│       ├── items.yaml
│       └── prompts/
│           └── by-item/
│               ├── 019b3a8e-....yaml
│               └── 019b3a91-....yaml
└── .gitignore
```

`.yamrc` is JSON so locating the YAML catalog does not depend on first selecting a YAML dialect. It should be small, project-level, and safe to find by walking from the process working directory toward the repository root. Search must stop at the filesystem or Git worktree boundary and reject ambiguous nested projects unless explicitly selected.

Proposed `.yamrc`:

```json
{
  "formatVersion": 1,
  "dataDirectory": "catalog",
  "id": {
    "strategy": "uuidv7"
  },
  "git": {
    "identityPolicy": "require-explicit-approval"
  }
}
```

Open syntax questions include whether `.yamrc` needs a `$schema` URL, whether the ID strategy belongs here or in `schema.yaml`, and how CI approval policy should be represented. `dataDirectory` must be repository-relative, normalized, and forbidden from escaping through `..` or symlinks.

### Proposed `schema.yaml`

```yaml
formatVersion: 1
tables:
  categories:
    fields:
      id:
        type: id
      slug:
        type: string
      label:
        type: string
      position:
        type: integer
    unique:
      - fields: [slug]
      - fields: [position]
    orderBy: [position, id]
    storage:
      kind: file
      path: tables/categories.yaml

  items:
    fields:
      id:
        type: id
      category_id:
        type: id
        references:
          table: categories
          field: id
          onDelete: restrict
      slug:
        type: string
      label:
        type: string
      presentation:
        type: json
        nullable: true
      position:
        type: integer
    unique:
      - fields: [category_id, slug]
      - fields: [category_id, position]
    indexes:
      - fields: [category_id, position]
    orderBy: [category_id, position, id]
    storage:
      kind: file
      path: tables/items.yaml

  prompts:
    fields:
      id:
        type: id
      item_id:
        type: id
        references:
          table: items
          field: id
          onDelete: restrict
      intent:
        type: enum
        values:
          - origin_story
          - revealing_opinion
      text:
        type: string
      position:
        type: integer
    unique:
      - fields: [item_id, intent]
      - fields: [item_id, position]
    orderBy: [item_id, position, id]
    storage:
      kind: byField
      field: item_id
      directory: tables/prompts/by-item
```

This example deliberately does not settle check-expression syntax, localization modeling, enum reuse, named constraints, composite foreign keys, or index options. Those features should only be specified after parser, diagnostics, and portability prototypes.

### Proposed table data

```yaml
- id: '019b3a8e-5d1c-7b5e-9b21-98e69d7fa81a'
  slug: 'music'
  label: 'Music'
  position: 10
- id: '019b3a91-cf2e-76bb-aa89-5d76b79c8165'
  slug: 'outdoors'
  label: 'Outdoors'
  position: 20
```

A shard for one parent might contain:

```yaml
- id: '019b3aa1-1e9c-7a0f-a75a-c0f0ece9e2cb'
  item_id: '019b3a9c-7e42-76fc-90e4-2f458407ed87'
  intent: 'origin_story'
  text: 'How did you first get interested in playing piano?'
  position: 10
```

Every serialized record should contain every declared field. Nullable absence is written as `null`; JavaScript `undefined` and YAML's several implicit-null spellings are not logical values. Insert defaults are materialized into the record rather than re-evaluated at read time.

## Identity and ordering contract

### ID candidates

| Candidate                    | Advantages                                                                                                        | Costs and hazards                                                                                                  | Assessment                                                    |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| UUIDv7                       | Standard UUID shape; time-sortable; good Postgres `uuid` fit; broad ecosystem trajectory; independent of content. | Reveals approximate creation time; generation and monotonicity need a vetted implementation; textual IDs are long. | Recommended default, pending prototype.                       |
| UUIDv4                       | Mature, ubiquitous, no embedded time, good Postgres `uuid` fit.                                                   | Random order makes generated IDs less locally ordered; still long.                                                 | Strong fallback if privacy or implementation simplicity wins. |
| ULID                         | Compact, sortable, human-friendly alphabet.                                                                       | Not a native Postgres UUID; case/collation/canonicalization require care; timestamp leakage remains.               | Not recommended for the default.                              |
| Content/name/slug-derived ID | Reproducible without state.                                                                                       | Renames or content edits change identity and foreign keys; ordering can become identity.                           | Rejected.                                                     |
| Sequential integer           | Compact and readable.                                                                                             | Needs coordination/state across branches and is collision-prone during parallel authoring.                         | Rejected for generated catalog identity.                      |

Normal inserts omit `id` from caller input and receive a generated value. Normal updates cannot include `id` in their patch or replace a record object with a different ID. The serializer and validator reject missing, malformed, or duplicate IDs. Foreign keys always store IDs, never array positions or slugs.

UUIDv7's time component must not be used as semantic ordering. A mutable `position` field represents editorial order. A `slug` represents an editable human-facing key. A downstream content revision represents equality for consumer-selected historically meaningful fields. None can substitute for another.

Initial import of an existing catalog should generate yam-db IDs. Existing external keys that consumers still need should be preserved in an explicit field such as `legacy_key` or `slug`, with an exported mapping during cutover. An importer that accepts caller-supplied yam-db IDs would be an exceptional bootstrap tool, not the normal insert API, and requires a separate threat/invariant review.

### Deletion, replacement, and re-keying

- Delete is a real semantic operation. The transaction checks inbound foreign keys and applies the declared deletion policy. MVP should support `restrict`; `cascade` and `setNull` should wait for explicit data-loss and review prototypes.
- A delete followed by a new insert creates a new identity even if all content or the slug is identical.
- Base-aware validation compares table/ID sets with a selected Git revision. It reports added, removed, modified, and suspicious replacement pairs such as a removed and added record sharing a unique slug.
- No algorithm can prove intent from two snapshots. CI should therefore reject removed IDs and re-key-shaped changes by default, then require an explicit repository-controlled approval mechanism. The exact mechanism—CI input, reviewed allow-file, or protected label—is open. A generic `--force` that silently turns the check green is not sufficient.
- Legitimate re-keying should eventually be a dedicated administrative operation. It generates a new ID, updates every declared inbound foreign key in the same transaction, validates the full catalog, and prints a conspicuous old-to-new mapping and affected-record count. It must not masquerade as a normal update. It remains post-MVP.

## Logical schema semantics

yam-db, not YAML parsing or SQLite affinity, owns logical validity. The validator must produce the same result on a fresh clone whether or not a SQLite projection exists.

### Recommended MVP value model

| Type       | Logical representation                                            | Portability rule                                                                                                    |
| ---------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `id`       | Canonical lowercase ID string in the configured generated format. | No implicit conversion; UUID candidate maps naturally to Postgres `uuid`.                                           |
| `string`   | Unicode scalar string.                                            | Normalize line endings to LF; do not silently Unicode-normalize unless the contract explicitly adopts NFC.          |
| `boolean`  | `true` or `false`.                                                | Never accept string/number coercions.                                                                               |
| `integer`  | JSON-safe signed integer.                                         | Limit to `-(2^53-1)` through `2^53-1` so YAML, JS, JSON, and SQLite round-trip exactly.                             |
| `enum`     | String chosen from a schema-declared closed set.                  | Compare code points exactly; no SQLite collation semantics.                                                         |
| `date`     | `YYYY-MM-DD` string.                                              | Calendar validation by yam-db; no timezone. Candidate for MVP only if demanded by the proof of concept.             |
| `datetime` | RFC 3339 UTC instant in one normalized precision.                 | Exact precision and normalization need a prototype; never rely on YAML timestamp inference.                         |
| `json`     | JSON-compatible null/boolean/string/safe integer/array/object.    | Object keys sorted canonically; reject non-finite numbers, `undefined`, duplicate keys, dates, classes, and bigint. |

Arbitrary floating point, decimal, binary, bigint, duration, and polymorphic union types should be deferred. If money or exact decimal values become necessary, add an explicit decimal-string type with declared precision/scale rather than using binary floats.

### Fields and constraints

- Every table has exactly one yam-db `id` field. Composite natural keys are unique constraints, not record identity.
- Fields are non-nullable unless `nullable: true`. Canonical records materialize `null` rather than omit the field.
- MVP defaults should be deterministic literals applied and serialized at insert. Dynamic timestamps, random values other than generated IDs, environment reads, and computed expressions are deferred.
- Unique constraints support one or more fields. Null semantics must be defined by yam-db; recommendation: any `null` causes that candidate not to participate, matching common SQL expectations but requiring explicit tests.
- MVP foreign keys should target a table's `id`. Composite foreign keys and alternate unique targets are later candidates; they add complex null and rename semantics.
- MVP deletion policy is `restrict`. `setNull` requires a nullable field and `cascade` is intentionally deferred.
- Checks require a portable, deterministic yam-db expression language or a small set of named predicates. Raw SQLite SQL is not a portable schema contract and should not be accepted as the sole check definition. The exact check language is open.
- Declared indexes optimize the ephemeral projection and document likely access paths. They do not automatically prescribe downstream Postgres indexes. Unique constraints are semantic even if SQLite implements them with indexes.

### Schema evolution without migrations

`schema.yaml` describes the current checkout, not steps for transforming an installed database. Git already records old schema versions. yam-db validates current data against current schema and a base-aware check classifies changes such as add/drop table, add/drop field, type change, constraint change, and rename-shaped remove/add.

Safe schema edits may be performed in one catalog transaction with record rewrites. Dedicated rename operations can later earn their place by preserving data and producing an unambiguous semantic report. There is no migration ledger, down migration, or production DDL generation in v1. Downstream materializers own their Postgres transition strategy.

`schema.yaml` needs `formatVersion` from the first released format. The CLI must reject unsupported future versions and must not reinterpret them best-effort. Upgrading the yam-db file format should be an explicit operation with reviewable YAML changes.

## Canonical YAML and physical storage

### YAML input profile

Use a deliberately narrow YAML 1.2-compatible subset:

- Block mappings and sequences only for managed records.
- String mapping keys only.
- Duplicate mapping keys are errors before construction.
- Custom tags, anchors, aliases, merge keys, complex keys, sets, and multiple documents are errors.
- Plain scalar ambiguity must never affect logical typing. The schema drives type decoding, and the canonical emitter quotes strings when they could be misread. A prototype should compare this with quoting all strings; the final choice must be byte-stable.
- `null`, booleans, and integers have one canonical emitted spelling.
- Dates and datetimes are quoted strings, not implicit YAML timestamp nodes.
- Multiline strings use one documented literal-block/chomping policy and normalized LF line endings.
- UTF-8 without BOM and one trailing newline are required.

Canonical field order is schema declaration order, with `id` required first. Record order is the table's declared `orderBy`, with `id` appended as a deterministic tie-breaker even if omitted. A table without `orderBy` sorts by `id`. Record array order is never identity.

Comments are not durable data. The parser may accept comments, and yam-db should avoid rewriting untouched files, but a programmatic mutation that rewrites a file may drop or reposition its comments. Durable rationale belongs in schema descriptions or explicit data fields. This limitation must appear in CLI help before v1; claiming full comment preservation would be misleading.

Canonical validation should have two modes: validity-only and check-canonical. CI should run both so a direct human edit that is semantically valid but noncanonical gets an actionable rewrite diagnostic.

### One file versus sharding

The default is one file per logical table. It is easiest to review, reconstruct, and query, and it is appropriate for most motivating tables. Physical sharding is justified when a table creates material merge contention or unwieldy diffs, not merely because sharding is available.

Recommended first sharding shape is `byField` on a non-nullable immutable ID or foreign key. Each canonical field value routes to exactly one filename under a schema-declared directory. For UUIDs, the filename is the lowercase UUID plus `.yaml`. Paths are constructed by yam-db rather than interpolated from user templates. A sharded table retains one global logical order and one table-level constraint namespace; cross-shard uniqueness and checks are mandatory.

For a prompt-like child table, sharding by immutable parent ID keeps related records together and prevents unrelated edits from conflicting. A large parent set can create hundreds of small files, so a later proof of concept should compare this against a fixed hash-bucket scheme (for example 32 or 64 stable buckets). Hash buckets reduce file count while preserving deterministic routing but make individual files less conceptually meaningful. No automatic resharing should occur based on record count, because threshold crossings would create massive nonsemantic diffs.

Changing a table's storage configuration may move files but must not change the logical snapshot, consumer-selected content revisions, or catalog fingerprint. The validator rejects missing shards, duplicate records across shards, misrouted records, unexpected managed YAML files, and shard paths that escape the declared directory.

### Transactional writes and crash recovery

There is no portable primitive that atomically replaces several independent files at once. The honest contract is:

1. Acquire an exclusive catalog lock for writers.
2. Parse and validate a complete logical snapshot; remember the byte digest of every relevant input file.
3. Apply mutations in memory, generate IDs, and validate the full candidate snapshot.
4. Canonically serialize only affected files into a same-filesystem staging area.
5. Write and fsync a transaction journal containing target paths, expected preimage digests, staged digests, and backup paths. Do not record catalog secrets beyond what already exists in the files.
6. Recheck preimage digests to detect concurrent or stale writes.
7. Replace targets one at a time using same-filesystem atomic rename, retaining preimages until completion; fsync affected directories as supported.
8. Mark the journal complete, then clean backups and staging.

If any normal step fails, restore every already-replaced preimage and report the failure. If the process or machine crashes between file renames, the repository may temporarily contain a mixed snapshot to raw filesystem readers. The next yam-db command must detect the journal before reading, recover deterministically by rollback or verified roll-forward, and validate before proceeding. A `yam validate` on a fresh clone requires no journal or cache; ephemeral recovery files are ignored and are not durable state.

This protocol must be fault-injection tested before its guarantee is documented as production-ready. If exact cross-file atomic visibility to non-yam readers is a hard requirement, the on-disk design must change; ordinary separate Git-tracked files cannot provide it.
