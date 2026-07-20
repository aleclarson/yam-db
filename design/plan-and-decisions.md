# Alternatives, proof of concept, plan, and decisions

Status: design proposal; not an implementation specification
Last reviewed: 2026-07-20

[Back to design overview](./README.md)

The minimal synthetic proof catalog and two-command exploratory V1 are now implemented. A briefly implemented SQLite query command was removed so `yam run` remains the sole read/mutation surface. The remaining readiness phases and acceptance criteria apply only if the project proceeds toward the broader architecture.

## Alternatives considered

### Plain YAML plus ad hoc scripts

This has minimal tooling and preserves Git review, but every script must reinvent parsing, identity, joins, validation, canonical output, rollback, and concurrency checks. Agents can easily produce semantically valid-looking but inconsistent files. It is acceptable for tiny static data, not the motivating scale and workflow.

### Committed SQLite, optionally with Git LFS

SQLite supplies transactions and SQL, but binary diffs are opaque, merge conflicts are effectively unresolvable, and LFS tracks whole binary versions rather than meaningful record changes. It also makes SQLite durable state, contrary to the human-reviewable source requirement. Rejected.

### Silo-style local SQLite state with published Markdown reports

A typed Git-scoped SQLite workflow is strong when durable structured state and refreshed reports are the product. Here the durable artifact itself must be editable/reviewable YAML and downstream exports must reconstruct without hidden local state. A SQLite-first design reverses that ownership. Concepts such as typed schema, explicit synchronization, and generated reports are useful evidence, but the state model is not selected.

### Postgres as editorial source of truth

Postgres provides rich constraints, transactions, access control, and production querying, but requires service state, migrations, credentials, and a separate export/review process. Git diffs cease to be the primary editorial review artifact, offline agent workflows become harder, and catalog/application ownership can blur. It remains the downstream materialization target, not the yam-db source.

### Generated JSON/TypeScript as source

JSON is deterministic with discipline but lacks comments and commonly leads to duplicate projections. TypeScript can encode validation but allows execution and makes non-code authoring harder. Neither alone supplies transactional multi-file mutation or stable schema semantics. Deterministic JSON is still the recommended export.

### One YAML document for the whole catalog

This offers the simplest true single-file atomic rename and cross-table review, but creates high conflict concentration and forces large rewrites. One file per logical table with explicit optional sharding is a better balance. The multi-file recovery limitation must be accepted and tested.

### General ORM or migration framework

It could offer familiar APIs and database backends, but would enlarge the surface around features this product explicitly does not own. Reject for v1; keep the SDK catalog-specific and small.

## Synthetic proof-of-concept plan

Generate an isolated representative fixture after the design gates are resolved. Do not import an application-specific production catalog.

Use approximately:

- 2 top-level categories;
- 4 subcategories with many-to-one and weighted metadata represented generically;
- 3 grouping levels or grouping records;
- 12 concrete item analogues with explicit positions and renameable slugs;
- 60 prompts (five intents per item), enough to compare single-file, per-parent, and fixed-bucket storage;
- localized/presentation JSON on a subset;
- one composite uniqueness rule, one nullable field, one enum, and several foreign keys.

Proof steps:

1. Translate a small copied fixture into proposed schema/tables while preserving original external keys as `legacy_key`; generate new yam-db IDs.
2. Verify deterministic parse/emit round trips on macOS and Linux CI and confirm no changes on a second serialization.
3. Implement only disposable prototypes—not package code—to compare UUIDv7/v4, YAML library behavior, SDK shapes A/B, script loading choices, and SQLite drivers. Record results as design decisions before package implementation.
4. Simulate agent workflows: bulk insert prompts, rename a slug, reorder items through `position`, update localized metadata, reject an ID patch, reject a dangling reference, and dry-run a deletion.
5. Compare prompt layouts by diff size, file count, query load time, and two-branch merge conflicts. Choose sharding explicitly; never auto-shard.
6. Fault-inject every transaction step and prove either unchanged bytes or deterministic recovery.
7. Read a deterministic package snapshot and create a tiny Postgres-shaped materialization model demonstrating release fingerprint and content-revision traceability.
8. Generate one intentionally lossy consumer projection and verify that it is reproducible from the package snapshot.

Success means the representative fixture exercises the hard relationships and review workflow, not that all 4,885 catalog records have moved.

## Phased plan before implementation

This is the longer-term readiness plan for the full architecture and deliberately stops at its implementation boundary. It is not a gate for the disposable exploratory V1; that smaller effort is defined in [Minimal pre-alpha first steps](./first-steps.md).

### Phase 0: resolve contract prototypes

