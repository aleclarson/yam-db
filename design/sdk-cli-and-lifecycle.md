# SDK, CLI, SQLite, and lifecycle

Status: design proposal; not an implementation specification
Last reviewed: 2026-07-20

[Back to design overview](./README.md)

Exploratory V1 implements the inline-only synchronous wrapper, the five-method table API for both reads and mutations, and the two commands documented in the repository [README](../README.md). The npm API also exposes validated snapshots and deterministic content fingerprints. SQLite, SQL, a dedicated query command, callback transactions, stdin/file loading, caching, and the broader command matrix remain later proposals.

## Mutation and SDK boundary

### Required behavioral contract

- A script opens one catalog context discovered from `.yamrc` or an explicit project option.
- Reads see one snapshot. All writes occur inside one explicit transaction.
- The transaction either commits a fully valid canonical catalog or leaves/recoverably restores the preimage.
- Inserts generate IDs internally. Updates address IDs and cannot patch `id`. Deletes enforce inbound references. No public low-level write API accepts arbitrary managed file paths.
- Runtime schema validation is authoritative even if TypeScript types exist.
- Dry-run executes the same logical mutation and validation but writes nothing. It returns a semantic report and proposed file paths/digests.
- A transaction records its initial file digests and aborts on stale input. It does not overwrite edits made after loading.
- Read-only operations may run concurrently. Writers serialize through one catalog lock. Git merge concurrency is handled by Git and later validation, not by long-lived yam-db locks.
- Scripts are trusted local code with the user's full process permissions. They can bypass yam-db and edit files through Node APIs; yam-db cannot sandbox that while allowing arbitrary local code. CI validation detects many resulting violations, not malicious behavior in general.

### Shape A: transaction callback with table clients

Illustrative only:

```ts
export default defineYamScript(async ({ db }) => {
  await db.transaction(async (tx) => {
    const item = await tx.table('items').insert({
      category_id: '019b3a8e-5d1c-7b5e-9b21-98e69d7fa81a',
      slug: 'playing-piano',
      label: 'Playing piano',
      position: 10,
      presentation: null,
    })

    await tx.table('prompts').insert({
      item_id: item.id,
      intent: 'origin_story',
      text: 'How did you first get interested in playing piano?',
      position: 10,
    })
  })
})
```

Advantages: familiar, explicit transaction lifetime, easy to compose arbitrary workflows, generated IDs flow naturally, and mutation invariants remain centralized. Drawbacks: table and record types are runtime-driven unless code is generated; callbacks can accidentally retain transaction objects; query and mutation APIs can grow into an ORM; inline/standard-input code needs an injected import or wrapper.

This is the recommended direction to prototype, with a deliberately small table API (`all`, `get`, `insert`, `update`, `delete`). SQL is deferred unless ordinary JavaScript reads prove inadequate. It is a direction, not a settled SDK.

### Shape B: declarative operation plan

Illustrative only:

```ts
export default defineYamScript(({ plan }) =>
  plan([
    insert('items', {
      category_id: ref('categories', { slug: 'music' }),
      slug: 'playing-piano',
      label: 'Playing piano',
      position: 10,
      presentation: null,
    }).as('piano'),
    insert('prompts', {
      item_id: result('piano', 'id'),
      intent: 'origin_story',
      text: 'How did you first get interested in playing piano?',
      position: 10,
    }),
  ]),
)
```

Advantages: the whole change is inspectable before execution, deterministic dry-run is natural, capabilities are narrow, and serialization across process boundaries is possible. Drawbacks: references and conditional logic need a mini-language, errors can be less local, bulk transforms become awkward, and the plan language risks duplicating JavaScript.

This shape is attractive for generated agents and review tooling but may overconstrain ordinary catalog maintenance. It should be tested against the synthetic proof catalog before rejection.

### Shape C: generated typed client

Schema-driven generated TypeScript could provide exact table/field types and query builders. It improves editor feedback and catches many spelling errors, but introduces generated files, regeneration drift, package-resolution questions for throwaway scripts, and an API snapshot coupled to schema edits. Runtime validation is still required. Recommendation: do not require code generation for MVP. Later offer optional generated types if real use demonstrates the value.

### Script loading

Exploratory V1 supports one form only:

```sh
yam run '<code string>'
```

The code string is one required cmd-ts positional argument. The user's shell is responsible for quoting it. yam-db inserts the string into `export default function ({ db }) { … }`, evaluates the generated module, and invokes its default export with the catalog context. The string is a function body, not an expression or complete module. The exploratory wrapper is synchronous. This is trusted local execution with the user's full process permissions. Shell history leakage and cross-shell quoting differences are accepted limitations during exploration and must be stated in help.

