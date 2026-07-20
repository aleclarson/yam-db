# yam-db design overview

Status: broader design proposal with an implemented exploratory V1
Audience: package maintainers, catalog owners, reviewers, and downstream consumers
Last reviewed: 2026-07-20

This design is organized as a review set:

- [Minimal pre-alpha first steps](./first-steps.md)
- [Storage, schema, identity, and YAML](./storage-schema-and-identity.md)
- [SDK, CLI, SQLite, and lifecycle](./sdk-cli-and-lifecycle.md)
- [Git, exports, releases, and failure handling](./git-exports-and-releases.md)
- [Alternatives, proof of concept, plan, decisions, and acceptance](./plan-and-decisions.md)

Together these documents define one proposed architecture. Syntax examples are illustrative unless a decision is explicitly marked fixed. The first-steps roadmap intentionally defers much of the eventual hardening so the core workflow can be tested quickly against disposable Git-tracked data.

The exploratory three-command V1 is implemented. Its current observable contract is documented in the repository [README](../README.md) and executable [synthetic catalog](../examples/synthetic-catalog); longer-term proposals in this design set do not override that behavior.

## Executive summary

yam-db should be a local tool for small-to-medium reference datasets whose durable source of truth is human-reviewable YAML in Git. It should provide a schema, stable generated identities, deterministic serialization, transactional mutations, validation, read-only SQL over an ephemeral SQLite projection, deterministic exports, and content fingerprints. It should not become an application database, migration system, synchronization service, or Postgres replacement.

The broader architecture proposes six command areas for an eventual hardened release: `init`, `validate`, `run`, `query`, `export`, and `fingerprint`. The immediate exploratory V1 is intentionally smaller: `validate`, `query`, and inline-JavaScript `run`, with one invocation acting as one in-memory mutation unit. `yam run` accepts one function-body string, automatically wraps it in `export default function ({ db }) { … }`, and invokes that function with the catalog context. File paths and standard input are not supported. See the [minimal first-steps roadmap](./first-steps.md). Dedicated bulk, rename, diff, re-key, export, and hardening work should follow only if the basic workflow proves useful.

The highest-impact recommendations are:

1. Use UUIDv7 as the default generated `id`, but prototype UUIDv7 versus UUIDv4 before freezing the contract. An ID never derives from editable content and normal operations cannot supply or alter it.
2. Give `schema.yaml` a format version. Treat it as the current logical contract, not a migration history.
3. Define yam-db's own portable value and constraint semantics. SQLite is a projection and query engine, never the authority for validity.
4. Canonicalize every managed value, field order, record order, and shard route. A table's physical layout must not affect its logical export or fingerprint.
5. Use a durable transaction journal plus preimage backups and atomic per-file replacement. This provides rollback and crash recovery, while honestly acknowledging that common filesystems cannot atomically rename several independent files as one operation.
6. Make base-aware identity checking a CI policy gate. A snapshot alone cannot prove whether a remove-plus-add was an accidental re-creation or an intentional replacement, so destructive identity changes must be surfaced and explicitly approved.
7. Keep record identity, record content revision, catalog fingerprint/release, and downstream model version separate.

Several details must be prototyped before the broader contract is finalized: SDK shape, script loading and TypeScript execution, the exact schema/check language, UUID strategy, canonical YAML emitter behavior, multi-file recovery, sharding thresholds, SQLite driver, and the base-aware approval mechanism. The exploratory V1 exists to answer the first few questions without waiting for the hardening decisions.

## Evidence and material assumptions

This proposal is grounded in the following local state:

- The yam-db repository now contains the exploratory `validate`, `query`, and inline `run` implementation, focused tests, and a 78-record synthetic catalog. `package.json` names `yam-db` version `0.0.0`, uses ESM, pnpm, TypeScript, tsdown, Vitest, oxfmt, oxlint, and tsnapi.
- The fixed CLI library is the neighboring `@alloc/cmd-ts` package at `/Users/alec/dev/alloc/cmd-ts`, currently version `0.16.0` with Node `>=20.18.0`. It composes a typed command tree with `subcommands`, `command`, positional/option/flag parsers, generated help, and testable `parse`/`dryRun`/`runSafely` runners. The executable boundary uses `run(binary(cli), process.argv)`. Catch-all parsers such as `rest` and `restPositionals` must be registered last. Handler exceptions need application-level error handling. These are observations, not a decision that yam-db must keep this exact local version.
- The motivating shape is a low-megabyte catalog with thousands of related records, presentation metadata, explicit ordering, and derived consumer projections. Synthetic proof data will model those pressures without importing an application-specific catalog.
- Operational and private application data is not catalog data and remains outside yam-db.

