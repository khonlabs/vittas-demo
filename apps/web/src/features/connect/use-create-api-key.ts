import { useMutation } from '@tanstack/react-query'
import type { CreateApiKeyInput } from '@vittas/contracts'
import { api } from '~/lib/api'

export const useCreateApiKey = (project: string) =>
  useMutation({ mutationFn: (input: CreateApiKeyInput) => api.createApiKey(project, input) })
