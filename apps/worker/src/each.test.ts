import { expect, test } from 'bun:test'
import { createLogger } from '@vittas/runtime'
import { each } from './each'

const context = { log: createLogger('test'), signal: new AbortController().signal }

/** Does the work of all but those that are broken. Returns who it was done for. */
async function workWithout(broken: string[], outOf?: number) {
  const done: string[] = []
  await each(context, ['a', 'b', 'c'], {
    async work(name) {
      if (broken.includes(name)) throw new Error(`${name} is broken`)
      done.push(name)
    },
    outOf,
    failure: 'Could not do it',
    about: (name) => ({ name }),
  })
  return done
}

test('a problem with one does not stop the others, and the job still works', async () => {
  expect(await workWithout(['b'])).toEqual(['a', 'c'])
})

test('a job that works for none of them has failed, unless there are others without anything to do', async () => {
  await expect(workWithout(['a', 'b', 'c'])).rejects.toThrow('a is broken')
  expect(await workWithout(['a', 'b', 'c'], 4)).toBeEmpty()
})
