import { expect, test } from 'bun:test'
import { projectsWithout, usualEnvironment } from './environments'

const SHOP = { name: 'Shop', environments: ['staging', 'production'], mainEnvironment: 'production' }
const BLOG = { name: 'Blog', environments: ['production'], mainEnvironment: 'production' }
const LAB = { name: 'Lab', environments: ['default'], mainEnvironment: 'default' }
const MIXED = { name: 'Mixed', environments: ['production', 'default'], mainEnvironment: null }
const NEW = { name: 'New', environments: [], mainEnvironment: null }

test('a new rule watches the environment that users are on', () => {
  expect(usualEnvironment([SHOP])).toBe('production')
  expect(usualEnvironment([SHOP, BLOG])).toBe('production')
})

test('a new rule watches everything where there is one environment', () => {
  expect(usualEnvironment([BLOG])).toBeNull()
  expect(usualEnvironment([NEW])).toBeNull()
})

test('a new rule leaves out no project, and no service that does not say where it runs', () => {
  expect(usualEnvironment([SHOP, LAB])).toBeNull()
  expect(usualEnvironment([MIXED])).toBeNull()
  expect(usualEnvironment([SHOP, MIXED])).toBeNull()
})

test('a project that sent nothing yet is not reported as left out', () => {
  expect(projectsWithout('staging', [SHOP, BLOG, LAB, NEW])).toEqual([BLOG, LAB])
  expect(usualEnvironment([SHOP, NEW])).toBe('production')
})
