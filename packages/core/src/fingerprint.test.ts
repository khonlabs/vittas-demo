import { describe, expect, test } from 'bun:test'
import { fingerprintOf, groupingOf } from './fingerprint'
import { normalizeMessage } from './message'
import { parseStack } from './stack'

describe('normalizeMessage', () => {
  test.each([
    ['Payment ch_3Nk8s2 declined after 1200ms', 'Payment <id> declined after <num>ms'],
    ['Bank returned 503 for ref_fjhdrg', 'Bank returned <num> for <id>'],
    ['connect ECONNREFUSED 10.0.0.12:5432', 'connect ECONNREFUSED <ip>:5432'],
    ['User 0197b1a0-0000-7000-8000-000000000001 not found', 'User <uuid> not found'],
    ['Duplicate email somchai@example.com', 'Duplicate email <email>'],
    ['User "somchai" is not active', 'User <text> is not active'],
    ["ENOENT: no such file, open './uploads/a.png'", 'ENOENT: no such file, open <text>'],
    [
      'Unexpected token \'<\', "<html><bod"... is not valid JSON',
      'Unexpected token <text>, <text> is not valid JSON',
    ],
    ['Room taken from 2026-12-25 to 2026-12-28T10:00:00Z', 'Room taken from <date> to <date>'],
    [
      'GET https://api.example/v2/hotels/88?lang=th failed',
      'GET https://api.example/v2/hotels/<num><query> failed',
    ],
    ['Balance is ฿1,250.00', 'Balance is ฿<num>'],
    ['timeout of 3.5s exceeded', 'timeout of <num>s exceeded'],
  ])('%s', (raw, normalized) => expect(normalizeMessage(raw)).toBe(normalized))

  test.each([
    ['column "user_name" does not exist'],
    ['duplicate key value violates unique constraint "users_email_key"'],
    ["Cannot read properties of undefined (reading 'discountRate')"],
    ["undefined is not an object (evaluating 'coupon.discountRate')"],
    ['The "path" argument must be of type string'],
    ["can't refresh access_token, user hasn't signed in with oauth2"],
    ['[{ "path": ["guests", "age"], "message": "Required" }]'],
  ])('keeps names that come from the code: %s', (message) => expect(normalizeMessage(message)).toBe(message))
})

const SHOP = { service: 'shop', environment: 'production' }

