import { constants, DatabaseSync } from 'node:sqlite'
import { canonicalJson, CatalogError, type Catalog, type FieldSchema } from './catalog.js'

export type QueryRow = Record<string, unknown>

const allowedQueryActions = new Set([
  constants.SQLITE_FUNCTION,
  constants.SQLITE_READ,
  constants.SQLITE_RECURSIVE,
  constants.SQLITE_SELECT,
])

export function queryCatalog(catalog: Catalog, sql: string): QueryRow[] {
  const database = new DatabaseSync(':memory:')

  try {
    projectCatalog(database, catalog)
    database.enableDefensive(true)
    database.setAuthorizer((actionCode) =>
      allowedQueryActions.has(actionCode) ? constants.SQLITE_OK : constants.SQLITE_DENY,
    )

    let statement
    try {
      statement = database.prepare(sql)
    } catch (error) {
      throw new CatalogError('Query must be one valid read-only SQL statement', [
        error instanceof Error ? error.message : String(error),
      ])
    }

    if (stripSqlTrivia(sql.slice(statement.sourceSQL.length)).length > 0) {
      throw new CatalogError('Query must contain exactly one SQL statement')
    }

    try {
      return statement.all() as QueryRow[]
    } catch (error) {
      throw new CatalogError('Query failed', [
        error instanceof Error ? error.message : String(error),
      ])
    }
  } finally {
    database.close()
  }
}

function projectCatalog(database: DatabaseSync, catalog: Catalog): void {
  for (const table of Object.values(catalog.tables)) {
    const columns = Object.entries(table.schema.fields)
      .map(([fieldName, field]) => `${quoteIdentifier(fieldName)} ${sqliteType(field)}`)
      .join(', ')
    database.exec(`CREATE TABLE ${quoteIdentifier(table.schema.name)} (${columns}) STRICT`)

    const fieldEntries = Object.entries(table.schema.fields)
    const fieldNames = fieldEntries.map(([fieldName]) => quoteIdentifier(fieldName)).join(', ')
    const placeholders = fieldEntries.map(() => '?').join(', ')
    const insert = database.prepare(
      `INSERT INTO ${quoteIdentifier(table.schema.name)} (${fieldNames}) VALUES (${placeholders})`,
    )

    for (const record of table.records) {
      insert.run(
        ...fieldEntries.map(([fieldName, field]) => projectValue(field, record[fieldName])),
      )
    }
  }
}

function sqliteType(field: FieldSchema): 'TEXT' | 'INTEGER' {
  return field.type === 'boolean' || field.type === 'integer' ? 'INTEGER' : 'TEXT'
}

function projectValue(field: FieldSchema, value: unknown): string | number | null {
  if (value === null) return null
  if (field.type === 'boolean') return value ? 1 : 0
  if (field.type === 'json') return canonicalJson(value)
  return value as string | number
}

function quoteIdentifier(value: string): string {
  return `"${value.replaceAll('"', '""')}"`
}

function stripSqlTrivia(value: string): string {
  let remaining = value
  while (true) {
    const next = remaining.replace(/^\s+|^--[^\n]*(?:\n|$)|^\/\*[\s\S]*?\*\//, '')
    if (next === remaining) return remaining
    remaining = next
  }
}
