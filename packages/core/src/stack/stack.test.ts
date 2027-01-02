import { describe, expect, test } from 'bun:test'
import { parseStack } from '.'

const shown = (stacktrace: string) =>
  parseStack(stacktrace).map(
    ({ fn, file, line, inApp }) => `${inApp ? 'app' : 'lib'} ${fn} @ ${file}:${line}`,
  )

describe('JavaScript', () => {
  test('tells app code apart from libraries', () =>
    expect(
      shown(`TypeError: Cannot read properties of undefined
    at OrdersService.create [as handler] (/srv/app/src/orders/orders.service.ts:41:17)
    at async file:///srv/app/dist/main.js:31:12
    at Layer.handle (/srv/app/node_modules/express/lib/router/layer.js:95:5)
    at Elysia.handle (node_modules/elysia/dist/index.mjs:1043:7)
    at Array.map (<anonymous>)
    at async node:internal/process/task_queues:95:5`),
    ).toEqual([
      'app OrdersService.create @ src/orders/orders.service.ts:41',
      'app <anonymous> @ dist/main.js:31',
      'lib Layer.handle @ express/lib/router/layer.js:95',
      'lib Elysia.handle @ elysia/dist/index.mjs:1043',
      'lib <anonymous> @ node:internal/process/task_queues:95',
    ]))

  test('an app without a src folder keeps only the last folder', () =>
    expect(shown('    at main (file:///home/dev/shop/server.js:3:1)')).toEqual([
      'app main @ shop/server.js:3',
    ]))

  test('a path that already starts at the app keeps all of its folders', () =>
    expect(shown('    at Page (app/orders/[id]/page.tsx:3:1)')).toEqual([
      'app Page @ app/orders/[id]/page.tsx:3',
    ]))

  test('a file that webpack names while the app is developed is the one of the app', () =>
    expect(shown('    at Page (webpack-internal:///(rsc)/./app/orders/page.tsx:3:1)')).toEqual([
      'app Page @ app/orders/page.tsx:3',
    ]))

  test('the place in the text that `JSON.parse` of Bun could not read is not a file', () =>
    expect(parseStack('  at <parse> (:0)\n  at json (unknown)\n  at /app/src/orders.ts:7:3')).toEqual([
      { fn: '<anonymous>', file: 'src/orders.ts', line: 7, inApp: true },
    ]))

  test('a program made with `bun build --compile` has no files, and its own name says nothing', () =>
    expect(
      shown(`Error: no
    at createOrder (/$bunfs/root/shop-1.2.0:204:11)
    at createOrder (B:/~BUN/root/shop.exe:204:11)
    at createOrder (/$bunfs/root/orders.js:4:11)`),
    ).toEqual([
      'app createOrder @ <compiled>:204',
      'app createOrder @ <compiled>:204',
      'app createOrder @ root/orders.js:4',
    ]))

  test('what a function without a name was called on is not its name', () =>
    expect(
      shown(`Error: no
    at Object.<anonymous> (/srv/app/src/routes/orders.ts:12:9)
    at Server.<anonymous> [as handler] (/srv/app/src/server.ts:4:1)
    at Timeout._onTimeout (/srv/app/src/jobs/stock.ts:7:3)`),
    ).toEqual([
      'app <anonymous> @ src/routes/orders.ts:12',
      'app <anonymous> @ src/server.ts:4',
      'app <anonymous> @ src/jobs/stock.ts:7',
    ]))

  test('a folder with parentheses is not taken for Java', () =>
    expect(shown('    at /srv/shop/(cart)/page.js:3:1')).toEqual(['app <anonymous> @ (cart)/page.js:3']))
})

