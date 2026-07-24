# Downstream materialization convention

Status: exploratory package contract
Last reviewed: 2026-07-20

[Back to design overview](./README.md)

yam-db exposes catalog snapshots and deterministic fingerprints through its npm API. It does not connect to Postgres, generate SQL, own application migrations, or provide a materialization CLI command. The consuming application owns those concerns because it knows the destination schema, content-retention rules, and operational boundaries.

## Package boundary

```ts
import { fingerprintContent, readCatalogSnapshot } from 'yam-db'

const snapshot = readCatalogSnapshot()
```

With no options, `readCatalogSnapshot()` starts at `process.cwd()` and walks upward to the nearest `.yamrc`. `{ cwd }` selects another discovery start. The returned versioned envelope contains the validated logical schema and records, excludes source paths and YAML formatting, and includes a SHA-256 catalog fingerprint:

```ts
interface CatalogSnapshot {
  formatVersion: 1
  fingerprint: `sha256:${string}`
  schema: CatalogSchema
  tables: Record<string, CatalogRecord[]>
}
```

The catalog fingerprint hashes the complete logical schema and records with a versioned domain separator. It changes when included catalog semantics change, but not because the repository moves, YAML comments or quoting change, mapping keys are written in another order, enum members are reordered, or unique constraints are declared in another order. Physical storage details are not part of the snapshot.

Schema field declaration order is a physical canonicalization choice: table YAML follows that order (with `id` required first), but the logical snapshot and fingerprint ignore it. `orderBy` sequence and canonical record sequence remain order-sensitive because they describe observable table ordering.

`fingerprintContent(value)` applies the same portable value restrictions and deterministic object-key ordering with a separate content-fingerprint domain. Arrays remain order-sensitive; missing properties and `null` are distinct. The caller selects the value, so yam-db does not decide which record fields warrant a historical revision.

## Full-snapshot import

For the expected catalog size, prefer complete reconciliation over Git deltas or in-process record-set comparison:

1. Read the validated snapshot.
2. Compare its fingerprint with the fingerprint currently materialized downstream; stop if they match.
3. Begin a downstream transaction and allocate an import ID.
4. Upsert every source record by immutable yam-db `id`. Stamp every present row with the import ID and clear its catalog-removal marker.
5. Soft-delete catalog-managed rows whose import marker is not the current import ID.
6. Store the snapshot fingerprint as the current materialized fingerprint and commit.

This convention handles insertion, content updates, removal, and restoration without retaining or replaying every intermediate Git revision. Reintroducing a removed record with the same immutable ID reactivates it; creating a new ID represents a new identity.

Soft deletion must be scoped by a catalog source, tenant, destination table, or equivalent ownership marker. Never infer that every row in an application table is owned by one yam-db catalog. Keep the catalog-removal marker separate from a domain-defined `active` field.

## Content revisions

Do not create content revisions in ordinary development when the downstream database and its events are disposable. Upsert the current projection in place and use the catalog fingerprint only to decide whether an import is needed. This keeps local setup and schema iteration simple.

Introduce immutable revisions before an environment begins retaining events whose exact historical content must remain auditable. Staging environments with durable test evidence or production-like retention should follow the same rule as production rather than the disposable-development rule.

When revisions are required, the application decides which fields define historical meaning:

```ts
const revision = fingerprintContent({
  text: prompt.text,
  options: prompt.options,
})
```

Compare that fingerprint with the current stored revision to decide whether to append an immutable content version. Other field changes may update the current materialized row without creating a historical revision. A downstream event that must preserve exact meaning should reference an immutable revision or retain the exact content it used. Add this before retaining those events; an importer cannot reliably reconstruct which overwritten content an earlier event used after the fact.

The catalog fingerprint is sufficient to decide whether any import is needed. Do not add a second full-record fingerprint merely to optimize materialization unless measured pressure appears.

## Update churn

After any catalog-level change, the simple algorithm stamps all present rows with the new import ID. This is acceptable at the expected scale. If it unnecessarily advances domain timestamps, use Postgres `IS DISTINCT FROM` guards when assigning domain fields or calculating `updated_at`. Still stamp every present row with the current import ID; otherwise the absence pass can soft-delete an unchanged record incorrectly.

Row-level triggers may still fire when only the import marker changes. If that becomes materially expensive, stage membership separately or use a dedicated import-membership table before adding complexity to yam-db. This remains an application-owned optimization.

## Explicit non-goals

- Postgres drivers, credentials, pools, or connection lifecycle
- DDL, migrations, production index recommendations, or table-name mapping
- SQL generation, batch sizing, retries, locks, or deployment orchestration
- Git-diff replay or remote synchronization
- Automatic selection of revision-worthy fields
- A `yam export`, `yam fingerprint`, or `yam materialize` command
