import { readFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { join } from 'node:path'

function read(path: string) {
  try {
    return readFileSync(path, 'utf8').trim()
  } catch {
    // Other systems don't have it
    return ''
  }
}

/** The time in which the processors may work for a group, and how often it gets that. Without a limit, the time is `max` or -1. */
function processorsFor(time = '', period = '') {
  const processors = Number(time) / Number(period)
  return processors > 0 ? processors : Number.POSITIVE_INFINITY
}

/** The folder of a group in the system, and how its limit is written there */
type Version = { folder: string; limitOf: (group: string) => number }

const CURRENT: Version = {
  folder: 'sys/fs/cgroup',
  limitOf: (group) => processorsFor(...read(join(group, 'cpu.max')).split(' ')),
}
const FIRST: Version = {
  folder: 'sys/fs/cgroup/cpu',
  limitOf: (group) =>
    processorsFor(read(join(group, 'cpu.cfs_quota_us')), read(join(group, 'cpu.cfs_period_us'))),
}

/** Linux puts groups of processes inside each other, and the lowest limit counts */
function limitIn(root: string) {
  const limits = read(join(root, 'proc/self/cgroup'))
    .split('\n')
    .flatMap((line) => {
      // Such as `0::/system.slice/shop.service`, or `4:cpu,cpuacct:/docker/e50c` in the first version
      const [, id, kinds = '', group = ''] = /^(\d+):([^:]*):(.*)$/.exec(line) ?? []
      if (id !== '0' && !kinds.split(',').includes('cpu')) return []
      const { folder, limitOf } = id === '0' ? CURRENT : FIRST
      const names = group.split('/').filter(Boolean)
      // A container sees its own group as the highest one, and may still have the name that the machine gave it
      return Array.from({ length: names.length + 1 }, (_, depth) =>
        limitOf(join(root, folder, ...names.slice(0, depth))),
      )
    })
  return Math.min(...limits)
}

/**
 * How many processors this process may use. The runtime knows its affinity. It knows the limit of a container only in the second version
 * of cgroups, and Node.js not when that is below a whole processor or in a group inside another one. Both leave out a part of a processor.
 */
export const usableProcessors = (root = '/', known = availableParallelism()) =>
  Math.max(Math.min(known, Math.floor(limitIn(root))), 1)
