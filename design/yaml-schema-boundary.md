# Hostile YAML and schema boundary

Status: implemented pre-alpha experiment
Last reviewed: 2026-07-24

[Back to design overview](./README.md)

This experiment defines the source forms that yam-db accepts before a catalog becomes
ordinary JSON-compatible data. It is intentionally a narrow portability contract, not
general YAML support or a fuzzing framework. The executable corpus is
[`test/hostile-inputs.test.ts`](../test/hostile-inputs.test.ts), backed by a minimal
two-table fixture.

## Case matrix

| Area    | Case                                                               | Classification                                              | Contract                                                                                                    |
| ------- | ------------------------------------------------------------------ | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| YAML    | Duplicate schema mapping keys                                      | Rejected intentionally, previously covered only for records | Every mapping key is unique before conversion to JavaScript.                                                |
| YAML    | Aliases                                                            | Rejected intentionally                                      | Alias resolution is disabled.                                                                               |
| YAML    | Anchors without an alias                                           | Accidental parser gap, fixed                                | Anchors are rejected even when they would otherwise disappear during conversion.                            |
| YAML    | Explicit core tags and unresolved custom tags                      | Accidental parser gap, fixed                                | Tags and tag directives are unsupported rather than ignored or interpreted.                                 |
| YAML    | Plain merge key inside a JSON field                                | Accidental parser gap, fixed                                | `<<` merge syntax is unsupported at every nesting level; a quoted literal `"<<"` key remains ordinary data. |
| YAML    | `%YAML 1.1` or another YAML directive                              | Accidental parser gap, fixed                                | Inputs cannot change the parser's YAML 1.2 scalar rules.                                                    |
| YAML    | Non-string mapping key inside a JSON field                         | Accidental parser gap, fixed                                | All mapping keys are strings before conversion to JavaScript objects.                                       |
| Scalars | Plain `yes` and date-looking tokens in string fields               | Accepted intentionally                                      | YAML 1.2 resolves these tokens as strings.                                                                  |
| Scalars | Lowercase `null`, `true`, `false`, and finite JSON decimal numbers | Accepted intentionally                                      | These are the portable unquoted scalar spellings. Decimal exponent syntax is allowed.                       |
| Scalars | `~`, empty null, uppercase booleans, and hexadecimal/octal numbers | Accidental parser gap, fixed                                | Ambiguous or YAML-specific scalar spellings are rejected before schema validation.                          |
| Scalars | Underscored numeric-looking token in an integer field              | Rejected intentionally                                      | YAML 1.2 resolves it as a string, so field validation rejects it as a non-integer.                          |
| Scalars | `.inf`, `-.inf`, `.nan`, or an overflowing exponent                | Rejected intentionally, now earlier                         | Non-finite numbers have no portable JSON representation.                                                    |
| Scalars | Integers outside JavaScript's safe range                           | Rejected intentionally, now earlier                         | Integer identity and constraints cannot depend on rounded values.                                           |
| Schema  | Malformed primary or reference IDs                                 | Rejected intentionally                                      | Every `id` value is required to be a lowercase UUIDv4.                                                      |
| Schema  | Unknown reference target                                           | Rejected intentionally                                      | References name a declared table; inherited JavaScript property names do not count.                         |
| Schema  | Duplicate enum values                                              | Rejected intentionally                                      | Enum values are a non-empty unique string sequence.                                                         |
| Schema  | Invalid table or field names                                       | Rejected intentionally                                      | Names match `[a-z][a-z0-9_]*`.                                                                              |
| Schema  | Empty unique constraint group                                      | Rejected intentionally                                      | Every group names at least one declared field.                                                              |
| Schema  | Unexpected schema or record keys                                   | Rejected intentionally; prototype-name gap fixed            | Exact/allowed key checks use own properties, including for names such as `constructor`.                     |
| Schema  | Undeclared `*.yaml` file in the data directory                     | Rejected intentionally                                      | Every durable YAML table file must have a corresponding schema declaration.                                 |
| Config  | Duplicate or unexpected `.yamrc` keys                              | Duplicate-key gap fixed; unexpected keys already rejected   | `.yamrc` is JSON with exactly `formatVersion` and `dataDirectory`.                                          |
| Paths   | POSIX/Windows absolute paths and lexical `..` escape               | Rejected intentionally                                      | `dataDirectory` is a portable forward-slash relative path inside the project.                               |
| Paths   | Symlink escape through the data directory or a managed file        | Accidental boundary gap, fixed                              | Existing managed paths must resolve inside their owning project/data root before reads.                     |

## Deliberate pre-alpha deferrals

- Project discovery still follows the nearest ancestor `.yamrc` as documented in the
  README; stopping at Git worktree boundaries needs a separate discovery contract.
- The load-time realpath check does not close time-of-check/time-of-use races. Stale-write
  detection, journals, and crash recovery belong to the transaction-hardening work.
- Quote style, comments, and other semantically equivalent presentation choices are not
  validation errors. Mutations still emit deterministic canonical table YAML.
- Unicode normalization, document depth/size budgets, and generalized fuzzing remain
  deferred until catalog scale or interoperability evidence makes them necessary.