describe('Go', () => {
  test('names the function with its package, and the file from the top of the repository', () =>
    expect(
      shown(`stock is empty
github.com/acme/shop/internal/orders.(*Service).Create(...)
	/build/internal/orders/service.go:41
github.com/acme/shop.Open(...)
	/build/shop.go:5
main.main.func1(...)
	/build/cmd/server/main.go:12
github.com/gin-gonic/gin.(*Context).Next(...)
	/root/go/pkg/mod/github.com/gin-gonic/gin@v1.13.0/context.go:192
net/http.HandlerFunc.ServeHTTP(...)
	/usr/local/go/src/net/http/server.go:2322`),
    ).toEqual([
      'app orders.(*Service).Create @ internal/orders/service.go:41',
      'app shop.Open @ shop.go:5',
      'app main.main.<anonymous> @ cmd/server/main.go:12',
      'lib gin.(*Context).Next @ github.com/gin-gonic/gin/context.go:192',
      'lib http.HandlerFunc.ServeHTTP @ net/http/server.go:2322',
    ]))

  test('the folder that a program was built in says nothing, and the loop in a function is that function', () =>
    expect(
      shown(`no
main.main(...)
	/home/deploy/releases/current/main.go:12
main.load-range1(...)
	/srv/app/main.go:30
main.load.func2-range1(...)
	/srv/app/main.go:31
main.load.gowrap1()
	/srv/app/main.go:32`),
    ).toEqual([
      'app main.main @ main.go:12',
      'app main.load @ main.go:30',
      'app main.load.<anonymous> @ main.go:31',
      'app main.load.<anonymous> @ main.go:32',
    ]))

  test('our SDK is not the code of the app, also when the app keeps a copy of it', () =>
    expect(
      shown(`no
github.com/khonlabs/vittas-poc/sdks/go/vittas.RecordError(...)
	/srv/app/third/sdks/go/vittas/vittas.go:51`),
    ).toEqual(['lib vittas.RecordError @ github.com/khonlabs/vittas-poc/sdks/go/vittas/vittas.go:51']))

  test('reads what Go itself prints, from a build that leaves out the path of the machine', () =>
    expect(
      shown(`goroutine 18 [running]:
runtime/debug.Stack()
	runtime/debug/stack.go:26 +0x5e
panic({0x6f3e20?, 0xc0000140d8?})
	runtime/panic.go:785 +0x132
shop/orders.(*Service).Find(0xc000012345, {0x7f8a10, 0xc0000a}, 0x7)
	shop/orders/service.go:17 +0x1d
github.com/go-chi/chi/v5.(*Mux).ServeHTTP(0xc0000d2000, {0x7f, 0x0}, 0x1)
	github.com/go-chi/chi/v5@v5.5.0/mux.go:73 +0x30
created by shop/jobs.Start in goroutine 1
	shop/jobs/worker.go:9 +0x4f`),
    ).toEqual([
      'lib debug.Stack @ runtime/debug/stack.go:26',
      'lib panic @ runtime/panic.go:785',
      'app orders.(*Service).Find @ shop/orders/service.go:17',
      'lib chi.(*Mux).ServeHTTP @ github.com/go-chi/chi/v5/mux.go:73',
      'app jobs.Start @ shop/jobs/worker.go:9',
    ]))
})

describe('Java', () => {
  test('names the class without its package, which says where the file is', () =>
    expect(
      shown(`java.lang.IllegalStateException: Out of stock
	at com.acme.shop.OrderService.place(OrderService.java:41)
	at app//com.acme.shop.Orders$Cart.total(Orders.kt:12)
	at org.springframework.web.servlet.DispatcherServlet.doDispatch(DispatcherServlet.java:1089)
	at java.base/java.lang.Thread.run(Thread.java:1583)
	at jdk.internal.reflect.GeneratedMethodAccessor12.invoke(Unknown Source)`),
    ).toEqual([
      'app OrderService.place @ com/acme/shop/OrderService.java:41',
      'app Orders.Cart.total @ com/acme/shop/Orders.kt:12',
      'lib DispatcherServlet.doDispatch @ org/springframework/web/servlet/DispatcherServlet.java:1089',
      'lib Thread.run @ java/lang/Thread.java:1583',
      'lib GeneratedMethodAccessor12.invoke @ jdk/internal/reflect/Unknown Source:0',
    ]))

  test('starts with the exception that caused the others', () =>
    expect(
      shown(`com.acme.shop.CheckoutException: Could not place the order
	at com.acme.shop.Checkout.place(Checkout.java:20)
	at com.acme.shop.CheckoutController.place(CheckoutController.java:9)
	Suppressed: java.io.IOException: Could not close
		at com.acme.shop.Printer.close(Printer.java:5)
	Caused by: java.lang.Error: Inside of it
		at com.acme.shop.Printer.cut(Printer.java:7)
Caused by: java.lang.IllegalStateException: Out of stock
	at com.acme.shop.Stock.take(Stock.java:33)
	... 2 more`),
    ).toEqual([
      'app Stock.take @ com/acme/shop/Stock.java:33',
      'app Checkout.place @ com/acme/shop/Checkout.java:20',
      'app CheckoutController.place @ com/acme/shop/CheckoutController.java:9',
    ]))

  test('a lambda says which method it is in, and an anonymous class and a proxy count as their class', () =>
    expect(
      shown(`	at shop.Orders.lambda$place$3(Orders.java:7)
	at shop.Orders$2.run(Orders.java:8)
	at shop.Orders$Cart$1.run(Orders.java:9)
	at shop.Orders.total$lambda$0(Orders.kt:10)
	at shop.Orders$$SpringCGLIB$$0.place(<generated>)
	at Main.main(Main.java:3)`),
    ).toEqual([
      'app Orders.place.<anonymous> @ shop/Orders.java:7',
      'app Orders.run @ shop/Orders.java:8',
      'app Orders.Cart.run @ shop/Orders.java:9',
      'app Orders.total.<anonymous> @ shop/Orders.kt:10',
      'lib Orders.place @ shop/<generated>:0',
      'app Main.main @ Main.java:3',
    ]))
})

