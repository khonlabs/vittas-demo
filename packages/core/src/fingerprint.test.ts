import { describe, expect, test } from 'bun:test'
import { fingerprintOf, groupingOf, groupingOnceInlined } from './fingerprint'
import { parseStack } from './stack'

const SHOP = { service: 'shop', environment: 'production' }

describe('groupingOf', () => {
  const at = (...frames: string[]) => parseStack(frames.map((frame) => `    at ${frame}`).join('\n'))
  const of = (
    stack: ReturnType<typeof at>,
    message = 'order 1 failed',
    route: string | null = 'POST /orders',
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

  test('code for databases and other servers is shared too, but not everything below a folder that is called core', () => {
    const place = (...frames: string[]) =>
      groupingOf({ type: 'NoRow', message: '', stack: at(...frames), route: null }).place
    const query = 'fetchOne (/srv/app/src/core/db.ts:9:11)'
    expect(place(query, create)).toEqual([
      'fetchOne @ core/db',
      'OrdersService.create @ orders/orders.service',
    ])
    const invoice = 'Invoices.find (/srv/app/src/core/billing/invoices.ts:9:11)'
    expect(place(invoice, create)).toEqual(['Invoices.find @ core/billing/invoices'])
  })

  test('a handler without a name belongs to its route, also when a middleware of the app called it', () => {
    const inOrders = at(
      '/srv/app/src/routes/orders.ts:12:9',
      'Layer.handle (/srv/app/node_modules/router/layer.js:95:5)',
      'requestLogger (/srv/app/src/middleware/logger.ts:7:3)',
    )
    expect(of(inOrders, 'x', 'GET /orders')).not.toBe(of(inOrders, 'x', 'GET /orders/:id'))
    // Without that middleware it is still the same issue
    expect(of(inOrders, 'x', 'GET /orders')).toBe(of(inOrders.slice(0, 1), 'x', 'GET /orders'))
  })

  test('functions without a name that no request called are told apart by their file', () => {
    const inFile = (file: string) => of(at(`Timeout._onTimeout (/srv/app/src/${file}:12:9)`), 'x', null)
    expect(inFile('jobs/stock.ts')).not.toBe(inFile('jobs/mail.ts'))
  })

  test('a callback without a name belongs to the function around it, which is in the same file', () => {
    const inTransaction = at(
      '/srv/app/src/orders/orders.service.ts:44:9',
      'inTransaction (/srv/app/src/storage/transaction.ts:7:3)',
      create,
    )
    expect(of(inTransaction, 'x', 'POST /orders')).toBe(of(at(create), 'x', 'POST /checkout'))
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
    'read ECONNRESET',
    'write EPIPE',
    'socket hang up',
    'other side closed',
    'ECONNRESET: The socket connection was closed unexpectedly. For more information, pass `verbose: true` in the second argument to fetch()',
    'ECONNREFUSED: Unable to connect. Is the computer able to access the url?',
    'write CONNECTION_CLOSED db.internal:5432',
    'Connection lost: The server closed the connection.',
    'Get "http://stock:8080/items/7": EOF',
    'write tcp 10.0.0.5:51234->10.0.3.11:5432: write: broken pipe',
    'driver: bad connection',
    'Connection reset by peer',
    'An I/O error occurred while sending to the backend.',
    'HTTP/1.1 header parser received no bytes',
    '[Errno 104] Connection reset by peer',
    "('Connection aborted.', RemoteDisconnected('Remote end closed connection without response'))",
    'Server disconnected without sending a response.',
    'consuming input failed: server closed the connection unexpectedly',
    "(2013, 'Lost connection to MySQL server during query')",
    'cURL error 52: Empty reply from server',
    'read error on connection to redis:6379',
    'Unable to read data from the transport connection: Connection reset by peer.',
    'The response ended prematurely.',
    'No connection could be made because the target machine actively refused it. (stock.internal:8080)',
    '[WinError 10061] No connection could be made because the target machine actively refused it',
  ])('no connection to be had is one issue across functions and routes: %s', (message) => {
    const list = 'OrdersService.list (/srv/app/src/orders/orders.service.ts:9:1)'
    expect(of(at(create), message, 'POST /orders', 'Error')).toBe(
      of(at(list), message, 'GET /orders', 'Error'),
    )
    // Inside another sentence it is the app's own message, and the place counts
    const wrapped = `Checkout failed: ${message}`
    expect(of(at(create), wrapped)).not.toBe(of(at(list), wrapped))
  })

  test('a connection that was lost is the same issue from whichever port of ours it was', () => {
    const reset = (port: number) =>
      of(at(create), `read tcp 10.0.0.5:${port}->10.0.3.11:5432: read: connection reset by peer`)
    expect(reset(51_234)).toBe(reset(40_006))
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

  test.each([
    [
      'json.SyntaxError',
      "invalid character 'o' looking for beginning of value",
      'unexpected end of JSON input',
    ],
    [
      'tools.jackson.core.exc.StreamReadException',
      "Unexpected character ('<' (code 60))",
      'Unexpected token',
    ],
    ['com.fasterxml.jackson.core.JsonParseException', "Unexpected character ('<' (code 60))", 'Bad escape'],
    ['com.google.gson.JsonSyntaxException', 'Expected BEGIN_OBJECT but was STRING', 'End of input'],
    ['requests.exceptions.JSONDecodeError', 'Expecting value: line 1', 'Extra data: line 1'],
    [
      'System.Text.Json.JsonException',
      "'o' is an invalid start of a value. Path: $",
      'Expected depth to be zero',
    ],
    ['JsonException', 'Syntax error', 'Malformed UTF-8 characters, possibly incorrectly encoded'],
  ])('what was wrong with broken JSON does not matter for %s either', (type, one, other) =>
    expect(of(at(create), one, 'POST /orders', type)).toBe(of(at(create), other, 'POST /orders', type)),
  )

  test('which value of the JSON has another type than the app expects does matter', () => {
    const converted = (path: string) =>
      `The JSON value could not be converted to System.Int32. Path: $.${path} | LineNumber: 0`
    const type = 'System.Text.Json.JsonException'
    expect(of(at(create), converted('age'), 'POST /orders', type)).not.toBe(
      of(at(create), converted('price'), 'POST /orders', type),
    )
  })

  test('Java says what was null, so two such mistakes in one function are two issues', () => {
    const isNull = (call: string, name: string) =>
      of(
        at(create),
        `Cannot invoke "shop.${call}()" because "${name}" is null`,
        'POST /orders',
        'java.lang.NullPointerException',
      )
    expect(isNull('Room.price', 'room')).not.toBe(isNull('Guest.level', 'guest'))
  })

  test('a new build where the bundler changed the hash in the file name is still the same issue', () => {
    const chunk = (hash: string) => of(at(`listOrders (/app/dist/server/orders-${hash}.js:3:1)`))
    expect(chunk('Dk3f_9aZ')).toBe(chunk('BxQ81mPt'))
  })
})

describe('groupingOf in languages with names for functions inside others', () => {
  const placeIn = (stacktrace: string, route: string | null = 'GET /orders') => {
    const { place, route: counted } = groupingOf({
      type: 'E',
      message: '',
      stack: parseStack(stacktrace),
      route,
    })
    return [...place, ...(counted ? [counted] : [])]
  }
  const goStack = (...frames: [fn: string, file: string][]) =>
    `no${frames.map(([fn, file]) => `\n${fn}(...)\n\t${file}:7`).join('')}`

  test('a handler written inside of what sets up the app belongs to its route', () => {
    expect(
      placeIn(
        goStack(
          ['main.main.func2', '/srv/app/main.go'],
          [
            'github.com/gin-gonic/gin.(*Context).Next',
            '/root/go/pkg/mod/github.com/gin-gonic/gin@v1.11.0/context.go',
          ],
          ['main.answerErrors', '/srv/app/main.go'],
        ),
      ),
    ).toEqual(['main.main @ main.go', 'GET /orders'])
    expect(
      placeIn('   at OrderEndpoints.<>c.<MapOrders>b__0_0(Int32 id) in /app/Orders/Endpoints.cs:line 9'),
    ).toEqual(['OrderEndpoints.MapOrders @ Orders/Endpoints.cs', 'GET /orders'])
    expect(placeIn('\tat shop.web.Routes.lambda$orderRoutes$3(Routes.java:7)')).toEqual([
      'Routes.orderRoutes @ shop/web/Routes.java',
      'GET /orders',
    ])
  })

  test('a middleware or a callback belongs to the function that made it, whatever the route', () =>
    expect(placeIn(goStack(['shop/auth.RequireRole.func1', '/srv/app/auth/role.go']))).toEqual([
      'auth.RequireRole @ shop/auth/role.go',
    ]))

  const recordError: [string, string] = [
    'github.com/khonlabs/vittas-poc/sdks/go/vittas.RecordError',
    '/root/go/pkg/mod/github.com/khonlabs/vittas-poc/sdks/go@v0.13.0/vittas/vittas.go',
  ]

  test('an error that an app in Go hands over in one function for all errors is told apart by who called that one', () => {
    const answer: [string, string] = ['shop/respond.Error', '/srv/app/respond/respond.go']
    expect(
      placeIn(goStack(recordError, answer, ['shop/api.(*Handlers).FindOrder', '/srv/app/api/handlers.go'])),
    ).toEqual(['respond.Error @ shop/respond/respond.go', 'api.(*Handlers).FindOrder @ shop/api/handlers.go'])
    // A handler that returns its error is not on the stack any more
    expect(
      placeIn(
        goStack(
          recordError,
          ['shop/api.(*Server).handle.func1', '/srv/app/api/server.go'],
          ['shop/api.logging.func1', '/srv/app/api/logging.go'],
        ),
      ),
    ).toEqual(['api.(*Server).handle @ shop/api/server.go', 'GET /orders'])
  })
})

describe('groupingOnceInlined', () => {
  const APPLY = '   at Shop.Pricing.ApplyCoupon(String code) in /app/Pricing/Pricing.cs:line 31'
  const PREVIEW =
    '   at Shop.Orders.OrderService.Preview(NewOrder order) in /app/Orders/OrderService.cs:line 88'
  const LIBRARY = '   at System.Linq.ThrowHelper.ThrowNoElementsException()'
  const failed = (frames: string[], type = 'System.InvalidOperationException') => ({
    type,
    message: 'Coupon SPRING has expired',
    stack: parseStack(frames.join('\n')),
    route: 'POST /orders',
  })

  test('tells how .NET reports the same error once it has moved the function into its caller', () => {
    const once = groupingOnceInlined(failed([APPLY, PREVIEW]))
    expect(once).toEqual(groupingOf(failed([PREVIEW])))
    expect(once).not.toEqual(groupingOf(failed([APPLY, PREVIEW])))
  })

  test.each([
    ['an error that a library threw', failed([LIBRARY, APPLY, PREVIEW])],
    [
      'a null reference, which has the same words everywhere',
      failed([APPLY, PREVIEW], 'System.NullReferenceException'),
    ],
    ['an error without a stack', failed([])],
    [
      'an error of another language',
      { ...failed([]), stack: parseStack('    at applyCoupon (/srv/app/src/pricing.ts:31:5)') },
    ],
  ])('does not guess for %s', (_, failure) => {
    expect(groupingOnceInlined(failure)).toBeNull()
  })
})
