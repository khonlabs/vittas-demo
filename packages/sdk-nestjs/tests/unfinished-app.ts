import 'reflect-metadata'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import {
  type CallHandler,
  Controller,
  Get,
  Module,
  type NestInterceptor,
  Post,
  Req,
  Res,
  StreamableFile,
  UseInterceptors,
} from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import { FastifyAdapter } from '@nestjs/platform-fastify'
import { VittasModule } from '@vittas/nestjs'

/** Requests that end before the whole answer has arrived, because of the caller or because of the app */

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

class UploadInterceptor implements NestInterceptor {
  intercept(_: unknown, next: CallHandler) {
    return next.handle()
  }
}

async function* breakingRows() {
  yield 'a part'
  await wait(20)
  throw new Error('The report broke')
}

/** Longer than what a connection holds, so it only ends when the caller reads it */
async function* rows() {
  for (;;) {
    yield 'row\n'.repeat(5_000)
    await wait(1)
  }
}

/** The way multer hears that the caller left */
const aborted = (request: IncomingMessage) =>
  new Promise<void>((resolve) => {
    request.on('aborted', resolve).resume()
  })

@Controller()
@UseInterceptors(UploadInterceptor)
class FilesController {
  @Get('broken')
  broken() {
    return new StreamableFile(Readable.from(breakingRows()))
  }

  /** Closes the connection with an error of its own, the way Koa does for a stream that broke */
  @Get('given-up')
  givenUp(@Res() answer: ServerResponse & { raw?: ServerResponse }) {
    const response = answer.raw ?? answer
    const error = new Error('The export broke')
    response.write('a part')
    response.destroy(error)
    throw error
  }

  @Get('download')
  download() {
    return new StreamableFile(Readable.from(rows()))
  }

  @Post('upload')
  async upload(@Req() request: IncomingMessage & { raw?: IncomingMessage }) {
    await aborted(request.raw ?? request)
    throw new Error('Request aborted')
  }

  /** Hears of it when the request is over already */
  @Post('late-upload')
  async lateUpload(@Req() request: IncomingMessage & { raw?: IncomingMessage }) {
    await aborted(request.raw ?? request)
    await wait(50)
    throw new Error('Request aborted')
  }

  @Post('failed-upload')
  async failedUpload(@Req() request: IncomingMessage & { raw?: IncomingMessage }) {
    await aborted(request.raw ?? request)
    throw new Error('The disk is full')
  }

  @Post('late-failed-upload')
  async lateFailedUpload(@Req() request: IncomingMessage & { raw?: IncomingMessage }) {
    await aborted(request.raw ?? request)
    await wait(50)
    throw new Error('The disk is full')
  }
}

@Module({ imports: [VittasModule.forRoot()], controllers: [FilesController] })
class AppModule {}

const options = { bodyParser: false, logger: false } as const
const adapter = new FastifyAdapter()
if (process.env.FASTIFY)
  adapter
    .getInstance()
    .addContentTypeParser('*', (_request: unknown, _payload: unknown, done: (error: null) => void) =>
      done(null),
    )
const app = process.env.FASTIFY
  ? await NestFactory.create(AppModule, adapter, options)
  : await NestFactory.create(AppModule, options)
await app.listen(Number(process.env.PORT))
console.log('listening')
