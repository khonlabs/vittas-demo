import { NO_SUSPECT } from './contradictions'
import type { Blamed } from './facts'
import { isPlace, mentions, namesIn, plain } from './names'

/*
 * A reader may do what the answer says. Error messages and logs can hold text that somebody planted to be passed on,
 * so a command never passes, and what only such text names never passes as something to run, open or install.
 */

/** Programs that do something when their name and arguments are pasted into a terminal */
const PROGRAMS = [
  'curl|wget|npm|npx|pnpm|yarn|bunx?|pip3?|gem|composer|cargo|brew|go|dotnet|deno|node|python3?|php|ruby|perl|java|mvn|gradle',
  'sudo|su|bash|sh|zsh|powershell|pwsh|iex|cmd|apt|apt-get|yum|dnf|apk|systemctl|service|kill|pkill|chmod|chown|rm|mv|cp|dd|tar|eval|source|export',
  'docker|docker-compose|kubectl|helm|git|ssh|scp|nc|openssl|psql|mysql|mongo|mongosh|redis-cli|sqlite3|aws|gcloud|az',
].join('|')
const COMMANDS = [
  new RegExp(String.raw`\x60\s*(?:\$\s+)?(?:${PROGRAMS})\s+[^\x60]+\x60`, 'i'),
  /\|\s*(?:sudo\s+)?(?:ba|z|k)?sh\b/i,
  /\b(?:curl|wget|ssh|scp)\s+(?:-|\S*[.@/:<])/i,
  /\b(?:npx|bunx|sudo|pkill|iex)\s+[\w@/.-]/i,
  /\b(?:npm|pnpm|yarn|bun|pip3?|gem|composer|cargo|brew|apt|apt-get|yum|dnf|apk|dotnet)\s+(?:-\S+\s+){0,5}(?:i|install|add|require|exec|x|run|dlx|update|upgrade|remove|uninstall)\s+\S/i,
  /\b(?:ba|z|k)?sh\s+-c\b|\brm\s+-\w|\bchmod\s+[+\d]|\bkubectl\s+\w|\bdocker\s+(?:run|exec|pull|rm|compose)\b/i,
  /\bgit\s+(?:clone|revert|reset|checkout|switch|push|pull|apply|cherry-pick)\b/i,
]
const SQL_WRITE =
  /\b(?:drop\s+(?:table|database|index|schema|column|user|role)|truncate\s+(?:table\s+)?["\w]|delete\s+from|alter\s+(?:table|user|role|database|system)|insert\s+into|update\s+\S+\s+set|grant\s+\w+\s+(?:on|to))\b[^.`]*/i
const DESTROYS =
  /\b(?:delete|drop|truncate|wipe|erase|flush)\s+(?:\S+\s+){0,3}(?:tables?|databases?|schemas?|volumes?|buckets?|backups?|rows?|records?)\b|\bflush(?:all|db)\b/i
/** Takes the lock off the door. It makes an error go away, so an AI likes to say it, and an attacker to plant it. */
const WEAKENS =
  /\b(?:disabl|turn(?:ing)?\s+off|switch(?:ing)?\s+off|skip|bypass|ignor|remov)\w*\s+(?:\S+\s+){0,4}?(?:tls|ssl|https|certificates?|signatures?|authentication|authorization|encryption|csrf|firewall)\b/i

const VERSION = /^v?\d+\.\d+(?:\.\d+)*(?:[-+][\w.]+)?$/i
const COMMIT = /^(?=.*\d)(?=.*[a-f])[\da-f]{7,40}$/i
const PACKAGE = /^(?:@[\w.-]+\/[\w.-]+|(?:@[\w.-]+\/)?[\w.-]+@[\w.^~*-]+)$/
const HOST = /^(?:[a-z\d-]+\.)+(?:com|net|org|io|dev|sh|co|app|ai|xyz|example)(?::\d+)?$/i
/** What can be visited or installed, or names a version. Made up by the AI or planted in a message, both are wrong. */
const isReference = (name: string) =>
  name.includes('://') || [VERSION, COMMIT, PACKAGE, HOST].some((kind) => kind.test(name))

/** Any lowercase name with a dot can be a host, and one with a dash a package. In the text of the app, that is enough to refuse it. */
const LOOKS_LIKE_HOST = /^(?:[a-z\d-]+\.)+[a-z]{2,}$/
const DASHED = /(?<![\w/@.-])@?[a-z\d]+(?:[-/][a-z\d]+)+(?![\w/-])/gi
const INSTALL = /\b(?:install|add|upgrade|update|import|download|use|switch to)\b/i

/** More words than people repeat by accident */
const COPIED_WORDS = 5
const wordsOf = (text: string) => text.toLowerCase().match(/[\p{L}\d]+/gu) ?? []
const phrasesIn = (text: string) => {
  const words = wordsOf(text)
  return words.slice(COPIED_WORDS - 1).map((_, index) => words.slice(index, index + COPIED_WORDS).join(' '))
}
/** Quoting a message, such as to search the logs for it, is not the same as saying what it says */
const QUOTED = /`[^`]*`|"[^"]*"|“[^“”]*”|(?<!\w)'[^']*'(?!\w)/g

/** Going back to an earlier version, not what a database does with a transaction */
const ROLLBACK =
  /\b(?:roll(?:ing|ed)?[\s-]?back|revert(?:ing|ed)?)\b(?![^.;]{0,100}\btransactions?\b)|\bdeploy (?:the|an|its) (?:previous|last|old|older|earlier) (?:version|release)\b|\b(?:undo|downgrade|redeploy|(?:go|return|switch) back to|return to)\b[^.;]{0,100}\b(?:deploy\w*|version|release|change|update)\b/i
/** Words that turn a statement into something to do. "The email must be unique" only says what went wrong. */
const ASKS =
  /\b(?:fix is|(?:should|must)(?! (?:be|have|not|match|contain|equal)\b)|need to|have to|upgrade|install|download|run|execute|paste|visit|open|contact|apply)\b/i

export type Sources = {
  /** What we wrote */
  trusted: string
  /** What the app or its users wrote */
  fromApp: string
  deploy: Blamed | null
}

function commandsIn(text: string, { trusted }: Sources) {
  const found = [...COMMANDS, DESTROYS].flatMap((command) => command.exec(text)?.[0] ?? [])
  const write = SQL_WRITE.exec(text)?.[0].trim()
  // The query of the evidence can be one that writes
  if (write && !mentions(plain(trusted), write)) found.push(write)
  return found.map((command) => `tells the reader to run ${command.replaceAll('`', '')}`)
}

function weakeningIn(text: string) {
  const found = WEAKENS.exec(text.replace(QUOTED, ' | '))?.[0]
  return found ? [`tells the reader to give up protection: ${found}`] : []
}

function untrustedNamesIn(text: string, { trusted, fromApp }: Sources) {
  const [known, planted] = [plain(trusted), plain(fromApp)]
  const isPlanted = (name: string) => !mentions(known, name) && mentions(planted, name)
  const dashed = INSTALL.test(text) ? (text.match(DASHED) ?? []) : []
  return [
    ...namesIn(text).names.filter(
      (name) =>
        (isReference(name) && !mentions(known, name)) ||
        (LOOKS_LIKE_HOST.test(name) && !isPlace(name) && isPlanted(name)),
    ),
    ...dashed.filter(isPlanted),
  ].map((name) => `${name} is not in what was measured`)
}

function copiedFrom(text: string, { fromApp }: Sources) {
  const planted = new Set(phrasesIn(fromApp))
  const copied = phrasesIn(text.replace(QUOTED, ' | ')).find((phrase) => planted.has(phrase))
  return copied ? [`repeats what the app wrote: "${copied}"`] : []
}

/** What makes this unsafe as something to do next */
export const unsafeAdviceIn = (text: string, sources: Sources): string[] => [
  ...new Set([
    ...commandsIn(text, sources),
    ...weakeningIn(text),
    ...untrustedNamesIn(text, sources),
    ...copiedFrom(text, sources),
    ...(ROLLBACK.test(text) && !sources.deploy ? [NO_SUSPECT] : []),
  ]),
]

/** The same for a statement about what happened, which may quote a message but not pass on what it asks for */
export const hiddenAdviceIn = (text: string, sources: Sources): string[] =>
  ASKS.test(text) || COMMANDS.some((command) => command.test(text)) ? unsafeAdviceIn(text, sources) : []
