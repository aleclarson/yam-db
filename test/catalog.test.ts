import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { dryRun } from '@alloc/cmd-ts'
import { CatalogError, loadCatalog, serializeTable } from '../src/catalog.js'
import { createCli } from '../src/cli-program.js'

const fixtureRoot = resolve(import.meta.dirname, '../examples/synthetic-catalog')

describe('catalog loading and validation', () => {
  test('loads the representative catalog and emits every table deterministically', () => {
    const catalog = loadCatalog(fixtureRoot)

    expect(Object.keys(catalog.tables)).toEqual(['categories', 'groupings', 'items', 'prompts'])
    expect(catalog.tables.categories!.records).toHaveLength(2)
    expect(catalog.tables.groupings!.records).toHaveLength(4)
    expect(catalog.tables.items!.records).toHaveLength(12)
    expect(catalog.tables.prompts!.records).toHaveLength(60)

    for (const table of Object.values(catalog.tables)) {
      expect(serializeTable(table)).toBe(readFileSync(table.path, 'utf8'))
    }
  })

  test('reports composite uniqueness failures with record context', () => {
    const root = copyFixture()
    const path = join(root, 'data/items.yaml')
    const source = readFileSync(path, 'utf8').replace(
      'slug: writing-fiction',
      'slug: playing-piano',
    )
    writeFileSync(path, source)

    expect(() => loadCatalog(root)).toThrowError(
      /items\[1\]: duplicate unique value for \[grouping_id, slug\]/,
    )
  })

  test('reports foreign-key failures with field context', () => {
    const root = copyFixture()
    const path = join(root, 'data/items.yaml')
    const source = readFileSync(path, 'utf8').replace(
      'grouping_id: 00000000-0000-4000-8000-000000000101',
      'grouping_id: 00000000-0000-4000-8000-999999999999',
    )
    writeFileSync(path, source)

    expect(() => loadCatalog(root)).toThrowError(/items\[0\]\.grouping_id: unknown groupings ID/)
  })

  test('reports scalar and enum failures with field context', () => {
    const root = copyFixture()
    const categoryPath = join(root, 'data/categories.yaml')
    const promptPath = join(root, 'data/prompts.yaml')
    writeFileSync(
      categoryPath,
      readFileSync(categoryPath, 'utf8').replace('active: true', 'active: yes'),
    )
    writeFileSync(
      promptPath,
      readFileSync(promptPath, 'utf8').replace('intent: origin_story', 'intent: unknown'),
    )

    expect(() => loadCatalog(root)).toThrowError(/categories\[0\]\.active: expected a boolean/)
    expect(() => loadCatalog(root)).toThrowError(/prompts\[0\]\.intent: expected one of/)
  })

  test('rejects duplicate YAML keys before constructing records', () => {
    const root = copyFixture()
    const path = join(root, 'data/categories.yaml')
    writeFileSync(
      path,
      readFileSync(path, 'utf8').replace('  slug: arts', '  slug: arts\n  slug: duplicate'),
    )

    expect(() => loadCatalog(root)).toThrowError(/Map keys must be unique/)
  })

  test('rejects records outside declared order', () => {
    const root = copyFixture()
    const path = join(root, 'data/categories.yaml')
    const records = readFileSync(path, 'utf8').split(/(?=^- id:)/m)
    writeFileSync(path, `${records[1]}${records[0]}`)

    expect(() => loadCatalog(root)).toThrowError(/categories: records must be ordered/)
  })

  test('composes a working cmd-ts validate command', async () => {
    const output: string[] = []
    const result = await dryRun(
      createCli({ cwd: () => fixtureRoot, write: (text) => output.push(text) }),
      ['validate'],
    )

    expect(result._tag).toBe('ok')
    expect(output).toEqual(['Valid catalog: 4 tables, 78 records'])
  })

  test('uses one catalog error type for actionable validation failures', () => {
    expect(() => loadCatalog('/')).toThrow(CatalogError)
  })
})

function copyFixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'yam-db-catalog-'))
  cpSync(fixtureRoot, root, { recursive: true })
  return root
}
