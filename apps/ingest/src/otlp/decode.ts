import { type DescMessage, fromBinary, type MessageShape } from '@bufbuild/protobuf'
import { HTTPError } from 'elysia'
import type { Attributes } from './attributes'
import type { OtlpFormat } from './response'

export class MalformedPayload extends HTTPError.id('malformed-payload', 400) {}

/** What one app or process sent, the same shape from protobuf and JSON */
export type FromResource<Item> = { resource: Attributes; items: Item[] }

export const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex')

/** Reads one kind of OTLP request in both formats */
export const decoder =
  <Schema extends DescMessage, Json, Item>(
    schema: Schema,
    fromProtobuf: (request: MessageShape<Schema>) => FromResource<Item>[],
    fromJson: (request: Json) => FromResource<Item>[],
  ) =>
  (body: Uint8Array, format: OtlpFormat) => {
    try {
      return format === 'json'
        ? fromJson(JSON.parse(new TextDecoder().decode(body)))
        : fromProtobuf(fromBinary(schema, body))
    } catch (cause) {
      throw new MalformedPayload('Cannot read the OTLP data', { cause })
    }
  }
