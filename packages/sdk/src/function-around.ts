/** Calls that work through a list or wait for something. What they get is not the function that the variable is named after. */
const CALLBACK = String.raw`[\w$.]*\.(?:every|filter|find|findIndex|flatMap|forEach|map|reduce|some|sort|then|toSorted)\(`

/** `(id) => {`, `async (id) => {`, `function (id) {` or `id => {`, also when the parameters go on in the next lines */
const VALUE = String.raw`(?:async\b\s*)?(?:function\b|(?:<[^>]*>)?\((?:[^()=]|\([^()]*\))*$|(?:<[^>]*>)?\(.*\).*=>|[\w$]+\s*=>)`

/** Also inside a call, such as `cache(async (id) => {` */
const WRAPPED = String.raw`(?!${CALLBACK})(?:[\w$.]+(?:<[^>]*>)?\((?!.*;$))*`

const MODIFIERS = String.raw`(?:(?:public|private|protected|static|override|readonly|async|get|set)\s+)*\*?`

/** The ways to write a function that has a name, at the start of a line */
const FUNCTIONS = [
  /^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*(?<name>[\w$]+)/,
  new RegExp(
    String.raw`^(?:export\s+)?(?:const|let|var)\s+(?<name>[\w$]+)(?:\s*:.+?)?\s*=\s*${WRAPPED}${VALUE}`,
  ),
  // A method, or a function in an object
  new RegExp(
    String.raw`^${MODIFIERS}(?!(?:if|for|while|switch|catch|with|function)\b)(?<name>#?[\w$]+)(?:<[^(]*>)?\((?:(?!=>|\bfunction\b).)*\{$`,
  ),
  // In a class, and in an object
  new RegExp(String.raw`^${MODIFIERS}(?<name>#?[\w$]+)(?:\s*:.+?)?\s*=\s*${VALUE}`),
  new RegExp(String.raw`^(?<name>[\w$]+)\s*:\s*${WRAPPED}${VALUE}`),
  /^export\s+(?<name>default)\b/,
]

/** Code is written in lines that people can read, and anything longer is data */
const MAX_LINE_LENGTH = 300

/** `closing` is the line that ends the list which this one opens. Without an arrow, `const total = (` only starts a calculation. */
function nameIn(text: string, closing: string) {
  if (text.length > MAX_LINE_LENGTH || (/[=(]\s*\($/.test(text) && !closing.includes('=>'))) return undefined
  for (const pattern of FUNCTIONS) {
    const name = pattern.exec(text)?.groups?.name
    if (name) return name
  }
  return undefined
}

const indentOf = (line: string) => line.length - line.trimStart().length

/** The end of a list that began further up, such as the arguments of the function that we look for */
const isClosing = (line: string) => /^[)\]}]/.test(line)

/** Code that runs when its file is loaded, as Python calls it */
export const TOP_LEVEL = '<module>'

/**
 * The name of the function that a line of the source is in. A build gives functions new names, and they change with every build.
 * Goes up from the line to the first function that is less indented, so it needs no parser for every kind of file that Next.js can build.
 */
export function functionAround(source: string[], line: number) {
  let indent = Number.POSITIVE_INFINITY
  let closing = ''
  for (let index = line; index >= 0; index--) {
    const text = source[index]?.trim()
    if (!text || indentOf(source[index]!) >= indent) continue
    const name = nameIn(text, closing)
    if (name) return name
    const isEnd = isClosing(text)
    closing = isEnd ? text : ''
    indent = indentOf(source[index]!) + (isEnd ? 1 : 0)
    if (indent === 0) break
  }
  return TOP_LEVEL
}

const CLASS = /^(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+(?<name>[\w$]+)/
const classIn = (line: string) => CLASS.exec(line.trim())?.groups?.name

/** The name of the class that a line of the source is in */
function classAround(source: string[], line: number) {
  let indent = Number.POSITIVE_INFINITY
  for (let index = line; index >= 0; index--) {
    const text = source[index]
    if (!text?.trim() || indentOf(text) >= indent) continue
    const name = classIn(text)
    if (name) return name
    indent = indentOf(text)
  }
  return undefined
}

/** Names that a build makes up have at most three letters, until it has used up 200,000 of them */
const MAX_NEW_NAME = 3

/** Looks for the name first, because reading every line of a large library would hold up the app */
const isDeclared = (source: string[], name: string) =>
  source.some((line) => line.includes(name) && (classIn(line) === name || nameIn(line.trim(), '') === name))

/** A build that puts all files into one also adds a number to a name that two of them have */
const isNew = (source: string[], name: string) =>
  name.length > MAX_NEW_NAME ? !source.some((line) => line.includes(name)) : !isDeclared(source, name)

const PARTS = /^(?<made>new )?(?:(?<type>[\w$.]+)\.)?(?<own>[\w$#]+)(?<alias> \[as .+\])?$/

/**
 * What the runtime would call a function if the build had left its name alone. Everything else stays as the runtime says it,
 * so the same error has the same name with and without a build.
 */
export function nameBeforeBuild(fn: string, source: string[], line: number) {
  const { made, type, own, alias = '' } = PARTS.exec(fn)?.groups ?? {}
  if (!own) return fn
  if (made) return isNew(source, own) ? `new ${classAround(source, line) ?? '<anonymous>'}` : fn
  const name = isNew(source, own) ? functionAround(source, line) : own
  if (name === TOP_LEVEL) return '<anonymous>'
  const isNewType = type && type.length <= MAX_NEW_NAME && !isDeclared(source, type)
  const around = isNewType ? classAround(source, line) : type
  return `${around ? `${around}.` : ''}${name}${alias}`
}
