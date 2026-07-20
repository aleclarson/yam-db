import { command, positional, subcommands } from '@alloc/cmd-ts'
import { loadCatalog } from './catalog.js'
import { runInlineMutation } from './mutation.js'
import { queryCatalog } from './query.js'

export interface CliEnvironment {
  cwd: () => string
  write: (text: string) => void
}

const defaultEnvironment: CliEnvironment = {
  cwd: () => process.cwd(),
  write: (text) => console.log(text),
}

export function createCli(environment: CliEnvironment = defaultEnvironment) {
  const validate = command({
    name: 'validate',
    description: 'Validate the current yam-db catalog',
    args: {},
    handler() {
      const catalog = loadCatalog(environment.cwd())
      const recordCount = Object.values(catalog.tables).reduce(
        (total, table) => total + table.records.length,
        0,
      )
      environment.write(
        `Valid catalog: ${Object.keys(catalog.tables).length} tables, ${recordCount} records`,
      )
    },
  })

  const query = command({
    name: 'query',
    description: 'Query the current catalog with read-only SQL',
    args: {
      sql: positional({ displayName: 'sql', description: 'one read-only SQL statement' }),
    },
    handler({ sql }) {
      const rows = queryCatalog(loadCatalog(environment.cwd()), sql)
      environment.write(JSON.stringify(rows, null, 2))
    },
  })

  const run = command({
    name: 'run',
    description: 'Mutate the current catalog with inline JavaScript',
    args: {
      code: positional({
        displayName: 'code',
        description: 'a synchronous JavaScript function body',
      }),
    },
    async handler({ code }) {
      const summary = await runInlineMutation(environment.cwd(), code)
      environment.write(
        `Inserted ${summary.inserted}, updated ${summary.updated}, deleted ${summary.deleted}`,
      )
    },
  })

  return subcommands({
    name: 'yam',
    version: '0.0.0',
    description: 'Query and edit Git-tracked YAML catalogs',
    cmds: { validate, query, run },
  })
}
