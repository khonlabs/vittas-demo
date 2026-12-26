import { createFileRoute, redirect } from '@tanstack/react-router'
import { RoutesSearchSchema } from '~/lib/search'

/** The list of routes is part of the performance page. Alerts that were sent before still link to this address. */
export const Route = createFileRoute('/_app/routes/')({
  validateSearch: RoutesSearchSchema,
  beforeLoad: ({ search }) => {
    throw redirect({ to: '/performance', search, replace: true })
  },
})
