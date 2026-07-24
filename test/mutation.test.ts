import { cpSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { dryRun } from '@alloc/cmd-ts'
import { parse as parseYaml } from 'yaml'
import { loadCatalog } from '../src/catalog.js'
import { createCli } from '../src/cli-program.js'
import { applyInlineMutation, runInlineMutation } from '../src/mutation.js'

const fixtureRoot = resolve(import.meta.dirname, '../examples/synthetic-catalog')
const pianoId = '00000000-0000-4000-8000-000000000201'
const fictionId = '00000000-0000-4000-8000-000000000202'
const potteryId = '00000000-0000-4000-8000-000000000203'
const creativePracticeId = '00000000-0000-4000-8000-000000000101'
const visualCultureId = '00000000-0000-4000-8000-000000000102'
const artsId = '00000000-0000-4000-8000-000000000001'
const outdoorsId = '00000000-0000-4000-8000-000000000002'
const pianoPromptIds = [
  '00000000-0000-4000-8000-000000001001',
  '00000000-0000-4000-8000-000000001002',
  '00000000-0000-4000-8000-000000001003',
  '00000000-0000-4000-8000-000000001004',
  '00000000-0000-4000-8000-000000001005',
]

describe('inline mutations', () => {
  test('queries related records with ordinary JavaScript without writing', async () => {
    const root = copyFixture()
    const before = readTable(root, 'items')
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    const run = await runInlineMutation(
      root,
      `
        const items = db.table("items").all()
        const prompts = db.table("prompts").all()
        const counts = items.map(item => ({
          slug: item.slug,
          prompt_count: prompts.filter(prompt => prompt.item_id === item.id).length,
        }))
        console.log(JSON.stringify(counts))
      `,
    )

    expect(run).toEqual({
      summary: { inserted: 0, updated: 0, deleted: 0 },
      output: undefined,
    })
    expect(JSON.parse(log.mock.calls[0]![0])).toHaveLength(12)
    expect(JSON.parse(log.mock.calls[0]![0])[0]).toEqual({ slug: 'playing-piano', prompt_count: 5 })
    expect(readTable(root, 'items')).toBe(before)
    log.mockRestore()
  })

  test('automatically wraps a synchronous function body and provides isolated reads', async () => {
    const original = loadCatalog(fixtureRoot)
    const result = await applyInlineMutation(
      original,
      `
        const item = db.table("items").get("${pianoId}")
        item.slug = "mutated-outside-api"
        db.table("items").update("${fictionId}", { label: "Writing stories" })
      `,
    )

    expect(original.tables.items!.records.find((record) => record.id === pianoId)!.slug).toBe(
      'playing-piano',
    )
    expect(result.catalog.tables.items!.records.find((record) => record.id === pianoId)!.slug).toBe(
      'playing-piano',
    )
    expect(
      result.catalog.tables.items!.records.find((record) => record.id === fictionId)!.label,
    ).toBe('Writing stories')
    expect(result.summary).toEqual({ inserted: 0, updated: 1, deleted: 0 })
  })

  test('generates UUIDv4 IDs and rejects caller-controlled identity', async () => {
    const catalog = loadCatalog(fixtureRoot)
    const result = await applyInlineMutation(
      catalog,
      `
        db.table("items").insert({
          grouping_id: "${creativePracticeId}",
          slug: "new-item",
          label: "New item",
          active: true,
          presentation: null,
          position: 40,
        })
      `,
    )
    const inserted = result.catalog.tables.items!.records.find(
      (record) => record.slug === 'new-item',
    )!

    expect(inserted.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    )
    await expect(
      applyInlineMutation(catalog, 'db.table("items").insert({ id: "chosen" })'),
    ).rejects.toThrow(/id is generated and must be omitted/)
    await expect(
      applyInlineMutation(catalog, `db.table("items").update("${pianoId}", { id: "chosen" })`),
    ).rejects.toThrow(/id is immutable/)
  })

  test('rejects record-local errors at the operation boundary', async () => {
    const result = await applyInlineMutation(
      loadCatalog(fixtureRoot),
      `
        const errors = []
        const capture = operation => {
          try {
            operation()
          } catch (error) {
            errors.push(error.message)
          }
        }
        const validItem = {
          grouping_id: "${creativePracticeId}",
          slug: "local-validation",
          label: "Local validation",
          active: true,
          presentation: null,
          position: 40,
        }

        capture(() => db.table("items").insert({ ...validItem, unexpected: true }))
        capture(() => {
          const { label, ...missingField } = validItem
          db.table("items").insert(missingField)
        })
        capture(() => db.table("items").update("${pianoId}", { active: "yes" }))
        capture(() => db.table("items").update("${pianoId}", { unexpected: true }))
        capture(() => db.table("items").update("${pianoId}", { toString: "unexpected" }))
        capture(() => db.table("items").update("${pianoId}", null))
        capture(() => db.table("items").update("${pianoId}", new Date()))
        capture(() => db.table("items").insert({ id: "caller-controlled", ...validItem }))

        db.table("items").update("${pianoId}", { label: "Validated locally" })
        return errors
      `,
    )

    expect(result.returnValue).toEqual([
      expect.stringMatching(/items\.insert\.unexpected: unknown field/),
      expect.stringMatching(/items\.insert\.label: missing field/),
      expect.stringMatching(/items\.update\.active: expected a boolean/),
      expect.stringMatching(/items\.update\.unexpected: unknown field/),
      expect.stringMatching(/items\.update\.toString: unknown field/),
      expect.stringMatching(/items\.update: expected a record object/),
      expect.stringMatching(/items\.update: expected a record object/),
      expect.stringMatching(/id is generated and must be omitted/),
    ])
    expect(result.summary).toEqual({ inserted: 0, updated: 1, deleted: 0 })
    expect(
      result.catalog.tables.items!.records.find((record) => record.id === pianoId)!.label,
    ).toBe('Validated locally')
  })

  test('defers unresolved catalog-wide errors until the script completes', async () => {
    await expect(
      applyInlineMutation(
        loadCatalog(fixtureRoot),
        `
          const earlyErrors = []
          try {
            db.table("items").update("${pianoId}", { position: 20 })
          } catch (error) {
            earlyErrors.push(error.message)
          }
          try {
            db.table("groupings").update("${creativePracticeId}", {
              category_id: "00000000-0000-4000-8000-999999999999",
            })
          } catch (error) {
            earlyErrors.push(error.message)
          }
          if (earlyErrors.length > 0) throw new Error("catalog-wide validation ran early")
        `,
      ),
    ).rejects.toThrow(
      /duplicate unique value for \[grouping_id, position\][\s\S]*unknown categories ID/,
    )
  })

  test('allows one script to repair temporary catalog-wide inconsistency', async () => {
    const result = await applyInlineMutation(
      loadCatalog(fixtureRoot),
      `
        const items = db.table("items")
        items.update("${pianoId}", { position: 20 })
        items.update("${fictionId}", { position: 10 })

        const categories = db.table("categories")
        const groupings = db.table("groupings")
        categories.delete("${artsId}")
        groupings.update("${creativePracticeId}", {
          category_id: "${outdoorsId}",
          position: 30,
        })
        groupings.update("${visualCultureId}", {
          category_id: "${outdoorsId}",
          position: 40,
        })

        return groupings.all().map(grouping => grouping.position)
      `,
    )

    expect(result.returnValue).toEqual([30, 40, 10, 20])
    expect(result.catalog.tables.groupings!.records.map((record) => record.position)).toEqual([
      10, 20, 30, 40,
    ])
    expect(result.summary).toEqual({ inserted: 0, updated: 4, deleted: 1 })
  })

  test('rejects async scripts', async () => {
    await expect(
      applyInlineMutation(loadCatalog(fixtureRoot), 'return Promise.resolve()'),
    ).rejects.toThrow(/must be synchronous/)
  })

  test('rejects unsupported run input forms and extra positionals', async () => {
    const cli = createCli({ cwd: () => fixtureRoot, write: () => {} })

    await expect(dryRun(cli, ['run', './script.mjs'])).rejects.toThrow(/could not be compiled/)
    expect((await dryRun(cli, ['run', '--stdin']))._tag).toBe('error')
    expect((await dryRun(cli, ['run', 'db.table("items").all()', 'extra']))._tag).toBe('error')
  })

  test('treats logically equal scalar, null, object, array, and partial patches as no-ops', async () => {
    const catalog = loadCatalog(fixtureRoot)
    catalog.tables.groupings!.records.find((record) => record.id === creativePracticeId)!.metadata =
      {
        channels: ['web', { enabled: true, locale: 'en' }],
        featured: true,
        weight: 90,
      }

    const result = await applyInlineMutation(
      catalog,
      `
        db.table("items").update("${pianoId}", { label: "Playing piano" })
        db.table("items").update("${fictionId}", { presentation: null })
        db.table("groupings").update("${creativePracticeId}", {
          metadata: {
            weight: 90,
            featured: true,
            channels: ["web", { locale: "en", enabled: true }],
          },
        })
        return db.table("items").update("${pianoId}", {})
      `,
    )

    expect(result.returnValue).toEqual(
      catalog.tables.items!.records.find((record) => record.id === pianoId),
    )
    expect(result.summary).toEqual({ inserted: 0, updated: 0, deleted: 0 })
    expect([...result.affectedTables]).toEqual([])
    expect(result.catalog).toEqual(catalog)

    const arrayOrderChange = await applyInlineMutation(
      catalog,
      `
        db.table("groupings").update("${creativePracticeId}", {
          metadata: {
            weight: 90,
            featured: true,
            channels: [{ locale: "en", enabled: true }, "web"],
          },
        })
      `,
    )

    expect(arrayOrderChange.summary).toEqual({ inserted: 0, updated: 1, deleted: 0 })
    expect([...arrayOrderChange.affectedTables]).toEqual(['groupings'])
  })

  test('returns a record without a summary or file rewrite for a no-op update', async () => {
    const root = copyFixture()
    const tables = ['categories', 'groupings', 'items', 'prompts']
    const before = Object.fromEntries(tables.map((table) => [table, readTable(root, table)]))
    const output: string[] = []

    const result = await dryRun(
      createCli({ cwd: () => root, write: (text) => output.push(text) }),
      [
        'run',
        `return db.table("items").update("${pianoId}", {
          active: true,
          presentation: { locale: "en", accent: "amber" },
        })`,
      ],
    )

    expect(result._tag).toBe('ok')
    expect(output).toHaveLength(1)
    expect(parseYaml(output[0]!)).toMatchObject({
      id: pianoId,
      active: true,
      presentation: { accent: 'amber', locale: 'en' },
    })
    expect(Object.fromEntries(tables.map((table) => [table, readTable(root, table)]))).toEqual(
      before,
    )
  })

  test('counts an actual change once and rewrites only its table alongside no-op updates', async () => {
    const root = copyFixture()
    const categoriesBefore = readTable(root, 'categories')
    const groupingsBefore = readTable(root, 'groupings')
    const itemsBefore = readTable(root, 'items')
    const promptsBefore = readTable(root, 'prompts')

    const run = await runInlineMutation(
      root,
      `
        db.table("categories").update("${artsId}", { label: "Arts" })
        db.table("items").update("${pianoId}", { label: "Piano performance" })
        db.table("items").update("${pianoId}", { label: "Piano performance" })
      `,
    )

    expect(run.summary).toEqual({ inserted: 0, updated: 1, deleted: 0 })
    expect(readTable(root, 'categories')).toBe(categoriesBefore)
    expect(readTable(root, 'groupings')).toBe(groupingsBefore)
    expect(readTable(root, 'items')).not.toBe(itemsBefore)
    expect(readTable(root, 'prompts')).toBe(promptsBefore)
  })

  test('performs the representative multi-table workflow and rewrites only affected tables', async () => {
    const root = copyFixture()
    const categoriesBefore = readTable(root, 'categories')
    const groupingsBefore = readTable(root, 'groupings')

    const run = await runInlineMutation(
      root,
      `
        const item = db.table("items").insert({
          grouping_id: "${creativePracticeId}",
          slug: "composing-music",
          label: "Composing music",
          active: true,
          presentation: { accent: "violet", locale: "en" },
          position: 40,
        })
        const intents = ["origin_story", "memorable_experience", "revealing_opinion", "personal_meaning", "reply_opening"]
        intents.forEach((intent, index) => db.table("prompts").insert({
          item_id: item.id,
          intent,
          text: "Synthetic prompt " + (index + 1),
          position: (index + 1) * 10,
        }))
        db.table("items").update("${fictionId}", {
          position: 5,
          presentation: { accent: "green", locale: "en" },
        })
        db.table("items").update("${potteryId}", { slug: "wheel-thrown-pottery" })
      `,
    )

    const catalog = loadCatalog(root)
    expect(run).toEqual({
      summary: { inserted: 6, updated: 2, deleted: 0 },
      output: undefined,
    })
    expect(
      catalog.tables.items!.records.find((record) => record.slug === 'composing-music'),
    ).toBeDefined()
    expect(
      catalog.tables.prompts!.records.filter((record) =>
        record.text?.toString().startsWith('Synthetic prompt'),
      ),
    ).toHaveLength(5)
    expect(catalog.tables.items!.records.find((record) => record.id === fictionId)!.position).toBe(
      5,
    )
    expect(catalog.tables.items!.records.find((record) => record.id === potteryId)!.slug).toBe(
      'wheel-thrown-pottery',
    )
    expect(readTable(root, 'categories')).toBe(categoriesBefore)
    expect(readTable(root, 'groupings')).toBe(groupingsBefore)
    expect(readTable(root, 'items')).not.toBe(readTable(fixtureRoot, 'items'))
    expect(readTable(root, 'prompts')).not.toBe(readTable(fixtureRoot, 'prompts'))
  })

  test('writes nothing when the resulting catalog is invalid', async () => {
    const root = copyFixture()
    const before = readTable(root, 'prompts')

    await expect(
      runInlineMutation(
        root,
        `
          db.table("prompts").insert({
            item_id: "${pianoId}",
            intent: "not_an_intent",
            text: "Invalid",
            position: 60,
          })
        `,
      ),
    ).rejects.toThrow(/expected one of/)
    expect(readTable(root, 'prompts')).toBe(before)
  })

  test('reports multiple inbound references to a deleted record without writing', async () => {
    const root = copyFixture()
    const before = readTable(root, 'categories')

    await expect(
      runInlineMutation(root, `db.table("categories").delete("${artsId}")`),
    ).rejects.toMatchObject({
      message:
        'Inline mutation left deleted records referenced\n' +
        `- Deleted categories ID ${artsId} is still referenced by 2 records through groupings.category_id ` +
        '(referencing record IDs: 00000000-0000-4000-8000-000000000101, 00000000-0000-4000-8000-000000000102)',
    })
    expect(readTable(root, 'categories')).toBe(before)
  })

  test('reports one remaining inbound reference and writes none of the mutation unit', async () => {
    const root = copyFixture()
    const itemsBefore = readTable(root, 'items')
    const promptsBefore = readTable(root, 'prompts')

    await expect(
      runInlineMutation(
        root,
        `
          db.table("items").delete("${pianoId}")
          ${pianoPromptIds
            .slice(0, 4)
            .map((id) => `db.table("prompts").delete("${id}")`)
            .join('\n')}
        `,
      ),
    ).rejects.toMatchObject({
      message:
        'Inline mutation left deleted records referenced\n' +
        `- Deleted items ID ${pianoId} is still referenced by 1 record through prompts.item_id ` +
        `(referencing record ID: ${pianoPromptIds[4]})`,
    })
    expect(readTable(root, 'items')).toBe(itemsBefore)
    expect(readTable(root, 'prompts')).toBe(promptsBefore)
  })

  test('allows dependents and their target to be deleted in one mutation unit', async () => {
    const root = copyFixture()
    const run = await runInlineMutation(
      root,
      `
        db.table("items").delete("${pianoId}")
        ${pianoPromptIds.map((id) => `db.table("prompts").delete("${id}")`).join('\n')}
      `,
    )
    const catalog = loadCatalog(root)

    expect(run.summary).toEqual({ inserted: 0, updated: 0, deleted: 6 })
    expect(catalog.tables.items!.records.some((record) => record.id === pianoId)).toBe(false)
    expect(catalog.tables.prompts!.records.some((record) => record.item_id === pianoId)).toBe(false)
  })

  test('allows dependents to be updated after deleting their target', async () => {
    const root = copyFixture()
    const run = await runInlineMutation(
      root,
      `
        db.table("items").delete("${pianoId}")
        const replacement = db.table("items").insert({
          grouping_id: "${creativePracticeId}",
          slug: "replacement-piano",
          label: "Replacement piano",
          active: true,
          presentation: null,
          position: 40,
        })
        db.table("prompts").all()
          .filter(prompt => prompt.item_id === "${pianoId}")
          .forEach(prompt => db.table("prompts").update(prompt.id, { item_id: replacement.id }))
      `,
    )
    const catalog = loadCatalog(root)
    const replacement = catalog.tables.items!.records.find(
      (record) => record.slug === 'replacement-piano',
    )!

    expect(run.summary).toEqual({ inserted: 1, updated: 5, deleted: 1 })
    expect(catalog.tables.items!.records.some((record) => record.id === pianoId)).toBe(false)
    expect(
      catalog.tables.prompts!.records.filter((record) => record.item_id === replacement.id),
    ).toHaveLength(5)
  })

  test('writes nothing when the inline script throws', async () => {
    const root = copyFixture()
    const before = readTable(root, 'items')

    await expect(
      runInlineMutation(
        root,
        `db.table("items").update("${pianoId}", { label: "Changed" }); throw new Error("stop")`,
      ),
    ).rejects.toThrow(/stop/)
    expect(readTable(root, 'items')).toBe(before)
  })

  test('composes a cmd-ts run command and reports operation counts', async () => {
    const root = copyFixture()
    const output: string[] = []
    const result = await dryRun(
      createCli({ cwd: () => root, write: (text) => output.push(text) }),
      ['run', `db.table("items").update("${pianoId}", { label: "Piano performance" })`],
    )

    expect(result._tag).toBe('ok')
    expect(output).toEqual(['Inserted 0, updated 1, deleted 0'])
    expect(
      loadCatalog(root).tables.items!.records.find((record) => record.id === pianoId)!.label,
    ).toBe('Piano performance')
  })

  test('does not print a mutation summary for a read-only run', async () => {
    const output: string[] = []
    const result = await dryRun(
      createCli({ cwd: () => fixtureRoot, write: (text) => output.push(text) }),
      ['run', 'db.table("items").all()'],
    )

    expect(result._tag).toBe('ok')
    expect(output).toEqual([])
  })

  test('prints a returned value as YAML by default', async () => {
    const output: string[] = []
    const result = await dryRun(
      createCli({ cwd: () => fixtureRoot, write: (text) => output.push(text) }),
      ['run', 'return db.table("items").all().map(item => item.slug).slice(0, 2)'],
    )

    expect(result._tag).toBe('ok')
    expect(output).toEqual(['- playing-piano\n- writing-fiction'])
  })

  test('prints a returned value as JSON with --json', async () => {
    const output: string[] = []
    const result = await dryRun(
      createCli({ cwd: () => fixtureRoot, write: (text) => output.push(text) }),
      ['run', '--json', 'return { itemCount: db.table("items").all().length }'],
    )

    expect(result._tag).toBe('ok')
    expect(output).toEqual(['{\n  "itemCount": 12\n}'])
  })

  test('prints returned data before a mutation summary', async () => {
    const root = copyFixture()
    const output: string[] = []
    const result = await dryRun(
      createCli({ cwd: () => root, write: (text) => output.push(text) }),
      [
        'run',
        `const item = db.table("items").update("${pianoId}", { label: "Piano performance" }); return item`,
      ],
    )

    expect(result._tag).toBe('ok')
    expect(parseYaml(output[0]!)).toMatchObject({ id: pianoId, label: 'Piano performance' })
    expect(output[1]).toBe('Inserted 0, updated 1, deleted 0')
  })

  test('rejects non-JSON return values before writing', async () => {
    const root = copyFixture()
    const before = readTable(root, 'items')

    await expect(
      runInlineMutation(
        root,
        `db.table("items").update("${pianoId}", { label: "Changed" }); return 1n`,
      ),
    ).rejects.toThrow(/could not be serialized/)
    expect(readTable(root, 'items')).toBe(before)
  })
})

function copyFixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'yam-db-mutation-'))
  cpSync(fixtureRoot, root, { recursive: true })
  return root
}

function readTable(root: string, table: string): string {
  return readFileSync(join(root, `data/${table}.yaml`), 'utf8')
}
