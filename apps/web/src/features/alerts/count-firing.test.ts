import { expect, test } from 'bun:test'
import { countFiring } from './count-firing'

const began = (start: number, end: number | null = null) => ({ start, end, peak: 1, address: null })

test('two addresses that are down are two alerts, as in the menu', () => {
  const addresses = { firing: true, incidents: [began(3), began(2), began(0, 1)] }
  const requests = { firing: true, incidents: [began(4)] }
  const quiet = { firing: false, incidents: [began(0, 1)] }
  expect(countFiring([addresses, requests, quiet])).toBe(3)
})

test('a rule that was just switched off is not firing anymore', () => {
  expect(countFiring([{ firing: false, incidents: [began(1)] }])).toBe(0)
})
