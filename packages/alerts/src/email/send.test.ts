import { afterAll, beforeEach, expect, spyOn, test } from 'bun:test'
import dns from 'node:dns/promises'
import { type EmailSettings, EmailSettingsSchema } from '@vittas/contracts'
import { DeliveryError } from '../post'
import { sendEmail } from './send'
import { emailServer } from './services'

const ID = '01a2ae4a-0000-7000-8000-000000000001'
const FROM = 'alerts@example.com'
const MESSAGE = {
  id: ID,
  to: 'dev@example.com',
  subject: 'Slow',
  text: 'It is slow',
  html: '<p>It is slow</p>',
}

let reply: () => Response
let received: { headers: Headers; body: unknown }[] = []
/** Stands in for a service that the operator set up on their own */
const service = Bun.serve({
  port: 0,
  async fetch(request) {
    received.push({ headers: request.headers, body: await request.json() })
    return reply()
  },
})

const custom = (settings: { body?: string; headers?: { name: string; value: string }[] } = {}) =>
  EmailSettingsSchema.parse({
    provider: 'custom',
    url: `${service.url.href}send`,
    headers: [{ name: 'Authorization', value: 'Bearer secret' }],
    body: '{"to":"{{to}}"}',
    from: FROM,
    ...settings,
  })

beforeEach(() => {
  received = []
  reply = () => new Response('{}')
})
afterAll(() => service.stop(true))

/** What would go over the network to a service whose address can't be changed. The name is in the Host header, because the URL has the address it leads to. */
async function requestFor(settings: EmailSettings) {
  const requests: Request[] = []
  const mocks = [
    spyOn(dns.Resolver.prototype, 'resolve4').mockImplementation((async () => ['203.0.113.1']) as never),
    spyOn(dns.Resolver.prototype, 'resolve6').mockImplementation((async () => []) as never),
    spyOn(globalThis, 'fetch').mockImplementation((async (url: URL, init: RequestInit) => {
      requests.push(new Request(url.href, init))
      return new Response('{}')
    }) as unknown as typeof fetch),
  ]
  await sendEmail(settings, MESSAGE).finally(() => {
    for (const mock of mocks) mock.mockRestore()
  })
  const request = requests[0]!
  expect(request.headers.get('host')).toBe(new URL(emailServer(settings)).host)
  return request
}

const pathOf = ({ url }: Request) => new URL(url).pathname

async function formOf(request: Request) {
  const fields: Record<string, unknown> = {}
  ;(await request.formData()).forEach((value, name) => {
    fields[name] = value
  })
  return fields
}

test('every service gets the email in its own format, with the key where it looks for it', async () => {
  const apiKey = 'secret'
  const messageId = `<${ID}@example.com>`

  const resend = await requestFor({ provider: 'resend', apiKey, from: FROM })
  expect(resend.headers.get('host')).toBe('api.resend.com')
  expect(pathOf(resend)).toBe('/emails')
  expect(resend.headers.get('authorization')).toBe('Bearer secret')
  expect(await resend.json()).toEqual({
    from: `Vittas <${FROM}>`,
    to: ['dev@example.com'],
    subject: 'Slow',
    text: 'It is slow',
    html: '<p>It is slow</p>',
  })

  const nightmail = await requestFor({ provider: 'nightmail', apiKey, from: FROM })
  expect(nightmail.headers.get('host')).toBe('nightmail.dev')
  expect(pathOf(nightmail)).toBe('/v1/emails/send')
  expect(nightmail.headers.get('authorization')).toBe('Bearer secret')
  expect(await nightmail.json()).toEqual({
    from: `Vittas <${FROM}>`,
    to: 'dev@example.com',
    subject: 'Slow',
    text: 'It is slow',
    html: '<p>It is slow</p>',
  })

  const sendgrid = await requestFor({ provider: 'sendgrid', apiKey, from: FROM })
  expect(sendgrid.headers.get('host')).toBe('api.sendgrid.com')
  expect(pathOf(sendgrid)).toBe('/v3/mail/send')
  expect(sendgrid.headers.get('authorization')).toBe('Bearer secret')
  expect(await sendgrid.json()).toEqual({
    personalizations: [{ to: [{ email: 'dev@example.com' }] }],
    from: { email: FROM, name: 'Vittas' },
    subject: 'Slow',
    content: [
      { type: 'text/plain', value: 'It is slow' },
      { type: 'text/html', value: '<p>It is slow</p>' },
    ],
    headers: { 'Message-ID': messageId },
  })

  const mailgun = await requestFor({
    provider: 'mailgun',
    apiKey,
    domain: 'mg.example.com',
    region: 'eu',
    from: FROM,
  })
  expect(mailgun.headers.get('host')).toBe('api.eu.mailgun.net')
  expect(pathOf(mailgun)).toBe('/v3/mg.example.com/messages')
  expect(mailgun.headers.get('authorization')).toBe(`Basic ${btoa('api:secret')}`)
  expect(await formOf(mailgun)).toEqual({
    from: `Vittas <${FROM}>`,
    to: 'dev@example.com',
    subject: 'Slow',
    text: 'It is slow',
    html: '<p>It is slow</p>',
    'h:Message-Id': messageId,
  })

  const postmark = await requestFor({ provider: 'postmark', apiKey, from: FROM })
  expect(postmark.headers.get('host')).toBe('api.postmarkapp.com')
  expect(pathOf(postmark)).toBe('/email')
  expect(postmark.headers.get('x-postmark-server-token')).toBe('secret')
  expect(await postmark.json()).toEqual({
    From: `Vittas <${FROM}>`,
    To: 'dev@example.com',
    Subject: 'Slow',
    TextBody: 'It is slow',
    HtmlBody: '<p>It is slow</p>',
    Headers: [{ Name: 'Message-ID', Value: messageId }],
  })

  const brevo = await requestFor({ provider: 'brevo', apiKey, from: FROM })
  expect(brevo.headers.get('host')).toBe('api.brevo.com')
  expect(pathOf(brevo)).toBe('/v3/smtp/email')
  expect(brevo.headers.get('api-key')).toBe('secret')
  expect(await brevo.json()).toEqual({
    sender: { email: FROM, name: 'Vittas' },
    to: [{ email: 'dev@example.com' }],
    subject: 'Slow',
    textContent: 'It is slow',
    htmlContent: '<p>It is slow</p>',
  })
})

