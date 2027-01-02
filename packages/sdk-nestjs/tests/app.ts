import 'reflect-metadata'
import { EventEmitter } from 'node:events'
import type { ServerResponse } from 'node:http'
import {
  type CallHandler,
  type CanActivate,
  ConsoleLogger,
  Controller,
  Copy,
  type ExecutionContext,
  Get,
  Inject,
  Injectable,
  Logger,
  type MiddlewareConsumer,
  Module,
  type NestInterceptor,
  type NestMiddleware,
  type NestModule,
  NotFoundException,
  Param,
  ParseIntPipe,
  Post,
  Scope,
  SetMetadata,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common'
import { APP_INTERCEPTOR, NestFactory, Reflector } from '@nestjs/core'
import { FastifyAdapter } from '@nestjs/platform-fastify'
import { Interval, ScheduleModule } from '@nestjs/schedule'
import { VittasModule } from '@vittas/nestjs'
import { defer, delay, map, type Observable, Subject } from 'rxjs'
import { AccountModule } from './account-module'

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

@Injectable()
class BankClient {
  async charge(id: number) {
    const response = await fetch(`${process.env.BANK_URL}/charges/tok_9f8e7d6c5b4a?key=secret`)
    return { id, ...((await response.json()) as object) }
  }
}

/** A logger of the app, which takes over how NestJS prints */
@Injectable()
class AuditLogger extends ConsoleLogger {}

@Injectable()
class OrdersService {
  readonly changes = new Subject<number>()
  private readonly logger = new Logger('OrdersService')
  /** The same object for everyone, and every subscriber starts its work again */
  private readonly prices = defer(() => this.loadPrices())

  constructor(
    @Inject(BankClient) private readonly bank: BankClient,
    @Inject(AuditLogger) private readonly audit: AuditLogger,
  ) {}

  async find(id: number) {
    await wait(3)
    if (id === 404) throw new NotFoundException()
    if (id === 500) throw new Error('The database did not answer')
    return { id, label: this.label(id) }
  }

  pay(id: number) {
    this.logger.log('Nobody asked for this level')
    let calls = 0
    this.logger.warn(() => `Charging the card, asked ${++calls} times`, { id, card: { token: 'tok_1' } })
    return this.bank.charge(id)
  }

  watch(id: number): Observable<{ id: number }> {
    return defer(() => Promise.resolve({ id })).pipe(delay(5))
  }

  subject() {
    return this.changes
  }

  async refund(id: number) {
    await wait(2)
    this.audit.warn('Money went back', 'Audit')
    return { id }
  }

  watchPrices() {
    return this.prices
  }

  async loadPrices() {
    await wait(2)
    return { price: 1 }
  }

  private label(id: number) {
    return `#${id}`
  }
}

/** Starts with the first request that needs it, and goes on for as long as the app runs */
@Injectable()
class RatesService {
  private readonly logger = new Logger('RatesService')

  constructor(@Inject(BankClient) private readonly bank: BankClient) {}

  async refresh() {
    await this.bank.charge(1)
    this.logger.warn('The rates are new')
    setTimeout(() => void this.refresh(), 500)
  }
}

@Injectable({ scope: Scope.REQUEST })
class CartService {
  constructor(@Inject('SESSION') private readonly session: { items: number }) {}

  async load() {
    await wait(2)
    return this.session
  }
}

async function readSession() {
  await wait(2)
  return { items: 1 }
}

@Injectable()
class StockService {
  private readonly sales = new EventEmitter()

  constructor() {
    this.sales.on('sale', this.count)
  }

  count() {}

  close() {
    this.sales.off('sale', this.count)
    return this.sales.listenerCount('sale')
  }
}

@Injectable()
class CleanupService {
  @Interval(100)
  async removeExpired() {
    await wait(2)
  }
}

@Injectable()
class RolesGuard implements CanActivate {
  constructor(@Inject(Reflector) private readonly reflector: Reflector) {}

  async canActivate(context: ExecutionContext) {
    await wait(2)
    const role = this.reflector.get<string>('role', context.getHandler())
    return context.switchToHttp().getRequest().headers.role === role
  }
}

@Injectable()
class TimingInterceptor implements NestInterceptor {
  intercept(_: ExecutionContext, next: CallHandler) {
    return next.handle().pipe(map((data) => data))
  }
}

@Injectable()
class EnvelopeInterceptor implements NestInterceptor {
  async intercept(_: ExecutionContext, next: CallHandler) {
    await wait(1)
    return next.handle().pipe(map((data) => ({ data })))
  }
}

@Injectable()
class LocaleMiddleware implements NestMiddleware {
  async use(_: unknown, __: unknown, next: () => void) {
    await wait(1)
    next()
  }
}

/** The way `ClsMiddleware` of nestjs-cls is written */
@Injectable()
class ArrowMiddleware implements NestMiddleware {
  use = (_: unknown, response: ServerResponse, next: () => void) => {
    response.setHeader('x-arrow', 'yes')
    next()
  }
}

const guardWithoutClass: CanActivate = Object.assign(Object.create(null), { canActivate: () => true })

function requestId(_: unknown, __: unknown, next: () => void) {
  next()
}

@Controller('orders')
class OrdersController {
  private readonly laterStarted = Promise.withResolvers<void>()

  constructor(
    @Inject(OrdersService) private readonly orders: OrdersService,
    @Inject(RatesService) private readonly rates: RatesService,
  ) {}

  @Get('rates/live')
  liveRates() {
    void this.rates.refresh()
    return { isLive: true }
  }

  @Get(':id')
  find(@Param('id', ParseIntPipe) id: number) {
    return this.orders.find(id)
  }

  @Copy(':id')
  copy(@Param('id', ParseIntPipe) id: number) {
    return { copyOf: id }
  }

  @Get(':id/watch')
  watch(@Param('id', ParseIntPipe) id: number) {
    return this.orders.watch(id)
  }

  @Get('changes/same')
  sameSubject() {
    return { same: this.orders.subject() === this.orders.changes }
  }

  @Post(':id/refund')
  refund(@Param('id', ParseIntPipe) id: number) {
    return this.orders.refund(id)
  }

  /** Has the Observable for a while before it subscribes */
  @Get('prices/later')
  async laterPrices() {
    const prices = this.orders.watchPrices()
    this.laterStarted.resolve()
    await wait(50)
    return prices
  }

  /** Gets the same one in the meantime */
  @Get('prices/now')
  async prices() {
    await this.laterStarted.promise
    return this.orders.watchPrices()
  }

  @Post(':id/pay')
  @SetMetadata('role', 'member')
  @UseGuards(RolesGuard)
  @UseInterceptors(EnvelopeInterceptor)
  pay(@Param('id', ParseIntPipe) id: number) {
    return this.orders.pay(id)
  }
}

@Controller('cart')
class CartController {
  constructor(
    @Inject(CartService) private readonly cart: CartService,
    @Inject(StockService) private readonly stock: StockService,
  ) {}

  @Get('listeners')
  listeners() {
    return { left: this.stock.close() }
  }

  @Get()
  @UseGuards(guardWithoutClass)
  load() {
    return this.cart.load()
  }
}

@Module({
  imports: [VittasModule.forRoot(), ScheduleModule.forRoot(), AccountModule],
  controllers: [OrdersController, CartController],
  providers: [
    BankClient,
    AuditLogger,
    OrdersService,
    RatesService,
    CartService,
    { provide: 'SESSION', scope: Scope.REQUEST, useFactory: readSession },
    StockService,
    CleanupService,
    { provide: APP_INTERCEPTOR, useClass: TimingInterceptor },
  ],
})
class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(LocaleMiddleware, requestId).exclude('cart').forRoutes('*path')
    consumer.apply(ArrowMiddleware).forRoutes('cart')
  }
}

const app = process.env.FASTIFY
  ? await NestFactory.create(AppModule, new FastifyAdapter(), { logger: ['error', 'warn'] })
  : await NestFactory.create(AppModule, { logger: ['error', 'warn'] })
app.use(function verifySignature(_: unknown, __: unknown, next: () => void) {
  next()
})
app.enableShutdownHooks()
await app.listen(Number(process.env.PORT))
console.log('listening')
