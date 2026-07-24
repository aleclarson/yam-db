# Manual schema evolution experiment

Status: completed exploratory experiment
Date: 2026-07-24

## Scope

This experiment applied six schema changes to disposable copies of the synthetic catalog. Each
copy began as a valid checkout. For every scenario, the schema-only intermediate state was loaded,
then the schema and table YAML were brought to one valid final state and read through
`readCatalogSnapshot()`.

`schema.yaml` remained the declarative contract for the current checkout. No migration ledger,
historical operation, downstream DDL, or base-aware change classifier was added.

## Results

| Scenario                                                                       | Schema-only validation                                                                                                                                                                        | Coordinated final state and Git diff                                                                                                                                                                                                                              | Snapshot fingerprint                                                                                              |
| ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Add nullable `categories.description`                                          | Fails with `description: missing field`. `nullable` permits an explicit `null`; it does not make the key optional.                                                                            | Valid after adding `description: null` to every category. One commit can contain additive edits to `schema.yaml` and `categories.yaml`.                                                                                                                           | Changes, because the logical field contract and materialized records both change.                                 |
| Add required `categories.summary`                                              | Fails with `summary: missing field`.                                                                                                                                                          | Valid after populating every category. One commit can contain additive edits to `schema.yaml` and `categories.yaml`.                                                                                                                                              | Changes appropriately.                                                                                            |
| Rename `categories.label` to `title`                                           | Fails with both `label: unknown field` and `title: missing field`. There is no rename semantic or data preservation operation.                                                                | Valid after changing the schema key and every record key. Git renders ordinary remove/add lines in `schema.yaml` and `categories.yaml`; one commit can coordinate them.                                                                                           | Changes appropriately because field names are logical schema semantics.                                           |
| Remove enum value `reply_opening`                                              | Fails on each prompt still using the removed value.                                                                                                                                           | Valid after removing the 12 affected prompt records. The diff removes one schema value and 12 record blocks from `prompts.yaml`; one commit can coordinate them. A replacement value would also need to satisfy the existing `(item_id, intent)` uniqueness rule. | Changes appropriately.                                                                                            |
| Change `items.orderBy` from `(grouping_id, position)` to `(grouping_id, slug)` | Fails until records use the newly declared order.                                                                                                                                             | Valid after reordering `items.yaml`. The Git diff changes two `orderBy` lines and moves record blocks, so this semantically small change is textually noisy. One commit can coordinate both files.                                                                | Changes appropriately because `orderBy` is exported schema semantics; the canonical record sequence also changes. |
| Remove referenced `categories` table and inbound `groupings.category_id` field | Removing only the table fails because the inbound reference targets an unknown table. After removing the inbound field and its constraints, a stale `categories.yaml` was previously ignored. | Valid after also updating `groupings.yaml`, its uniqueness/order rules, and deleting `categories.yaml`. The final commit deletes one file and changes `schema.yaml` plus `groupings.yaml`.                                                                        | Changes appropriately and excludes the removed table.                                                             |

## What the Git-centered workflow supports

Git can atomically record each valid schema-plus-data state in one commit. yam-db validates the
complete working tree and does not require or interpret intermediate migration steps.

The local edit itself is not a yam-db transaction. A schema-first change usually makes the
catalog unloadable, which also prevents `yam run` from being used to repair the affected rows.
Today these evolutions require direct multi-file YAML edits, followed by `yam validate`, snapshot
inspection, `git diff`, and one commit. Do not commit the invalid intermediate state.

The YAML diff is reviewable for additive fields and simple renames. Enum record removal and
`orderBy` changes are substantially noisier because they delete or move whole record blocks.
The current Git diff cannot distinguish an intentional rename from an unrelated remove/add.

## Small fix justified by the experiment

Catalog loading now rejects an undeclared `*.yaml` file in the configured data directory. Without
this check, removing a table from `schema.yaml` could silently leave its durable table data on disk
while validation and the logical snapshot ignored it. Temporary mutation files do not end in
`.yaml` and remain outside this check.

## Recommendations

1. Keep `schema.yaml` as the current contract and require schema plus data to validate in the same
   commit; do not add a migration ledger.
2. Document that nullable fields are required keys whose value may be `null`.
3. For manual evolution, use a temporary branch or disposable checkout, edit all affected YAML,
   run validation and snapshot tests, inspect `git diff --check` and the semantic impact, then make
   one atomic commit.
4. Add a base-aware semantic report before destructive schema changes become common. It should
   classify rename-shaped remove/add pairs, removed enum usages, changed constraints/order, inbound
   references, affected record IDs, and before/after catalog fingerprints.
5. Consider a future narrow `yam rename field` operation only if repeated rename experiments show
   enough value to justify a schema-aware record rewrite. It should not become general migration
   machinery.

## Remaining gaps

- No base-aware Git comparison or destructive-change approval policy is implemented.
- No schema mutation API can prepare schema and record rewrites in one in-memory candidate.
- Validation checks semantic record order but has no canonical-byte check mode.
- Diagnostics identify invalid current state but do not summarize affected IDs or propose repair.
- Git block moves make `orderBy` changes hard to review, and raw diffs cannot prove rename intent.
- Downstream consumers still own DDL transitions, import transactions, and historical retention.

The focused regression coverage lives in `test/schema-evolution.test.ts`.
