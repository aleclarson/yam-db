import { cpSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { CatalogError, loadCatalog } from '../src/catalog.js'

const fixtureRoot = resolve(import.meta.dirname, 'fixtures/hostile-catalog')

interface SourceCase {
  label: string
  path: string
  before: string
  after: string
  error: RegExp
}

const rejectedYamlCases: SourceCase[] = [
  {
    label: 'duplicate schema keys',
    path: 'data/schema.yaml',
    before: 'formatVersion: 1',
    after: 'formatVersion: 1\nformatVersion: 1',
    error: /Map keys must be unique/,
  },
  {
    label: 'aliases',
    path: 'data/parents.yaml',
    before: 'name: alpha\n  enabled: true',
    after: 'name: &parent_name alpha\n  enabled: true\n  alias_copy: *parent_name',
    error: /aliases are not supported/,
  },
  {
    label: 'unused anchors',
    path: 'data/parents.yaml',
    before: 'name: alpha',
    after: 'name: &parent_name alpha',
    error: /anchors are not supported/,
  },
  {
    label: 'explicit core tags',
    path: 'data/parents.yaml',
    before: 'name: alpha',
    after: 'name: !!str alpha',
    error: /tags are not supported/,
  },
  {
    label: 'unresolved custom tags',
    path: 'data/parents.yaml',
    before: 'name: alpha',
    after: 'name: !application/string alpha',
    error: /tags are not supported/,
  },
  {
    label: 'merge keys hidden in JSON fields',
    path: 'data/parents.yaml',
    before: 'metadata: null',
    after: 'metadata:\n    <<:\n      inherited: true',
    error: /merge keys are not supported/,
  },
  {
    label: 'YAML version directives that change scalar resolution',
    path: 'data/parents.yaml',
    before: '- id:',
    after: '%YAML 1.1\n---\n- id:',
    error: /YAML directives are not supported/,
  },
  {
    label: 'implicit tilde nulls',
    path: 'data/parents.yaml',
    before: 'metadata: null',
    after: 'metadata: ~',
    error: /null must be written as lowercase null/,
  },
  {
    label: 'implicit empty nulls',
    path: 'data/parents.yaml',
    before: 'metadata: null',
    after: 'metadata:',
    error: /null must be written as lowercase null/,
  },
  {
    label: 'uppercase nulls',
    path: 'data/parents.yaml',
    before: 'metadata: null',
    after: 'metadata: NULL',
    error: /null must be written as lowercase null/,
  },
  {
    label: 'non-canonical booleans',
    path: 'data/parents.yaml',
    before: 'enabled: true',
    after: 'enabled: TRUE',
    error: /booleans must be written as lowercase true or false/,
  },
  {
    label: 'non-decimal integers',
    path: 'data/parents.yaml',
    before: 'count: 1',
    after: 'count: 0x10',
    error: /numbers must use JSON decimal syntax/,
  },
  {
    label: 'YAML octal integers',
    path: 'data/parents.yaml',
    before: 'count: 1',
    after: 'count: 0o10',
    error: /numbers must use JSON decimal syntax/,
  },
  {
    label: 'underscored integer-looking strings in integer fields',
    path: 'data/parents.yaml',
    before: 'count: 1',
    after: 'count: 1_000',
    error: /parents\[0\]\.count: expected a safe integer/,
  },
  {
    label: 'non-finite numbers',
    path: 'data/parents.yaml',
    before: 'metadata: null',
    after: 'metadata: .inf',
    error: /numbers must be finite/,
  },
  {
    label: 'overflowing decimal exponents',
    path: 'data/parents.yaml',
    before: 'metadata: null',
    after: 'metadata: 1e999',
    error: /numbers must be finite/,
  },
  {
    label: 'unsafe integers',
    path: 'data/parents.yaml',
    before: 'count: 1',
    after: 'count: 9007199254740993',
    error: /integer numbers must be safe/,
  },
  {
    label: 'non-string mapping keys hidden in JSON fields',
    path: 'data/parents.yaml',
    before: 'metadata: null',
    after: 'metadata:\n    1: value',
    error: /mapping keys must be strings/,
  },
]

const rejectedSchemaAndRecordCases: SourceCase[] = [
  {
    label: 'malformed primary IDs',
    path: 'data/parents.yaml',
    before: '00000000-0000-4000-8000-000000000001',
    after: 'not-a-uuid',
    error: /parents\[0\]\.id: expected a lowercase UUIDv4/,
  },
  {
    label: 'malformed reference IDs',
    path: 'data/children.yaml',
    before: 'parent_id: 00000000-0000-4000-8000-000000000001',
    after: 'parent_id: not-a-uuid',
    error: /children\[0\]\.parent_id: expected a lowercase UUIDv4/,
  },
  {
    label: 'duplicate enum values',
    path: 'data/schema.yaml',
    before: '          - primary\n          - secondary',
    after: '          - primary\n          - primary',
    error: /children\.kind\.values must be unique/,
  },
  {
    label: 'invalid table names',
    path: 'data/schema.yaml',
    before: '  parents:',
    after: '  Parents:',
    error: /table name "Parents" must match/,
  },
  {
    label: 'invalid field names',
    path: 'data/schema.yaml',
    before: '      name:\n        type: string',
    after: '      display-name:\n        type: string',
    error: /parents field name "display-name" must match/,
  },
  {
    label: 'empty unique constraint groups',
    path: 'data/schema.yaml',
    before: '      - - name\n    orderBy:',
    after: '      - []\n    orderBy:',
    error: /parents\.unique\[0\] must not be empty/,
  },
  {
    label: 'unexpected schema keys',
    path: 'data/schema.yaml',
    before: '    fields:\n      id:',
    after: '    unsupported: true\n    fields:\n      id:',
    error: /table parents: unknown key unsupported/,
  },
  {
    label: 'unexpected record keys named like object prototype properties',
    path: 'data/parents.yaml',
    before: '  metadata: null',
    after: '  metadata: null\n  constructor: hidden',
    error: /parents\[0\]\.constructor: unknown field/,
  },
  {
    label: 'unknown reference targets named like object prototype properties',
    path: 'data/schema.yaml',
    before: '          table: parents',
    after: '          table: constructor',
    error: /children\.parent_id references unknown table constructor/,
  },
]

describe('hostile YAML boundary', () => {
  test.each(rejectedYamlCases)('rejects $label', ({ path, before, after, error }) => {
    const root = copyFixture()
    replaceInFixture(root, path, before, after)

    expectCatalogError(() => loadCatalog(root), error)
  })

  test.each([
    { label: 'YAML 1.2 boolean-looking strings', source: 'yes', value: 'yes' },
    { label: 'date-looking strings', source: '2026-07-24', value: '2026-07-24' },
  ])('accepts $label as strings', ({ source, value }) => {
    const root = copyFixture()
    replaceInFixture(root, 'data/parents.yaml', 'name: alpha', `name: ${source}`)

    expect(loadCatalog(root).tables.parents!.records[0]!.name).toBe(value)
  })

  test('accepts finite JSON decimal exponent syntax', () => {
    const root = copyFixture()
    replaceInFixture(root, 'data/parents.yaml', 'count: 1', 'count: 1e3')

    expect(loadCatalog(root).tables.parents!.records[0]!.count).toBe(1000)
  })

  test('accepts a quoted literal merge-looking key as ordinary JSON data', () => {
    const root = copyFixture()
    replaceInFixture(root, 'data/parents.yaml', 'metadata: null', "metadata:\n    '<<': literal")

    expect(loadCatalog(root).tables.parents!.records[0]!.metadata).toEqual({ '<<': 'literal' })
  })
})

describe('hostile schema and record boundary', () => {
  test.each(rejectedSchemaAndRecordCases)('rejects $label', ({ path, before, after, error }) => {
    const root = copyFixture()
    replaceInFixture(root, path, before, after)

    expectCatalogError(() => loadCatalog(root), error)
  })
})

describe('hostile config and path boundary', () => {
  test.each([
    {
      label: 'duplicate config keys',
      config: '{"formatVersion":1,"dataDirectory":"data","dataDirectory":"elsewhere"}',
      error: /Map keys must be unique/,
    },
    {
      label: 'unexpected config keys',
      config: '{"formatVersion":1,"dataDirectory":"data","schema":"schema.yaml"}',
      error: /unknown key schema/,
    },
    {
      label: 'absolute data directories',
      config: '{"formatVersion":1,"dataDirectory":"/tmp/yam-db-data"}',
      error: /dataDirectory must be a non-empty relative path/,
    },
    {
      label: 'Windows absolute data directories on every host OS',
      config: '{"formatVersion":1,"dataDirectory":"C:\\\\yam-db-data"}',
      error: /dataDirectory must be a non-empty relative path/,
    },
    {
      label: 'OS-dependent relative backslash paths',
      config: '{"formatVersion":1,"dataDirectory":"data\\\\nested"}',
      error: /dataDirectory must be a non-empty relative path/,
    },
    {
      label: 'parent-directory traversal',
      config: '{"formatVersion":1,"dataDirectory":"../outside"}',
      error: /dataDirectory must stay inside the project/,
    },
  ])('rejects $label', ({ config, error }) => {
    const root = copyFixture()
    writeFileSync(join(root, '.yamrc'), config)

    expectCatalogError(() => loadCatalog(root), error)
  })

  test('rejects data-directory symlinks that escape the project', () => {
    const root = mkdtempSync(join(tmpdir(), 'yam-db-hostile-path-'))
    writeFileSync(join(root, '.yamrc'), '{"formatVersion":1,"dataDirectory":"data"}')
    symlinkSync(
      join(fixtureRoot, 'data'),
      join(root, 'data'),
      process.platform === 'win32' ? 'junction' : 'dir',
    )

    expectCatalogError(() => loadCatalog(root), /dataDirectory must stay inside the project/)
  })
})

function copyFixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'yam-db-hostile-'))
  cpSync(fixtureRoot, root, { recursive: true })
  return root
}

function replaceInFixture(root: string, path: string, before: string, after: string): void {
  const absolutePath = join(root, path)
  const source = readFileSync(absolutePath, 'utf8')
  if (!source.includes(before))
    throw new Error(`Fixture source not found: ${JSON.stringify(before)}`)
  writeFileSync(absolutePath, source.replace(before, after))
}

function expectCatalogError(run: () => unknown, message: RegExp): void {
  try {
    run()
  } catch (error) {
    expect(error).toBeInstanceOf(CatalogError)
    expect(error).toHaveProperty('message', expect.stringMatching(message))
    return
  }
  throw new Error(`Expected CatalogError matching ${message}`)
}
