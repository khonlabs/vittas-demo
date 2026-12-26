import { hostname } from 'node:os'
import {
  defaultResource,
  detectResources,
  envDetector,
  resourceFromAttributes,
} from '@opentelemetry/resources'
import { FW, type KnownFramework } from '@vitthas/semantics'
import { packageInfo, type VitthasOptions } from './options'
import { deployedVersion } from './version'

const definedOnly = (attributes: Record<string, string | undefined>) =>
  Object.fromEntries(Object.entries(attributes).filter(([, value]) => value))

/** Which app and which process the data comes from */
export function describeApp(framework: KnownFramework, { service, version, environment }: VitthasOptions) {
  const app = packageInfo()
  const guessed = {
    'service.name': app.name,
    'deployment.environment.name': process.env.NODE_ENV,
    // Every process counts its metrics from zero, so the receiver has to tell them apart
    'service.instance.id': `${hostname()}:${process.pid}`,
    'host.name': hostname(),
    'process.creation.time': new Date(performance.timeOrigin).toISOString(),
    'process.runtime.name': process.versions.bun ? 'bun' : 'node',
    'process.runtime.version': process.versions.bun ?? process.versions.node,
  }
  const declared = {
    'service.name': service,
    'service.version': version,
    'deployment.environment.name': environment,
    [FW.name]: framework,
  }
  const resource = defaultResource()
    .merge(resourceFromAttributes(definedOnly(guessed)))
    .merge(detectResources({ detectors: [envDetector] }))
    .merge(resourceFromAttributes(definedOnly(declared)))
  // Last, because finding the version can mean reading all code of the app. Only done when nobody says what it is.
  const known = resource.attributes['service.version'] || deployedVersion() || app.version
  return resource.merge(resourceFromAttributes({ 'service.version': known }))
}
