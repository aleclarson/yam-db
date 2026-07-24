import {
  existsSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { parseDocument, stringify } from 'yaml'

export type FieldType = 'id' | 'string' | 'boolean' | 'integer' | 'enum' | 'json'

export interface FieldSchema {
  type: FieldType
  nullable: boolean
  values?: string[]
  references?: { table: string }
}

export interface TableSchema {
  name: string
  fields: Record<string, FieldSchema>
  unique: string[][]
  orderBy: string[]
}

export interface CatalogSchema {
  formatVersion: 1
  tables: Record<string, TableSchema>
}

export type CatalogRecord = Record<string, unknown>

export interface CatalogTable {
  schema: TableSchema
  path: string
  records: CatalogRecord[]
  source: string
}

export interface Catalog {
  projectRoot: string
  dataDirectory: string
  schema: CatalogSchema
  tables: Record<string, CatalogTable>
}

export class CatalogError extends Error {
  readonly issues: string[]

  constructor(message: string, issues: string[] = []) {
    super(
      issues.length === 0
        ? message
        : `${message}\n${issues.map((issue) => `- ${issue}`).join('\n')}`,
    )
    this.name = 'CatalogError'
    this.issues = issues
  }
}

const uuidV4Pattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const namePattern = /^[a-z][a-z0-9_]*$/
const supportedFieldTypes = new Set<FieldType>([
  'id',
  'string',
  'boolean',
  'integer',
  'enum',
  'json',
])

export function findProjectRoot(startDirectory: string): string {
  let directory = resolve(startDirectory)

  while (true) {
    try {
      readFileSync(join(directory, '.yamrc'))
      return directory
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? error.code : undefined
      if (code !== 'ENOENT' && code !== 'EISDIR') throw error
    }

    const parent = dirname(directory)
    if (parent === directory) {
      throw new CatalogError(`No .yamrc found from ${resolve(startDirectory)}`)
    }
    directory = parent
  }
}

export function loadCatalog(startDirectory: string): Catalog {
  const projectRoot = findProjectRoot(startDirectory)
  const configPath = join(projectRoot, '.yamrc')
  const config = parseJsonObject(readFileSync(configPath, 'utf8'), configPath)
  assertExactKeys(config, ['formatVersion', 'dataDirectory'], configPath)

  if (config.formatVersion !== 1) {
    throw new CatalogError(`${configPath}: formatVersion must be 1`)
  }
  if (
    typeof config.dataDirectory !== 'string' ||
    config.dataDirectory.length === 0 ||
    isAbsolute(config.dataDirectory)
  ) {
    throw new CatalogError(`${configPath}: dataDirectory must be a non-empty relative path`)
  }

  const dataDirectory = resolve(projectRoot, config.dataDirectory)
  if (relative(projectRoot, dataDirectory).startsWith('..')) {
    throw new CatalogError(`${configPath}: dataDirectory must stay inside the project`)
  }

  const schemaPath = join(dataDirectory, 'schema.yaml')
  const schema = parseCatalogSchema(parseYaml(schemaPath), schemaPath)
  const declaredYamlFiles = new Set([
    'schema.yaml',
    ...Object.keys(schema.tables).map((tableName) => `${tableName}.yaml`),
  ])
  const unexpectedYamlFile = readdirSync(dataDirectory)
    .filter((name) => name.endsWith('.yaml') && !declaredYamlFiles.has(name))
    .sort()[0]
  if (unexpectedYamlFile) {
    throw new CatalogError(
      `${join(dataDirectory, unexpectedYamlFile)}: no table is declared for this YAML file`,
    )
  }

  const tables: Record<string, CatalogTable> = {}

  for (const table of Object.values(schema.tables)) {
    const path = join(dataDirectory, `${table.name}.yaml`)
    const source = readFileSync(path, 'utf8')
    const value = parseYamlSource(source, path)
    if (!Array.isArray(value)) throw new CatalogError(`${path}: table data must be a YAML sequence`)
    tables[table.name] = {
      schema: table,
      path,
      records: value.map((record, index) => asRecord(record, `${path}: record ${index + 1}`)),
      source,
    }
  }

  const catalog = { projectRoot, dataDirectory, schema, tables }
  validateCatalog(catalog)
  return catalog
}

export function validateCatalog(catalog: Catalog): void {
  const issues: string[] = []

  for (const table of Object.values(catalog.tables)) {
    const seenIds = new Set<string>()

    for (const [index, record] of table.records.entries()) {
      const label = `${table.schema.name}[${index}]`
      const fieldNames = Object.keys(table.schema.fields)
      const recordKeys = Object.keys(record)

      for (const key of recordKeys) {
        if (!(key in table.schema.fields)) issues.push(`${label}.${key}: unknown field`)
      }
      for (const fieldName of fieldNames) {
        if (!(fieldName in record)) {
          issues.push(`${label}.${fieldName}: missing field`)
          continue
        }
        validateFieldValue(
          table.schema.fields[fieldName]!,
          record[fieldName],
          `${label}.${fieldName}`,
          issues,
        )
      }

      const id = record.id
      if (typeof id === 'string') {
        if (seenIds.has(id)) issues.push(`${label}.id: duplicate ID ${id}`)
        seenIds.add(id)
      }
    }

    for (const fields of table.schema.unique) {
      const seen = new Map<string, number>()
      for (const [index, record] of table.records.entries()) {
        const values = fields.map((field) => record[field])
        if (values.some((value) => value === null)) continue
        const key = canonicalJson(values)
        const previous = seen.get(key)
        if (previous !== undefined) {
          issues.push(
            `${table.schema.name}[${index}]: duplicate unique value for [${fields.join(', ')}], first used by record ${previous}`,
          )
        } else {
          seen.set(key, index)
        }
      }
    }

    const sorted = [...table.records].sort((left, right) =>
      compareRecords(table.schema, left, right),
    )
    for (let index = 0; index < table.records.length; index++) {
      if (table.records[index] !== sorted[index]) {
        issues.push(
          `${table.schema.name}: records must be ordered by [${[...table.schema.orderBy, 'id'].join(', ')}]`,
        )
        break
      }
    }
  }

  for (const table of Object.values(catalog.tables)) {
    for (const [fieldName, field] of Object.entries(table.schema.fields)) {
      if (!field.references) continue
      const targetIds = new Set(
        catalog.tables[field.references.table]!.records.map((record) => record.id),
      )
      for (const [index, record] of table.records.entries()) {
        const value = record[fieldName]
        if (value !== null && typeof value === 'string' && !targetIds.has(value)) {
          issues.push(
            `${table.schema.name}[${index}].${fieldName}: unknown ${field.references.table} ID ${value}`,
          )
        }
      }
    }
  }

  if (issues.length > 0) throw new CatalogError('Catalog validation failed', issues)
}

export function serializeTable(table: CatalogTable): string {
  const records = [...table.records]
    .sort((left, right) => compareRecords(table.schema, left, right))
    .map((record) => {
      const ordered: CatalogRecord = {}
      for (const fieldName of Object.keys(table.schema.fields)) {
        ordered[fieldName] = canonicalizeJsonValue(record[fieldName])
      }
      return ordered
    })

  return stringify(records, { indent: 2, lineWidth: 0, singleQuote: true })
}

export function sortTableRecords(table: CatalogTable): void {
  table.records.sort((left, right) => compareRecords(table.schema, left, right))
}

export function writeCatalogTables(catalog: Catalog, tableNames: Iterable<string>): void {
  const staged: Array<{ target: string; temporary: string }> = []

  try {
    for (const tableName of tableNames) {
      const table = catalog.tables[tableName]
      if (!table) throw new CatalogError(`Unknown table ${tableName}`)
      const temporary = `${table.path}.tmp-${process.pid}-${randomUUID()}`
      writeFileSync(temporary, serializeTable(table))
      staged.push({ target: table.path, temporary })
    }

    for (const file of staged) renameSync(file.temporary, file.target)
  } catch (error) {
    for (const file of staged) {
      if (existsSync(file.temporary)) unlinkSync(file.temporary)
    }
    throw error
  }
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalizeJsonValue(value))
}

