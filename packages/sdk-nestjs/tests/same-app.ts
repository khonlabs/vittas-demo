import 'reflect-metadata'
import { AsyncLocalStorage } from 'node:async_hooks'
import { EventEmitter } from 'node:events'
import http, { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import util from 'node:util'
import {
  type ArgumentsHost,
  type CanActivate,
  Catch,
  ConsoleLogger,
  Controller,
  type ExceptionFilter,
  type ExecutionContext,
  Get,
  HttpException,
  Inject,
  Injectable,
  type MiddlewareConsumer,
  Module,
  type NestMiddleware,
  type NestModule,
  NotFoundException,
  Param,
  Req,
  Res,
  SetMetadata,
  UseFilters,
  UseGuards,
} from '@nestjs/common'
import { APP_GUARD, NestFactory } from '@nestjs/core'
import { FastifyAdapter } from '@nestjs/platform-fastify'
import { VittasModule } from '@vittas/nestjs'
import { firstValueFrom, map, Observable, of, Subject, throwError } from 'rxjs'

/** Everything here answers what it sees, so a test can compare an app that is traced with one that is not */

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const tenant = new AsyncLocalStorage<string>()

/** A decorator that keeps what it knows about a handler in a Map, and not in the metadata of NestJS */
const rules = new Map<unknown, string>()
const Rule =
  (rule: string): MethodDecorator =>
  (_, __, descriptor) =>
    void rules.set(descriptor.value, rule)

@Injectable()
class RuleGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    return rules.get(context.getHandler()) !== 'deny'
  }
}

/** Starts when someone waits for it, like a query of Prisma or Knex */
class Query {
  runs = 0

  // eslint-disable-next-line unicorn/no-thenable -- what this is about
  then(onValue: (rows: number[]) => unknown) {
    this.runs++
    return Promise.resolve([1, 2]).then(onValue)
  }

  limit() {
    return this
  }
}

@Injectable()
class StoreService {
  #loading: Promise<string> | undefined
  readonly changes = new Subject<number>()
  readonly prices = Object.assign(of(1, 2), { currency: 'THB' })
  readonly query = new Query()

  load() {
    return (this.#loading ??= wait(2).then(() => 'loaded'))
  }

  isLoading(promise: unknown) {
    return promise === this.#loading
  }

  /** Not `async`, so the Promise can be one that others have too */
  count() {
    return wait(2).then(() => 3)
  }

  /** The failure of what it returns is handled by nobody else */
  async fail(): Promise<string> {
    await wait(1)
    throw new Error('Nobody expected this')
  }

  failWithNothing(): string {
    throw undefined
  }

  /** Has handled the failure itself, and lets the caller look at it as well */
  sendAnyway() {
    const sending = this.fail()
    sending.catch(() => {})
    return sending
  }

  depth(left: number): number {
    return left === 0 ? 0 : 1 + this.depth(left - 1)
  }

  build() {
    return this.query
  }

  watchPrices() {
    return this.prices
  }

  currentTenant() {
    return new Observable<string | undefined>((subscriber) => {
      subscriber.next(tenant.getStore())
      subscriber.complete()
    })
  }

  notFound(): string {
    throw new NotFoundException('No such order')
  }

  settings() {
    return strict
  }
}

/** Also a provider, so that others can use it */
@Injectable()
class SessionGuard implements CanActivate {
  async canActivate() {
    await wait(2)
    return true
  }
}

@Injectable()
class TenantMiddleware implements NestMiddleware {
  use({ headers }: IncomingMessage, _: unknown, next: () => void) {
    tenant.run(String(headers.tenant), next)
  }
}

/** Runs a middleware itself, without an answer to give it */
@Injectable()
class ManualGuard implements CanActivate {
  constructor(@Inject(TenantMiddleware) private readonly middleware: TenantMiddleware) {}

