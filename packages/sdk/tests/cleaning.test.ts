import { describe, expect, test } from 'bun:test'
import { cleanErrorMessage } from '../src/error-text'
import { shapeOf } from '../src/path'
import { hideSecrets } from '../src/secrets'

type Examples = Record<'text' | 'errors' | 'paths', [before: string, after: string][]> & {
  repeated: string[]
}

const examples: Examples = await Bun.file(`${import.meta.dir}/../../../sdks/cleaning.json`).json()

describe('the SDK of every language cleans the same way', () => {
  test.each(examples.text)('%s', (text, hidden) => expect(hideSecrets(text)).toBe(hidden))

  test.each(examples.errors)('%s', (message, clean) => expect(cleanErrorMessage(message)).toBe(clean))

  test.each(examples.paths)('%s', (path, shape) => expect(shapeOf(path)).toBe(shape))

  test.each(examples.repeated)('%j many times takes no longer than its length', (part) => {
    const text = part.repeat(1_000_000 / part.length)
    const startedAt = performance.now()
    hideSecrets(text)
    cleanErrorMessage(text)
    expect(performance.now() - startedAt).toBeLessThan(500)
  })
})

test.each([
  [
    'arguments that do not fit',
    '\nInvalid `prisma.user.create()` invocation:\n\n{\n  data: {\n    email: "ada@example.com",\n+   name: String\n  }\n}\n\nArgument `name` is missing.',
    'Invalid `prisma.user.create()` invocation:\nArgument `name` is missing.',
  ],
  [
    'the code around the call, in development',
    'PrismaClientKnownRequestError: \nInvalid `prisma.user.create()` invocation in\n/app/users.ts:5:21\n\n  4 const note = "secret"\n→ 5 await prisma.user.create(\nUnique constraint failed on the fields: (`email`)',
    'PrismaClientKnownRequestError: \nInvalid `prisma.user.create()` invocation:\nUnique constraint failed on the fields: (`email`)',
  ],
  [
    'what PostgreSQL refused in a raw query',
    'Invalid `prisma.$executeRaw()` invocation:\n\n\nRaw query failed. Code: `23505`. Message: `Key (email)=(ada@example.com) already exists.`',
    'Invalid `prisma.$executeRaw()` invocation:\nRaw query failed. Code: `23505`. Message: `Key (email)=(?) already exists.`',
  ],
])('Prisma tells what is wrong without %s', (_, message, clean) =>
  expect(cleanErrorMessage(message)).toBe(clean),
)
