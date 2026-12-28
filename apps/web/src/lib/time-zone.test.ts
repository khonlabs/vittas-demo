import { expect, test } from 'bun:test'
import { runInNewContext } from 'node:vm'
import { timeZoneScript } from './time-zone'

const { timeZone } = Intl.DateTimeFormat().resolvedOptions()

/** Runs the script in a browser with these cookies, and returns what it left behind. */
function open(cookies: string[], { canSave = true } = {}) {
  const jar = new Map(cookies.map((cookie) => cookie.split('=') as [string, string]))
  let reloads = 0
  const document = {
    get cookie() {
      return [...jar].map((pair) => pair.join('=')).join('; ')
    },
    set cookie(written: string) {
      const [name, value] = written.split(';')[0]!.split('=')
      if (canSave) jar.set(name!, value!)
    },
  }
  runInNewContext(timeZoneScript, { document, location: { reload: () => reloads++ }, stop: () => {} })
  return { cookie: document.cookie, reloads }
}

test('a page written without the time zone of the reader, or for another one, is loaded again', () => {
  const expected = { cookie: `view=normal; time-zone=${timeZone}`, reloads: 1 }
  expect(open(['view=normal'])).toEqual(expected)
  expect(open(['view=normal', 'time-zone=Pacific/Apia'])).toEqual(expected)
})

test('a page in the time zone of the reader stays, and so does one in a browser that blocks cookies', () => {
  expect(open([`time-zone=${timeZone}`]).reloads).toBe(0)
  expect(open([], { canSave: false }).reloads).toBe(0)
})
