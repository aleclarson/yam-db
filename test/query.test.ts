import { resolve } from 'node:path'
import { dryRun } from '@alloc/cmd-ts'
import { loadCatalog } from '../src/catalog.js'
import { createCli } from '../src/cli-program.js'
import { queryCatalog } from '../src/query.js'

const fixtureRoot = resolve(import.meta.dirname, '../examples/synthetic-catalog')

describe('read-only SQLite projection', () => {
  const catalog = loadCatalog(fixtureRoot)

  test('joins the representative catalog', () => {
    const rows = queryCatalog(
      catalog,
      `
        SELECT categories.slug AS category, COUNT(prompts.id) AS prompt_count
        FROM categories
        JOIN groupings ON groupings.category_id = categories.id
        JOIN items ON items.grouping_id = groupings.id
        JOIN prompts ON prompts.item_id = items.id
        GROUP BY categories.id
        ORDER BY categories.position
      `,
    )

    expect(rows).toEqual([
      { category: 'arts', prompt_count: 30 },
      { category: 'outdoors', prompt_count: 30 },
    ])
  })

  test('projects booleans, null, and canonical JSON predictably', () => {
    const rows = queryCatalog(
      catalog,
      `SELECT active, presentation FROM items WHERE slug IN ('playing-piano', 'writing-fiction') ORDER BY position`,
    )

    expect(rows).toEqual([
      { active: 1, presentation: '{"accent":"amber","locale":"en"}' },
      { active: 1, presentation: null },
    ])
  })

  test.each([
    'INSERT INTO categories VALUES ("x", "x", "x", 1, 1)',
    'UPDATE categories SET slug = "changed"',
    'DELETE FROM categories',
    'PRAGMA table_info(categories)',
  ])('rejects SQL that is not read-only: %s', (sql) => {
    expect(() => queryCatalog(catalog, sql)).toThrowError(/read-only SQL statement/)
  })

  test('rejects more than one statement', () => {
    expect(() => queryCatalog(catalog, 'SELECT 1; SELECT 2')).toThrowError(
      /exactly one SQL statement/,
    )
  })

  test('allows trailing comments after one statement', () => {
    expect(queryCatalog(catalog, 'SELECT COUNT(*) AS count FROM items; -- one query')).toEqual([
      { count: 12 },
    ])
  })

  test('composes a cmd-ts query command with JSON array output', async () => {
    const output: string[] = []
    const result = await dryRun(
      createCli({ cwd: () => fixtureRoot, write: (text) => output.push(text) }),
      ['query', 'SELECT slug FROM categories ORDER BY position'],
    )

    expect(result._tag).toBe('ok')
    expect(JSON.parse(output[0]!)).toEqual([{ slug: 'arts' }, { slug: 'outdoors' }])
  })
})
