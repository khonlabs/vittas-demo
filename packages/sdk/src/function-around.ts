/** The ways to write a function that has a name, at the start of a line */
const FUNCTIONS = [
  /^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*(?<name>[\w$]+)/,
  // Also inside a call, such as `cache(async (id) => {`
  /^(?:export\s+)?(?:const|let|var)\s+(?<name>[\w$]+)(?:\s*:[^=]+)?\s*=\s*(?:[\w$.]+\()*(?:async\b|function\b|\(|[\w$]+\s*=>)/,
  // A method, or a function in an object
  /^(?:(?:public|private|protected|static|override|async|get|set)\s+)*(?!(?:if|for|while|switch|catch|with)\b)(?<name>[\w$]+)\((?:(?!=>|\bfunction\b).)*\{$/,
  /^(?<name>[\w$]+)\s*:\s*(?:async\b|function\b|\([^)]*\)\s*=>)/,
]

const nameIn = (text: string) => {
  for (const pattern of FUNCTIONS) {
    const name = pattern.exec(text)?.groups?.name
    if (name) return name
  }
  return undefined
}

const indentOf = (line: string) => line.length - line.trimStart().length

/** The end of a list that began further up, such as the arguments of the function that we look for */
const isClosing = (line: string) => /^[)\]}]/.test(line)

/**
 * The name of the function that a line of the source is in. A build gives functions new names, and they change with every build.
 * Goes up from the line to the first function that is less indented, so it needs no parser for every kind of file that Next.js can build.
 */
export function functionAround(source: string[], line: number) {
  let indent = Number.POSITIVE_INFINITY
  for (let index = line; index >= 0; index--) {
    const text = source[index]?.trim()
    if (!text || indentOf(source[index]!) >= indent) continue
    const name = nameIn(text)
    if (name) return name
    indent = indentOf(source[index]!) + (isClosing(text) ? 1 : 0)
    if (indent === 0) return undefined
  }
  return undefined
}
