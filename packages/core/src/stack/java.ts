import type { StackFrame } from '@vittas/contracts'

/**
 * `at java.base/java.lang.Thread.run(Thread.java:1583)`. The class loader or module at the start does not matter, and
 * code that was made at runtime has no line.
 */
const FRAME =
  /^\s*at (?:[^\s/(]*\/{1,2}){0,2}(?<type>[^\s/(]+)\.(?<method>[^\s/(.]+)\((?<file>[^():]+)(?::(?<line>\d+))?\)/

/** Where a stack trace of one of the exceptions starts. Those that were suppressed, and their causes, are indented. */
const SECTION = /^(?<indent>\s*)(?:Caused by|Suppressed): /

/**
 * Nothing in a frame says that its class comes from a library, so these are the packages of Java and of what backends
 * usually have. The SDK of OpenTelemetry for PHP writes its stack traces like Java, so its libraries are here too.
 */
const LIBRARY = new RegExp(
  `^(?:${[
    String.raw`(?:java|javax|jakarta|jdk|sun|com\.sun|kotlin|kotlinx|scala|groovy|lombok)`,
    String.raw`org\.(?:springframework|apache|eclipse|hibernate|jboss|aspectj|slf4j|postgresql|mariadb|h2|hsqldb)`,
    String.raw`org\.(?:mongodb|jooq|mybatis|flywaydb|quartz|redisson|reactivestreams|thymeleaf|codehaus|glassfish|junit)`,
    String.raw`com\.(?:fasterxml|zaxxer|mysql|mongodb|rabbitmq|microsoft|github\.benmanes|querydsl|squareup|netflix)`,
    String.raw`com\.google\.(?:common|gson|protobuf|inject|cloud|api|auth|firebase)`,
    String.raw`com\.(?:amazonaws|stripe|twilio|auth0|nimbusds|datastax|couchbase|clickhouse)`,
    String.raw`io\.(?:netty|lettuce|micrometer|opentelemetry|grpc|undertow|jsonwebtoken|projectreactor|r2dbc|vertx)`,
    String.raw`io\.(?:github\.khonlabs\.vittas|github\.resilience4j|github\.bucket4j|awspring|minio|sentry)`,
    String.raw`(?:reactor|graphql|oracle|feign|okhttp3|okio|retrofit2|redis\.clients|tools\.jackson|rx|io\.reactivex)`,
    String.raw`(?:ch\.qos\.logback|net\.bytebuddy|net\.sf|software\.amazon|liquibase|freemarker)`,
    String.raw`(?:Illuminate|Laravel|Livewire|Symfony|Doctrine|GuzzleHttp|Psr|Monolog|League|Carbon|Predis|OpenTelemetry)`,
  ].join('|')})\\.`,
)

/** The number of a lambda, an anonymous class or a proxy changes when code around it does */
const nameOf = (type: string, method: string) => {
  const className = type
    .slice(type.lastIndexOf('.') + 1)
    .replace(/\$\$.*$/, '')
    .replace(/(?:\$\d+)+(?=\$|$)/g, '')
    .replaceAll('$', '.')
  const around = /^lambda\$(.+?)\$\d+$/.exec(method)?.[1] ?? /^(.+)\$lambda\$\d+$/.exec(method)?.[1]
  return around ? `${className}.${around}.<anonymous>` : `${className}.${method.replace(/\$\d+$/, '')}`
}

function frameOf(line: string): StackFrame | null {
  const groups = FRAME.exec(line)?.groups
  if (!groups?.type || !groups.method || !groups.file) return null
  const folder = groups.type.split('.').slice(0, -1).join('/')
  return {
    fn: nameOf(groups.type, groups.method),
    // Java only names the file, and the package says where it is
    file: folder ? `${folder}/${groups.file}` : groups.file,
    line: Number(groups.line ?? 0),
    inApp: groups.line !== undefined && !LIBRARY.test(groups.type),
  }
}

/** Java prints the exception that was caught last first, but the one that caused it says where it happened. */
export function javaFrames(stacktrace: string): StackFrame[] {
  const sections: StackFrame[][] = [[]]
  let isSuppressed = false
  for (const line of stacktrace.split('\n')) {
    const section = SECTION.exec(line)
    if (section) {
      isSuppressed = section.groups?.indent !== ''
      if (!isSuppressed) sections.unshift([])
      continue
    }
    const frame = isSuppressed ? null : frameOf(line)
    if (frame) sections[0]?.push(frame)
  }
  return sections.flat()
}
