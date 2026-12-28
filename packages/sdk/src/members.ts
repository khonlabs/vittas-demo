export type Members = Record<PropertyKey, unknown>

/** Puts members of ours on an object. Returns how to take them off again, or nothing when the object cannot be changed. */
export function replaceMembers(target: object, members: Members) {
  const before = new Map<PropertyKey, PropertyDescriptor | undefined>()
  const restore = () => {
    for (const [key, own] of before) {
      if (own) Reflect.defineProperty(target, key, own)
      else Reflect.deleteProperty(target, key)
    }
  }
  try {
    for (const key of Reflect.ownKeys(members)) {
      const own = Reflect.getOwnPropertyDescriptor(target, key)
      Object.defineProperty(target, key, {
        value: members[key],
        configurable: true,
        writable: true,
      })
      before.set(key, own)
    }
    return restore
  } catch {
    // It is frozen, or a Proxy that allows no changes
    restore()
    return undefined
  }
}
