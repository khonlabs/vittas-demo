import { expect, test } from 'bun:test'
import { Decrypter, Encrypter } from 'age-encryption'
import { passwordIdentity, passwordRecipient } from './password'

const PASSWORD = 'pässword ปลอดภัย'

async function lock(text: string) {
  const encrypter = new Encrypter()
  encrypter.addRecipient(passwordRecipient(PASSWORD))
  return encrypter.encrypt(text)
}

async function unlock(file: Uint8Array, password = PASSWORD) {
  const decrypter = new Decrypter()
  decrypter.addIdentity(passwordIdentity(password))
  return decrypter.decrypt(file, 'text')
}

test('anything that reads the age format opens a file with its password, and its files open here', async () => {
  const decrypter = new Decrypter()
  decrypter.addPassphrase(PASSWORD)
  expect(await decrypter.decrypt(await lock('from here'), 'text')).toBe('from here')

  const encrypter = new Encrypter()
  encrypter.setPassphrase(PASSWORD)
  expect(await unlock(await encrypter.encrypt('from elsewhere'))).toBe('from elsewhere')
})

test('a wrong password opens nothing', async () => {
  const file = await lock('secret')
  await expect(unlock(file, 'a guess')).rejects.toThrow('no identity matched')
})

test('the server goes on with other work while it locks a file or tries a password', async () => {
  let turns = 0
  const other = setInterval(() => turns++, 1)
  const file = await lock('secret')
  const whileLocking = turns
  await unlock(file)
  clearInterval(other)
  expect(whileLocking).toBeGreaterThan(20)
  expect(turns - whileLocking).toBeGreaterThan(20)
})
