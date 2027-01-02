import { expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { usableProcessors } from '../src/processors'

/** A runtime that knows of 8 */
const MACHINE = 8

test.each<[what: string, files: Record<string, string>, expected: number]>([
  ['no limit', { 'proc/self/cgroup': '0::/\n', 'sys/fs/cgroup/cpu.max': 'max 100000\n' }, 8],
  ['another system than Linux', {}, 8],
  ['a container with 2', { 'proc/self/cgroup': '0::/\n', 'sys/fs/cgroup/cpu.max': '200000 100000\n' }, 2],
  ['one with 1.5', { 'proc/self/cgroup': '0::/\n', 'sys/fs/cgroup/cpu.max': '150000 100000\n' }, 1],
  ['one with a half', { 'proc/self/cgroup': '0::/\n', 'sys/fs/cgroup/cpu.max': '50000 100000\n' }, 1],
  [
    'more than the machine has',
    { 'proc/self/cgroup': '0::/\n', 'sys/fs/cgroup/cpu.max': '1600000 100000\n' },
    8,
  ],
  [
    'a service in a slice with a limit',
    {
      'proc/self/cgroup': '0::/shop.slice/orders.service\n',
      'sys/fs/cgroup/shop.slice/orders.service/cpu.max': 'max 100000\n',
      'sys/fs/cgroup/shop.slice/cpu.max': '300000 100000\n',
    },
    3,
  ],
  [
    'a container with 1, in the first version of cgroups',
    {
      'proc/self/cgroup': '4:memory:/docker/e50c\n1:cpu,cpuacct:/docker/e50c\n0::/docker/e50c\n',
      'sys/fs/cgroup/cpu/cpu.cfs_quota_us': '100000\n',
      'sys/fs/cgroup/cpu/cpu.cfs_period_us': '100000\n',
    },
    1,
  ],
  [
    'no limit, in the first version',
    {
      'proc/self/cgroup': '1:cpu:/\n',
      'sys/fs/cgroup/cpu/cpu.cfs_quota_us': '-1\n',
      'sys/fs/cgroup/cpu/cpu.cfs_period_us': '100000\n',
    },
    8,
  ],
])('the processors that a process may use with %s', async (_, files, expected) => {
  const root = await mkdtemp(join(tmpdir(), 'vittas-processors-'))
  try {
    for (const [name, text] of Object.entries(files)) await Bun.write(join(root, name), text)
    expect(usableProcessors(root, MACHINE)).toBe(expected)
  } finally {
    await rm(root, { recursive: true })
  }
})