function parseCatalogSchema(value: unknown, path: string): CatalogSchema {
  const root = asRecord(value, path)
  assertExactKeys(root, ['formatVersion', 'tables'], path)
  if (root.formatVersion !== 1) throw new CatalogError(`${path}: formatVersion must be 1`)

  const rawTables = asRecord(root.tables, `${path}: tables`)
  if (Object.keys(rawTables).length === 0)
    throw new CatalogError(`${path}: tables must not be empty`)
  const tables: Record<string, TableSchema> = {}

  for (const [tableName, rawTable] of Object.entries(rawTables)) {
    assertName(tableName, `${path}: table`)
    const table = asRecord(rawTable, `${path}: table ${tableName}`)
    assertAllowedKeys(table, ['fields', 'unique', 'orderBy'], `${path}: table ${tableName}`)
    const rawFields = asRecord(table.fields, `${path}: table ${tableName}.fields`)
    const fields: Record<string, FieldSchema> = {}

    for (const [fieldName, rawField] of Object.entries(rawFields)) {
      assertName(fieldName, `${path}: ${tableName} field`)
      const field = asRecord(rawField, `${path}: ${tableName}.${fieldName}`)
      assertAllowedKeys(
        field,
        ['type', 'nullable', 'values', 'references'],
        `${path}: ${tableName}.${fieldName}`,
      )
      if (typeof field.type !== 'string' || !supportedFieldTypes.has(field.type as FieldType)) {
        throw new CatalogError(`${path}: ${tableName}.${fieldName}.type is unsupported`)
      }
      if (field.nullable !== undefined && typeof field.nullable !== 'boolean') {
        throw new CatalogError(`${path}: ${tableName}.${fieldName}.nullable must be boolean`)
      }

      const parsed: FieldSchema = {
        type: field.type as FieldType,
        nullable: field.nullable === true,
      }
      if (parsed.type === 'enum') {
        if (
          !Array.isArray(field.values) ||
          field.values.length === 0 ||
          field.values.some((value) => typeof value !== 'string')
        ) {
          throw new CatalogError(
            `${path}: ${tableName}.${fieldName}.values must be a non-empty string sequence`,
          )
        }
        parsed.values = [...new Set(field.values as string[])]
        if (parsed.values.length !== field.values.length) {
          throw new CatalogError(`${path}: ${tableName}.${fieldName}.values must be unique`)
        }
      } else if (field.values !== undefined) {
        throw new CatalogError(
          `${path}: ${tableName}.${fieldName}.values is only valid for enum fields`,
        )
      }

      if (field.references !== undefined) {
        const reference = asRecord(
          field.references,
          `${path}: ${tableName}.${fieldName}.references`,
        )
        assertExactKeys(reference, ['table'], `${path}: ${tableName}.${fieldName}.references`)
        if (typeof reference.table !== 'string') {
          throw new CatalogError(
            `${path}: ${tableName}.${fieldName}.references.table must be a string`,
          )
        }
        parsed.references = { table: reference.table }
      }
      fields[fieldName] = parsed
    }

    if (Object.keys(fields)[0] !== 'id' || fields.id?.type !== 'id' || fields.id.nullable) {
      throw new CatalogError(
        `${path}: table ${tableName} must declare a non-nullable id field first`,
      )
    }
    for (const [fieldName, field] of Object.entries(fields)) {
      if (fieldName !== 'id' && field.type === 'id' && !field.references) {
        throw new CatalogError(
          `${path}: ${tableName}.${fieldName} ID field must declare references`,
        )
      }
      if (field.references && field.type !== 'id') {
        throw new CatalogError(`${path}: ${tableName}.${fieldName} references require type id`)
      }
    }

    const unique = parseFieldGroups(
      table.unique ?? [],
      `${path}: table ${tableName}.unique`,
      fields,
    )
    const orderBy = parseStringSequence(table.orderBy, `${path}: table ${tableName}.orderBy`)
    if (orderBy.length === 0)
      throw new CatalogError(`${path}: table ${tableName}.orderBy must not be empty`)
    for (const fieldName of orderBy) {
      if (!(fieldName in fields))
        throw new CatalogError(
          `${path}: table ${tableName}.orderBy references unknown field ${fieldName}`,
        )
      if (fields[fieldName]!.type === 'json')
        throw new CatalogError(
          `${path}: table ${tableName}.orderBy cannot use JSON field ${fieldName}`,
        )
    }
    tables[tableName] = { name: tableName, fields, unique, orderBy }
  }

  for (const table of Object.values(tables)) {
    for (const [fieldName, field] of Object.entries(table.fields)) {
      if (field.references && !tables[field.references.table]) {
        throw new CatalogError(
          `${path}: ${table.name}.${fieldName} references unknown table ${field.references.table}`,
        )
      }
    }
  }

  return { formatVersion: 1, tables }
}