describe('Python', () => {
  test('starts with the call that raised the exception, and drops the path of the machine', () =>
    expect(
      shown(`Traceback (most recent call last):
  File "/usr/local/lib/python3.14/site-packages/starlette/routing.py", line 73, in app
    response = await f(request)
               ^^^^^^^^^^^^^^^^
  File "/srv/shop/src/orders/api.py", line 12, in create_order
    return service.create(order)
  File "/srv/shop/src/orders/service.py", line 41, in OrderService.create
    raise OutOfStock(order.product)
  File "/usr/local/lib/python3.14/asyncio/tasks.py", line 507, in wait_for
  File "<frozen importlib._bootstrap>", line 1387, in _gcd_import
orders.errors.OutOfStock: oolong`),
    ).toEqual([
      'lib _gcd_import @ <frozen importlib._bootstrap>:1387',
      'lib wait_for @ python3.14/asyncio/tasks.py:507',
      'app OrderService.create @ orders/service.py:41',
      'app create_order @ orders/api.py:12',
      'lib app @ starlette/routing.py:73',
    ]))

  test('a tool that runs the app and a compiled library are not the code of the app, but a template is', () =>
    expect(
      shown(`Traceback (most recent call last):
  File "/srv/shop/.venv/bin/uvicorn", line 10, in <module>
  File "/srv/shop/templates/order.html", line 3, in template
  File "asyncpg/protocol/protocol.pyx", line 167, in prepare
KeyError: 4`),
    ).toEqual([
      'lib prepare @ asyncpg/protocol/protocol.pyx:167',
      'app template @ templates/order.html:3',
      'lib <module> @ /srv/shop/.venv/bin/uvicorn:10',
    ]))

  test('what a library was compiled from has no folder in front, unlike every file that Python reads', () =>
    expect(
      shown(`Traceback (most recent call last):
  File "/srv/shop/core/db.py", line 23, in fetch_one
  File "sqlalchemy/engine/_result_cy.py", line 539, in BaseResultInternal._only_one_row
NoResultFound: No row was found`),
    ).toEqual([
      'lib BaseResultInternal._only_one_row @ sqlalchemy/engine/_result_cy.py:539',
      'app fetch_one @ core/db.py:23',
    ]))

  test('reads what the SDK sends, where the code of the app has the folders of its modules', () =>
    expect(
      shown(`Traceback (most recent call last):
  File "site-packages/fastapi/routing.py", line 290, in run_endpoint_function
  File "shop/orders/utils/stock.py", line 7, in make_app.<locals>.read_stock
  File "shop/orders/stock.py", line 9, in Stock.count.<locals>.<listcomp>
  File "python3.13/json/decoder.py", line 355, in JSONDecoder.raw_decode
  File "shop/orders/stock.py", line 3, in <lambda>
KeyError: 4`),
    ).toEqual([
      'app <anonymous> @ shop/orders/stock.py:3',
      'lib JSONDecoder.raw_decode @ python3.13/json/decoder.py:355',
      'app Stock.count @ shop/orders/stock.py:9',
      'app read_stock @ shop/orders/utils/stock.py:7',
      'lib run_endpoint_function @ fastapi/routing.py:290',
    ]))

  test('starts with the exception that caused the others, and not with one that was dealt with', () => {
    const raisedIn = (name: string) =>
      `Traceback (most recent call last):\n  File "shop/${name}.py", line 1, in ${name}\nValueError: no\n`
    expect(
      shown(
        [
          raisedIn('cache'),
          'During handling of the above exception, another exception occurred:',
          raisedIn('query'),
          'The above exception was the direct cause of the following exception:',
          raisedIn('service'),
        ].join('\n'),
      ),
    ).toEqual([
      'app query @ shop/query.py:1',
      'app service @ shop/service.py:1',
      'app cache @ shop/cache.py:1',
    ])
  })

  test('reads the exceptions of a group', () =>
    expect(
      shown(`  + Exception Group Traceback (most recent call last):
  |   File "shop/orders.py", line 5, in create
  | ExceptionGroup: unhandled errors in a TaskGroup (1 sub-exception)
  +-+---------------- 1 ----------------
    | Traceback (most recent call last):
    |   File "shop/stock.py", line 9, in reserve
    | ValueError: no
    +------------------------------------`),
    ).toEqual(['app reserve @ shop/stock.py:9', 'app create @ shop/orders.py:5']))
})