File paths, standard input, user-authored module exports, TypeScript, async execution, runtime transpilation, custom import resolution, and source maps are not supported in exploratory V1. They can be reconsidered only after inline scripts establish a useful SDK shape. The wrapper still needs simple tests for syntax/runtime errors, return behavior, and exit status.

The package should not expose a managed-filesystem handle through its SDK. That reduces accidental invariant bypass, but it is not a security boundary against trusted arbitrary code.

## Deferred SQLite projection

SQLite was implemented briefly, then removed from exploratory V1 in favor of ordinary JavaScript through `yam run`. The following remains only a possible later direction if real workflows demonstrate that in-memory JavaScript queries are inadequate. YAML would remain authoritative.

Recommended lifecycle:

- `yam query` and SQL-backed SDK reads request a projection.
- The simplest correct implementation rebuilds it in a temporary/cache file from the fully validated YAML snapshot.
- A later cache may be reused only when its metadata matches the yam-db version, schema format, projection format, and input fingerprint. Cache corruption or mismatch causes deletion/rebuild, never catalog failure.
- Cache location is ignored and disposable. A fresh clone can reconstruct it without network access or hidden mutable state.
- Mutation validation should not depend on a preexisting cache. Rebuild-after-commit may be lazy.

`yam query` may accept plain SQL but must open the projection read-only and reject multiple statements or write attempts. Whether safe parameter binding is exposed for CLI SQL is an ergonomics decision. Mutation through SQL is rejected: SQLite cannot enforce yam-db ID generation, canonical YAML, cross-runtime semantics, Git policy, or transactional file replacement.

SQLite constraints and indexes may mirror the logical schema for faster diagnostics, but yam-db evaluators remain the source of truth for null/unique behavior, safe integer bounds, enum and date rules, JSON canonicalization, portable checks, and ID immutability. Results must not depend on SQLite's type coercion, collation, JSON extension availability, or timestamp functions.

Declared indexes optimize local projection queries. Exporters may include index metadata if the export contract says so, but consumers must not assume those are suitable Postgres production indexes.

Driver decision criteria are: supported Node versions, prebuild availability, ESM compatibility, transaction/read-only support, extension behavior, install size, maintenance, and deterministic behavior across CI platforms. Native `node:sqlite` and established native/WASM packages are candidates. No driver is selected or added by this design.

## End-to-end lifecycle

The diagram shows the important ownership boundary: every derived representation comes from the same validated logical snapshot, and mutations return through canonical YAML and Git review.

```mermaid
flowchart LR
    Y["Canonical YAML + schema"] --> V["yam-db validator"]
    V --> S["Logical catalog snapshot"]
    S --> Q["Ephemeral SQLite"]
    S --> E["Package snapshot + fingerprint"]
    S --> T["Transaction-scoped SDK"]
    T --> C["Canonical candidate files"]
    C --> V
    C --> G["Git diff and CI review"]
    E --> P["Downstream materializer"]
    F --> P
    P --> D["Postgres catalog release"]
```

The normal edit flow is:

1. An agent writes a throwaway script using the supported SDK shape.
2. `yam run --dry-run` loads and validates the checkout, executes against a snapshot, and prints the semantic and file-level proposal.
3. `yam run` repeats the operation under a writer lock, detects stale inputs, validates, and transactionally replaces affected YAML.
4. Git shows canonical minimal diffs. `yam validate --base <revision>` checks both the checkout and identity/schema changes.
5. Reviewers approve the Git change. CI reproduces validation on a fresh clone.
6. A release pipeline reads the package snapshot, records its fingerprint, and materializes it downstream.

## Invariant enforcement matrix

Legend: **P** primary enforcer, **D** defense/diagnostic, **—** not responsible.

| Guarantee                                            |  SDK  |  CLI  |      Serializer       | Validator  |    Git-aware check     | SQLite | Consumer |
| ---------------------------------------------------- | :---: | :---: | :-------------------: | :--------: | :--------------------: | :----: | :------: |
| ID is generated and immutable in normal mutation     | **P** |   D   |           D           |     D      | **P** across revisions |   —    |    D     |
| IDs, slugs, and foreign keys are unique/valid        |   D   |   —   |           —           |   **P**    |           D            |   D    |    D     |
| Foreign keys and deletion policy hold                | **P** |   —   |           —           |   **P**    |           D            |   D    |    D     |
| Values obey portable type/null/default rules         |   D   |   —   |           D           |   **P**    |           —            |   D    |    D     |
| Canonical YAML bytes, field order, record order      |   —   |   D   |         **P**         |     D      |           —            |   —    |    —     |
| Shards route correctly and form one logical table    |   D   |   —   |         **P**         |   **P**    |           —            |   —    |    —     |
| Mutation rolls back or is crash-recoverable          | **P** | **P** |           D           | post-check |           —            |   —    |    —     |
| Concurrent/stale writes do not overwrite inputs      | **P** | **P** |           —           |     —      |           —            |   —    |    —     |
| Destructive identity/schema changes are reviewed     |   —   |   D   |           —           |     —      |         **P**          |   —    |  policy  |
| SQL query cannot mutate durable state                |   —   | **P** |           —           |     —      |           —            |   D    |    —     |
| Snapshot and fingerprint are deterministic           | **P** |   —   | **P** canonical model |     D      |           D            |   —    |    D     |
| Exact content shown to a user remains traceable      |   —   |   —   |           —           |     —      |           —            |   —    |  **P**   |
| Postgres indexes and operational schema are suitable |   —   |   —   |           —           |     —      |           —            |   —    |  **P**   |

