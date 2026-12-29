import { createFileRoute } from '@tanstack/react-router'

/** The server sends only the frame of this page, and the browser does the rest */
export const Route = createFileRoute('/browser-only')({
  ssr: false,
  loader: () => {
    throw new Error('The server must not run this')
  },
  component: () => <p>Drawn by the browser</p>,
})
