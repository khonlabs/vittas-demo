import { Drawer as DrawerPrimitive } from '@base-ui/react/drawer'
import { useQuery } from '@tanstack/react-query'
import { useSearch } from '@tanstack/react-router'
import type { ChatSubject } from '@vittas/contracts'
import { type ReactNode, type RefObject, useRef, useState } from 'react'
import { useRowsOfPanel } from '~/components/side-panel'
import { Button } from '~/components/ui/button'
import { Drawer, DrawerContent } from '~/components/ui/drawer'
import { Sheet, SheetContent } from '~/components/ui/sheet'
import { useMediaQuery } from '~/hooks/use-media-query'
import { AiIcon } from '~/icons'
import { useInPanel } from '~/lib/in-panel'
import { queries } from '~/lib/queries'
import { useCanEdit, useScope } from '~/lib/scope'
import { Chat } from './chat'
import type { What } from './suggestions'

type AskAiProps = {
  subject: ChatSubject
  what: What
  hasFailed?: boolean
}

/** Opens the chat about what the page shows. Members only see it once there is something to read. */
export function AskAi({ subject, what, hasFailed = false }: AskAiProps) {
  const { project } = useScope()
  const canEdit = useCanEdit()
  const { data } = useQuery(queries.chat(project, subject))
  const asked = data?.questions.length ?? 0
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState('')
  const field = useRef<HTMLTextAreaElement>(null)
  const isBeside = useIsBeside()
  const isCovered = useRowsOfPanel()?.open !== undefined

  // A link to a step leads to what is behind the chat
  const { step } = useSearch({ strict: false })
  const [shownStep, setShownStep] = useState(step)
  if (step !== shownStep) {
    setShownStep(step)
    if (!isBeside) setOpen(false)
  }

  if (!canEdit && asked === 0) return null
  const close = () => setOpen(false)
  return (
    <>
      <Button variant="outline" size="lg" aria-expanded={open} onClick={() => setOpen(!open)}>
        <AiIcon /> {canEdit ? 'Ask AI' : 'AI answers'}
        {asked > 0 && (
          <span aria-label={`${asked} asked`} className="text-muted-foreground tabular-nums">
            {asked}
          </span>
        )}
      </Button>
      <Pane open={open && !isCovered} onClose={close} isBeside={isBeside} field={field}>
        <Chat
          subject={subject}
          what={what}
          hasFailed={hasFailed}
          draft={draft}
          onDraft={setDraft}
          field={field}
          onClose={close}
        />
      </Pane>
    </>
  )
}

/** Whether the page and the chat fit next to each other. `page-column` makes room for it from the same width on. */
function useIsBeside() {
  const isWide = useMediaQuery('(min-width: 80rem)')
  return useInPanel() === null && isWide
}

type PaneProps = {
  open: boolean
  onClose: () => void
  isBeside: boolean
  field: RefObject<HTMLTextAreaElement | null>
  children: ReactNode
}

/** At the right of the page, so people can read it while they ask. Without the room for that, it opens over the page or the panel. */
function Pane({ open, onClose, isBeside, field, children }: PaneProps) {
  const panel = useInPanel()
  const onOpenChange = (next: boolean) => !next && onClose()
  // On a phone the keyboard would cover the answers
  const initialFocus = (openedWith: string) => (openedWith === 'touch' ? null : field.current)
  if (isBeside)
    return (
      <Sheet open={open} onOpenChange={onOpenChange} modal={false} disablePointerDismissal>
        <SheetContent
          overlay={false}
          showCloseButton={false}
          initialFocus={initialFocus}
          data-beside-page
          className="gap-0 text-sm leading-relaxed data-[side=right]:w-(--chat) data-[side=right]:sm:max-w-none"
        >
          {children}
        </SheetContent>
      </Sheet>
    )
  // In a panel it stays inside, so the list next to it can still be used
  return (
    <Drawer open={open} onOpenChange={onOpenChange} modal={!panel} showSwipeHandle>
      <DrawerPrimitive.VirtualKeyboardProvider>
        <DrawerContent
          // `null` would make it wait for a container that never comes
          container={panel ?? undefined}
          initialFocus={initialFocus}
          className="h-[calc(100dvh-6rem)] text-sm leading-relaxed"
        >
          {children}
        </DrawerContent>
      </DrawerPrimitive.VirtualKeyboardProvider>
    </Drawer>
  )
}
