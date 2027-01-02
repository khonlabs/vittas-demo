import { join } from 'node:path'
import { parse } from '@babel/parser'
import { Glob } from 'bun'

/** Fixed text, a value, or the message of another error that is passed on */
export type Part = { text: string } | 'value' | 'message'
/** One `throw` in real code */
export type Throw = { file: string; fn: string; line: number; type: string; parts: Part[] }

type Node = { type: string; loc: { start: { line: number } }; [key: string]: unknown }
const isNode = (value: unknown): value is Node =>
  typeof value === 'object' && value !== null && typeof (value as Node).type === 'string'
const nodesIn = (value: unknown) => (Array.isArray(value) ? value : [value]).filter(isNode)

/** What a variable, a property or a call is called, as in `error.message` and `fields.join()` */
function nameOf(node: Node): string {
  const [inner] = nodesIn(node.property ?? node.callee ?? node.left)
  if (inner) return nameOf(inner)
  return typeof node.name === 'string' ? node.name : ''
}
const PASSED_ON =
  /^(?:e|err|cause|reason|msg|details?|stderr|output|.*(?:error|exception|message|reason|details?))$/i

const fixed = (text: unknown): Part[] => (typeof text === 'string' && text ? [{ text }] : [])

function partsOf(node: Node): Part[] {
  if (node.type === 'StringLiteral') return fixed(node.value)
  if (node.type === 'TemplateLiteral') {
    const values = nodesIn(node.expressions)
    return nodesIn(node.quasis).flatMap((quasi, i) => [
      ...fixed((quasi.value as { cooked: string }).cooked),
      ...(values[i] ? partsOf(values[i]) : []),
    ])
  }
  if (node.type === 'BinaryExpression' && node.operator === '+')
    return [...nodesIn(node.left), ...nodesIn(node.right)].flatMap(partsOf)
  return [PASSED_ON.test(nameOf(node)) ? 'message' : 'value']
}

/** The function that a node starts. A method or a variable names the function that it holds. */
function functionIn(node: Node) {
  const [key] = nodesIn(node.key ?? node.id)
  const isNamed = /Function|Method|^VariableDeclarator$/.test(node.type)
  return isNamed && key ? nameOf(key) : ''
}

function throwsIn(source: string, file: string) {
  const found: Throw[] = []
  const visit = (node: Node, around: string) => {
    const fn = functionIn(node) || around
    const [thrown] = node.type === 'ThrowStatement' ? nodesIn(node.argument) : []
    const [message] = thrown ? nodesIn(thrown.arguments) : []
    const parts = message ? partsOf(message) : []
    if (thrown && parts.some((part) => typeof part === 'object'))
      found.push({ file, fn, line: node.loc.start.line, type: nameOf(thrown), parts })
    for (const child of Object.values(node).flatMap(nodesIn)) visit(child, fn)
  }
  visit(parse(source, { sourceType: 'unambiguous', errorRecovery: true }).program as unknown as Node, '')
  return found
}

/** Tests and minified code have no messages that a person reads */
const LEFT_OUT = /\/(?:tests?|umd)\/|\.min\./
const isMinified = (source: string) => source.length / source.split('\n').length > 200

/** Every `throw` with a message in the packages that Vittas installs, which hundreds of authors wrote */
export async function thrownByPackages(root: string) {
  const found = new Map<string, Throw[]>()
  const folder = join(root, 'node_modules/.bun')
  for await (const file of new Glob('*/node_modules/**/*.{js,mjs,cjs}').scan({ cwd: folder, dot: true })) {
    if (LEFT_OUT.test(file)) continue
    const source = await Bun.file(join(folder, file)).text()
    if (!source.includes('throw new') || source.length > 1_000_000 || isMinified(source)) continue
    try {
      const own = throwsIn(source, file)
      // Packages have the same code as ESM and as CommonJS, and some are installed in two versions
      found.set(own.map(({ type, parts }) => `${type} ${JSON.stringify(parts)}`).join('\n'), own)
    } catch {
      // Code in another language than JavaScript, such as templates
    }
  }
  return [...found.values()].flat()
}
