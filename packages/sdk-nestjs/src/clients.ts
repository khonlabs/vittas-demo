import { SpanKind } from '@opentelemetry/api'
import {
  type AnyFunction,
  replaceMethod,
  sendContext,
  startStep,
  traceFunction,
  wrapFunction,
} from '@vittas/sdk'
import { isObservable } from 'rxjs'
import { nameOfSubject } from './names'
import { traceSubscription } from './observable'
import { loadOptional } from './optional'

const CLIENT = 'ClientProxy'

type Packet = { metadata?: Record<string, string> }
type GrpcClient = { onDispatchHook?: () => void }

/** `send` waits for an answer, and starts again for every subscriber */
const traceSend = (send: AnyFunction) =>
  wrapFunction(send, (call, [pattern]) =>
    traceSubscription(
      () =>
        startStep({
          name: `send ${nameOfSubject(pattern)}`,
          layer: 'external',
          native: CLIENT,
          kind: SpanKind.CLIENT,
        }),
      call(),
    ),
  )

/** `emit` starts right away, whether or not anyone subscribes, and nobody waits for the handler */
const traceEmit = (emit: AnyFunction) =>
  traceFunction(
    emit,
    ([pattern]) =>
      startStep({
        name: `emit ${nameOfSubject(pattern)}`,
        layer: 'external',
        native: CLIENT,
        kind: SpanKind.PRODUCER,
      }),
    (step, sent) => {
      if (isObservable(sent))
        sent.subscribe({ error: (error) => step.end(error), complete: () => step.end() })
      return sent
    },
  )

/** What the app set itself stays. NestJS carries the rest in the way of each transport, such as headers. */
const linkPacket = (createPacket: AnyFunction) =>
  wrapFunction(createPacket, (call) => {
    const packet: Packet = call()
    const sent = sendContext()
    if (Object.keys(sent).length) packet.metadata = { ...sent, ...packet.metadata }
    return packet
  })

/** gRPC has a method for every method of the service instead of `send`, and only makes a packet when there is a hook */
const traceGrpcMethod = (createMethod: AnyFunction) =>
  wrapFunction(createMethod, (call, [client, method], self) => {
    const proxy = self as GrpcClient
    proxy.onDispatchHook ??= () => {}
    const path = String(client[method]?.path ?? method).replace(/^\//, '')
    return wrapFunction(call(), (request) =>
      traceSubscription(
        () =>
          startStep({ name: `send ${path}`, layer: 'external', native: 'ClientGrpc', kind: SpanKind.CLIENT }),
        request(),
      ),
    )
  })

/** Messages to other services, which continue the trace there. NestJS before 12.0.4 cannot carry it, so the other side gets its own trace. */
export function traceClients() {
  const base = loadOptional<{ ClientProxy: { prototype: object } }>(
    '@nestjs/microservices/client/client-proxy.js',
  )
  if (!base) return
  const { prototype } = base.ClientProxy
  replaceMethod(prototype, 'send', traceSend)
  replaceMethod(prototype, 'emit', traceEmit)
  if ('setOnDispatchHook' in prototype) replaceMethod(prototype, 'createPacket', linkPacket)
  const kafka = loadOptional<{ ClientKafka: { prototype: object } }>(
    '@nestjs/microservices/client/client-kafka.js',
  )
  if (kafka) replaceMethod(kafka.ClientKafka.prototype, 'emitBatch', traceEmit)
  const grpc = loadOptional<{ ClientGrpcProxy: { prototype: object } }>(
    '@nestjs/microservices/client/client-grpc.js',
  )
  if (grpc) replaceMethod(grpc.ClientGrpcProxy.prototype, 'createServiceMethod', traceGrpcMethod)
}