- Decide supported Node/runtime baseline and verify the chosen `@alloc/cmd-ts` version and composition.
- Prototype canonical YAML parsing/emission, comment limitations, duplicate-key diagnostics, and golden bytes.
- Compare UUIDv7 and UUIDv4 using the identity criteria above.
- Prototype SDK shapes A and B against the synthetic fixture, including dry-run and bulk mutation.
- Prototype automatic `export default function ({ db }) { … }` wrapping and document shell quoting/history limitations; do not design file, stdin, TypeScript, async, or user-authored module loading yet.
- Define the minimal portable check language or explicitly defer checks beyond built-in constraints.
- Prototype journal/backup recovery with injected crashes and document the exact guarantee.
- Compare SQLite driver candidates and cold-rebuild cost.
- Choose prompt sharding policy and fingerprint inclusion/exclusion rules.
- Choose a concrete CI destructive-change approval mechanism.

### Phase 1: freeze the MVP contract

- Turn accepted proposals into versioned `.yamrc`, schema, YAML subset, export, fingerprint, and diagnostic specifications.
- Freeze the six MVP command surfaces and cmd-ts help/argument behavior.
- Freeze one SDK entry shape, transaction rules, security statement, and loader behavior.
- Write conformance fixtures and acceptance tests as an implementation plan, including cross-platform and fault-injection cases.
- Review the downstream materialization boundary and confirm exact-content retention responsibilities.

### Phase 2: implementation readiness review

- Confirm dependency choices are minimal and justified.
- Break work into atomic implementation milestones ordered by parser/validator, canonical model, transaction writer, SDK/runner, SQLite query, export/fingerprint, Git-aware validation, and CLI composition.
- Decide which API surfaces require tsnapi snapshots. Snapshot updates must follow intentional public API decisions, never be used to mask drift.
- Authorize implementation only when every blocking open decision below has an owner and resolution.

The original design phase stopped before implementation. Subsequent exploratory commits implemented the command loop and the narrow package snapshot API; the remaining phases describe possible hardening work.

## Decision log

### Fixed decisions

| Decision                                                                             | Status                                                          |
| ------------------------------------------------------------------------------------ | --------------------------------------------------------------- |
| Canonical human-reviewable YAML is durable state; SQLite is ephemeral.               | Fixed by product brief.                                         |
| `.yamrc` is JSON and locates the data directory/project configuration.               | Fixed by product brief.                                         |
| Root `schema.yaml` defines tables and storage.                                       | Fixed by product brief.                                         |
| IDs are generated, content-independent, and immutable in normal mutation.            | Fixed by product brief.                                         |
| Repository mutations validate and replace all affected YAML or recover to no change. | Fixed goal, with filesystem visibility limitation documented.   |
| CLI composition uses `cmd-ts` (`@alloc/cmd-ts` in the inspected local project).      | Fixed by product brief.                                         |
| Operational/private application data remains outside yam-db.                         | Fixed by product boundary.                                      |
| Exploratory `yam run` accepts one inline function body and wraps it automatically.   | Fixed for exploratory V1; file and stdin forms are unsupported. |

### Recommendations pending acceptance

| Recommendation                                                               | Rationale                                                                                      |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| UUIDv7 default with UUIDv4 fallback.                                         | Standard Postgres-compatible identity and useful generation locality without content coupling. |
| Version `schema.yaml` from v1.                                               | Allows fail-closed format evolution.                                                           |
| Keep snapshot and fingerprint access in the npm API, not dedicated commands. | Gives importers a stable logical boundary without expanding the CLI.                           |
| Callback transaction SDK is first prototype.                                 | Familiar and expressive while retaining one invariant boundary.                                |
| Runtime schema types; optional generated TypeScript only later.              | Avoid generated drift before value is proven.                                                  |
| One file per table by default; explicit immutable-field sharding.            | Preserves simplicity and stable Git behavior.                                                  |
| Restrict-only foreign-key deletion in MVP.                                   | Safest initial data-loss posture.                                                              |
| Versioned logical snapshot returned by the npm API.                          | Broad consumer support without duplicate durable artifacts or a new command.                   |
| SHA-256 semantic fingerprint independent of physical storage.                | Stable release/materialization tracking.                                                       |
| Direct YAML edits allowed but fully validated and canonical-checked.         | Preserves human review without granting an unsafe bypass.                                      |

### Open decisions blocking implementation

