import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { ShareInput } from '@vitthas/contracts'
import { TextLink } from '~/components/page'
import { LinkToSend } from '~/components/share-link'
import { Button } from '~/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '~/components/ui/dialog'
import { api } from '~/lib/api'
import { day } from '~/lib/format'
import { queries } from '~/lib/queries'
import { useScope } from '~/lib/scope'

type PublicLinkDialogProps = { page: ShareInput; open: boolean; onOpenChange: (open: boolean) => void }

/** Says what will be public before it is, because a link can't be taken back from people who already read it. */
export function PublicLinkDialog({ page, open, onOpenChange }: PublicLinkDialogProps) {
  const { project } = useScope()
  const queryClient = useQueryClient()
  const create = useMutation({
    mutationFn: () => api.share(project, page),
    onSuccess: () => queryClient.invalidateQueries(queries.shares(project)),
  })
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      onOpenChangeComplete={(isOpen) => !isOpen && create.reset()}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="leading-snug">
            {create.data ? 'The public link is ready' : 'Create a public link?'}
          </DialogTitle>
          <DialogDescription>
            {create.data ? (
              <>
                Delete it at any time under{' '}
                <TextLink to="/settings/project" hash="public-links">
                  Public links
                </TextLink>{' '}
                in Settings.
              </>
            ) : (
              'Anyone with the link can read a copy of this page for 30 days, without signing in.'
            )}
          </DialogDescription>
        </DialogHeader>
        {create.data ? (
          <LinkToSend
            title={`Works until ${day(create.data.expiresAt)}`}
            path={`/share/${create.data.token}`}
          />
        ) : (
          <dl className="space-y-3 text-xs">
            <Term name="In the copy">
              Messages, stack traces, queries and logs, as they are now. They can hold personal data, so check
              them first.
            </Term>
            <Term name="Left out">
              Attributes, names of people and machines, and everything else in this project.
            </Term>
          </dl>
        )}
        {create.isError && (
          <p role="alert" className="text-xs text-critical-ink">
            {create.error.message}
          </p>
        )}
        <DialogFooter>
          {create.data ? (
            <DialogClose render={<Button variant="outline" />}>Done</DialogClose>
          ) : (
            <>
              <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
              <Button focusableWhenDisabled disabled={create.isPending} onClick={() => create.mutate()}>
                Create public link
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

const Term = ({ name, children }: { name: string; children: string }) => (
  <div>
    <dt className="font-medium">{name}</dt>
    <dd className="text-muted-foreground">{children}</dd>
  </div>
)
