import { isLoopback } from '@vitthas/core/link'
import { toast } from 'sonner'
import { useCopy } from './use-copy'

/** Copies the full link to a page on this site, and says what the person who gets it will see. */
export function useCopyLink() {
  const { copied, copy } = useCopy()
  const copyLink = async (path: string, note: string) => {
    const { href, hostname } = new URL(path, window.location.origin)
    if (!(await copy(href))) return
    if (isLoopback(hostname))
      toast.warning('Link copied, but it only opens on this machine', {
        description: `You opened Vitthas through ${hostname}. Open it by the IP or name of the machine it runs on, then copy the link again.`,
      })
    else toast.success('Link copied', { description: note })
  }
  return { copied, copyLink }
}
