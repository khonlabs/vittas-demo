import { createContext, type RefObject, use } from 'react'

/** The panel around this part of the page, if there is one. It shows the same as the full page, without the way back and the ways to share it. */
export const InPanel = createContext<RefObject<HTMLElement | null> | null>(null)

export const useInPanel = () => use(InPanel)
