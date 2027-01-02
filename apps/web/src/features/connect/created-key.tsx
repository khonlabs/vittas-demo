import type { CreatedApiKey } from '@vittas/contracts'
import { createContext, type ReactNode, use, useState } from 'react'

type CreatedKey = [CreatedApiKey | undefined, (key: CreatedApiKey | undefined) => void]

const CreatedKeyContext = createContext<CreatedKey>([undefined, () => {}])

/**
 * Keeps the key that was just created while someone goes on to the steps that connect an app, so they find it filled in there.
 * It is only in memory, because the database has nothing but its hash, and it is gone when they leave the settings or the setup.
 */
export const CreatedKeyProvider = ({ children }: { children: ReactNode }) => (
  <CreatedKeyContext value={useState<CreatedApiKey>()}>{children}</CreatedKeyContext>
)

export const useCreatedKey = () => use(CreatedKeyContext)