Assumptions for this proposal:

- Catalogs are normally small enough to parse and validate in one local process; the motivating catalog is about 1.6 MB.
- Git is the history, collaboration, and review system. yam-db does not reproduce branches or history.
- The catalog is edited by one yam-db transaction at a time within a working tree. Multiple branches may edit independently and merge through Git.
- A Node-based CLI is acceptable. Supported Node versions, ESM/CJS policy, and TypeScript script execution remain release decisions.
- Downstream systems can rebuild or materialize from a deterministic export and do not need to read yam-db's YAML directly.
- Repository policy may be stricter than yam-db's core validity rules, especially for deletions and identity changes.

Unknowns that materially affect implementation are collected in the decision log rather than silently resolved here.

## Problem statement and boundary

Reference/catalog data often sits awkwardly between source code and an application database. Source literals are easy to ship but hard to mutate safely, join, validate, and review at scale. A production database is good at operational queries but poor as a transparent editorial source with deterministic Git history. Duplicate generated JSON obscures ownership and invites drift.

yam-db occupies the narrow space between them:

> A Git-native catalog authoring system in which canonical YAML is durable state, a schema defines portable invariants, local tooling performs safe mutations and queries, and deterministic exports feed downstream systems.

Generic primitives are tables, records, immutable IDs, scalar values, constraints, foreign keys, explicit order, physical sharding, transactions, queries, exports, fingerprints, and semantic changes. Categories, items, localized labels, prompts, and other domain records are examples, not built-in concepts.

### Non-goals for v1

- Operational or private application data, including user answers, preferences, events, or recommendations.
- A network service, remote synchronization protocol, collaborative server, daemon, or hosted control plane.
- Branches, commits, merge algorithms, access control, or history inside yam-db.
- General database migrations, arbitrary database backends, ORM behavior, or Postgres schema management.
- Using SQLite as durable or authoritative state.
- Automatic conflict resolution for concurrent semantic edits.
- A sandbox for untrusted scripts. `yam run` is trusted local code execution.
- Asset processing, localization extraction, image manifests, or application bundling.
- Model training/versioning or recommendation evaluation.
- A promise that every YAML feature or comment survives programmatic mutation.
- Git LFS or a committed SQLite database.

## Terminology

| Term                | Meaning                                                                                                     |
| ------------------- | ----------------------------------------------------------------------------------------------------------- |
| Project             | A repository/worktree containing `.yamrc` and one catalog data directory.                                   |
| Catalog             | The complete logical schema and record set managed together.                                                |
| Table               | A named logical collection of records, independent of its file/shard layout.                                |
| Record              | One schema-conforming mapping with an immutable generated `id`.                                             |
| `id`                | Stable machine identity. Generated by yam-db, independent of content, immutable during normal mutation.     |
| `slug`              | Optional human-facing lookup key. Usually unique, editable, and not identity.                               |
| `position`          | Optional explicit ordering value. Editable content, not identity or array position.                         |
| Record revision     | Hash of one record's canonical logical content, including its `id`. Changes when that record changes.       |
| Catalog fingerprint | Hash of the canonical logical schema and all canonical records. Independent of physical YAML layout.        |
| Catalog release     | A downstream/product label or row that binds a fingerprint to publication metadata. Not generated identity. |
| Model version       | A downstream recommendation/ML artifact version. It may cite a catalog release but is not part of yam-db.   |
| Projection          | An ephemeral SQLite database or deterministic export derived from YAML.                                     |
| Canonical           | The one byte-level serialization yam-db writes for a given logical catalog.                                 |
| Base-aware check    | Comparison of the current catalog with a Git revision to classify identity and schema changes.              |
| Re-key              | Exceptional replacement of an immutable ID plus all inbound foreign keys. Not a normal update.              |
