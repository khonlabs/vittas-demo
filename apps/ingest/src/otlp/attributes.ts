import type { AnyValue, KeyValue } from './gen/opentelemetry/proto/common/v1/common_pb'

/** Attributes of any OTLP message. Every value becomes text, whichever type it was sent as. */
export type Attributes = Record<string, string>

/* ---------- protobuf ---------- */

export function protobufValue(value: AnyValue | undefined): string {
  const inner = value?.value
  if (!inner?.case) return ''
  switch (inner.case) {
    case 'arrayValue':
      return JSON.stringify(inner.value.values.map(protobufValue))
    case 'kvlistValue':
      return JSON.stringify(protobufAttributes(inner.value.values))
    case 'bytesValue':
      return Buffer.from(inner.value).toString('base64')
    default:
      return String(inner.value)
  }
}

export const protobufAttributes = (attributes: KeyValue[] = []): Attributes =>
  Object.fromEntries(attributes.map(({ key, value }) => [key, protobufValue(value)]))

/* ---------- JSON ---------- */

/* OTLP/JSON differs from the standard protobuf JSON: ids are hex and enums are numbers, so convert them here */

export type JsonValue = {
  stringValue?: string
  boolValue?: boolean
  intValue?: string | number
  doubleValue?: number
  bytesValue?: string
  arrayValue?: { values?: JsonValue[] }
  kvlistValue?: { values?: JsonKeyValue[] }
}
export type JsonKeyValue = { key: string; value?: JsonValue }
export type JsonResource = { attributes?: JsonKeyValue[] }

export function jsonValue(value: JsonValue | undefined): string {
  if (!value) return ''
  if (value.arrayValue) return JSON.stringify((value.arrayValue.values ?? []).map(jsonValue))
  if (value.kvlistValue) return JSON.stringify(jsonAttributes(value.kvlistValue.values))
  return String(
    value.stringValue ?? value.intValue ?? value.doubleValue ?? value.boolValue ?? value.bytesValue ?? '',
  )
}

export const jsonAttributes = (attributes: JsonKeyValue[] = []): Attributes =>
  Object.fromEntries(attributes.map(({ key, value }) => [key, jsonValue(value)]))