function validateFieldValue(
  field: FieldSchema,
  value: unknown,
  label: string,
  issues: string[],
): void {
  if (value === null) {
    if (!field.nullable) issues.push(`${label}: null is not allowed`)
    return
  }

  switch (field.type) {
    case 'id':
      if (typeof value !== 'string' || !uuidV4Pattern.test(value))
        issues.push(`${label}: expected a lowercase UUIDv4`)
      return
    case 'string':
      if (typeof value !== 'string') issues.push(`${label}: expected a string`)
      return
    case 'boolean':
      if (typeof value !== 'boolean') issues.push(`${label}: expected a boolean`)
      return
    case 'integer':
      if (typeof value !== 'number' || !Number.isSafeInteger(value))
        issues.push(`${label}: expected a safe integer`)
      return
    case 'enum':
      if (typeof value !== 'string' || !field.values!.includes(value))
        issues.push(`${label}: expected one of [${field.values!.join(', ')}]`)
      return
    case 'json':
      if (!isJsonCompatible(value))
        issues.push(`${label}: expected a JSON-compatible value with finite safe numbers`)
  }
}

function compareRecords(schema: TableSchema, left: CatalogRecord, right: CatalogRecord): number {
  for (const fieldName of [...schema.orderBy, 'id']) {
    const comparison = compareValues(left[fieldName], right[fieldName])
    if (comparison !== 0) return comparison
  }
  return 0
}

