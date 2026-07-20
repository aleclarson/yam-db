# Git, exports, releases, and failure handling

Status: design proposal; not an implementation specification
Last reviewed: 2026-07-20

[Back to design overview](./README.md)

This document describes post-V1 directions. Exploratory V1 relies on ordinary Git diffs and intentionally does not implement Git-aware checks, export, fingerprint, release, or downstream materialization commands.

## Git and CI model

Minimal diffs come from canonical field/record ordering, explicit positions, immutable content-independent IDs, targeted rewrite of affected files, stable sharding, and no committed projection cache. Large array reordering must not be used to express a single insertion; use position values with gaps and a deliberate rebalance operation only when needed.

Direct human YAML edits are allowed-but-discouraged. They are useful for small content fixes and preserve the human-reviewable premise. They receive no special trust: CI parses the narrow YAML profile, validates the complete catalog, checks canonical bytes, checks shard routing, and compares identity/schema state to a base. Agents should normally use yam-db because it generates IDs and preserves cross-file invariants.

Recommended CI on a fresh clone:

```sh
yam validate --check-canonical --base "$MERGE_BASE"
yam fingerprint
yam export --check path/to/committed-export.json  # only if this repository commits one
```

The exact flag spelling and merge-base acquisition are not fixed. yam-db may invoke local Git to read a supplied ref but should not fetch, switch branches, modify the index, or require a clean worktree. For reproducibility, validation must not depend on timestamps, locale, filesystem enumeration order, cache presence, network access, or absolute paths.

YAML merge conflicts remain ordinary Git conflicts. Sharding reduces unrelated contention but cannot resolve concurrent edits to the same record or unique key. After manual conflict resolution, full validation and canonical checking are mandatory.

No SQLite file is committed. No Git LFS requirement is introduced. Ignored lock, staging, journal, backup, and cache files are implementation artifacts; the catalog must always be reconstructable from tracked `.yamrc`, `schema.yaml`, and table YAML after any completed transaction. Incomplete recovery artifacts are only needed to restore an interrupted local write, not to interpret a committed checkout.

### Semantic base comparison

Base-aware checking loads the base's `.yamrc`, schema, and records through Git object reads without checking them out. It compares logical snapshots rather than text paths, so resharding alone is nonsemantic. The report should classify:

- table/field/constraint/index/storage changes;
- added, removed, and content-modified record IDs;
- slug and position changes as ordinary content changes;
- suspicious remove/add pairs sharing a slug or other declared unique key;
- inbound references affected by deletion or re-key;
- record revisions and catalog fingerprints before/after.

Storage-only changes and local index changes should be visibly distinct from catalog-content changes. Approval policy must consume the semantic classification rather than grep YAML diffs.

## Export, fingerprint, and release contract

### Deterministic export

The MVP export should be versioned JSON because it is widely consumable and can exactly represent the recommended MVP logical types. Illustrative envelope:

```json
{
  "exportFormatVersion": 1,
  "catalogFingerprint": "sha256:...",
  "schema": {},
  "tables": {
    "categories": [],
    "items": [],
    "prompts": []
  }
}
```

The exact envelope is open, but the contract should require UTF-8, LF, one trailing newline, lexically fixed object-key order, schema field order within records, canonical table order, canonical record order, no insignificant whitespace choice, and no generated timestamp or absolute path. Physical storage/shard paths do not appear as logical data unless an explicit diagnostic export asks for them.

Default policy should be to ignore and rebuild exports so YAML remains the only editable source. Some consumers need committed artifacts; support that without ambiguity through `yam export --check <path>`, which byte-compares against a fresh export and never treats the artifact as input. Repositories choose one policy explicitly.

### Fingerprints and revisions

Use SHA-256 over a domain-separated canonical byte model, not raw YAML bytes. The model includes the supported logical schema semantics and every record. It excludes comments, `.yamrc` location settings, absolute paths, physical sharding, and ephemeral cache data. Whether local-only declared indexes belong in the catalog fingerprint is open; recommendation: exclude indexes explicitly marked projection-only and include any schema feature exported as consumer semantics.

