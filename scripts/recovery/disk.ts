import { dlopen, FFIType, ptr } from 'bun:ffi'
import { closeSync, openSync } from 'node:fs'
import { mkdir, mkdtemp, rm, statfs } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { $ } from 'bun'

/** EXT4_IOC_SHUTDOWN with EXT4_GOING_FLAGS_NOLOGFLUSH of Linux: the file system stops where it is and writes nothing more */
const SHUTDOWN = 0x80_04_58_7d
const WITHOUT_FLUSH = new Uint32Array([2])

/** A file system has to find space for its own lists too, so it refuses a file that takes all of it at once */
const ALLOCATED_LATER = 50_000_000

const { symbols: libc } = dlopen('libc.so.6', {
  ioctl: { args: [FFIType.int, FFIType.u64, FFIType.ptr], returns: FFIType.int },
})

/** A small disk of its own, made of a file, so it can lose power or be full without harm to the machine. Needs Linux and root. */
export async function createDisk(megabytes: number) {
  const folder = await mkdtemp(join(tmpdir(), 'vittas-disk-'))
  const image = join(folder, 'disk.img')
  const path = join(folder, 'disk')
  const mount = () => $`mount -o loop ${image} ${path}`.quiet()
  await mkdir(path)
  await $`truncate --size ${megabytes}M ${image} && mkfs.ext4 -q -m 0 ${image}`.quiet()
  await mount()
  return {
    path,
    /** What Linux has not written to the disk yet is gone. Everything that still uses the disk fails from now on. */
    cutPower() {
      const file = openSync(path, 'r')
      const result = libc.ioctl(file, SHUTDOWN, ptr(WITHOUT_FLUSH))
      closeSync(file)
      if (result !== 0) throw new Error('The disk could not be cut off')
    },
    /** The next start of the machine. Nothing may use the disk any more. */
    async powerOn() {
      await $`umount ${path}`.quiet()
      await mount()
    },
    /** What another program puts on the disk, until only this much is free. Returns how to delete it again. */
    async fill(leftBytes: number) {
      const file = join(path, crypto.randomUUID())
      const { bavail, bsize } = await statfs(path)
      await $`fallocate --length ${Math.max(1, bavail * bsize - leftBytes - ALLOCATED_LATER)} ${file}`.quiet()
      // It ends when there is no space left, which counts as a failure
      if (leftBytes === 0)
        await $`dd if=/dev/zero of=${file} bs=64K oflag=append conv=notrunc`.nothrow().quiet()
      return () => rm(file)
    },
    async remove() {
      await $`umount ${path}`.quiet()
      await rm(folder, { recursive: true })
    },
  }
}
export type TestDisk = Awaited<ReturnType<typeof createDisk>>
