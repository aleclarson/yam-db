import { command, flag, positional, subcommands } from '@alloc/cmd-ts'
import { loadCatalog } from './catalog.js'
import { runInlineMutation } from './mutation.js'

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

  const run = command({
    name: 'run',
    description: 'Inspect or mutate the current catalog with inline JavaScript',
    args: {
      code: positional({
        displayName: 'code',
        description: 'a synchronous JavaScript function body',
      }),
      json: flag({
        long: 'json',
        description: 'print returned data as JSON instead of YAML',
      }),
    },
    async handler({ code, json }) {
      const { output, summary } = await runInlineMutation(
        environment.cwd(),
        code,
        json ? 'json' : 'yaml',
      )
      if (output !== undefined) environment.write(output)
      if (summary.inserted + summary.updated + summary.deleted > 0) {
        environment.write(
          `Inserted ${summary.inserted}, updated ${summary.updated}, deleted ${summary.deleted}`,
        )
      }
    },
  })

  return subcommands({
    name: 'yam',
    version: '0.0.0',
    description: 'Inspect and edit Git-tracked YAML catalogs',
    cmds: { validate, run },
  })
}
