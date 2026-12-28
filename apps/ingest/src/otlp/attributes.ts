import type { DescEnum } from '@bufbuild/protobuf'
import type { AnyValue, KeyValue } from './gen/opentelemetry/proto/common/v1/common_pb'

/** Attributes of any OTLP message. Every value becomes text, whichever type it was sent as. */
export type Attributes = Record<string, string>

/** The limit that SDKs of OpenTelemetry have for the attributes and for the events of a span. More is broken data. */
export const MAX_PER_ITEM = 128

/** A value as JSON has it, with everything inside it */
type Plain = string | number | boolean | null | Plain[] | { [key: string]: Plain }

const textOf = (value: Plain) => {
  if (value === null) return ''
  return typeof value === 'object' ? JSON.stringify(value) : String(value)
}

/** Text when a number would change it */
function integer(value: bigint | number | string) {
  const number = Number(value)
  return Number.isSafeInteger(number) ? number : String(value)
}

/* ---------- protobuf ---------- */

const plainEntry = ({ key, value }: KeyValue) => [key, plain(value)] as const

function plain(value: AnyValue | undefined): Plain {
  const inner = value?.value
  if (!inner?.case) return null
  switch (inner.case) {
    case 'arrayValue':
      return inner.value.values.map(plain)
    case 'kvlistValue':
      return Object.fromEntries(inner.value.values.map(plainEntry))
    case 'bytesValue':
      return Buffer.from(inner.value).toString('base64')
    case 'intValue':
      return integer(inner.value)
    default:
      return inner.value
  }
}

export const protobufValue = (value: AnyValue | undefined) => textOf(plain(value))

export const protobufAttributes = (attributes: KeyValue[] = []): Attributes =>
  Object.fromEntries(attributes.slice(0, MAX_PER_ITEM).map(({ key, value }) => [key, protobufValue(value)]))

/* ---------- JSON ---------- */

/* OTLP/JSON differs from the standard protobuf JSON: ids are hex and enums are numbers, so convert them here */

/** Some senders write the name all the same, such as `SPAN_KIND_SERVER` */
export type JsonEnum = number | string | null

export const jsonEnum = (descEnum: DescEnum, value: JsonEnum | undefined) =>
  typeof value === 'string' ? (descEnum.values.find(({ name }) => name === value)?.number ?? 0) : (value ?? 0)

/** Null means the same as leaving it out */
export type JsonValue = {
  stringValue?: string | null
  boolValue?: boolean | null
  intValue?: string | number | null
  doubleValue?: number | null
  bytesValue?: string | null
  arrayValue?: { values?: JsonValue[] | null } | null
  kvlistValue?: { values?: JsonKeyValue[] | null } | null
}
export type JsonKeyValue = { key: string; value?: JsonValue | null }
export type JsonResource = { attributes?: JsonKeyValue[] | null }

const plainJsonEntry = ({ key, value }: JsonKeyValue) => [key, plainJson(value)] as const

function plainJson(value: JsonValue | null | undefined): Plain {
  if (!value) return null
  if (value.arrayValue) return (value.arrayValue.values ?? []).map(plainJson)
  if (value.kvlistValue) return Object.fromEntries((value.kvlistValue.values ?? []).map(plainJsonEntry))
  if (value.intValue != null) return integer(value.intValue)
  return value.stringValue ?? value.doubleValue ?? value.boolValue ?? value.bytesValue ?? null
}

export const jsonValue = (value: JsonValue | null | undefined) => textOf(plainJson(value))

export const jsonAttributes = (attributes: JsonKeyValue[] | null | undefined): Attributes =>
  Object.fromEntries(
    (attributes ?? []).slice(0, MAX_PER_ITEM).map(({ key, value }) => [key, jsonValue(value)]),
  )
