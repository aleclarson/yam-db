import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { loadCatalog, serializeTable } from '../src/catalog.js'
import { fingerprintContent, readCatalogSnapshot } from '../src/index.js'

const fixtureRoot = resolve(import.meta.dirname, '../examples/synthetic-catalog')

describe('catalog snapshots', () => {
  test('discovers the nearest .yamrc and returns a complete logical snapshot', () => {
    const root = copyFixture()
    const nestedDirectory = join(root, 'data/nested')
    mkdirSync(nestedDirectory, { recursive: true })
    const snapshot = readCatalogSnapshot({ cwd: nestedDirectory })

    expect(snapshot.formatVersion).toBe(1)
    expect(snapshot.fingerprint).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(Object.keys(snapshot.tables)).toEqual(['categories', 'groupings', 'items', 'prompts'])
    expect(snapshot.tables.prompts).toHaveLength(60)
  })

  test('defaults discovery to process.cwd()', () => {
    const previousDirectory = process.cwd()
    process.chdir(fixtureRoot)

    try {
      expect(readCatalogSnapshot().fingerprint).toBe(
        readCatalogSnapshot({ cwd: fixtureRoot }).fingerprint,
      )
    } finally {
      process.chdir(previousDirectory)
    }
  })

  test('changes the catalog fingerprint when logical content changes', () => {
    const root = copyFixture()
    const before = readCatalogSnapshot({ cwd: root })
    const itemPath = join(root, 'data/items.yaml')
    writeFileSync(
      itemPath,
      readFileSync(itemPath, 'utf8').replace('label: Playing piano', 'label: Piano performance'),
    )

    const after = readCatalogSnapshot({ cwd: root })
    expect(after.fingerprint).not.toBe(before.fingerprint)
  })

  test.each([
    {
      representation: 'project location',
      mutate: (_root: string) => {},
    },
    {
      representation: 'YAML comments',
      mutate: (root: string) => {
        const path = join(root, 'data/categories.yaml')
        writeFileSync(path, `# Editorial note\n${readFileSync(path, 'utf8')}`)
      },
    },
    {
      representation: 'YAML quoting',
      mutate: (root: string) => {
        replaceInFile(join(root, 'data/categories.yaml'), 'slug: arts', "slug: 'arts'")
        replaceInFile(join(root, 'data/categories.yaml'), 'label: Arts', 'label: "Arts"')
      },
    },
    {
      representation: 'record mapping-key order',
      mutate: (root: string) => {
        replaceInFile(
          join(root, 'data/categories.yaml'),
          `- id: 00000000-0000-4000-8000-000000000001
  slug: arts
  label: Arts
  active: true
  position: 10`,
          `- position: 10
  active: true
  label: Arts
  slug: arts
  id: 00000000-0000-4000-8000-000000000001`,
        )
      },
    },
    {
      representation: 'nested JSON mapping-key order',
      mutate: (root: string) => {
        replaceInFile(
          join(root, 'data/groupings.yaml'),
          `metadata:
    featured: true
    weight: 90`,
          `metadata:
    weight: 90
    featured: true`,
        )
      },
    },
    {
      representation: 'schema property mapping-key order',
      mutate: (root: string) => {
        replaceInFile(
          join(root, 'data/schema.yaml'),
          `      presentation:
        type: json
        nullable: true`,
          `      presentation:
        nullable: true
        type: json`,
        )
      },
    },
  ])('normalizes $representation out of canonical tables and logical snapshots', ({ mutate }) => {
    const root = copyFixture()
    mutate(root)

    expect(canonicalTables(root)).toEqual(canonicalTables(fixtureRoot))
    expect(readCatalogSnapshot({ cwd: root })).toEqual(readCatalogSnapshot({ cwd: fixtureRoot }))
  })

  test('uses schema field declaration order only for canonical physical YAML', () => {
    const root = copyFixture()
    replaceInFile(
      join(root, 'data/schema.yaml'),
      `      slug:
        type: string
      label:
        type: string
      active:
        type: boolean`,
      `      active:
        type: boolean
      label:
        type: string
      slug:
        type: string`,
    )

    const baselineTables = canonicalTables(fixtureRoot)
    const reorderedTables = canonicalTables(root)
    expect(reorderedTables.categories).not.toBe(baselineTables.categories)
    expect(reorderedTables.categories).toMatch(
      /^- id: .+\n  active: true\n  label: Arts\n  slug: arts\n  position: 10/m,
    )
    expect(readCatalogSnapshot({ cwd: root })).toEqual(readCatalogSnapshot({ cwd: fixtureRoot }))
  })

  test.each([
    {
      declaration: 'enum members',
      before: `          - origin_story
          - memorable_experience`,
      after: `          - memorable_experience
          - origin_story`,
    },
    {
      declaration: 'unique constraints',
      before: `      - - slug
      - - position`,
      after: `      - - position
      - - slug`,
    },
    {
      declaration: 'fields within a composite unique constraint',
      before: `      - - grouping_id
        - slug`,
      after: `      - - slug
        - grouping_id`,
    },
  ])('normalizes $declaration as unordered logical schema sets', ({ before, after }) => {
    const root = copyFixture()
    replaceInFile(join(root, 'data/schema.yaml'), before, after)

    expect(canonicalTables(root)).toEqual(canonicalTables(fixtureRoot))
    expect(readCatalogSnapshot({ cwd: root })).toEqual(readCatalogSnapshot({ cwd: fixtureRoot }))
  })

  test('preserves orderBy as ordered logical schema', () => {
    const root = copyFixture()
    replaceInFile(
      join(root, 'data/schema.yaml'),
      `    orderBy:
      - position`,
      `    orderBy:
      - slug`,
    )

    const baseline = readCatalogSnapshot({ cwd: fixtureRoot })
    const reordered = readCatalogSnapshot({ cwd: root })
    expect(canonicalTables(root)).toEqual(canonicalTables(fixtureRoot))
    expect(reordered.schema.tables.categories!.orderBy).toEqual(['slug'])
    expect(reordered.fingerprint).not.toBe(baseline.fingerprint)
  })

  test('rejects schema field reordering that moves id from the first declaration', () => {
    const root = copyFixture()
    replaceInFile(
      join(root, 'data/schema.yaml'),
      `      id:
        type: id
      slug:
        type: string`,
      `      slug:
        type: string
      id:
        type: id`,
    )

    expect(() => readCatalogSnapshot({ cwd: root })).toThrow(
      /must declare a non-nullable id field first/,
    )
  })
})

