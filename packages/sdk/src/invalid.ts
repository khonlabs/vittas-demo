/** What validators say about one field. Each of them has its own names for the same things. */
type Problem = {
  /** Zod, Valibot, Joi, Yup and express-openapi-validator */
  path?: unknown
  /** Ajv, which Fastify uses */
  instancePath?: string
  keyword?: string
  params?: { missingProperty?: string; type?: string }
  /** Zod and Valibot */
  expected?: unknown
  code?: unknown
  /** Valibot, Joi and Yup */
  type?: unknown
  /** express-openapi-validator */
  errorCode?: string
}

/** Enough to see what is wrong, even when every item of a long list is */
const MAX_FIELDS = 20

/** Rules about names that the schema does not know. Such a name comes from the caller. */
const UNDECLARED =
  /^(?:unrecognized_keys|object\.unknown|additionalProperties|unevaluatedProperties|noUnknown)/

/** Where each library keeps its list: Zod and Valibot, Joi, Yup, and Fastify */
const LISTS = ['issues', 'details', 'inner', 'validation']

/** Positions in a list and keys of a map are not names of fields */
const isFieldName = (key: string) => /^[A-Za-z_]\w*$/.test(key)

const keyOf = (part: unknown) =>
  String(typeof part === 'object' && part !== null && 'key' in part ? part.key : part)

function keysOf({ path, instancePath, params }: Problem) {
  const missing = params?.missingProperty ? [params.missingProperty] : []
  if (instancePath !== undefined) return [...instancePath.split('/').slice(1), ...missing]
  if (Array.isArray(path)) return path.map(keyOf)
  // `items[0].price` in Yup and `/body/price` in express-openapi-validator
  return typeof path === 'string' ? path.split(/[/.[\]]+/).filter(Boolean) : []
}

function ruleOf({ keyword, params, expected, code, type, errorCode }: Problem) {
  const wanted = keyword === 'type' ? params?.type : keyword ? undefined : expected
  if (typeof wanted === 'string') return `Expected ${wanted}`
  return [keyword, errorCode?.replace('.openapi.validation', ''), code, type].find(
    (rule) => typeof rule === 'string',
  )
}

function describeProblem(problem: Problem, part: string | undefined) {
  const names = keysOf(problem).map((key) => (isFieldName(key) ? key : '*'))
  const rule = ruleOf(problem)
  const isUndeclared = rule !== undefined && UNDECLARED.test(rule)
  // Joi and express-openapi-validator add the unknown name to the path
  if (isUndeclared && problem.path !== undefined && rule !== 'unrecognized_keys') names.pop()
  const field = [part, ...names].filter(Boolean).join('.')
  if (isUndeclared) return field ? `${field}: undeclared field` : 'undeclared field'
  return [field, rule].filter(Boolean).join(': ')
}

const isProblems = (value: unknown): value is Problem[] =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.every(
    (each) => typeof each === 'object' && each !== null && ('path' in each || 'instancePath' in each),
  )

type Read = (field: string) => unknown

/** What GraphQL and others did not get done is called `errors` too, with a path that has nothing to do with input */
function openApiProblems(read: Read) {
  const errors = read('errors')
  return isProblems(errors) && errors.every(({ errorCode }) => typeof errorCode === 'string')
    ? errors
    : undefined
}

/** Yup stops at the first problem, and then the error is the problem itself */
function onlyProblem(read: Read): Problem[] | undefined {
  const inner = read('inner')
  const isOnly = read('name') === 'ValidationError' && Array.isArray(inner) && inner.length === 0
  return isOnly ? [{ path: read('path'), type: read('type') }] : undefined
}

/**
 * The fields that a validator did not accept and the rules they broke, such as `amount: Expected number`, from the error it made.
 * Never the value, and not the message either, because an app can write the value into it. `read` gives a field of the error.
 */
export function invalidFields(read: Read): string | undefined {
  const problems = LISTS.map(read).find(isProblems) ?? openApiProblems(read) ?? onlyProblem(read)
  if (!problems) return undefined
  // Fastify says which part of the request it checked
  const context = read('validationContext')
  const part = typeof context === 'string' ? context : undefined
  const fields = new Set(problems.map((problem) => describeProblem(problem, part)))
  return [...fields].filter(Boolean).slice(0, MAX_FIELDS).join('\n') || undefined
}