  async canActivate(context: ExecutionContext) {
    await new Promise<void>((resolve) => {
      this.middleware.use(context.switchToHttp().getRequest(), undefined, resolve)
    })
    return true
  }
}

const bus = new EventEmitter()

/** Adds its own method as a listener before NestJS gets it, and takes it off again later */
function createFeed() {
  const feed = {
    onMessage() {},
    stop: () => bus.off('feed', feed.onMessage),
  }
  bus.on('feed', feed.onMessage)
  return feed
}

class Consumer {
  handle = () => {}
  receive() {}
}

function createConsumer() {
  const consumer = new Consumer()
  bus.on('consumer', consumer.handle).on('consumer', consumer.receive)
  return consumer
}

@Injectable()
class Socket {
  onData = () => {}
  onEnd = () => {}
  onError = () => {}

  constructor() {
    const { onData } = this
    bus.on('socket', onData)
    for (const name of ['onEnd', 'onError'] as const) bus.on('socket', this[name])
  }

  close() {
    const { onData } = this
    bus.off('socket', onData)
    for (const name of ['onEnd', 'onError'] as const) bus.off('socket', this[name])
  }
}

const onPaid = () => 'paid'
const { format } = util
const { has } = Set.prototype
const { run } = AsyncLocalStorage.prototype

type Listener = { onSent: () => void }

@Injectable()
class Mailbox {
  readonly #emitter = new EventEmitter()

  add({ onSent }: Listener) {
    this.#emitter.on('sent', onSent)
  }

  remove({ onSent }: Listener) {
    return this.#emitter.off('sent', onSent).listenerCount('sent')
  }
}

/** Gives itself to another provider before NestJS gets it */
@Injectable()
class Mailer {
  constructor(@Inject(Mailbox) private readonly mailbox: Mailbox) {
    mailbox.add(this)
  }

  onSent = () => {}

  close() {
    return this.mailbox.remove(this)
  }
}

const Job = (name: string) => SetMetadata('job', name)

class CleanupJobs {
  @Job('cleanup')
  cleanUp() {}
}

@Injectable()
class OrderJobs extends CleanupJobs {
  @Job('orders')
  send() {}

  /** The way that a registry of an app finds the jobs of a class */
  names() {
    const prototype = Object.getPrototypeOf(this) as Record<string, () => void>
    return Object.getOwnPropertyNames(prototype).filter((name) =>
      Reflect.hasMetadata('job', prototype[name]!),
    )
  }
}

/** Keeps what a method has returned. The prototype is how such decorators keep the metadata of the others, as `@toss/nestjs-aop` does. */
const Kept = (): MethodDecorator => (_, __, descriptor) => {
  const original = descriptor.value as () => Promise<unknown>
  let promise: Promise<unknown> | undefined
  let value: unknown
  const kept = function (this: unknown) {
    if (value !== undefined) return value
    promise ??= original.call(this)
    void promise.then((result) => (value = result))
    return promise
  }
  descriptor.value = Object.setPrototypeOf(kept, original) as never
}

@Injectable()
class Rates {
  @Kept()
  async today(): Promise<number> {
    await wait(1)
    return 36
  }
}

type Row = { id: number; isDeleted?: boolean }

class Repository {
  find(): Row[] {
    return [{ id: 1 }, { id: 2, isDeleted: true }]
  }

  /** Only asks for a check that a child has written */
  save(row: Row) {
    return this.check === Repository.prototype.check ? row : this.check(row)
  }

  check(_: Row): Row {
    throw new Error('Not written yet')
  }
}

@Injectable()
class OrderRepository extends Repository {}

@Injectable()
class OldOrderRepository extends OrderRepository {}

/** What a plugin of an ORM does while the app starts, for every repository there is */
function hideDeletedRows() {
  const { find } = Repository.prototype
  Repository.prototype.find = function () {
    return find.call(this).filter(({ isDeleted }) => !isDeleted)
  }
}

class Hooks {
  onSaved() {
    return 'nothing to do'
  }