1. UUIDv7 versus UUIDv4, including timestamp leakage and library/runtime support.
2. Exact `.yamrc` and `schema.yaml` syntax, schema descriptions, reusable enums, and which types make MVP.
3. Portable check-expression scope and null/unique edge semantics.
4. Canonical string quoting, multiline policy, Unicode normalization, and YAML library behavior.
5. Exact transaction journal, ignored location, rollback-versus-roll-forward recovery, fsync support, and error UX.
6. Inline runtime details: supported Node version, generated-module evaluation, supplied bindings, error/exit behavior, and same-process versus subprocess execution. File/stdin/user-module/TypeScript/async loading is deferred.
7. SDK shape and minimum read/mutation methods; whether SQL reads are available inside transactions.
8. SQLite driver and whether MVP caching is worthwhile versus always rebuilding.
9. Sharding choice for prompt-like tables and whether `byField` or fixed hash buckets ship first.
10. Which schema elements contribute to catalog fingerprints, especially local projection indexes and descriptions.
11. Git destructive-change approval mechanism and CI integration contract.
12. Longer-term snapshot compatibility/versioning policy.
13. The consumer's exact-content retention strategy; materializer ownership remains downstream.

### Deferred decisions

- Script-file, standard-input, module, and TypeScript execution.
- Cascade/set-null deletion, composite foreign keys, alternate-key references, decimals, bigint, binary, and unions.
- Dedicated semantic diff, bulk CLI, rename, re-key, reshard, and import commands.
- Optional type generation and IDE tooling.
- Serialized snapshot artifact formats.

## Acceptance criteria for a later MVP

An implementation is not MVP-complete until all of the following are demonstrated:

### Source and schema

- A fresh clone is fully reconstructable from tracked `.yamrc`, `schema.yaml`, and table YAML with no cache, database, network, LFS object, or hidden state.
- Unsupported config/schema versions fail closed.
- The narrow YAML profile rejects duplicate keys, aliases/tags/merge keys, ambiguous invalid scalars, path escape, duplicate IDs, misrouted shards, and unexpected managed files.
- Runtime validation covers types, nullability, materialized defaults, enums, single/composite uniqueness, ID-targeting foreign keys, restrict deletion, declared built-in checks, and global cross-shard constraints.

### Identity and mutation

- Inserts generate the chosen ID internally; IDs encode none of the name, slug, label, content, or array position, and reordering an existing record preserves its ID.
- Normal callers cannot supply or update `id` through any supported mutation path.
- Transaction reads are snapshot-consistent, stale writes abort, and script exceptions leave source bytes unchanged.
- Fault injection at each multi-file commit step proves unchanged bytes or deterministic documented recovery before the next yam-db read.
- Dry-run uses the same logic as commit and produces an accurate semantic/file report without writes.

### Determinism and Git

- Canonical output is byte-identical across repeated runs, fresh clones, macOS/Linux CI, locale/timezone changes, and filesystem enumeration orders.
- Editing one record rewrites only the necessary file/shard and yields the minimal expected Git diff.
- Resharding a fixture leaves its logical snapshot, consumer-selected content revisions, and catalog fingerprint unchanged.
- `validate --base` reports ID removal, suspicious delete/re-create, schema changes, and storage-only changes; repository policy blocks destructive changes without explicit approval.
- Direct canonical human edits validate; noncanonical edits fail check mode with actionable remediation.

### CLI and SDK

- The cmd-ts command tree has tested help, invalid-argument diagnostics, mutually exclusive input handling, and stable operational failure categories.
- Inline `run` quoting, automatic default-function wrapper, supplied bindings, security statement, mutation lifetime, and exit semantics are documented and tested; file and stdin inputs are rejected.
- The chosen SDK supports representative insert, bulk transform, update, delete, query/read, rollback, and dry-run workflows without exposing managed file writes.
- `query` is demonstrably read-only even for malicious SQL input.

### Projection, export, and releases

- SQLite rebuilds from validated YAML and never becomes required state; stale/corrupt caches are discarded safely.
- Queries return consistent results independent of cache reuse.
- Package snapshot and SHA-256 fingerprint match golden fixtures across platforms and contain no timestamp, absolute path, or storage-layout dependence.
- No export artifact or hidden state is required for a consumer to reconstruct the logical catalog.
- The synthetic proof fixture materializes a release with an immutable fingerprint and can recover the exact content revision associated with a simulated downstream event.
- Documentation states that yam-db indexes do not prescribe Postgres indexes and that operational/private data is outside the package.

## Review checkpoint

The architecture is coherent enough to guide prototypes, but it is intentionally not ready for implementation. Phase 0 must resolve the blocking decisions, especially the transaction/recovery guarantee, SDK/runtime boundary, canonical YAML contract, ID format, and CI destructive-change approval. Freezing syntax before those experiments would create a polished-looking contract without evidence that it is safe or ergonomic.
