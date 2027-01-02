import 'reflect-metadata'
import type { ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import {
  Controller,
  Get,
  Header,
  HttpCode,
  type MessageEvent,
  Module,
  Post,
  Res,
  Sse,
  StreamableFile,
} from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import { FastifyAdapter } from '@nestjs/platform-fastify'
import { WsAdapter } from '@nestjs/platform-ws'
import { WebSocketGateway } from '@nestjs/websockets'
import { VittasModule } from '@vittas/nestjs'
import { brokenParts, EVENTS, LINES, parts, writeParts } from '@vittas/testing/open-answers-app'
import { from, map, NEVER, type Observable } from 'rxjs'

/** Express has the answer of Node.js itself, and Fastify one of its own around it */
type Reply = ServerResponse & { hijack?: () => void; raw?: ServerResponse }

function write(reply: Reply, contentType: string) {
  reply.hijack?.()
  return writeParts(reply.raw ?? reply, contentType)
}

@Controller()
class AnswersController {
  @Sse('events')
  events(): Observable<MessageEvent> {
    return from(parts()).pipe(map((data) => ({ data })))
  }

  @Sse('silence')
  silence(): Observable<MessageEvent> {
    return NEVER
  }

  @Post('tools')
  useTool(@Res() reply: Reply) {
    return write(reply, EVENTS)
  }

  @Post('words')
  say(@Res() reply: Reply) {
    return write(reply, LINES)
  }

  @Get('export')
  export(@Res() reply: Reply) {
    return write(reply, 'text/csv')
  }

  @Get('broken')
  @Header('content-type', 'text/plain')
  breakOff() {
    return new StreamableFile(Readable.from(brokenParts(), { objectMode: false }))
  }

  @Get('order')
  find() {
    return { id: 1 }
  }

  @Post('order')
  @HttpCode(200)
  create() {
    return { id: 1 }
  }
}

@WebSocketGateway({ path: '/chat' })
class ChatGateway {}

@Module({
  imports: [VittasModule.forRoot()],
  controllers: [AnswersController],
  providers: [ChatGateway],
})
class AppModule {}

const app = process.env.FASTIFY
  ? await NestFactory.create(AppModule, new FastifyAdapter(), { logger: false })
  : await NestFactory.create(AppModule, { logger: false })
app.useWebSocketAdapter(new WsAdapter(app))
await app.listen(Number(process.env.PORT))
console.log('listening')
