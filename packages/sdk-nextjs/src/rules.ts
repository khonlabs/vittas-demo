import type { IncomingMessage } from 'node:http'
import { type FrameworkRules, originalFrames } from '@vittas/sdk'
import { manifestReader } from './manifest'
import { buildFolder, chosenRoute } from './next'
import { leaveWorkUnit } from './work-units'

const pathOf = ({ url = '' }: IncomingMessage) => url.split('?', 1)[0]!

/**
 * One page asks for dozens of files that `next build` made. They run no code of the app, and would make every number look fast and healthy.
 * Pictures and the data of a page are work, so they count. `__nextjs` is what the browser asks `next dev` for.
 */
const BUILT_FILE = /\/(?:_next\/(?!image(?:$|\/)|data\/)|__nextjs)/

const IMAGES = /\/_next\/image\/?$/

type Page = { page: string; regex: string }
type Routes = { basePath?: string; staticRoutes?: Page[]; dynamicRoutes?: Page[] }

/** In the order in which Next.js tries them */
const readRoutes = manifestReader(
  'routes-manifest.json',
  ({ basePath = '', staticRoutes = [], dynamicRoutes = [] }: Routes) => ({
    basePath,
    routes: [...staticRoutes, ...dynamicRoutes].map(({ page, regex }) => ({
      page,
      pattern: new RegExp(regex),
    })),
  }),
)

/** A request that `proxy.ts` answered never got to choosing a route */
function lookUp(path: string) {
  const { basePath, routes } = readRoutes() ?? { basePath: '', routes: [] }
  const own = path.startsWith(basePath) ? path.slice(basePath.length) || '/' : path
  return routes.find(({ pattern }) => pattern.test(own))?.page
}

export const rules: FrameworkRules = {
  isMeasured: (request) => !BUILT_FILE.test(pathOf(request)),
  routeOf(request) {
    const path = pathOf(request)
    if (IMAGES.test(path)) return '/_next/image'
    return chosenRoute(request) ?? lookUp(path)
  },
  originalFrames(frames) {
    const build = buildFolder()
    return build ? originalFrames(frames, build) : frames
  },
  aside: leaveWorkUnit,
}
