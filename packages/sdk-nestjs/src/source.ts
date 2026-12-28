import { type AnyFunction, originalOf } from '@vittas/sdk'

const sourceOf = (fn: AnyFunction) => Function.prototype.toString.call(originalOf(fn))

const natives = new WeakMap<AnyFunction, boolean>()

/** Functions and classes of the language itself, and functions from `bind()` */
export function isNative(fn: AnyFunction) {
  let native = natives.get(fn)
  if (native === undefined) {
    native = /\{\s*\[native code\]\s*\}\s*$/.test(sourceOf(fn))
    natives.set(fn, native)
  }
  return native
}

/** A class that an object keeps, such as the entity of a TypeORM repository. Compiled to an old target it is a function with a capital letter. */
export const isClass = (fn: AnyFunction) =>
  Object.hasOwn(fn, 'prototype') && (/^class\b/.test(sourceOf(fn)) || /^[A-Z]/.test(fn.name))

/** Everything written in a class and its parents, or in a function. In code compiled to an old target, methods are outside the constructor. */
function textOf(fn: AnyFunction): string {
  const own = sourceOf(fn)
  const methods = own.startsWith('class')
    ? []
    : Object.values(Object.getOwnPropertyDescriptors(fn.prototype ?? {}))
        .map(({ value }) => value)
        .filter((value) => typeof value === 'function' && value !== fn)
        .map(sourceOf)
  const parent = Object.getPrototypeOf(fn)
  const inherited = typeof parent === 'function' && !isNative(parent) ? textOf(parent) : ''
  return [own, ...methods, inherited].join('\n')
}

/** Only those at the start of a line, because `//` can also be in a text */
const COMMENT = /^\s*(?:\/\/.*|\/\*[^]*?\*\/)/gm

/** What follows a function that is used as a value: it is neither called nor set */
const AS_VALUE = String.raw`(?!\s*(?:\?\.\s*)?\(|\s*=[^=])`
/** `this.send` or `feed.send`. `this.send.bind(this)` makes another function. */
const READ = new RegExp(String.raw`\.([\w$]+)(?![\w$]|\s*\.\s*(?:bind|call|apply)\()${AS_VALUE}`, 'g')
/** `this['send']` */
const READ_AS_TEXT = new RegExp(String.raw`[\w$)\]]\[\s*(['"${'`'}])([\w$]+)\1\s*\]${AS_VALUE}`, 'g')
/** `const { send, close: end } = this` */
const TAKEN_OUT = /\{([^{}]*)\}\s*=(?![=>])/g
/** `feed[name]`, which can be any name that is a text in the same code */
const READ_BY_NAME = new RegExp(String.raw`[\w$)\]]\[[A-Za-z_$][\w$.]*\]${AS_VALUE}`)
const TEXT = /(['"`])([\w$]+)\1/g

const namesIn = (text: string, pattern: RegExp, group: number) =>
  [...text.matchAll(pattern)].map((match) => match[group]!)

const findKept = (text: string) =>
  new Set([
    ...namesIn(text, READ, 1),
    ...namesIn(text, READ_AS_TEXT, 2),
    ...namesIn(text, TAKEN_OUT, 1).flatMap((names) => names.match(/[\w$]+/g) ?? []),
    ...(READ_BY_NAME.test(text) ? namesIn(text, TEXT, 2) : []),
  ])

/** `this[name]`, where the name can come from anywhere, and `for (const name in this)` */
const READS_ANY = new RegExp(
  String.raw`\bthis\s*(?:\?\.\s*)?\[(?!\s*(['"${'`'}])[\w$]+\1\s*\])[^\]]*\]${AS_VALUE}|\bin\s+this\b`,
)
/** `this` as a value of its own, as in `bus.register(this)` */
const THIS_AS_VALUE = /(?:[([,=:?&|{;]|\.{3}|=>|\breturn\b|\bawait\b|\byield\b)\s*this\s*(?=[)\],;}:&|]|$)/m
/** What compilers write around the fields and decorators of a class */
const HELPER = [
  String.raw`\bObject\.definePropert(?:y|ies)`,
  // TypeScript and esbuild
  String.raw`\b__(?:name|publicField|private(?:Add|Get|Set|Method)|classPrivateField(?:Get|Set|In)|esDecorate|runInitializers)`,
  // Babel and SWC
  String.raw`\b_(?:defineProperty|define_property|class(?:CallCheck|_call_check|Private\w*|_private_\w*))`,
]
/** Those that hand `this` to nobody. The other one is `this.send.bind(this)`. */
const THIS_FOR_ITSELF = new RegExp(
  String.raw`(?:\b(?:this|super)\.[\w$.#]+\??\.(?:bind|call|apply)|${HELPER.join('|')})\(\s*this\b`,
  'g',
)

/** `Object.hasOwn(Object.getPrototypeOf(this), 'afterSave')` */
const LOOKS_FOR_OWN = /\bhasOwn|\bgetOwnProperty|\bownKeys\b/
const LOOKS_AT_CLASS = /\bgetPrototypeOf\b|\.prototype\b|\bnew\.target\b|\b__proto__\b/

type Source = {
  text: string
  /** Functions that were looked up in `text`, by their own source, because an object of a request is made again and again */
  written: Map<string, boolean>
  kept: Set<string>
  readsAny: boolean
  isHandedOut: boolean
  looksForOwn: boolean
}

const sources = new WeakMap<AnyFunction, Source>()

function read(code: AnyFunction) {
  let source = sources.get(code)
  if (!source) {
    const text = textOf(code)
    const statements = text.replace(COMMENT, '')
    const readsAny = READS_ANY.test(statements)
    source = {
      text,
      written: new Map(),
      kept: findKept(statements),
      readsAny,
      isHandedOut: readsAny || THIS_AS_VALUE.test(statements.replace(THIS_FOR_ITSELF, '')),
      looksForOwn: LOOKS_FOR_OWN.test(statements) && LOOKS_AT_CLASS.test(statements),
    }
    sources.set(code, source)
  }
  return source
}

/** A function that the class writes itself, and not one that it was given or got from a library */
export function isWrittenIn(type: AnyFunction, fn: AnyFunction) {
  const { text, written } = read(type)
  const own = sourceOf(fn)
  const isWritten = written.get(own) ?? text.includes(own)
  written.set(own, isWritten)
  return isWritten
}

/**
 * Whether this code uses a method of that name as a value, as in `emitter.on('paid', this.send)`, and does not only call it.
 * It may have done so before the method was replaced, and `emitter.off('paid', this.send)` needs the same function again.
 */
export function isKeptBy(code: AnyFunction, name: string) {
  const { kept, readsAny } = read(code)
  return readsAny || kept.has(name)
}

/** Whether an object of this class gives itself to others, who may then keep any of its functions */
export const isHandedOutBy = (type: AnyFunction) => read(type).isHandedOut

/** Whether the code of a class or its parents asks which methods a class writes itself */
export const looksForOwnMethods = (type: AnyFunction) => read(type).looksForOwn
