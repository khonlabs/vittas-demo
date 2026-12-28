import { describe, expect, test } from 'bun:test'
import { cleanErrorMessage } from '../src/error-text'
import { shapeOf } from '../src/path'
import { hideSecrets } from '../src/secrets'

type Examples = Record<'text' | 'databaseErrors' | 'paths', [before: string, after: string][]>

const examples: Examples = await Bun.file(`${import.meta.dir}/../../../sdks/cleaning.json`).json()

describe('the SDK of every language cleans the same way', () => {
  test.each(examples.text)('%s', (text, hidden) => expect(hideSecrets(text)).toBe(hidden))

  test.each(examples.databaseErrors)('%s', (message, clean) => expect(cleanErrorMessage(message)).toBe(clean))

  test.each(examples.paths)('%s', (path, shape) => expect(shapeOf(path)).toBe(shape))
})
