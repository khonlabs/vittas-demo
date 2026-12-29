import type { Attributes, AttributeValue } from '@opentelemetry/api'
import { layerOf, NOTABLE_MS, type StepOptions } from '@vittas/sdk'
import { FALLBACKS, nameOfHandler } from './next'

/** What Next.js calls the span, and what it says about it */
type NextSpan = { name: string; attributes: Attributes; version: string }

/** Making the page is work of Next.js and React, so it only shows when it takes long */
const describeRender = (route: string): StepOptions => ({
  name: `render ${route}`,
  layer: 'request',
  native: 'page',
  notableMs: NOTABLE_MS,
})

const textOf = (attribute: AttributeValue | undefined) => (typeof attribute === 'string' ? attribute : '')

const routeOf = ({ attributes }: NextSpan) => textOf(attributes['next.route'])

/** `middleware.ts` became `proxy.ts` in Next.js 16. Before that it gave its spans no real version. */
const proxyName = ({ version }: NextSpan) => (Number.parseInt(version, 10) >= 16 ? 'proxy' : 'middleware')

/**
 * The spans that run code of the app, by their `next.span_type`, which Next.js documents.
 * The others are its own work between them, or a request, which the SDK sees by itself.
 */
const STEPS: Record<string, (span: NextSpan) => StepOptions> = {
  'Middleware.execute': (span) => {
    const name = proxyName(span)
    return { name, layer: layerOf(name, 'middleware'), native: `${name}.ts` }
  },
  'NextNodeServer.findPageComponents': () => ({
    name: 'load route',
    layer: 'request',
    native: 'module loading',
    notableMs: NOTABLE_MS,
  }),
  'AppRender.getBodyResult'(span) {
    const route = routeOf(span)
    if (FALLBACKS.has(route)) return describeRender(route)
    return { name: `page ${route}`, layer: 'handler', native: 'page' }
  },
  'AppRouteRouteHandlers.runHandler': (span) => ({
    name: nameOfHandler() ?? routeOf(span),
    layer: 'handler',
    native: 'route handler',
  }),
  'Node.runHandler': (span) => ({
    name: nameOfHandler() ?? span.name,
    layer: 'handler',
    native: 'API route',
  }),
  'Render.getServerSideProps': () => ({
    name: 'getServerSideProps',
    layer: 'handler',
    native: 'getServerSideProps',
  }),
  'Render.getStaticProps': () => ({ name: 'getStaticProps', layer: 'handler', native: 'getStaticProps' }),
  'Render.renderDocument': (span) => describeRender(routeOf(span)),
  'ResolveMetadata.generateMetadata': ({ attributes }) => ({
    name: `generateMetadata ${textOf(attributes['next.page'])}`.trim(),
    layer: 'provider',
    native: 'generateMetadata',
    notableMs: NOTABLE_MS,
  }),
}

export const describeSpan = (span: NextSpan): StepOptions | undefined =>
  STEPS[textOf(span.attributes['next.span_type'])]?.(span)
