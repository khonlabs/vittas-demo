import { createIsomorphicFn } from '@tanstack/react-start'
import { getCookie } from '@tanstack/react-start/server'
import { createContext, type ReactNode, use, useState } from 'react'

/** Both show the same data. Normal says it in everyday words and leaves out detail, Advanced shows everything. */
export type View = 'normal' | 'advanced'

const COOKIE = 'view'
const YEAR = 365 * 24 * 60 * 60

/** Anyone can write anything in a cookie */
const viewFrom = (value: string | undefined): View => (value === 'advanced' ? 'advanced' : 'normal')

/** In a cookie, so the server already renders the right view and nothing changes after the page shows. */
const savedView = createIsomorphicFn()
  .server(() => viewFrom(getCookie(COOKIE)))
  .client(() => viewFrom(/(?:^|; )view=(\w+)/.exec(document.cookie)?.[1]))

const ViewContext = createContext<{ view: View; setView: (view: View) => void }>({
  view: 'normal',
  setView: () => {},
})

export function ViewProvider({ children }: { children: ReactNode }) {
  const [view, setView] = useState(savedView)
  const change = (next: View) => {
    // The Cookie Store API is missing on plain http, which people who host this themselves can use
    // eslint-disable-next-line unicorn/no-document-cookie
    document.cookie = `${COOKIE}=${next}; path=/; max-age=${YEAR}; samesite=lax`
    setView(next)
  }
  return <ViewContext value={{ view, setView: change }}>{children}</ViewContext>
}

export const useView = () => use(ViewContext)
export const useAdvanced = () => use(ViewContext).view === 'advanced'
