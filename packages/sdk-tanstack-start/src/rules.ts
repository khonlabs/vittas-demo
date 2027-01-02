import { fileURLToPath } from 'node:url'
import type { FrameworkRules } from '@vittas/sdk'

/**
 * The build puts this file into the server of the app, which is in `dist/server` or `.output/server`.
 * With `vite dev` it stays where it was installed, and Vite gives every error its original frames.
 */
const [, build] =
  /^((?:(?![\\/]node_modules[\\/]).)*)[\\/]server[\\/]/.exec(fileURLToPath(import.meta.url)) ?? []

/** Nitro puts every library into files of this folder, with source maps that are empty. The code in them is not the one of the app. */
const LIBRARIES = /(?<=[\\/]server[\\/])_libs(?=[\\/])/

export const rules: FrameworkRules = {
  isShared: true,
  buildFolder: () => build,
  markLibrary: (frame) => frame.replace(LIBRARIES, 'node_modules'),
}