function compareValues(left: unknown, right: unknown): number {
  if (left === right) return 0
  if (left === null || left === undefined) return -1
  if (right === null || right === undefined) return 1
  if (typeof left === 'number' && typeof right === 'number') return left - right
  if (typeof left === 'boolean' && typeof right === 'boolean') return Number(left) - Number(right)
  return String(left) < String(right) ? -1 : 1
}

export function isJsonCompatible(value: unknown): boolean {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true
  if (typeof value === 'number')
    return Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value))
  if (Array.isArray(value)) return value.every(isJsonCompatible)
  if (isPlainObject(value)) return Object.values(value).every(isJsonCompatible)
  return false
}

function canonicalizeJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalizeJsonValue)
  if (isPlainObject(value)) {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonicalizeJsonValue(value[key])]),
    )
  }
  return value
}

function parseFieldGroups(
  value: unknown,
  label: string,
  fields: Record<string, FieldSchema>,
): string[][] {
  if (!Array.isArray(value)) throw new CatalogError(`${label} must be a sequence`)
  return value.map((group, index) => {
    const names = parseStringSequence(group, `${label}[${index}]`)
    if (names.length === 0) throw new CatalogError(`${label}[${index}] must not be empty`)
    for (const name of names) {
      if (!(name in fields))
        throw new CatalogError(`${label}[${index}] references unknown field ${name}`)
    }
    return names
  })
}

function parseStringSequence(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new CatalogError(`${label} must be a string sequence`)
  }
  return value as string[]
}

function parseYaml(path: string): unknown {
  return parseYamlSource(readFileSync(path, 'utf8'), path)
}

function parseYamlSource(source: string, path: string): unknown {
  const document = parseDocument(source, { merge: false, uniqueKeys: true })
  if (document.errors.length > 0) {
    throw new CatalogError(
      `${path}: invalid YAML`,
      document.errors.map((error) => error.message),
    )
  }
  try {
    return document.toJS({ maxAliasCount: 0 })
  } catch (error) {
    throw new CatalogError(`${path}: unsupported YAML`, [
      error instanceof Error ? error.message : String(error),
    ])
  }
}

function parseJsonObject(source: string, path: string): Record<string, unknown> {
  try {
    return asRecord(JSON.parse(source), path)
  } catch (error) {
    if (error instanceof CatalogError) throw error
    throw new CatalogError(`${path}: invalid JSON`, [
      error instanceof Error ? error.message : String(error),
    ])
  }
}

function asRecord(value: unknown, label: string): Record<string, any> {
  if (!isPlainObject(value)) throw new CatalogError(`${label}: expected a mapping`)
  return value
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  )
}

function assertName(value: string, label: string): void {
  if (!namePattern.test(value))
    throw new CatalogError(`${label} name ${JSON.stringify(value)} must match ${namePattern}`)
}

function assertExactKeys(record: Record<string, unknown>, keys: string[], label: string): void {
  assertAllowedKeys(record, keys, label)
  for (const key of keys) {
    if (!(key in record)) throw new CatalogError(`${label}: missing ${key}`)
  }
}

function assertAllowedKeys(record: Record<string, unknown>, keys: string[], label: string): void {
  const allowed = new Set(keys)
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) throw new CatalogError(`${label}: unknown key ${key}`)
  }
}
