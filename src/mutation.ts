import { randomUUID } from 'node:crypto'
import { stringify } from 'yaml'
import {
  CatalogError,
  canonicalJson,
  type Catalog,
  type CatalogRecord,
  type CatalogTable,
  isJsonCompatible,
  loadCatalog,
  sortTableRecords,
  validateCatalog,
  validateRecord,
  writeCatalogTables,
} from './catalog.js'

export interface MutationSummary {
  inserted: number
  updated: number
  deleted: number
}

export interface MutationResult {
  catalog: Catalog
  affectedTables: Set<string>
  summary: MutationSummary
  returnValue: unknown
}

export interface InlineRunResult {
  summary: MutationSummary
  output: string | undefined
}

export type ReturnFormat = 'yaml' | 'json'

interface TableApi {
  all(): CatalogRecord[]
  get(id: string): CatalogRecord | undefined
  insert(record: CatalogRecord): CatalogRecord
  update(id: string, patch: CatalogRecord): CatalogRecord
  delete(id: string): void
}

interface DeletedRecord {
  tableName: string
  id: string
}

export async function applyInlineMutation(catalog: Catalog, code: string): Promise<MutationResult> {
  const workingCatalog = structuredClone(catalog)
  const affectedTables = new Set<string>()
  const deletedRecords: DeletedRecord[] = []
  const summary: MutationSummary = { inserted: 0, updated: 0, deleted: 0 }
  const db = {
    table(name: string): TableApi {
      const table = workingCatalog.tables[name]
      if (!table) throw new CatalogError(`Unknown table ${JSON.stringify(name)}`)
      return createTableApi(table, affectedTables, deletedRecords, summary)
    },
  }

  let script: unknown
  try {
    const source = `export default function ({ db }) {\n${code}\n}\n//# sourceURL=yam-inline-script.mjs`
    const moduleUrl = `data:text/javascript;base64,${Buffer.from(source).toString('base64')}#${randomUUID()}`
    script = (await import(moduleUrl)).default
  } catch (error) {
    throw new CatalogError('Inline script could not be compiled', [
      error instanceof Error ? error.message : String(error),
    ])
  }

  if (typeof script !== 'function')
    throw new CatalogError('Inline script wrapper did not produce a default function')

  let returnValue: unknown
  try {
    returnValue = script({ db })
    if (isPromiseLike(returnValue)) throw new CatalogError('Inline scripts must be synchronous')
  } catch (error) {
    if (error instanceof CatalogError) throw error
    throw new CatalogError('Inline script failed', [
      error instanceof Error ? error.message : String(error),
    ])
  }

  for (const tableName of affectedTables) sortTableRecords(workingCatalog.tables[tableName]!)
  // Referential validity belongs to the final candidate so a script can repair dependents after
  // deleting their target. Only enrich a failed final validation with the recorded delete context.
  try {
    validateCatalog(workingCatalog)
  } catch (error) {
    const referenceIssues = findDeletedRecordReferences(workingCatalog, deletedRecords)
    if (referenceIssues.length > 0) {
      throw new CatalogError('Inline mutation left deleted records referenced', referenceIssues)
    }
    throw error
  }
  return { catalog: workingCatalog, affectedTables, summary, returnValue }
}

export async function runInlineMutation(
  startDirectory: string,
  code: string,
  returnFormat: ReturnFormat = 'yaml',
): Promise<InlineRunResult> {
  const result = await applyInlineMutation(loadCatalog(startDirectory), code)
  const output = serializeReturnValue(result.returnValue, returnFormat)
  writeCatalogTables(result.catalog, result.affectedTables)
  return { summary: result.summary, output }
}

