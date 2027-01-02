import { type Issue, LayerSchema } from '@vittas/contracts'
import { percent, signedMs } from '~/lib/format'
import { sliceOf } from '~/lib/layers'

/** The cause in a few words, from the piece of evidence that says it best. For lists. */
export function causeOf({ kind, evidence }: Issue, advanced: boolean) {
  for (const item of evidence)
    switch (item.type) {
      case 'exception':
        // The title of an error already has its type
        return kind === 'error' ? `Thrown in ${item.thrownIn}` : `${item.exceptionType} in ${item.thrownIn}`
      case 'repeated_query':
        return item.statement
      case 'dependency':
        return item.routes.length > 1
          ? item.routes.join(', ')
          : `Waiting takes ${percent(item.share)} of the request`
      case 'metric':
        if (item.metric === 'layer_time') {
          const layer = LayerSchema.safeParse(item.label).data
          return `${layer ? sliceOf(layer, advanced).label : item.label} ${signedMs(item.after - item.before)}`
        }
        break
      case 'deployment':
      case 'span':
        break
    }
}
