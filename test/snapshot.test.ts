import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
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

  test('is stable across project locations and YAML comments', () => {
    const root = copyFixture()
    const categoryPath = join(root, 'data/categories.yaml')
    writeFileSync(categoryPath, `# Editorial note\n${readFileSync(categoryPath, 'utf8')}`)

    expect(readCatalogSnapshot({ cwd: root }).fingerprint).toBe(
      readCatalogSnapshot({ cwd: fixtureRoot }).fingerprint,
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
