import { command, subcommands } from '@alloc/cmd-ts'
import { loadCatalog } from './catalog.js'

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

  return subcommands({
    name: 'yam',
    version: '0.0.0',
    description: 'Query and edit Git-tracked YAML catalogs',
    cmds: { validate },
  })
}
