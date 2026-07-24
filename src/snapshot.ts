import { createHash } from 'node:crypto'
import {
  CatalogError,
  canonicalJson,
  type CatalogRecord,
  type CatalogSchema,
  isJsonCompatible,
  loadCatalog,
} from './catalog.js'

export interface CatalogSnapshot {
  formatVersion: 1
  fingerprint: Fingerprint
  schema: CatalogSchema
  tables: Record<string, CatalogRecord[]>
}

export type Fingerprint = `sha256:${string}`

export interface ReadCatalogSnapshotOptions {
  cwd?: string
}

export function readCatalogSnapshot(options: ReadCatalogSnapshotOptions = {}): CatalogSnapshot {
  const catalog = loadCatalog(options.cwd ?? process.cwd())
  const content = {
    formatVersion: 1 as const,
    schema: canonicalizeLogicalSchema(catalog.schema),
    tables: canonicalClone(
      Object.fromEntries(
        Object.entries(catalog.tables).map(([name, table]) => [name, table.records]),
      ),
    ),
  }

  return {
    ...content,
    fingerprint: fingerprint('yam-db/catalog/v1', content),
  }
}

export function fingerprintContent(value: unknown): Fingerprint {
  return fingerprint('yam-db/content/v1', value)
}

function fingerprint(domain: string, value: unknown): Fingerprint {
  if (!isJsonCompatible(value)) {
    throw new CatalogError(
      'Fingerprint input must contain only JSON-compatible values with finite safe numbers',
    )
  }

  const digest = createHash('sha256')
    .update(domain)
    .update('\0')
    .update(canonicalJson(value))
    .digest('hex')
  return `sha256:${digest}`
}

function canonicalClone<Value>(value: Value): Value {
  return JSON.parse(canonicalJson(value)) as Value
}

function canonicalizeLogicalSchema(schema: CatalogSchema): CatalogSchema {
  const logical = canonicalClone(schema)

  for (const table of Object.values(logical.tables)) {
    for (const field of Object.values(table.fields)) {
      // Enum declaration order affects neither validity nor canonical table YAML.
      field.values?.sort()
    }

    // Unique constraints are sets of field sets. Their declaration order is physical YAML layout,
    // unlike orderBy, whose sequence changes record ordering semantics.
    table.unique = table.unique
      .map((fields) => [...fields].sort())
      .sort((left, right) => compareCanonicalValues(left, right))
  }

  return logical
}

function compareCanonicalValues(left: unknown, right: unknown): number {
  const leftJson = canonicalJson(left)
  const rightJson = canonicalJson(right)
  return leftJson < rightJson ? -1 : leftJson > rightJson ? 1 : 0
}
