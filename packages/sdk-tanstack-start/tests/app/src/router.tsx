import { createRouter } from '@tanstack/react-router'
import { routeTree } from './routeTree.gen'

export const getRouter = () =>
  createRouter({
    routeTree,
    defaultErrorComponent: ({ error }) => <p>Broken: {(error as Error | undefined)?.message}</p>,
    defaultNotFoundComponent: () => <p>Nothing here</p>,
  })

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof getRouter>
  }
}
