import bun from './corpus.bun.json'
import dotnet from './corpus.dotnet.json'
import go from './corpus.go.json'
import java from './corpus.java.json'
import node from './corpus.node.json'
import php from './corpus.php.json'
import python from './corpus.python.json'
import type { Occurrence } from './score'

/** Real errors of real apps by where they ran, with the SDK of that language or with OpenTelemetry on Node.js and Bun */
export const CORPORA = {
  'Node.js': node,
  Bun: bun,
  Go: go,
  Python: python,
  Java: java,
  PHP: php,
  '.NET': dotnet,
} satisfies Record<string, Occurrence[]>

export type Runtime = keyof typeof CORPORA