describe('PHP', () => {
  test('puts each function next to the line that ran inside it', () =>
    expect(
      shown(String.raw`LogicException: No answer in time in app/Services/OrderService.php:41
Stack trace:
#0 app/Http/Controllers/OrderController.php(28): App\Services\OrderService->charge()
#1 vendor/laravel/framework/src/Illuminate/Routing/ControllerDispatcher.php(43): App\Http\Controllers\OrderController->pay()
#2 vendor/laravel/framework/src/Illuminate/Foundation/helpers.php(12): Illuminate\Routing\ControllerDispatcher->dispatch()
#3 public/index.php(20): app()
#4 {main}`),
    ).toEqual([
      'app OrderService.charge @ app/Services/OrderService.php:41',
      'app OrderController.pay @ app/Http/Controllers/OrderController.php:28',
      'lib ControllerDispatcher.dispatch @ laravel/framework/src/Illuminate/Routing/ControllerDispatcher.php:43',
      'lib app @ laravel/framework/src/Illuminate/Foundation/helpers.php:12',
      'lib {main} @ public/index.php:20',
    ]))

  test('starts with the exception that caused the others, also when PHP itself printed them', () =>
    expect(
      shown(String.raw`LogicException: Out
of stock in /srv/shop/app/Stock.php:7
Stack trace:
#0 [internal function]: App\Stock->App\{closure}(Array)
#1 /srv/shop/app/Stock.php(9): array_map(Object(Closure), Array)
#2 /srv/shop/app/Checkout.php(20): App\Stock::take('a (b)')
#3 {main}

Next RuntimeException: Could not place the order in /srv/shop/app/Checkout.php:22
Stack trace:
#0 /srv/shop/routes/web.php(5): App\Checkout->place()
#1 {main}`),
    ).toEqual([
      'app <anonymous> @ app/Stock.php:7',
      'app Stock.take @ app/Stock.php:9',
      'app {main} @ app/Checkout.php:20',
      'app Checkout.place @ app/Checkout.php:22',
      'app {main} @ routes/web.php:5',
    ]))

  test('an exception of PHP itself belongs to the function that called PHP', () =>
    expect(
      shown(String.raw`JsonException: Syntax error in app/Repositories/UserRepository.php:42
Stack trace:
#0 app/Repositories/UserRepository.php(42): json_decode()
#1 app/Http/Controllers/UserController.php(37): App\Repositories\UserRepository->settings()
#2 {main}`),
    ).toEqual([
      'app UserRepository.settings @ app/Repositories/UserRepository.php:42',
      'app {main} @ app/Http/Controllers/UserController.php:37',
    ]))

  test('reads what the SDK of OpenTelemetry writes', () =>
    expect(
      shown(`LogicException: No answer
\tat App.Services.OrderService.charge(OrderService.php:41)
\tat Illuminate.Routing.ControllerDispatcher.dispatch(ControllerDispatcher.php:43)
\tat {main}(index.php:20)`),
    ).toEqual([
      'app OrderService.charge @ App/Services/OrderService.php:41',
      'lib ControllerDispatcher.dispatch @ Illuminate/Routing/ControllerDispatcher.php:43',
    ]))
})

