import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import {
  type ArgumentMetadata,
  type ArgumentsHost,
  Body,
  type CanActivate,
  Catch,
  Controller,
  createParamDecorator,
  type ExceptionFilter,
  Get,
  Inject,
  Injectable,
  InternalServerErrorException,
  mixin,
  Module,
  type NestInterceptor,
  Post,
  UseFilters,
  UseGuards,
  UseInterceptors,
  ValidationPipe,
} from '@nestjs/common'
import { HttpAdapterHost } from '@nestjs/core'
import { Type } from 'class-transformer'
import { IsInt, ValidateNested } from 'class-validator'
import { z } from 'zod'

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** The same way `@nestjs/passport` makes `AuthGuard('jwt')` */
function AuthGuard() {
  class MixinAuthGuard {
    async canActivate() {
      await wait(2)
      return true
    }
  }
  return mixin(MixinAuthGuard)
}

const CurrentUser = createParamDecorator(async function currentUser() {
  await wait(2)
  return { id: 1 }
})

class Line {
  @IsInt()
  quantity!: number
}

class NewOrder {
  @IsInt()
  amount!: number

  @ValidateNested({ each: true })
  @Type(() => Line)
  lines!: Line[]
}

/** Sends everything through a method that is only for itself, like the client of Prisma */
class ApiClient {
  async _request(answer: number) {
    await wait(2)
    return answer
  }
}

class StripeClient extends ApiClient {
  balance() {
    return this._request(100)
  }
}

@Injectable()
class LedgerClient extends ApiClient {
  total() {
    return this._request(2)
  }
}

class MailClient {
  async send() {
    await wait(2)
  }
}

/** Has nothing to do with options or with the message clients of NestJS */
class AdoptionsService {
  async dispatchEvent() {
    await wait(2)
  }
}

/** Keeps a class, a callback and a listener of its own, the way a TypeORM repository and many clients do */
class Repository {
  readonly changes = new EventEmitter()

  constructor(
    readonly target: unknown,
    readonly serialize: () => string,
  ) {
    this.changes.on('change', this.refresh)
  }

  refresh() {}

  async close() {
    await wait(2)
    this.changes.off('change', this.refresh)
    return {
      target: this.target === Line,
      serialize: this.serialize === serialize,
      listeners: this.changes.listenerCount('change'),
    }
  }
}

const serialize = () => 'line'

/** Its error can be read but not replaced */
class StrictPipe extends ValidationPipe {}
Object.defineProperty(StrictPipe.prototype, 'transform', {
  value(this: ValidationPipe, value: unknown, metadata: ArgumentMetadata) {
    return ValidationPipe.prototype.transform.call(Object.freeze(this), value, metadata)
  },
})

@Injectable()
class AccountService {
  constructor(
    @Inject('PAYMENTS') private readonly payments: StripeClient,
    @Inject('MAILER') private readonly mails: MailClient,
    @Inject(LedgerClient) private readonly ledger: LedgerClient,
    @Inject('AdoptionsService') private readonly adoptions: AdoptionsService,
  ) {}

  show = async (user: { id: number }) => {
    const balance = await this.payments.balance()
    await this.mails.send()
    await this.adoptions.dispatchEvent()
    return { ...user, balance, entries: await this.ledger.total() }
  }
}

/** Has a method for every level, like the loggers of nestjs-pino and nest-winston */
@Injectable()
class LineLogger {
  info(line: string) {
    console.log(line)
  }

  warn(line: string) {
    console.warn(line)
  }

  error(line: string) {
    console.error(line)
  }
}

@Injectable()
class NotesService {
  constructor(
    @Inject(LineLogger) private readonly logger: LineLogger,
    @Inject('LOGGER') private readonly made: LineLogger,
  ) {}

  write() {
    this.logger.warn('Written by a class')
    this.made.warn('Written by what a factory made')
    return { written: 2 }
  }
}

/** The two that nestjs-cls adds to every request */
const objectGuard: CanActivate = { canActivate: () => true }
const objectInterceptor: NestInterceptor = { intercept: (_, next) => next.handle() }

/** The way the exceptions of nestjs-zod are written, which say nothing about the fields */
class ZodSerializationException extends InternalServerErrorException {
  constructor(private readonly error: unknown) {
    super()
  }

  getZodError() {
    return this.error
  }
}

class AccountFrozen extends Error {}

@Catch(AccountFrozen)
class AccountFrozenFilter implements ExceptionFilter {
  constructor(@Inject(HttpAdapterHost) private readonly host: HttpAdapterHost) {}

  async catch(_: AccountFrozen, host: ArgumentsHost) {
    await wait(2)
    this.host.httpAdapter.reply(host.switchToHttp().getResponse(), { frozen: true }, 409)
  }
}

@Controller('account')
class AccountController {
  constructor(
    @Inject(AccountService) private readonly accounts: AccountService,
    @Inject('LINES') private readonly lines: Repository,
    @Inject('FILES') private readonly files: typeof fs,
    @Inject(NotesService) private readonly notes: NotesService,
  ) {}

  @Get('untouched')
  async untouched() {
    return { ...(await this.lines.close()), files: this.files === fs && fs.existsSync.name === 'existsSync' }
  }

  @Post('strict')
  strict(@Body(new StrictPipe({ expectedType: NewOrder })) order: NewOrder) {
    return order
  }

  @Get()
  @UseGuards(AuthGuard())
  show(@CurrentUser() user: { id: number }) {
    return this.accounts.show(user)
  }

  @Post('orders')
  order(
    @Body(new ValidationPipe({ expectedType: NewOrder, whitelist: true, forbidNonWhitelisted: true }))
    order: NewOrder,
  ) {
    return order
  }

  @Get('notes')
  @UseGuards(objectGuard)
  @UseInterceptors(objectInterceptor)
  write() {
    return this.notes.write()
  }

  @Get('wrong-answer')
  wrongAnswer() {
    const { error } = z.object({ iban: z.number() }).safeParse({ iban: 'TH123' })
    throw new ZodSerializationException(error)
  }

  @Get('frozen')
  @UseFilters(AccountFrozenFilter)
  frozen() {
    throw new AccountFrozen('account 42 is frozen')
  }
}

/** Providers, filters and arguments made in every way that NestJS offers */
@Module({
  controllers: [AccountController],
  providers: [
    AccountService,
    LedgerClient,
    { provide: 'PAYMENTS', useFactory: () => new StripeClient() },
    { provide: 'MAILER', useValue: new MailClient() },
    { provide: 'AdoptionsService', useFactory: () => new AdoptionsService() },
    { provide: 'LINES', useFactory: () => new Repository(Line, serialize) },
    { provide: 'FILES', useValue: fs },
    LineLogger,
    { provide: 'LOGGER', useFactory: () => new LineLogger() },
    NotesService,
  ],
})
export class AccountModule {}