  /** The names of hooks that a child has written itself */
  own() {
    const prototype = Object.getPrototypeOf(this) as object
    return Object.getOwnPropertyNames(prototype).filter((name) => name.startsWith('on'))
  }
}

@Injectable()
class OrderHooks extends Hooks {}

/** A class in the old style, whose methods `for...in` finds */
function Counter() {}
Counter.prototype.count = () => 1

@Injectable()
class OrderCounter extends (Counter as unknown as new () => { count(): number }) {}

const _listen = ({ onPaid }: { onPaid: () => void }) => bus.on('named', onPaid)
const _leave = ({ onPaid }: { onPaid: () => void }) => bus.off('named', onPaid)

/** Its functions are found by names that are put together, or by whoever gets the object */
@Injectable()
class NamedListeners {
  onPaid = () => {}
  onShipped = () => {}

  constructor() {
    _listen(this)
    for (const event of ['Paid', 'Shipped'] as const) bus.on('named', this[`on${event}`])
  }

  close() {
    _leave(this)
    for (const event of ['Paid', 'Shipped'] as const) bus.off('named', this[`on${event}`])
  }
}

@Injectable()
class EveryListener {
  onPaid = () => {}

  constructor() {
    for (const name in this) bus.on('every', this[name] as () => void)
  }

  close() {
    for (const name in this) bus.off('every', this[name] as () => void)
  }
}

/** Gives NestJS a Proxy that refuses questions in place of itself */
@Injectable()
class Settings {
  readonly port = 80
  load = () => 'loaded'

  constructor() {
    // eslint-disable-next-line no-constructor-return -- what this is about
    return new Proxy(this, {
      get(target, key) {
        const isKnown =
          Object.hasOwn(target, key) || typeof key === 'symbol' || /^(?:then|on|before)/.test(key)
        if (isKnown) return Reflect.get(target, key)
        throw new Error(`There is no setting ${key}`)
      },
    })
  }
}

/** The order in which NestJS made these four, which wait for each other in different ways */
const created: string[] = []

const make = (name: string) => () => {
  created.push(name)
  return { name }
}

@Injectable()
class Report {
  @Inject('CONFIG') readonly config!: object