describe('.NET', () => {
  test('names the class without its namespace, and leaves out the folder of the build machine', () =>
    expect(
      shown(`System.InvalidOperationException: Out of stock
   at Shop.Orders.OrderService.Place(NewOrder order, CancellationToken stop) in /src/Shop/Orders/OrderService.cs:line 41
   at Shop.Repository\`1.Find[T](Int32 id) in C:\\work\\shop\\Data\\Repository.cs:line 7
   at Npgsql.NpgsqlCommand.ExecuteReader(CommandBehavior behavior)
   at MassTransit.Consumer.Run() in /_/src/MassTransit/Consumer.cs:line 3
   at lambda_method7(Closure, Object, HttpContext)
   at Microsoft.AspNetCore.Routing.EndpointMiddleware.Invoke(HttpContext httpContext)`),
    ).toEqual([
      'app OrderService.Place @ Orders/OrderService.cs:41',
      'app Repository.Find @ Data/Repository.cs:7',
      'lib NpgsqlCommand.ExecuteReader @ Npgsql.NpgsqlCommand:0',
      'lib Consumer.Run @ MassTransit/Consumer.cs:3',
      'lib lambda_method7 @ :0',
      'lib EndpointMiddleware.Invoke @ Microsoft.AspNetCore.Routing.EndpointMiddleware:0',
    ]))

  test('what the compiler moved into another class has the name of the method that it is in', () =>
    expect(
      shown(`   at Shop.Orders.<>c__DisplayClass4_0.<Place>b__2() in /app/Orders.cs:line 1
   at Shop.Orders.<>c.<<Place>b__4_1>d.MoveNext() in /app/Orders.cs:line 2
   at Shop.Orders.<PlaceAsync>d__3.MoveNext() in /app/Orders.cs:line 3
   at Program.<<Main>$>g__Find|0_1(Int32 id) in /app/Program.cs:line 4
   at Program.<>c.<<Main>$>b__0_0(Int32 id) in /app/Program.cs:line 5
   at Shop.Order..ctor(String name) in /app/Order.cs:line 6`),
    ).toEqual([
      'app Orders.Place.<anonymous> @ app/Orders.cs:1',
      'app Orders.Place.<anonymous> @ app/Orders.cs:2',
      'app Orders.PlaceAsync @ app/Orders.cs:3',
      'app Program.Find @ app/Program.cs:4',
      'app Program.Main.<anonymous> @ app/Program.cs:5',
      'app Order..ctor @ app/Order.cs:6',
    ]))

  test('starts with the exception that caused the others, as .NET prints them', () =>
    expect(
      shown(`Shop.CheckoutException: Could not place the order
 ---> System.InvalidOperationException: Out of stock
   at Shop.Stock.Take(Int32 count) in /app/Stock.cs:line 33
   --- End of inner exception stack trace ---
   at Shop.Checkout.Place() in /app/Checkout.cs:line 20
--- End of stack trace from previous location ---
   at Shop.CheckoutController.Place() in /app/CheckoutController.cs:line 9`),
    ).toEqual([
      'app Stock.Take @ app/Stock.cs:33',
      'app Checkout.Place @ app/Checkout.cs:20',
      'app CheckoutController.Place @ app/CheckoutController.cs:9',
    ]))

  test('an app that was built without symbols is still told apart from libraries', () =>
    expect(
      shown(`   at Shop.Stock.Take(Int32 count)
   at System.Threading.Tasks.Task.Execute()`),
    ).toEqual(['app Stock.Take @ Shop.Stock:0', 'lib Task.Execute @ System.Threading.Tasks.Task:0']))
})

test('text that is no stack trace has no frames', () =>
  expect(parseStack('It broke\nlook at the log')).toEqual([]))

test('a line number that no file has becomes one that the database takes', () =>
  expect(parseStack(`Error: x\n    at pay (/srv/src/pay.js:${'9'.repeat(30)}:5)`)).toMatchObject([
    { fn: 'pay', line: 2 ** 32 - 1 },
  ]))

test('a stack trace of nothing but line breaks takes no time', () => {
  const start = performance.now()
  for (let i = 0; i < 100; i++) parseStack('\n'.repeat(32_000))
  expect(performance.now() - start).toBeLessThan(200)
})

test.each([
  ['a call in JavaScript', `    at ${' ('.repeat(16_000)}`],
  ['a path in JavaScript', `    at ${'/src'.repeat(8_000)}:1`],
  ['a path in PHP', `${' in a:1'.repeat(4_500)}`],
])('a long line that only looks like %s takes no time', (_, stacktrace) => {
  const start = performance.now()
  parseStack(stacktrace)
  expect(performance.now() - start).toBeLessThan(200)
})

test.each([
  ['a name in Go', `no\n${'.func1'.repeat(5_400)}-(...)\n\t/srv/app/main.go:1`],
  ['a name in Python', `  File "/srv/app/main.py", line 1, in ${'.<lambda>'.repeat(3_600)}x`],
  ['empty lines before one of Python', `${'\n'.repeat(999)}${' '.repeat(31_000)}`],
  ['a name in .NET', `   at ${'<'.repeat(32_000)}()`],
  ['a name in JavaScript', `    at f${' [as x'.repeat(5_300)} (/srv/app/main.js:1:1)`],
])('%s that is as long as a stack can be takes no longer than its length', (_, stacktrace) => {
  const startedAt = performance.now()
  for (let times = 0; times < 20; times++) parseStack(stacktrace)
  expect(performance.now() - startedAt).toBeLessThan(400)
})
