import { expect, test } from 'bun:test'
import { projectsWithout, usualEnvironment } from './environments'

const SHOP = { name: 'Shop', environments: ['staging', 'production'] }
const BLOG = { name: 'Blog', environments: ['production'] }
const LAB = { name: 'Lab', environments: ['default'] }
const NEW = { name: 'New', environments: [] }

test('a new rule watches the environment that users are on', () => {
  expect(usualEnvironment([SHOP])).toBe('production')
  expect(usualEnvironment([SHOP, BLOG])).toBe('production')
})

test('a new rule watches everything where there is one environment', () => {
  expect(usualEnvironment([BLOG])).toBeNull()
  expect(usualEnvironment([NEW])).toBeNull()
})

test('a new rule for all projects leaves out none of them', () => {
  expect(usualEnvironment([SHOP, LAB])).toBeNull()
})

test('a project that sent nothing yet is not reported as left out', () => {
  expect(projectsWithout('staging', [SHOP, BLOG, LAB, NEW])).toEqual([BLOG, LAB])
  expect(usualEnvironment([SHOP, NEW])).toBe('production')
})
