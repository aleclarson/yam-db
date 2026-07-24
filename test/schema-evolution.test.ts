import { cpSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parse, stringify } from 'yaml'
import { loadCatalog, type CatalogRecord } from '../src/catalog.js'
import { readCatalogSnapshot } from '../src/index.js'

const fixtureRoot = resolve(import.meta.dirname, '../examples/synthetic-catalog')

interface FixtureField {
  type: string
  nullable?: boolean
  values?: string[]
  references?: { table: string }
}

interface FixtureTable {
  fields: Record<string, FixtureField>
  unique: string[][]
  orderBy: string[]
}

interface FixtureSchema {
  formatVersion: number
  tables: Record<string, FixtureTable>
}

describe('manual schema evolution', () => {
  test('adds a nullable field only when every record materializes the new key', () => {
    const root = copyFixture()
    const before = readCatalogSnapshot({ cwd: root })
    const schema = readSchema(root)
    schema.tables.categories!.fields.description = { type: 'string', nullable: true }
    writeYaml(root, 'schema.yaml', schema)

    expect(() => loadCatalog(root)).toThrow(/categories\[0\]\.description: missing field/)

    const categories = readRecords(root, 'categories')
    for (const category of categories) category.description = null
    writeYaml(root, 'categories.yaml', categories)

    const after = readCatalogSnapshot({ cwd: root })
    expect(after.tables.categories.every((record) => record.description === null)).toBe(true)
    expect(after.fingerprint).not.toBe(before.fingerprint)
  })

  test('adds a required field when schema and populated records change together', () => {
    const root = copyFixture()
    const before = readCatalogSnapshot({ cwd: root })
    const schema = readSchema(root)
    schema.tables.categories!.fields.summary = { type: 'string' }
    writeYaml(root, 'schema.yaml', schema)

    expect(() => loadCatalog(root)).toThrow(/categories\[0\]\.summary: missing field/)

    const categories = readRecords(root, 'categories')
    categories[0]!.summary = 'Creative pursuits'
    categories[1]!.summary = 'Outdoor pursuits'
    writeYaml(root, 'categories.yaml', categories)

    const after = readCatalogSnapshot({ cwd: root })
    expect(after.tables.categories.map((record) => record.summary)).toEqual([
      'Creative pursuits',
      'Outdoor pursuits',
    ])
    expect(after.fingerprint).not.toBe(before.fingerprint)
  })

  test('treats a field rename as a coordinated remove and add', () => {
    const root = copyFixture()
    const before = readCatalogSnapshot({ cwd: root })
    const schema = readSchema(root)
    schema.tables.categories!.fields = renameKey(schema.tables.categories!.fields, 'label', 'title')
    writeYaml(root, 'schema.yaml', schema)

    expect(() => loadCatalog(root)).toThrow(/categories\[0\]\.label: unknown field/)
    expect(() => loadCatalog(root)).toThrow(/categories\[0\]\.title: missing field/)

    const categories = readRecords(root, 'categories').map((record) =>
      renameKey(record, 'label', 'title'),
    )
    writeYaml(root, 'categories.yaml', categories)

    const after = readCatalogSnapshot({ cwd: root })
    expect(after.tables.categories[0]).toMatchObject({ title: 'Arts' })
    expect(after.tables.categories[0]).not.toHaveProperty('label')
    expect(after.fingerprint).not.toBe(before.fingerprint)
  })

  test('removes an enum value only after records using it are removed', () => {
    const root = copyFixture()
    const before = readCatalogSnapshot({ cwd: root })
    const schema = readSchema(root)
    const intent = schema.tables.prompts!.fields.intent!
    intent.values = intent.values!.filter((value) => value !== 'reply_opening')
    writeYaml(root, 'schema.yaml', schema)

    expect(() => loadCatalog(root)).toThrow(/prompts\[4\]\.intent: expected one of/)

    const prompts = readRecords(root, 'prompts').filter(
      (record) => record.intent !== 'reply_opening',
    )
    writeYaml(root, 'prompts.yaml', prompts)

    const after = readCatalogSnapshot({ cwd: root })
    expect(after.tables.prompts).toHaveLength(48)
    expect(after.tables.prompts.some((record) => record.intent === 'reply_opening')).toBe(false)
    expect(after.fingerprint).not.toBe(before.fingerprint)
  })

  test('changes orderBy only after the table is rewritten into the new canonical order', () => {
    const root = copyFixture()
    const before = readCatalogSnapshot({ cwd: root })
    const schema = readSchema(root)
    schema.tables.items!.orderBy = ['grouping_id', 'slug']
    writeYaml(root, 'schema.yaml', schema)

    expect(() => loadCatalog(root)).toThrow(
      /items: records must be ordered by \[grouping_id, slug, id\]/,
    )

    const items = readRecords(root, 'items')
    sortRecords(items, ['grouping_id', 'slug', 'id'])
    writeYaml(root, 'items.yaml', items)

    const after = readCatalogSnapshot({ cwd: root })
    expect(after.tables.items.slice(0, 3).map((record) => record.slug)).toEqual([
      'making-pottery',
      'playing-piano',
      'writing-fiction',
    ])
    expect(after.fingerprint).not.toBe(before.fingerprint)
  })

  test('removes a referenced table only with its inbound field and table file', () => {
    const root = copyFixture()
    const before = readCatalogSnapshot({ cwd: root })
    const schema = readSchema(root)
    delete schema.tables.categories
    writeYaml(root, 'schema.yaml', schema)

    expect(() => loadCatalog(root)).toThrow(
      /groupings\.category_id references unknown table categories/,
    )

    delete schema.tables.groupings!.fields.category_id
    schema.tables.groupings!.unique = [['slug']]
    schema.tables.groupings!.orderBy = ['slug']
    writeYaml(root, 'schema.yaml', schema)

    const groupings = readRecords(root, 'groupings')
    for (const grouping of groupings) delete grouping.category_id
    sortRecords(groupings, ['slug', 'id'])
    writeYaml(root, 'groupings.yaml', groupings)

    expect(() => loadCatalog(root)).toThrow(
      /categories\.yaml: no table is declared for this YAML file/,
    )

    unlinkSync(join(root, 'data/categories.yaml'))
    const after = readCatalogSnapshot({ cwd: root })
    expect(Object.keys(after.tables)).toEqual(['groupings', 'items', 'prompts'])
    expect(after.tables.groupings.every((record) => !('category_id' in record))).toBe(true)
    expect(after.fingerprint).not.toBe(before.fingerprint)
  })
})

function copyFixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'yam-db-schema-evolution-'))
  cpSync(fixtureRoot, root, { recursive: true })
  return root
}

function readSchema(root: string): FixtureSchema {
  return readYaml<FixtureSchema>(root, 'schema.yaml')
}

function readRecords(root: string, table: string): CatalogRecord[] {
  return readYaml<CatalogRecord[]>(root, `${table}.yaml`)
}

function readYaml<Value>(root: string, file: string): Value {
  return parse(readFileSync(join(root, 'data', file), 'utf8')) as Value
}

function writeYaml(root: string, file: string, value: unknown): void {
  writeFileSync(
    join(root, 'data', file),
    stringify(value, { indent: 2, lineWidth: 0, singleQuote: true }),
  )
}

function renameKey<Value>(
  record: Record<string, Value>,
  oldName: string,
  newName: string,
): Record<string, Value> {
  return Object.fromEntries(
    Object.entries(record).map(([name, value]) => [name === oldName ? newName : name, value]),
  )
}

function sortRecords(records: CatalogRecord[], fields: string[]): void {
  records.sort((left, right) => {
    for (const field of fields) {
      const leftValue = String(left[field])
      const rightValue = String(right[field])
      if (leftValue < rightValue) return -1
      if (leftValue > rightValue) return 1
    }
    return 0
  })
}
