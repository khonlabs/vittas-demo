import { ExternalExceptionsHandler } from '@nestjs/core/exceptions/external-exceptions-handler.js'
import { ExternalContextCreator } from '@nestjs/core/helpers/external-context-creator.js'
import { SpanKind } from '@opentelemetry/api'
import {
  type AnyFunction,
  type Carrier,
  isLongAgo,
  originalOf,
  receiveContext,
  replaceMethod,
  safely,
  startJob,
  startStep,
  statusInJob,
  traceFunction,
  wrapFunction,
} from '@vittas/sdk'
import { type Class, traceExceptions } from './exceptions'
import { traceResolver } from './graphql'
import { GRPC_STREAMS } from './grpc'
import { traceHandler } from './handlers'
import { messageKind, METADATA } from './metadata'
import { traceMethod } from './methods'
import { nameOf, nameOfPattern } from './names'
import { endWithReply } from './observable'
import { loadOptional } from './optional'

/** NestJS builds one function per handler that runs its guards, interceptors, pipes and filters. `wrap` replaces that function. */
const wrapCreated = <Args extends unknown[]>(
  creator: Class,
  wrap: (run: AnyFunction, args: Args) => AnyFunction,
  prepare: (args: Args) => Args,
) =>
  replaceMethod(creator.prototype, 'create', (create) =>
    wrapFunction(create, (call, args) => {
      const run = call(safely(() => prepare(args as Args)) ?? args)
      return safely(() => wrap(run, args as Args)) ?? run
    }),
  )

/** The arguments of `create` for microservices and gateways */
type MessageHandler = [instance: object, handler: AnyFunction, module: string, method: string, ...unknown[]]

/** The job starts before the guards, and the handler is a step inside it */
const withHandlerStep =
  (kindOf: (handler: AnyFunction) => string) =>
  ([instance, handler, module, method, ...rest]: MessageHandler): MessageHandler => [
    instance,
    traceHandler(instance, method, handler, kindOf(handler)),
    module,
    method,
    ...rest,
  ]

/** What NestJS calls the transport in the class of its context, and what OpenTelemetry calls it */
const SYSTEMS: Record<string, string> = {
  KafkaContext: 'kafka',
  MqttContext: 'mqtt',
  NatsContext: 'nats',
  RedisContext: 'redis',
  RmqContext: 'rabbitmq',
}

type MessageContext = {
  getMetadata?: () => Carrier
  getMap?: () => Carrier
  getMessage?: () => { timestamp?: string }
}

/** Only gRPC passes its own metadata here instead of a context, and older versions of NestJS have none */
function senderOf(context: MessageContext | undefined) {
  // Kafka keeps messages, and a consumer that was away reads them all later
  const sentAt = context?.getMessage?.()?.timestamp
  if (sentAt && isLongAgo(Number(sentAt))) return undefined
  return receiveContext(context?.getMetadata?.() ?? context?.getMap?.())
}

function traceMicroservices() {
  const contexts = loadOptional<{ RpcContextCreator: Class }>(
    '@nestjs/microservices/context/rpc-context-creator.js',
  )
  const exceptions = loadOptional<{ RpcExceptionsHandler: Class }>(
    '@nestjs/microservices/exceptions/rpc-exceptions-handler.js',
  )
  if (!contexts || !exceptions) return
  traceExceptions(exceptions.RpcExceptionsHandler, 'handle', statusInJob)
  const trace = (run: AnyFunction, [, handler]: MessageHandler) => {
    const patterns = [Reflect.getMetadata(METADATA.message, handler)].flat()
    const name = nameOfPattern(patterns)
    const native = messageKind(handler)
    const kind = native === '@MessagePattern' ? SpanKind.SERVER : SpanKind.CONSUMER
    const start = (context: MessageContext | undefined) => {
      const system = context ? SYSTEMS[nameOf(context)] : undefined
      const attributes = system
        ? { 'messaging.system': system, 'messaging.destination.name': name }
        : undefined
      return startJob({ name, native, kind, attributes, parent: senderOf(context) })
    }
    const traceStream = GRPC_STREAMS[patterns[0]?.streaming]
    return traceStream?.(run, start) ?? traceFunction(run, ([, context]) => start(context), endWithReply)
  }
  wrapCreated(contexts.RpcContextCreator, trace, withHandlerStep(messageKind))
}

function traceGateways() {
  const contexts = loadOptional<{ WsContextCreator: Class }>(
    '@nestjs/websockets/context/ws-context-creator.js',
  )
  const exceptions = loadOptional<{ WsExceptionsHandler: Class }>(
    '@nestjs/websockets/exceptions/ws-exceptions-handler.js',
  )
  if (!contexts || !exceptions) return
  traceExceptions(exceptions.WsExceptionsHandler, 'handle', statusInJob)
  const native = '@SubscribeMessage'
  const trace = (run: AnyFunction, [gateway, handler]: MessageHandler) => {
    const { namespace } = Reflect.getMetadata(METADATA.gatewayOptions, gateway.constructor) ?? {}
    const event = nameOfPattern(Reflect.getMetadata(METADATA.gatewayMessage, handler))
    const name = ['WS', namespace, event].filter(Boolean).join(' ')
    return traceFunction(run, () => startJob({ name, native }), endWithReply)
  }
  wrapCreated(
    contexts.WsContextCreator,
    trace,
    withHandlerStep(() => native),
  )
}

/** The arguments of `ExternalContextCreator.create` */
type ExternalHandler = [
  instance: object,
  handler: AnyFunction,
  method: string,
  metadataKey: unknown,
  paramsFactory: unknown,
  contextId: unknown,
  inquirerId: unknown,
  options?: { filters?: boolean },
  type?: string,
]

/** The step made around the guards has the name of the handler, so the handler does not need a second one */
const withoutHandlerStep = ([instance, handler, ...rest]: ExternalHandler): ExternalHandler => [
  instance,
  originalOf(handler),
  ...rest,
]

/** GraphQL and packages outside NestJS, such as those for RabbitMQ or Telegram, run their handlers through this class */
function traceExternalHandlers() {
  traceExceptions(ExternalExceptionsHandler, 'next')
  const trace = (run: AnyFunction, args: ExternalHandler) => {
    const [instance, handler, method, , , , , options, type = 'external'] = args
    const name = `${nameOf(instance)}.${method}`
    if (type === 'graphql') {
      return traceResolver({ run, handler, name, hasFilters: options?.filters ?? true })
    }
    const native = `${type} handler`
    return traceMethod(run, () => startStep({ name, layer: 'handler', native }) ?? startJob({ name, native }))
  }
  wrapCreated(ExternalContextCreator, trace, withoutHandlerStep)
}

/** Work that does not come from an HTTP route. Every message gets a trace that starts before its guards run. */
export function traceMessages() {
  traceExternalHandlers()
  traceMicroservices()
  traceGateways()
}
