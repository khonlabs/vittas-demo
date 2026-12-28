import { type DescMessage, fromBinary, type MessageShape } from '@bufbuild/protobuf'
import { BinaryReader, WireType } from '@bufbuild/protobuf/wire'
import { HTTPError } from 'elysia'
import type { Attributes } from './attributes'
import type { OtlpFormat } from './response'

export class MalformedPayload extends HTTPError.id('malformed-payload', 400) {}
/** OTLP exporters don't send it again, so this is only for what no app sends by itself */
export class TooLarge extends HTTPError.id('too-large', 413) {}

/** What one request may have: spans, their exceptions, logs, data points and the apps they come from. SDKs send up to 2,048, and a Collector around 8,192. */
const MAX_ITEMS = 50_000
/**
 * Messages in one request, whatever they mean: spans, attributes, values. An empty one takes two bytes and becomes an
 * object a hundred times that size, so a limit in bytes alone would let one request take gigabytes.
 */
const MAX_MESSAGES = 1_000_000

/** What one app or process sent, the same shape from protobuf and JSON */
export type FromResource<Item> = { resource: Attributes; items: Item[] }
/** Converted one by one, so a request with too many stops at the limit */
type Unread<Item> = IteratorObject<{ resource: Attributes; items: IteratorObject<Item> }>

export const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex')

/** Fields that nobody reads would be kept too, and each takes a hundred times the memory of what was sent */
const READ_OPTIONS = { readUnknownFields: false }

/** Counts the messages without creating any. Stops soon after the limit. */
function countMessages(schema: DescMessage, reader: BinaryReader, end: number, before = 0) {
  let count = before
  while (reader.pos < end && count <= MAX_MESSAGES) {
    const [number, wireType] = reader.tag()
    const { message } = schema.fields.find((field) => field.number === number) ?? {}
    if (message && wireType === WireType.LengthDelimited) {
      const length = reader.uint32()
      count = countMessages(message, reader, reader.pos + length, count + 1)
    } else reader.skip(wireType, number)
  }
  return count
}

const OPENING_BRACE = 0x7b
const OPENING_BRACKET = 0x5b

function countObjectsAndLists(json: Uint8Array) {
  let count = 0
  for (let index = 0; index < json.length; index++)
    if (json[index] === OPENING_BRACE || json[index] === OPENING_BRACKET) count++
  return count
}

function refuseTooManyMessages(schema: DescMessage, body: Uint8Array, format: OtlpFormat) {
  // Each takes at least two bytes, so usual requests need no counting
  if (body.length <= MAX_MESSAGES * 2) return
  const count =
    format === 'json'
      ? countObjectsAndLists(body)
      : countMessages(schema, new BinaryReader(body), body.length)
  if (count > MAX_MESSAGES) throw new TooLarge('One request has too many parts')
}

/** Reads one kind of OTLP request in both formats */
export const decoder =
  <Schema extends DescMessage, Json, Item>(
    schema: Schema,
    fromProtobuf: (request: MessageShape<Schema>) => Unread<Item>,
    fromJson: (request: Json) => Unread<Item>,
    /** How many items one counts as */
    sizeOf: (item: Item) => number = () => 1,
  ) =>
  (body: Uint8Array, format: OtlpFormat): FromResource<Item>[] => {
    try {
      refuseTooManyMessages(schema, body, format)
      const sent =
        format === 'json'
          ? fromJson(JSON.parse(new TextDecoder().decode(body)))
          : fromProtobuf(fromBinary(schema, body, READ_OPTIONS))
      let left = MAX_ITEMS
      const count = (size: number) => {
        left -= size
        if (left < 0) throw new TooLarge(`One request can have ${MAX_ITEMS} items`)
      }
      return Array.from(sent, ({ resource, items }) => {
        count(1)
        const read: Item[] = []
        for (const item of items) {
          count(sizeOf(item))
          read.push(item)
        }
        return { resource, items: read }
      })
    } catch (cause) {
      if (cause instanceof TooLarge) throw cause
      throw new MalformedPayload('Cannot read the OTLP data', { cause })
    }
  }
