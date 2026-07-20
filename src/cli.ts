#!/usr/bin/env node

import { binary, run } from '@alloc/cmd-ts'
import { CatalogError } from './catalog.js'
import { createCli } from './cli-program.js'

try {
  await run(binary(createCli()), process.argv)
} catch (error) {
  if (error instanceof CatalogError) {
    console.error(error.message)
  } else if (error instanceof Error) {
    console.error(error.stack ?? error.message)
  } else {
    console.error(String(error))
  }
  process.exitCode = 1
}
