import { expect, spyOn, test } from 'bun:test'
import { createLogger } from './log'

/** What one line of the log says about this error */
function logged(error: unknown) {
  const printing = spyOn(console, 'error').mockImplementation(() => {})
  createLogger('test').error('It failed', { error })
  const [line] = printing.mock.calls[0] as [string]
  printing.mockRestore()
  return { line, ...(JSON.parse(line) as { error: Record<string, unknown> }) }
}

test('an error is logged with every error behind it, but without the values that came with them', () => {
  const refused = Object.assign(new Error('duplicate key value'), {
    errno: '23505',
    detail: 'Key (email)=(ann@example.com) already exists.',
  })
  const { line, error } = logged(
    Object.assign(new Error('Failed query: insert into "user"', { cause: refused }), {
      params: ['ann@example.com'],
    }),
  )
  expect(error).toMatchObject({
    message: 'Failed query: insert into "user"',
    stack: expect.stringMatching(/^ +at /),
    cause: { message: 'duplicate key value', errno: '23505' },
  })
  expect(line).not.toContain('ann@example.com')
})

test('a very long text is cut, so one line never fills the log, and the stack is still there', () => {
  const { line, error } = logged(new Error('x'.repeat(4_000_000)))
  expect(line.length).toBeLessThan(15_000)
  expect(error.message).toEndWith('… (4000000 characters)')
  expect(error.stack).toContain('log.test.ts')
})
