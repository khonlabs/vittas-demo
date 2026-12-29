/** Runs the sample app the way `vite dev` does, where Vite answers the files of the app on the same server */
import { createServer } from 'vite'

const server = await createServer({
  root: process.env.APP,
  server: { port: Number(process.env.PORT), strictPort: true },
  logLevel: 'warn',
})
await server.listen()
console.log('listening')