The hash input must include a format/domain prefix such as `yam-db/catalog/v1\0` so future canonicalization changes cannot collide by interpretation. Table and field names, nulls, scalar types, and boundaries must be unambiguous. A JSON-based canonical model is plausible but needs golden cross-platform tests.

Each record revision is separately derived from its table name, `id`, and canonical field values. It is not stored in editable YAML unless a proven use requires it; exports may calculate it. A catalog fingerprint is content-addressed and changes whenever included schema or records change. A catalog release is an external immutable publication record such as `catalog-2026-08` that references that fingerprint. A downstream model or application version separately records the catalog release(s) it used.

### Downstream materialization and exact-content traceability

A consumer can read a verified export in a release job, then transactionally insert an immutable catalog-release row and upsert or insert versioned reference rows in Postgres. yam-db should not generate application-specific DDL.

When content changes, its stable `id` stays the same but its record revision changes. A downstream event that must retain exact historical meaning should reference the content version it used, not merely the latest row for that ID. Two sound downstream patterns are:

1. Store `record_id` plus `record_revision`, backed by immutable version rows containing the historical content.
2. Store `record_id` plus `catalog_release_fingerprint`, and retain an immutable release snapshot that can recover the exact revision.

The consumer should select one based on query and retention needs. Mutating one current row in place and retaining only its stable ID is insufficient when exact historical content matters. Operational and private application data remains outside yam-db in all cases.

## Failure modes and data-loss prevention

| Failure                                                         | Required response                                                                                                                                                                    |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Invalid `.yamrc`, schema version, YAML subset, or duplicate key | Stop before projection or mutation; report file and source location when possible.                                                                                                   |
| Missing/duplicate ID or invalid field value                     | Stop with table, ID/index, field, and violated rule; write nothing.                                                                                                                  |
| Foreign-key/unique/check failure                                | Validate globally, including shards; write nothing.                                                                                                                                  |
| Caller supplies or patches an `id`                              | Reject at SDK boundary before candidate commit.                                                                                                                                      |
| Concurrent file changes after load                              | Digest mismatch aborts commit; never overwrite the newer bytes.                                                                                                                      |
| Existing dirty working tree                                     | Allow read/validation; mutation operates on loaded bytes and touches only its targets. Warn/report affected dirty files; stale checks still protect them. Do not reset or stage Git. |
| Script throws or exits during transaction                       | Roll back in-memory work; before replacement, no durable change; during commit, invoke journal rollback/recovery.                                                                    |
| Disk full or permission error                                   | Retain recoverable journal/backups, report exact recovery state, and never claim success.                                                                                            |
| Crash between multiple file renames                             | Next yam-db invocation recovers before catalog read; raw readers may see a temporary mixed state.                                                                                    |
| Cache corrupt/stale                                             | Discard and rebuild; never repair YAML from cache.                                                                                                                                   |
| Git merge markers or conflict                                   | YAML parse/validation fails clearly; never canonicalize over unresolved conflict markers.                                                                                            |
| Base ref unavailable                                            | Base-aware check fails explicitly; no implicit fetch and no downgrade to checkout-only validation.                                                                                   |
| Direct edit changes an ID                                       | Current validation may still be internally valid; base-aware check reports removal/addition and CI destructive-change policy blocks by default.                                      |
| Comment lost in rewritten file                                  | Documented limitation; durable meaning must use fields/schema descriptions.                                                                                                          |
| Symlink/path traversal in config or storage                     | Reject before read/write; all managed paths resolve inside the selected project/data roots.                                                                                          |
| Script intentionally edits files through Node                   | Outside the SDK security boundary; subsequent validation can detect invariant/canonical failures but yam-db does not sandbox trusted code.                                           |
| Export target equals a managed source path                      | Reject to prevent source overwrite. Use temp-plus-rename for export files too.                                                                                                       |

Diagnostics should distinguish user/data errors, policy failures, script failures, and internal/recovery failures with stable nonzero exit categories. Exact numeric codes are a later CLI contract decision.
