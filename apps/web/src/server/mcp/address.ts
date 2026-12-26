import { isLoopback } from '@vitthas/core/link'

type WebAddress = { publicUrl?: string; port: number }

/**
 * The address people give to an AI assistant. A token only works for the exact address it was made for,
 * so unlike the rest of the web app, this one can't follow the Host header.
 * Undefined when OAuth can't run there. It needs HTTPS, except on the same machine.
 */
export function mcpAddress({ publicUrl, port }: WebAddress): string | undefined {
  const { protocol, hostname, href } = new URL('/mcp', publicUrl ?? `http://localhost:${port}`)
  return protocol === 'https:' || isLoopback(hostname) ? href : undefined
}
