import { quietly } from './quiet'

/** Messages to the developer, only for things they have to act on. They are about Vittas, not about the app. */
export function warn(message: string) {
  try {
    quietly(() => console.warn(`[vittas] ${message}`))
  } catch {
    // An app can have a console of its own, and one that fails must not stop it
  }
}
