import { createContext, use } from 'react'

/** True on a page that anyone with its link can read. They can't open the rest of the app, so nothing there links to it. */
export const SharedView = createContext(false)

export const useIsShared = () => use(SharedView)