  constructor(@Inject('CONFIG') _: object) {
    created.push('Report')
  }
}

/** Refuses every question that it does not know, like a strict proxy of `nestjs-cls` before a request has started */
const strict = new Proxy(
  { user: 'Ann' },
  {
    get(target, key) {
      // NestJS itself asks every provider for these
      const isKnown = key in target || typeof key === 'symbol' || /^(?:then|on|before)/.test(key)
      if (isKnown) return Reflect.get(target, key)
      throw new Error(`Nobody has set ${key} yet`)
    },
  },
)

@Injectable()
class GivenService {
  constructor(
    @Inject('FEED') readonly feed: ReturnType<typeof createFeed>,
    @Inject('CONSUMER') readonly consumer: Consumer,
    @Inject(Socket) readonly socket: Socket,
    @Inject('HANDLERS') readonly handlers: { paid: typeof onPaid; onPaid: typeof onPaid },
    @Inject('UTIL') readonly util: { format: typeof format },
    @Inject('STRICT') readonly strict: { user: string },
    @Inject(AsyncLocalStorage) readonly storage: AsyncLocalStorage<string>,
    @Inject(Set) readonly names: Set<string>,
    @Inject(Mailer) readonly mailer: Mailer,
    @Inject(OrderJobs) readonly jobs: OrderJobs,
    @Inject(Rates) readonly rates: Rates,
    @Inject(OrderRepository) readonly orders: OrderRepository,
    @Inject(OldOrderRepository) readonly oldOrders: OldOrderRepository,
    @Inject('INVOICES') readonly invoices: Repository,
    @Inject(OrderHooks) readonly hooks: OrderHooks,
    @Inject(OrderCounter) readonly counter: OrderCounter,
    @Inject('COUNTER') readonly otherCounter: object,
    @Inject(NamedListeners) readonly named: NamedListeners,
    @Inject(EveryListener) readonly every: EveryListener,
    @Inject(Settings) readonly settings: Settings,
  ) {}
}

class OrderMissing extends Error {}

@Catch(OrderMissing)
class OrderFilter implements ExceptionFilter {
  catch(_: OrderMissing, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse()
    response.status(404).send({ missing: true })
  }
}

/** What the client of another service throws, such as the one of OpenAI */
class RateLimitError extends Error {
  status = 429
}

/** Answers with what it got: method, path and headers. Only `/never` gets no answer. */
const echo = createServer((request, response) => {
  if (request.url === '/never') return
  const { host, connection, traceparent, ...headers } = request.headers
  request.resume().on('end', () => {
    response.writeHead(request.url === '/broken' ? 502 : 200, { 'content-type': 'application/json' })
    response.end(JSON.stringify([request.method, request.url, headers]))
  })
})
await new Promise<void>((resolve) => echo.listen(0, '127.0.0.1', resolve))
const { port } = echo.address() as AddressInfo

const read = (request: http.ClientRequest) =>
  new Promise<string>((resolve, reject) => {
    request.on('error', reject).on('response', (response) => {
      let text = ''
      response.on('data', (part) => (text += part)).on('end', () => resolve(text))
    })
  })
type Case = (store: StoreService, request: IncomingMessage, given: GivenService) => unknown

const CASES: Record<string, Case> = {
  'a Promise that a service keeps': async (store) => {
    const first = store.load()
    const { name } = first.constructor
    return [name, store.isLoading(first), first === store.load(), await first, await store.load()]
  },
  'everyone who waits for a Promise, in the order in which they asked': async (store) => {
    const seen: unknown[] = []
    const counting = store.count()
    void counting.then((count) => seen.push('then', count))
    void counting.finally(() => seen.push('finally'))
    seen.push('await', await counting)
    void counting.then(() => seen.push('late'))
    await counting
    return seen
  },
  'a method that is no constructor': ({ count, fail }) =>
    [count, fail].map((method) => {
      try {
        return Reflect.construct(method, []) as unknown
      } catch (error) {
        return [(error as Error).name, Reflect.ownKeys(method).includes('prototype')]
      }
    }),
  'a copy of the request': (_, request) => Object.keys(request).filter((key) => !key.startsWith('_')),
  'a failure that nobody handles': async (store) => {
    const seen: string[] = []
    const hear = (error: Error) => void seen.push(error.message)
    process.on('unhandledRejection', hear)
    void store.fail()
    await wait(10)
    process.off('unhandledRejection', hear)
    return seen
  },
  'a failure that the service has handled itself': async (store) => {
    const seen: string[] = []
    const hear = (error: Error) => void seen.push(error.message)
    process.on('unhandledRejection', hear)
    void store.sendAnyway()
    await wait(10)
    process.off('unhandledRejection', hear)
    return seen
  },
  'throwing nothing': (store) => {
    try {
      return store.failWithNothing()
    } catch (error) {
      return ['caught', error === undefined]
    }
  },
  'a method that calls itself often': (store) => store.depth(2_000),
  'a query that is built in one place and run in another': async (store) => {
    const query = store.build().limit()
    const before = [query === store.query, store.query.runs, Object.keys(query)]
    return [before, await query, store.query.runs]
  },
  'an Observable with a member of its own': async (store) => {
    const prices = store.watchPrices()
    return [
      prices === store.prices,
      prices.currency,
      await firstValueFrom(prices.pipe(map((price) => price + 1))),
    ]
  },
  'the context of whoever subscribes': (store) =>
    tenant.run('inner', () => firstValueFrom(store.currentTenant())),
  'the context of the middleware': async () => {
    await wait(1)
    return tenant.getStore()
  },
  'the listeners of a request': (_, request) => {
    const { res } = request as IncomingMessage & { res?: ServerResponse }
    const count = (emitter?: http.IncomingMessage | ServerResponse) =>
      emitter?.eventNames().map((name) => [String(name), emitter.listenerCount(name)])
    return [count(request), count(res)]
  },
  'listeners that were added before a provider was ready': (_, __, { feed, consumer, socket }) => {
    feed.stop()
    bus.off('consumer', consumer.handle).off('consumer', consumer.receive)
    socket.close()
    return bus.eventNames()
  },
  'a listener of a provider that gave itself to another one': (_, __, { mailer }) => mailer.close(),
  'functions that the app keeps elsewhere too': (_, __, given) => [
    given.handlers.paid === onPaid,
    given.handlers.onPaid === onPaid,
    given.util.format === format,
  ],
  'classes of JavaScript and Node.js as providers': (_, __, { storage, names }) => [
    storage.run('acme', () => storage.getStore()),
    names.add('Ann').has('Ann'),
    Set.prototype.has === has,
    AsyncLocalStorage.prototype.run === run,
  ],
  'the methods that a class writes itself': (_, __, { jobs, hooks }) => [jobs.names(), hooks.own()],
  'a method that a class only inherits': (_, __, { orders }) => orders.save({ id: 3 }),
  'a method that the app replaces on the parent class later': (_, __, given) => {
    const repositories = [given.orders, given.oldOrders, given.invoices]
    const before = repositories.map((repository) => repository.find())
    hideDeletedRows()
    return [before, repositories.map((repository) => repository.find())]
  },
  'what for...in finds': (_, __, { counter, otherCounter }) => {
    const found: string[] = []
    for (const service of [counter, otherCounter]) for (const name in service) found.push(name)
    return [found, Object.keys(otherCounter)]
  },
  'a decorator that gives its function the prototype of the one it stands in for': async (
    _,
    __,
    { rates },
  ) => {
    const first = rates.today()
    return [rates.today() === first, await first, await rates.today()]
  },
  'listeners that are found by another name': (_, __, { named, every }) => {
    named.close()
    every.close()
    return bus.eventNames()
  },
  'a Proxy that a class puts in place of itself': (_, __, { settings }) => [settings.port, settings.load()],
  'what the app adds to the message of an error': async (store) => {
    try {
      return await store.fail()
    } catch (error) {
      ;(error as Error).message = `Order 5: ${(error as Error).message}`
      return (error as Error).stack!.split('\n')[0]
    }
  },
  'the order in which NestJS made the providers': () => created,
  'a Proxy that refuses questions': (_, __, { strict: { user } }) => user,
  'a method that returns a Proxy that refuses questions': (store) => store.settings().user,
  'http.get with a URL that has a password': () =>
    read(http.get(new URL(`http://shop:p%40ss%3A1@127.0.0.1:${port}/items?token=1`))),
  'http.request without options': () => read(http.request(`http://127.0.0.1:${port}/`, undefined!).end()),
  'http.request with a list of headers': () =>
    read(
      http
        .request({ port, host: '127.0.0.1', headers: ['Host', 'shop.test', 'X-One', '1', 'X-One', '2'] })
        .end(),
    ),
  'http.request with an answer that nobody reads': async () => {
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 })
    for (let round = 0; round < 3; round++)
      await new Promise((resolve) => http.get({ port, host: '127.0.0.1', agent }).on('close', resolve))
    agent.destroy()
    return 'closed'
  },
  'http.request that is given up': () =>
    read(http.get(`http://127.0.0.1:${port}/never`, { signal: AbortSignal.timeout(20) })).catch(
      (error: Error) => error.name,
    ),
  'a line of the log that a function makes': () => {
    let made = 0
    const lines: string[] = []
    const write = process.stdout.write.bind(process.stdout)
    process.stdout.write = (line) => lines.push(String(line)) > 0
    for (const logger of [new ConsoleLogger(), new ConsoleLogger({ json: true })])
      logger.log(() => `line ${++made}`, { order: 7 })
    process.stdout.write = write
    // The time and the process are different every time
    return [made, lines.map((line) => line.replace(/\d{3,}|\d+:\d+:\d+|\+\d+ms/g, ''))]
  },
  'fetch with a body': async () => {
    const response = await fetch(`http://127.0.0.1:${port}/items`, {
      method: 'POST',
      body: '{"a":1}',
      headers: { 'content-type': 'application/json' },
    })
    return response.text()
  },
}

