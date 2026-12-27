import { useRouter } from '@tanstack/react-router'
import type { ShareInput } from '@vittas/contracts'
import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '~/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '~/components/ui/dropdown-menu'
import { useCopy } from '~/hooks/use-copy'
import { useCopyLink } from '~/hooks/use-copy-link'
import { CopyIcon, type Icon, LinkIcon, OpenOutsideIcon, ShareIcon } from '~/icons'
import { useInPanel } from '~/lib/in-panel'
import { useCanEdit } from '~/lib/scope'
import { PublicLinkDialog } from './public-link-dialog'

type ShareMenuProps = {
  page: ShareInput
  /** What the page says as text, given its address. */
  toMarkdown: (url: string) => string
}

/** Every way to show this page to someone else. A panel has none, but its full page does. */
export function ShareMenu({ page, toMarkdown }: ShareMenuProps) {
  const router = useRouter()
  const canEdit = useCanEdit()
  const { copyLink } = useCopyLink()
  const { copy } = useCopy()
  const [publishing, setPublishing] = useState(false)
  // The address there is the one of the list
  if (useInPanel()) return null

  const copyMarkdown = async () => {
    const url = new URL(router.state.location.href, window.location.origin).href
    if (await copy(toMarkdown(url)))
      toast.success('Copied as Markdown', { description: 'Paste it in an issue, a chat or an AI assistant.' })
  }
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="outline" size="lg" />}>
          <ShareIcon /> Share
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-84">
          <Way
            icon={LinkIcon}
            title="Copy link"
            note="For people in your organization"
            onClick={() =>
              copyLink(
                router.state.location.href,
                'People in your organization can open it after signing in.',
              )
            }
          />
          <Way
            icon={CopyIcon}
            title="Copy as Markdown"
            note="For an issue tracker or an AI assistant"
            onClick={copyMarkdown}
          />
          {canEdit && (
            <Way
              icon={OpenOutsideIcon}
              title="Create a public link"
              note="Opens this page without signing in"
              onClick={() => setPublishing(true)}
            />
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {canEdit && <PublicLinkDialog page={page} open={publishing} onOpenChange={setPublishing} />}
    </>
  )
}

type WayProps = { icon: Icon; title: string; note: string; onClick: () => void }

const Way = ({ icon: Icon, title, note, onClick }: WayProps) => (
  <DropdownMenuItem className="items-start gap-3 px-3 py-2.5" onClick={onClick}>
    <Icon className="mt-0.5" />
    <span>
      <span className="block font-medium">{title}</span>
      <span className="block text-muted-foreground">{note}</span>
    </span>
  </DropdownMenuItem>
)
