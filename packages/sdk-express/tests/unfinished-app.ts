import { pipeline } from 'node:stream'
import { vittas } from '@vittas/express'
import type Express from 'express'

/** Requests that end before the whole answer has arrived, because of the caller or because of the app */
const { default: express }: { default: typeof Express } = await import(process.env.EXPRESS ?? 'express')

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const app = vittas(express())

/** Longer than what a connection holds, so it only ends when the caller reads it */
async function* rows() {
  for (;;) {
    yield 'row\n'.repeat(5_000)
    await wait(1)
  }
}

app.get('/download', (_, response, next) => {
  // Bun is often installed in a hidden folder, which Express does not send files from
  response.download(process.execPath, 'app', { dotfiles: 'allow' }, (error) => error && next(error))
})
app.get('/export', (_, response, next) => {
  pipeline(rows(), response, (error) => error && next(error))
})
/** Multer does the same */
app.post('/upload', function readFile(request, _response, next) {
  request.on('aborted', () => next(new Error('Request aborted')))
  request.resume()
})
app.post('/json', express.json({ type: () => true }), (_, response) => {
  response.send('read')
})
app.post('/failed-upload', function readFile(request, _response, next) {
  request.on('aborted', () => next(new Error('The disk is full')))
  request.resume()
})
app.get('/broken', async function writeReport(_, response, next) {
  response.write('part')
  await wait(5)
  next(new Error('The report broke'))
})
app.get('/given-up', async function writeReport(_, response, next) {
  response.write('part')
  await wait(5)
  const error = new Error('The report was given up')
  response.destroy(error)
  // Whoever waits for the answer hears of it when the connection is closed
  response.once('close', () => next(error))
})
app.use(((error, _request, response, next) => {
  if (response.headersSent) return next(error)
  response.status(500).send('failed')
}) satisfies Express.ErrorRequestHandler)

app.listen(Number(process.env.PORT), () => console.log('listening'))
