import { useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import type { SharedContent } from '@vitthas/contracts'
import { notFoundWhenExpired } from '~/features/account/link-expired'
import { ErrorStory } from '~/features/issues/error-story'
import { IssueStory } from '~/features/issues/issue-story'
import { SharedLayout, SharedPageGone } from '~/features/share/shared-layout'
import { TraceStory } from '~/features/trace/trace-story'
import { queries } from '~/lib/queries'

/** A page that anyone with its link can read. Chats show its title and description next to the link. */
export const Route = createFileRoute('/share/$token')({
  loader: async ({ context: { queryClient }, params }) => {
    const { title, project } = await queryClient
      .ensureQueryData(queries.sharedPage(params.token))
      .catch(notFoundWhenExpired)
    return { title, project }
  },
  head: ({ loaderData }) => {
    if (!loaderData) return {}
    const { title, project } = loaderData
    return {
      meta: [
        { title: `${title} | Vitthas` },
        { name: 'robots', content: 'noindex' },
        { property: 'og:site_name', content: 'Vitthas' },
        { property: 'og:title', content: title },
        { property: 'og:description', content: `What went wrong in ${project}, with the evidence.` },
      ],
    }
  },
  component: SharedPage,
  notFoundComponent: SharedPageGone,
})

function SharedPage() {
  const { data } = useSuspenseQuery(queries.sharedPage(Route.useParams().token))
  return (
    <SharedLayout page={data}>
      <Content {...data.content} />
    </SharedLayout>
  )
}

function Content(content: SharedContent) {
  switch (content.kind) {
    case 'error':
      return <ErrorStory detail={content.detail} />
    case 'issue':
      return <IssueStory issue={content.issue} />
    case 'trace':
      return <TraceStory detail={content.detail} logs={content.logs} />
  }
}
