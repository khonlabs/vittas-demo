import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import type { ShareLink } from '@vitthas/contracts'
import { toast } from 'sonner'
import { ConfirmButton } from '~/components/confirm-button'
import { List, Section } from '~/components/page'
import { CopyLink, LocalLinkWarning } from '~/components/share-link'
import { DeleteIcon } from '~/icons'
import { api } from '~/lib/api'
import { day } from '~/lib/format'
import { queries } from '~/lib/queries'

/** Every page of the project that is public right now, so nothing stays open by accident. */
export function PublicLinks({ project }: { project: string }) {
  const { data: links } = useSuspenseQuery(queries.shares(project))
  const queryClient = useQueryClient()
  const stop = useMutation({
    mutationFn: (link: ShareLink) => api.stopSharing(project, link.id),
    onSuccess: async () => {
      await queryClient.invalidateQueries(queries.shares(project))
      toast.success('Link deleted. It no longer opens.')
    },
    onError: (error) => toast.error(error.message),
  })
  return (
    <Section
      id="public-links"
      className="scroll-mt-20"
      title="Public links"
      note={
        links.length > 0
          ? 'Anyone with one of these links can read a copy of that page without signing in.'
          : 'No page of this project is public. Use Share on an issue or a request to create a link that opens without signing in.'
      }
    >
      {links.length > 0 && (
        <>
          <List>
            {links.map((link) => (
              <li key={link.id} className="list-row flex flex-wrap items-center gap-x-4 gap-y-2">
                <div className="min-w-48 flex-1">
                  <p className="truncate font-medium">{link.title}</p>
                  <p className="text-xs text-muted-foreground">
                    Shared {link.createdBy && `by ${link.createdBy} `}on {day(link.createdAt)}, works until{' '}
                    {day(link.expiresAt)}
                  </p>
                </div>
                <div className="flex items-center gap-1">
                  <CopyLink
                    path={`/share/${link.token}`}
                    label="Copy link"
                    aria-label={`Copy link to ${link.title}`}
                    size="lg"
                  />
                  <ConfirmButton
                    variant="ghost"
                    size="icon-lg"
                    title="Delete this link?"
                    aria-label={`Delete the link to ${link.title}`}
                    description="People who have the link can't open the page anymore. The issue or request itself stays."
                    action="Delete link"
                    onConfirm={() => stop.mutate(link)}
                  >
                    <DeleteIcon />
                  </ConfirmButton>
                </div>
              </li>
            ))}
          </List>
          <LocalLinkWarning />
        </>
      )}
    </Section>
  )
}
