import { dirname, join } from 'node:path'
import { $, Glob } from 'bun'

/*
 * Checks every module of the Go SDK, because no command of Go goes through more than one.
 * The tests of pgx and go-redis need `bun run infra`.
 */

const sdk = join(import.meta.dir, '../sdks/go')
const modules = (await Array.fromAsync(new Glob('**/go.mod').scan(sdk))).map(dirname).toSorted()

for (const module of modules) {
  console.log(`\n${module === '.' ? 'vittas' : module}`)
  const folder = join(sdk, module)
  await $`go vet ./...`.cwd(folder)
  await $`golangci-lint run`.cwd(folder)
  await $`go test -race ./...`.cwd(folder)
}
