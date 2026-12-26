import { isLoopback } from '@vitthas/core/link'
import { type ComponentProps, type ReactNode, useSyncExternalStore } from 'react'
import { CopyButton } from '~/components/copy-button'

const unchanging = () => () => {}

/** The address this page was opened with. Only known once the page has loaded in the browser. */
const useOrigin = () =>
  useSyncExternalStore(
    unchanging,
    () => window.location.origin,
    () => null,
  )

/** A link with localhost doesn't open on other machines, so say so before it is shared. */
export function LocalLinkWarning() {
  const origin = useOrigin()
  const host = origin && new URL(origin).hostname
  if (!host || !isLoopback(host)) return null
  return (
    <p className="mt-2 text-xs text-warn-ink">
      This link only opens on this machine, because you opened this page through {host}. Open Vitthas by the
      IP or name of the machine it runs on, then copy the link.
    </p>
  )
}

type CopyLinkProps = Omit<ComponentProps<typeof CopyButton>, 'text'> & {
  /** A path on this site, such as `/invite/abc`. */
  path: string
}

/** Copies the full link to a page on this site. */
export const CopyLink = ({ path, ...props }: CopyLinkProps) => (
  <CopyButton text={new URL(path, useOrigin() ?? 'http://localhost').href} {...props} />
)

type LinkToSendProps = { title: ReactNode; path: string }

/** A link that was just made, for the user to copy and send. */
export const LinkToSend = ({ title, path }: LinkToSendProps) => (
  <div role="status" className="min-w-0 border border-primary bg-accent/40 p-4">
    <p className="font-medium">{title}</p>
    <div className="mt-2 flex items-center gap-2">
      <code className="min-w-0 flex-1 truncate font-mono text-xs">
        {useOrigin()}
        {path}
      </code>
      <CopyLink path={path} />
    </div>
    <LocalLinkWarning />
  </div>
)
