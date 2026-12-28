import 'reflect-metadata'
import type { sendUnaryData, ServerDuplexStream, ServerReadableStream } from '@grpc/grpc-js'
import {
  Controller,
  Get,
  Inject,
  Injectable,
  Module,
  NotFoundException,
  type OnModuleInit,
  Param,
} from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import {
  type ClientGrpc,
  ClientsModule,
  GrpcMethod,
  type GrpcOptions,
  GrpcStreamCall,
  GrpcStreamMethod,
  Transport,
} from '@nestjs/microservices'
import { VittasModule } from '@vittas/nestjs'
import { from, mergeMap, type Observable, toArray } from 'rxjs'

const stock: GrpcOptions = {
  transport: Transport.GRPC,
  options: {
    package: 'stock',
    protoPath: process.env.PROTO_PATH!,
    url: `127.0.0.1:${process.env.GRPC_PORT}`,
  },
}

type Items = { count: number }

@Injectable()
class StockService {
  async save(count: number): Promise<Items> {
    await new Promise((resolve) => setTimeout(resolve, 3))
    if (count === 500) throw new Error('The warehouse did not answer')
    return { count }
  }
}

@Controller()
class StockController {
  constructor(@Inject(StockService) private readonly stock: StockService) {}

  @GrpcMethod('Stock', 'Reserve')
  reserve({ count }: Items) {
    return this.stock.save(count)
  }

  @GrpcStreamMethod('Stock', 'Count')
  count(items: Observable<Items>) {
    return items.pipe(
      toArray(),
      mergeMap((all) => this.stock.save(all.length)),
    )
  }

  @GrpcStreamMethod('Stock', 'Track')
  track(items: Observable<Items>) {
    return items.pipe(mergeMap(({ count }) => this.stock.save(count)))
  }

  @GrpcStreamCall('Stock', 'CountByHand')
  countByHand(call: ServerReadableStream<Items, Items>, answer: sendUnaryData<Items>) {
    let count = 0
    call.on('data', () => count++)
    call.on('end', () => {
      this.stock.save(count === 3 ? 500 : count).then((items) => answer(null, items), answer)
    })
  }

  @GrpcStreamCall('Stock', 'TrackByHand')
  trackByHand(call: ServerDuplexStream<Items, Items>) {
    const saving: Promise<unknown>[] = []
    call.on('data', ({ count }: Items) => {
      saving.push(this.stock.save(count).then((items) => call.write(items)))
    })
    call.on('end', () => void Promise.all(saving).then(() => call.end()))
  }
}

type Call = (input: Items | Observable<Items>) => Observable<Items>

@Controller()
class CallerController implements OnModuleInit {
  #stock = new Map<string, Call>()

  constructor(@Inject('STOCK') private readonly client: ClientGrpc) {}

  onModuleInit() {
    this.#stock = new Map(Object.entries(this.client.getService<Record<string, Call>>('Stock')))
  }

  @Get('one')
  one() {
    return this.#stock.get('reserve')!({ count: 1 })
  }

  @Get('many/:method/:times')
  many(@Param('method') method: string, @Param('times') times: string) {
    const call = this.#stock.get(method)
    if (typeof call !== 'function') throw new NotFoundException()
    const items = Array.from({ length: Number(times) }, (_, index) => ({ count: index + 1 }))
    return call(from(items)).pipe(toArray())
  }
}

@Module({
  imports: [VittasModule.forRoot(), ClientsModule.register([{ name: 'STOCK', ...stock }])],
  controllers: [StockController, CallerController],
  providers: [StockService],
})
class AppModule {}

const app = await NestFactory.create(AppModule, { logger: false })
app.connectMicroservice(stock)
await app.startAllMicroservices()
await app.listen(Number(process.env.PORT))
console.log('listening')
