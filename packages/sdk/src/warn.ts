import { quietly } from './quiet'

/** Messages to the developer, only for things they have to act on. They are about Vittas, not about the app. */
export const warn = (message: string) => quietly(() => console.warn(`[vittas] ${message}`))
