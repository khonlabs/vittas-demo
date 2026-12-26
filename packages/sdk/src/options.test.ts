import { describe, expect, test } from 'bun:test'
import { apiKeyOf, endpointOf, isSent } from './options'

describe('the address for sending data', () => {
  test('without any settings it sends to the receiver on this machine, each kind to its own path', () => {
    expect(endpointOf('traces', {}, {})).toBe('http://localhost:4318/v1/traces')
    expect(endpointOf('logs', {}, {})).toBe('http://localhost:4318/v1/logs')
    expect(endpointOf('metrics', {}, {})).toBe('http://localhost:4318/v1/metrics')
  })

  test.each([
    'https://trace.example.com/otlp',
    'https://trace.example.com/otlp/',
    'https://trace.example.com/otlp/v1/traces',
  ])('accepts both the base address and the full address %s', (endpoint) => {
    expect(endpointOf('traces', { endpoint }, {})).toBe('https://trace.example.com/otlp/v1/traces')
    expect(endpointOf('logs', {}, { OTEL_EXPORTER_OTLP_ENDPOINT: endpoint })).toBe(
      'https://trace.example.com/otlp/v1/logs',
    )
  })

  test('values in code come before environment variables', () => {
    const env = { OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: 'http://env/custom' }
    expect(endpointOf('traces', {}, env)).toBe('http://env/custom')
    expect(endpointOf('traces', { endpoint: 'http://code:4318' }, env)).toBe('http://code:4318/v1/traces')
  })
})

test('finds the API key in code or in the OpenTelemetry headers', () => {
  expect(apiKeyOf({ apiKey: 'k' }, {})).toBe('k')
  expect(apiKeyOf({}, { OTEL_EXPORTER_OTLP_HEADERS: 'a=b, X-Vitthas-Key=vt_1' })).toBe('vt_1')
  expect(apiKeyOf({ apiKey: '' }, { OTEL_EXPORTER_OTLP_HEADERS: 'a=b' })).toBeUndefined()
})

test('logs and metrics are sent unless the code or the OpenTelemetry variables turn them off', () => {
  expect(isSent('logs', {}, {})).toBe(true)
  expect(isSent('logs', { logs: false }, {})).toBe(false)
  expect(isSent('metrics', {}, { OTEL_METRICS_EXPORTER: 'none' })).toBe(false)
  expect(isSent('metrics', {}, { OTEL_LOGS_EXPORTER: 'none' })).toBe(true)
})
