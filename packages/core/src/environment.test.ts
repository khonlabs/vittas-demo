import { describe, expect, test } from 'bun:test'
import { mainEnvironment } from './environment'

/** One service that runs in all of these */
const everywhere = (...names: string[]) => names.map((environment) => ({ service: 'shop', environment }))

describe('mainEnvironment', () => {
  test.each([
    [['staging', 'production'], 'production'],
    [['dev', 'Prod'], 'Prod'],
    [['staging', 'production-eu', 'production-us'], 'production-eu'],
    [['staging', 'live'], 'live'],
  ])('is the one for users: %p', (names, main) => expect(mainEnvironment(everywhere(...names))).toBe(main))

  test('does not take a name that only starts like one', () =>
    expect(mainEnvironment(everywhere('default', 'product-demo'))).toBe('default'))

  test('is the unnamed one when no other name says that it is for users', () =>
    expect(mainEnvironment(everywhere('staging', 'default'))).toBe('default'))

  test('is the one that sent data first when no name tells', () =>
    expect(mainEnvironment(everywhere('bangkok', 'chiang-mai'))).toBe('bangkok'))

  test('is all of them when a service that does not say where it runs would be left out', () => {
    const payments = { service: 'payments', environment: 'default' }
    expect(mainEnvironment([...everywhere('production'), payments])).toBeNull()
    expect(mainEnvironment([...everywhere('local'), payments])).toBeNull()
    expect(mainEnvironment([...everywhere('production', 'default')])).toBe('production')
  })

  test('leaves out a service that says it only runs on staging', () => {
    const preview = { service: 'preview', environment: 'staging' }
    expect(mainEnvironment([preview, ...everywhere('staging', 'production')])).toBe('production')
  })

  test('is nothing in a project without data', () => expect(mainEnvironment([])).toBeNull())
})