function serializeReturnValue(value: unknown, format: ReturnFormat): string | undefined {
  if (value === undefined) return undefined

  try {
    const json = JSON.stringify(value)
    if (json === undefined) throw new TypeError('value has no JSON representation')
    const normalizedValue: unknown = JSON.parse(json)
    return format === 'json'
      ? JSON.stringify(normalizedValue, null, 2)
      : stringify(normalizedValue, { indent: 2, lineWidth: 0 }).trimEnd()
  } catch (error) {
    throw new CatalogError('Inline script return value could not be serialized', [
      error instanceof Error ? error.message : String(error),
    ])
  }
}

function createTableApi(
  table: CatalogTable,
  affectedTables: Set<string>,
  deletedRecords: DeletedRecord[],
  summary: MutationSummary,
): TableApi {
  return {
    all() {
      return structuredClone(table.records)
    },
    get(id) {
      const record = table.records.find((candidate) => candidate.id === id)
      return record ? structuredClone(record) : undefined
    },
    insert(record) {
      assertPlainRecord(record, `${table.schema.name}.insert`)
      if ('id' in record)
        throw new CatalogError(`${table.schema.name}.insert: id is generated and must be omitted`)
      const inserted = { id: randomUUID(), ...structuredClone(record) }
      assertValidRecord(table, inserted, `${table.schema.name}.insert`)
      table.records.push(inserted)
      affectedTables.add(table.schema.name)
      summary.inserted++
      return structuredClone(inserted)
    },
    update(id, patch) {
      assertPlainRecord(patch, `${table.schema.name}.update`)
      if ('id' in patch) throw new CatalogError(`${table.schema.name}.update: id is immutable`)
      const index = table.records.findIndex((candidate) => candidate.id === id)
      if (index === -1) throw new CatalogError(`${table.schema.name}.update: unknown ID ${id}`)
      const current = table.records[index]!
      const updated = { ...current, ...structuredClone(patch) }
      assertValidRecord(table, updated, `${table.schema.name}.update`)
      if (isJsonCompatible(updated) && canonicalJson(updated) === canonicalJson(current)) {
        return structuredClone(current)
      }
      table.records[index] = updated
      affectedTables.add(table.schema.name)
      summary.updated++
      return structuredClone(updated)
    },
    delete(id) {
      const index = table.records.findIndex((candidate) => candidate.id === id)
      if (index === -1) throw new CatalogError(`${table.schema.name}.delete: unknown ID ${id}`)
      table.records.splice(index, 1)
      affectedTables.add(table.schema.name)
      deletedRecords.push({ tableName: table.schema.name, id })
      summary.deleted++
    },
  }
}

function findDeletedRecordReferences(catalog: Catalog, deletedRecords: DeletedRecord[]): string[] {
  const issues: string[] = []

  for (const deleted of deletedRecords) {
    for (const table of Object.values(catalog.tables)) {
      for (const [fieldName, field] of Object.entries(table.schema.fields)) {
        if (field.references?.table !== deleted.tableName) continue
        const references = table.records.filter((record) => record[fieldName] === deleted.id)
        if (references.length === 0) continue

        const recordIds = references
          .slice(0, 5)
          .map((record) => record.id)
          .join(', ')
        const omittedCount = references.length - 5
        const context = omittedCount > 0 ? `${recordIds}, and ${omittedCount} more` : recordIds
        issues.push(
          `Deleted ${deleted.tableName} ID ${deleted.id} is still referenced by ${references.length} ${references.length === 1 ? 'record' : 'records'} through ${table.schema.name}.${fieldName} (referencing record ${references.length === 1 ? 'ID' : 'IDs'}: ${context})`,
        )
      }
    }
  }

  return issues
}

function assertValidRecord(table: CatalogTable, record: CatalogRecord, label: string): void {
  const issues = validateRecord(table.schema, record, label)
  if (issues.length > 0) throw new CatalogError(`${label}: record validation failed`, issues)
}

function assertPlainRecord(value: unknown, label: string): asserts value is CatalogRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new CatalogError(`${label}: expected a record object`)
  }

  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) {
    throw new CatalogError(`${label}: expected a record object`)
  }
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    'then' in value &&
    typeof value.then === 'function'
  )
}
