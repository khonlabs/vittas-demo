import type { StackFrame } from '@vittas/contracts'

/**
 * `at Shop.OrderService.Place(NewOrder order) in /src/Orders/OrderService.cs:line 41`. The place is only there for code
 * whose symbols are next to it, which is what a build of the app has and most packages leave out.
 */
const FRAME = /^\s*at (?<call>[^\s()]+)\((?<values>[^():]*)\)(?: in (?<file>.+):line (?<line>\d+))?\s*$/

/** What Java has in place of a file. Everything else that has a space there is the type and the name of a value. */
const JAVA = /^(?:Unknown Source|Native Method)$/

/** Those of .NET and of what backends usually have. The build of a package that has symbols says that it was at `/_/`. */
const LIBRARY = new RegExp(
  `^(?:${[
    String.raw`(?:System|Microsoft|Interop|Internal|Windows|KhonLabs\.VittasSdk|OpenTelemetry|Grpc|Google|Azure|Amazon)`,
    String.raw`(?:Npgsql|MySql|MySqlConnector|MongoDB|StackExchange|Oracle|Dapper|NHibernate|LinqToDB|Marten)`,
    String.raw`(?:RabbitMQ|MassTransit|Confluent|NServiceBus|Rebus|Wolverine|Quartz|Hangfire|MediatR|AutoMapper)`,
    String.raw`(?:FluentValidation|Newtonsoft|Serilog|NLog|Polly|Refit|RestSharp|FastEndpoints|HotChocolate|Autofac)`,
    String.raw`(?:Castle|Stripe|Twilio|SendGrid|Swashbuckle|NSwag|Scalar|Xunit|NUnit)`,
  ].join('|')})\\.`,
)

/**
 * The compiler moves a lambda, a function inside another one and what comes after an `await` into classes of its own, as
 * in `Shop.Orders.<>c__DisplayClass4_0.<Place>b__2`. Their numbers change when code around them does.
 */
function partsOf(call: string) {
  const inside = />g__(\w+)\|/.exec(call)?.[1]
  const written = /<(\w[^<>]*)>/.exec(call)?.[1]
  const plain = call.replace(/\[.*$/, '').split('.<')[0]!.replaceAll(/`\d+/g, '')
  const names = plain.split(/(?<!\.)\.(?=.)/)
  const method = inside ?? written ?? names.pop() ?? plain
  const isLambda = inside === undefined && />b__/.test(call)
  return { type: names, method: isLambda ? `${method}.<anonymous>` : method }
}

/** The folder of the build machine says nothing, and is another one in the next build */
const relativeFile = (file: string) =>
  file.replaceAll('\\', '/').split('/').filter(Boolean).slice(-2).join('/')

function frameOf(groups: Record<string, string>): StackFrame & { isLibrary: boolean } {
  const { call = '', file, line } = groups
  const { type, method } = partsOf(call)
  return {
    fn: [type.at(-1), method].filter(Boolean).join('.'),
    file: file ? relativeFile(file) : type.join('.'),
    line: Number(line ?? 0),
    inApp: file !== undefined,
    // Functions that .NET makes at runtime have no class
    isLibrary: type.length === 0 || LIBRARY.test(call) || (file?.startsWith('/_/') ?? false),
  }
}

/** .NET prints the exception that caused the others first, and so does the SDK. */
export function dotnetFrames(stacktrace: string): StackFrame[] {
  const found = stacktrace.split('\n').flatMap((line) => {
    const groups = FRAME.exec(line)?.groups
    return groups ? [groups] : []
  })
  const isDotnet = found.some(
    ({ file, values = '' }) =>
      file !== undefined || values === '' || (values.includes(' ') && !JAVA.test(values)),
  )
  if (!isDotnet) return []
  const frames = found.map(frameOf)
  // An app that was built without symbols has no files at all
  const hasFiles = frames.some(({ inApp, isLibrary }) => inApp && !isLibrary)
  return frames.map(({ isLibrary, ...frame }) => ({
    ...frame,
    inApp: !isLibrary && (frame.inApp || !hasFiles),
  }))
}
