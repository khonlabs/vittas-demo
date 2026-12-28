import { UNNAMED_ENVIRONMENT } from '@vittas/semantics'

/** What people call the environment that their users are on, also with something behind it, such as `production-eu` */
const FOR_USERS = /^(?:production|prod|live)(?![a-z])/i

/**
 * The environment to show first, because problems there matter the most. Without a known name it is the app that does not
 * name its environment, which people tend to do for the others only, and then the one that sent data first.
 */
export const mainEnvironment = (names: string[]): string | undefined =>
  names.find((name) => FOR_USERS.test(name)) ?? names.find((name) => name === UNNAMED_ENVIRONMENT) ?? names[0]
