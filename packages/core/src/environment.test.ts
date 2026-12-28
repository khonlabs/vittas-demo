import { describe, expect, test } from 'bun:test'
import { mainEnvironment } from './environment'

describe('mainEnvironment', () => {
  test.each([
    [['staging', 'production'], 'production'],
    [['dev', 'Prod'], 'Prod'],
    [['staging', 'production-eu', 'production-us'], 'production-eu'],
    [['staging', 'live'], 'live'],
  ])('is the one for users: %p', (names, main) => expect(mainEnvironment(names)).toBe(main))

  test('does not take a name that only starts like one', () =>
    expect(mainEnvironment(['default', 'product-demo'])).toBe('default'))

  test('is the unnamed one when no other name says that it is for users', () =>
    expect(mainEnvironment(['staging', 'default'])).toBe('default'))

  test('is the one that sent data first when no name tells', () =>
    expect(mainEnvironment(['bangkok', 'chiang-mai'])).toBe('bangkok'))

  test('is nothing in a project without data', () => expect(mainEnvironment([])).toBeUndefined())
})
