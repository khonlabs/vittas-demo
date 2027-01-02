import { isQuantity } from './quantities'

/** Common terms that look like names in code but do not name anything in the user's system */
const TERMS = new Set([
  'n+1',
  'i/o',
  'e.g',
  'i.e',
  '95th',
  'and/or',
  'async/await',
  'client/server',
  'read/write',
  'request/response',
  'try/catch',
  '24/7',
  'ci/cd',
  'tcp/ip',
  'asp.net',
  'graphql',
  'grpc',
  'javascript',
  'mongodb',
  'mysql',
  'nestjs',
  'next.js',
  'node.js',
  'oauth',
  'oauth2',
  'postgresql',
  'rabbitmq',
  'typescript',
  'websocket',
  'websockets',
])

const WORD = /[^\s"'“”‘’`]+/g
const EDGES = /^[([{<,;:.~≈+]+|(?<![)\]}>,;:.!?])[)\]}>,;:.!?]+$/g
/** Names in code have digits, symbols or a capital inside the word. Ordinary English words do not. */
const NAME = /[._/\\:#@$\d]|[a-z][A-Z]/
/** Paths and file names point at a place in the user's code */
const PLACE = /[/\\]|\.(?:[cm]?[jt]sx?|py|go|java|kt|php|rb|cs|rs|sql|json|ya?ml|toml|env)\b/i

export const isPlace = (name: string) => PLACE.test(name)

export const plain = (text: string) => text.toLowerCase().replace(/\s+/g, ' ')

/** The whole name has to match: neither `v2.1` nor `v2` is `v2.14.0`. `facts` comes from `plain`. */
export function mentions(facts: string, name: string) {
  const text = plain(name)
  if (!facts.includes(text)) return false
  const escaped = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?<![a-z0-9_])${escaped}(?![a-z0-9_]|\\.\\d)`).test(facts)
}

/** Takes the names out of the text and leaves numbers and ordinary words */
export function namesIn(text: string) {
  const names: string[] = []
  const take = (name: string) => {
    // Edges are already trimmed, so a call before a comma ends with only its opening bracket
    names.push(name.replace(/\(\)?$/, ''))
    return ' '
  }
  const rest = text
    .replace(/`([^`]+)`/g, (_, code: string) => (isQuantity(code) ? code : take(code.trim())))
    .replace(WORD, (word) => {
      const name = word.replace(EDGES, '')
      return NAME.test(name) && !isQuantity(name) && !TERMS.has(name.toLowerCase()) ? take(name) : word
    })
  return { names, rest }
}