describe('groupingOf', () => {
  const at = (...frames: string[]) => parseStack(frames.map((frame) => `    at ${frame}`).join('\n'))
  const of = (
    stack: ReturnType<typeof at>,
    message = 'order 1 failed',
    route = 'POST /orders',
    type = 'TypeError',
  ) => fingerprintOf(SHOP, groupingOf({ type, message, stack, route }))

  const create = 'OrdersService.create (/srv/app/src/orders/orders.service.ts:41:17)'

  test('differing only in message values, line numbers, install path or caller is the same issue', () => {
    const original = of(
      at(create, 'OrdersController.create (/srv/app/src/orders/orders.controller.ts:22:12)'),
    )
    const moved = of(
      at(
        'async OrdersService.create (file:///home/ci/build/dist/orders/orders.service.js:58:9)',
        'async CheckoutJob.run (file:///home/ci/build/dist/jobs/checkout.js:7:3)',
      ),
      'order 2 failed',
      'JOB checkout',
    )
    expect(moved).toBe(original)
  })

  test('different functions, services or environments are different issues', () => {
    const cancel = 'OrdersService.cancel (/srv/app/src/orders/orders.service.ts:41:17)'
    expect(of(at(cancel))).not.toBe(of(at(create)))
    const grouping = groupingOf({ type: 'Error', message: 'x', stack: at(create), route: null })
    const original = fingerprintOf(SHOP, grouping)
    expect(fingerprintOf({ ...SHOP, service: 'billing' }, grouping)).not.toBe(original)
    expect(fingerprintOf({ ...SHOP, environment: 'staging' }, grouping)).not.toBe(original)
  })

  test('errors in shared code are split by caller', () => {
    const request = 'request (/srv/app/src/lib/http.ts:9:11)'
    const { place } = groupingOf({ type: 'HttpError', message: '', stack: at(request, create), route: null })
    expect(place).toEqual(['request @ lib/http', 'OrdersService.create @ orders/orders.service'])
  })

  test('code without a function name is split by route instead', () => {
    const anonymous = at(
      '/srv/app/src/main.ts:12:9',
      'Layer.handle (/srv/app/node_modules/router/layer.js:95:5)',
    )
    expect(of(anonymous, 'x', 'GET /a')).not.toBe(of(anonymous, 'x', 'GET /b'))
  })

  test('one dependency going down is one issue whichever code calls it, but another port is another dependency', () => {
    const refused = (address: string, frame: string) => of(at(frame), `connect ECONNREFUSED ${address}`)
    const list = 'OrdersService.list (/srv/app/src/orders/orders.service.ts:9:1)'
    expect(refused('10.0.3.11:6379', create)).toBe(refused('10.0.3.14:6379', list))
    expect(refused('10.0.3.11:6379', create)).not.toBe(refused('10.0.3.11:5432', create))
  })

  test.each([
    'timeout exceeded when trying to connect',
    'Connection terminated due to connection timeout',
    'sorry, too many clients already',
    'remaining connection slots are reserved for roles with the SUPERUSER attribute',
    'the database system is starting up',
    'Connect Timeout Error (attempted address: api.example:443, timeout: 10000ms)',
    'write CONNECT_TIMEOUT db.internal:5432',
    'Failed to connect to db.internal:5432',
    'Knex: Timeout acquiring a connection. The pool is probably full.',
    'Reached the max retries per request limit (which is 20).',
    'dial tcp 10.0.3.11:5432: connect: connection refused',
    'dial tcp: lookup db.internal on 127.0.0.11:53: no such host',
    'Get "http://stock:8080/items/7": dial tcp 10.0.3.12:8080: i/o timeout',
    'failed to connect to `user=shop database=shop`: 10.0.3.11:5432 (db): dial error: timeout',
    'redis: connection pool timeout',
    'HikariPool-1 - Connection is not available, request timed out after 30000ms (total=10, active=10)',
    'Connection refused: db:5432',
    'Unknown host: db.internal',
    'FATAL: sorry, too many clients already',
    'Communications link failure',
    'connection failed: connection to server at "10.0.3.11", port 5432 failed: FATAL:  sorry, too many clients already',
    "couldn't get a connection after 30.00 sec",
    'QueuePool limit of size 5 overflow 10 reached, connection timed out, timeout 30.00',
    "[Errno 111] Connect call failed ('10.0.3.11', 5432)",
    'Error 111 connecting to redis:6379. Connection refused.',
    'All connection attempts failed',
    "(2003, \"Can't connect to MySQL server on 'db' ([Errno 111] Connection refused)\")",
    'SQLSTATE[HY000] [2002] Connection refused: db:3306',
    'SQLSTATE[08006] [7] connection to server at "10.0.3.11", port 5432 failed: Connection refused',
    'SQLSTATE[HY000]: General error: 2006 MySQL server has gone away',
    'php_network_getaddresses: getaddrinfo for redis failed: Name or service not known',
    "cURL error 7: Failed to connect to stock port 8080 after 0 ms: Couldn't connect to server",
    'Connection refused (10.0.3.12:8080)',
    'Name or service not known (stock.internal:8080)',
    "The connection pool has been exhausted, either raise 'Max Pool Size' (currently 100) or 'Timeout' (currently 15 seconds) in your connection string.",
    'Unable to connect to any of the specified MySQL hosts.',
    'A network-related or instance-specific error occurred while establishing a connection to SQL Server. The server was not found or was not accessible.',
    'Timeout expired.  The timeout period elapsed prior to obtaining a connection from the pool.  This may have occurred because all pooled connections were in use.',
    'It was not possible to connect to the redis server(s). Error connecting right now.',
    'UnableToConnect on redis:6379',
    'No connection is active/available to service this operation',
    'Connection failed, host queue:5672',
    'A timeout occurred after 30000ms selecting a server',
  ])('no connection to be had is one issue across functions and routes: %s', (message) => {
    const list = 'OrdersService.list (/srv/app/src/orders/orders.service.ts:9:1)'
    expect(of(at(create), message, 'POST /orders', 'Error')).toBe(
      of(at(list), message, 'GET /orders', 'Error'),
    )
    // Inside another sentence it is the app's own message, and the place counts
    const wrapped = `Checkout failed: ${message}`
    expect(of(at(create), wrapped)).not.toBe(of(at(list), wrapped))
  })

  test('reading broken JSON in one place is one issue, even with different messages', () => {
    const parse = (message: string) => of(at(create), message, 'POST /orders', 'SyntaxError')
    expect(parse('Unexpected end of JSON input')).toBe(
      parse('Unexpected token \'<\', "<html>" is not valid JSON'),
    )
    // Bun drops a function from the stack when calling JSON.parse is its last line, so only the route is left
    const onBun = (message: string) =>
      of(parseStack('    at <parse> (:0)\n    at parse (unknown)'), message, 'POST /orders', 'SyntaxError')
    expect(onBun('JSON Parse error: Unexpected EOF')).toBe(
      onBun('JSON Parse error: Unexpected identifier "theme"'),
    )
  })

  test('in Python, the key that was missing and the JSON that was broken do not matter', () => {
    const raised = (type: string, message: string, line: number) =>
      of(
        parseStack(
          `  File "shop/orders.py", line ${line}, in Orders.read\n  File "python3.14/json/decoder.py", line 9, in f`,
        ),
        message,
        'POST /orders',
        type,
      )
    expect(raised('KeyError', "'sharon'", 3)).toBe(raised('KeyError', "'heng'", 8))
    const broken = 'json.decoder.JSONDecodeError'
    expect(raised(broken, 'Expecting value: line 1 column 1 (char 0)', 3)).toBe(
      raised(broken, "Expecting ',' delimiter: line 1 column 9 (char 8)", 3),
    )
  })

  test('a new build where the bundler changed the hash in the file name is still the same issue', () => {
    const chunk = (hash: string) => of(at(`listOrders (/app/dist/server/orders-${hash}.js:3:1)`))
    expect(chunk('Dk3f_9aZ')).toBe(chunk('BxQ81mPt'))
  })
})