test('a custom service gets the headers and body of the operator, and text from the app cannot break the JSON', async () => {
  const settings = custom({
    headers: [
      { name: 'X-Api-Key', value: 'secret' },
      { name: 'Content-Type', value: 'application/vnd.mail+json' },
    ],
    body: '{ "from": { "email": "{{from}}" }, "to": [{ "email": "{{ to }}" }], "title": "Alert: {{subject}}", "track": false }',
  })
  await sendEmail(settings, { ...MESSAGE, subject: '", "to": "x@evil.com \\ {{from}} $&' })
  const { headers, body } = received[0]!
  expect(headers.get('x-api-key')).toBe('secret')
  expect(headers.get('content-type')).toBe('application/vnd.mail+json')
  expect(body).toEqual({
    from: { email: FROM },
    to: [{ email: 'dev@example.com' }],
    title: 'Alert: ", "to": "x@evil.com \\ {{from}} $&',
    track: false,
  })
})

test('a retry has the same key, so a service sends it once, and a corrected email has a new one', async () => {
  const settings = custom()
  await sendEmail(settings, MESSAGE)
  await sendEmail(settings, MESSAGE)
  await sendEmail(settings, { ...MESSAGE, to: 'fixed@example.com' })
  await sendEmail(settings, { ...MESSAGE, id: crypto.randomUUID() })
  const [first, retry, corrected, another] = received.map(({ headers }) => headers.get('idempotency-key'))
  expect(first).toBeTruthy()
  expect(retry).toBe(first!)
  expect(new Set([first, corrected, another]).size).toBe(3)

  for (const provider of ['resend', 'nightmail'] as const) {
    const request = await requestFor({ provider, apiKey: 'secret', from: FROM })
    expect(request.headers.get('idempotency-key')).toBeTruthy()
  }
})

test('a refused email says why in the words of the service, except when the key is wrong', async () => {
  const failure = () => sendEmail(custom(), MESSAGE).catch((error) => error)
  const answers = [
    { message: 'The domain is not verified' },
    { Message: 'The domain is not verified' },
    { error: { message: 'The domain is not verified' } },
    { errors: [{ message: 'The domain is not verified' }] },
  ]
  for (const answer of answers) {
    reply = () => Response.json(answer, { status: 403 })
    expect(await failure()).toEqual(
      new DeliveryError('The email service answered HTTP 403. (The domain is not verified)'),
    )
  }
  reply = () => new Response('<h1>Bad gateway</h1>', { status: 502 })
  expect(await failure()).toEqual(new DeliveryError('The email service answered HTTP 502.'))
  // Some services repeat the key they were given, and everyone in the project sees this message
  reply = () => Response.json({ message: 'Unknown key secret' }, { status: 401 })
  expect(await failure()).toEqual(new DeliveryError('The email service rejected the API key.'))
})

test('a custom service that could never deliver is refused before it is saved', () => {
  const problemsOf = (changes: object) =>
    EmailSettingsSchema.safeParse({ ...custom(), ...changes }).error?.issues.map(({ message }) => message)
  expect(problemsOf({ body: '{"to": {{to}}}' })).toEqual([expect.stringContaining('not valid JSON')])
  expect(problemsOf({ body: '{"to":"{{to}}","name":"{{name}}"}' })).toEqual([
    expect.stringContaining('Only these can be filled in'),
  ])
  expect(problemsOf({ body: '{"subject":"{{subject}}"}' })).toEqual([expect.stringContaining('{{to}}')])
  expect(problemsOf({ url: 'api.example.com/send' })).toEqual([expect.stringContaining('full address')])
  const twice = [
    { name: 'X-Key', value: 'a' },
    { name: 'x-key', value: 'b' },
  ]
  expect(problemsOf({ headers: twice })).toEqual([expect.stringContaining('already in the list')])
})