@Controller()
class CasesController {
  constructor(
    @Inject(StoreService) private readonly store: StoreService,
    @Inject(GivenService) private readonly given: GivenService,
  ) {}

  @Get('cases')
  names() {
    return Object.keys(CASES)
  }

  @Get('cases/:name')
  async run(@Param('name') name: string, @Req() request: IncomingMessage & { raw?: IncomingMessage }) {
    const run = new Map(Object.entries(CASES)).get(name)
    if (typeof run !== 'function') throw new NotFoundException()
    return { result: await run(this.store, request.raw ?? request, this.given) }
  }

  @Get('denied')
  @Rule('deny')
  @UseGuards(RuleGuard)
  denied() {
    return 'let through'
  }

  @Get('manual')
  @UseGuards(ManualGuard)
  manual() {
    return 'ok'
  }

  @Get('own-answer')
  ownAnswer(@Res() response: { status(code: number): { send(body: string): void } }) {
    response.status(202).send('later')
  }

  @Get('errors/missing')
  @UseFilters(OrderFilter)
  missing() {
    throw new OrderMissing('No order 1')
  }

  @Get('errors/rate-limit')
  rateLimit() {
    throw new RateLimitError('Too many tokens')
  }

  @Get('errors/not-found')
  notFound() {
    return this.store.notFound()
  }