The matrix intentionally shows layered defenses without pretending SQLite or TypeScript can replace runtime catalog validation.

## CLI contract and `cmd-ts` composition

The executable should be one `subcommands({ name: "yam", cmds: ... })` tree. Each leaf is a `command` with typed parsers. Options should be normal named `option`/`flag` parsers; any catch-all source arguments must be last. `run(binary(cli), process.argv)` belongs only at the binary entrypoint, while tests should use `parse` or `dryRun` with argument-only arrays. Operational errors from handlers need a stable yam-db diagnostic/exit-code policy because cmd-ts does not convert arbitrary handler exceptions into parsing errors.

Exact flags below are proposals. They should be tested through cmd-ts help and parser snapshots before being documented as stable.

| Phase    | Capability                                  | Proposed observable behavior                                                                                                                                                                          | Why it earns a command                                                                    |
| -------- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| MVP      | `yam init`                                  | Create `.yamrc`, data directory, `schema.yaml`, and ignore entries only when targets do not exist; refuse overwrite; no domain sample by default.                                                     | Establishes a valid, discoverable project safely.                                         |
| MVP      | `yam validate`                              | Parse all managed files, validate schema/data/storage, detect recovery journals, check canonical bytes; optional `--base <git-ref>` classifies identity/schema changes; check mode is noninteractive. | Core correctness and CI entrypoint.                                                       |
| MVP      | `yam run '<code>'`                          | Automatically wrap one trusted function body in `export default function ({ db }) { … }` and invoke it. File paths and standard input are unsupported.                                                | The generic mutation surface stays small without user-facing script loading.              |
| Deferred | `yam query <sql>` / `--stdin`               | Consider an ephemeral projection only if inline JavaScript reads prove inadequate.                                                                                                                    | A separate SQL surface does not earn its complexity in exploratory V1.                    |
| Rejected | `yam export`                                | Use `readCatalogSnapshot()` from the consuming package instead.                                                                                                                                       | Avoids a second serialization and command surface.                                        |
| Rejected | `yam fingerprint`                           | Read the fingerprint from `readCatalogSnapshot()` in the consumer.                                                                                                                                    | Fingerprinting exists to support package consumers, not a separate shell workflow.        |
| Later    | `yam diff --base <git-ref>`                 | Detailed semantic report independent of validation policy.                                                                                                                                            | Earns a command when report depth exceeds `validate --base`.                              |
| Later    | Bulk operations                             | Prefer SDK bulk calls first; add commands only for safe import/export ergonomics.                                                                                                                     | Avoid a large CRUD CLI.                                                                   |
| Later    | `yam rename table/field`                    | Atomically update schema/data and produce an explicit semantic rename.                                                                                                                                | Safer and more reviewable than remove/add once schema evolution is real.                  |
| Later    | `yam rekey`                                 | Administrative old/new identity mapping plus inbound FK rewrite and destructive-change report.                                                                                                        | Exceptional invariant override should be conspicuous.                                     |
| Later    | Canonical rewrite/reshard                   | Explicit physical rewrite with proof of unchanged logical fingerprint.                                                                                                                                | Large diffs need a named maintenance operation.                                           |
| Deferred | Script-file, stdin, and TypeScript `run`    | Reconsider only after the inline API proves useful.                                                                                                                                                   | Avoids loader, resolution, transpilation, and multiple-input semantics in exploratory V1. |
| Rejected | SQL mutation command                        | No durable mutation through SQLite.                                                                                                                                                                   | Bypasses IDs, portable checks, serialization, and file transactions.                      |
| Rejected | `serve`, `push`, `pull`, `migrate postgres` | Outside v1 product boundary.                                                                                                                                                                          | Would turn yam-db into a service/sync/migration system.                                   |

`validate --base` must define behavior when the ref is unavailable (for example a shallow CI clone), when `.yamrc` or the data directory did not exist at the base, and when Git contains uncommitted changes. Recommendation: missing requested base is an error; uncommitted changes are allowed and validated as the current candidate; no implicit network fetch occurs.
