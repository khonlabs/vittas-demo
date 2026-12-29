import { createFileRoute } from '@tanstack/react-router'
import { cases } from '../server/cases'

/** Start only answers calls to functions that a page has */
export const Route = createFileRoute('/functions')({
  component: () => <p>{Object.keys(cases).length} functions</p>,
})
