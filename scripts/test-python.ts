import { availableParallelism } from 'node:os'
import { join } from 'node:path'
import { $, Glob } from 'bun'

/*
 * Checks the SDK for Python. Every file of tests gets its own process, because the SDK can only start once in one.
 * The tests of databases and Celery need `bun run infra`.
 *
 *   bun run test:python            with the newest Python and the versions in uv.lock, and also checks types and style
 *   bun run test:python --oldest   with the oldest Python and the oldest version of every library that we support
 */

const sdk = join(import.meta.dir, '../sdks/python')
const isOldest = process.argv.includes('--oldest')
const environment = isOldest ? '.venv-oldest' : '.venv'
const python = join(sdk, environment, 'bin/python')
$.cwd(sdk)

if (isOldest) {
  await $`uv venv --quiet --clear --python 3.11 ${environment}`
  await $`uv pip install --quiet --python ${environment} --resolution lowest-direct --group dev --editable .`
} else {
  await $`uv sync --quiet --locked --python 3.14`
  await $`uv run ruff check`
  await $`uv run ruff format --check`
  await $`uv run mypy`
}

const files = (await Array.fromAsync(new Glob('tests/test_*.py').scan(sdk))).toSorted()
const failed: string[] = []

async function test(file: string) {
  const { exitCode, stdout, stderr } = await $`${python} -m pytest --quiet -rs ${file}`.nothrow().quiet()
  if (exitCode !== 0) failed.push(file)
  const said = stdout.toString().trim()
  console.log(`\n${file}\n${exitCode === 0 ? said.split('\n').at(-1) : `${said}\n${stderr.toString()}`}`)
}

// The steps that a test sees depend on how long they took, so the machine has to keep some room
const waiting = files.values()
const runner = async () => {
  for (const file of waiting) await test(file)
}
await Promise.all(Array.from({ length: Math.ceil(availableParallelism() / 2) }, runner))

if (failed.length > 0) {
  console.error(`\nFailed: ${failed.join(', ')}`)
  process.exit(1)
}