describe('content fingerprints', () => {
  test('ignores object key order but preserves array order and missing fields', () => {
    expect(fingerprintContent({ text: 'Question', options: ['a', 'b'] })).toBe(
      fingerprintContent({ options: ['a', 'b'], text: 'Question' }),
    )
    expect(fingerprintContent({ options: ['a', 'b'] })).not.toBe(
      fingerprintContent({ options: ['b', 'a'] }),
    )
    expect(fingerprintContent({ value: null })).not.toBe(fingerprintContent({}))
  })

  test('rejects values without a portable JSON representation', () => {
    expect(() => fingerprintContent({ value: undefined })).toThrow(/JSON-compatible/)
    expect(() => fingerprintContent(Number.POSITIVE_INFINITY)).toThrow(/finite safe numbers/)
  })
})

function copyFixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'yam-db-snapshot-'))
  cpSync(fixtureRoot, root, { recursive: true })
  return root
}

function canonicalTables(root: string): Record<string, string> {
  const catalog = loadCatalog(root)
  return Object.fromEntries(
    Object.entries(catalog.tables).map(([name, table]) => [name, serializeTable(table)]),
  )
}

function replaceInFile(path: string, before: string, after: string): void {
  const source = readFileSync(path, 'utf8')
  if (!source.includes(before)) throw new Error(`Missing expected fixture text in ${path}`)
  writeFileSync(path, source.replace(before, after))
}