  @Get('errors/teapot')
  teapot() {
    throw new HttpException({ short: true }, 418)
  }

  @Get('errors/object')
  object() {
    throw { reason: 'closed', iban: 'TH123' }
  }

  @Get('errors/stream')
  stream() {
    return throwError(() => new Error('The stream broke'))
  }

  @Get('errors/upstream')
  async upstream() {
    const response = await fetch(`http://127.0.0.1:${port}/broken`)
    return { status: response.status }
  }
}

@Module({
  imports: [VittasModule.forRoot()],
  controllers: [CasesController],
  providers: [
    StoreService,
    // Also a provider, for the guard that runs it
    TenantMiddleware,
    GivenService,
    Socket,
    { provide: 'FEED', useFactory: createFeed },
    { provide: 'CONSUMER', useFactory: createConsumer },
    { provide: 'HANDLERS', useValue: { paid: onPaid, onPaid } },
    { provide: 'UTIL', useValue: util },
    { provide: 'STRICT', useFactory: () => strict },
    AsyncLocalStorage,
    Set,
    Mailbox,
    Mailer,
    OrderJobs,
    Rates,
    OrderRepository,
    OldOrderRepository,
    { provide: 'INVOICES', useFactory: () => new Repository() },
    OrderHooks,
    OrderCounter,
    { provide: 'COUNTER', useFactory: () => new (Counter as unknown as new () => object)() },
    NamedListeners,
    EveryListener,
    Settings,
    { provide: 'CONFIG', useFactory: make('config') },
    { provide: 'CONNECTION', inject: ['CONFIG'], useFactory: make('connection') },
    { provide: 'MODELS', inject: ['CONNECTION'], useFactory: make('models') },
    Report,
    SessionGuard,
    { provide: APP_GUARD, useExisting: SessionGuard },
  ],
})
class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(TenantMiddleware).forRoutes('*path')
  }
}

const app = process.env.FASTIFY
  ? await NestFactory.create(AppModule, new FastifyAdapter(), { logger: false })
  : await NestFactory.create(AppModule, { logger: false })
await app.listen(Number(process.env.PORT))
console.log('listening')
