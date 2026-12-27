import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { AlertInput, AlertRule } from '@vitthas/contracts'
import { toast } from 'sonner'
import { api } from '~/lib/api'
import { queries } from '~/lib/queries'
import { useOrganization, useScope } from '~/lib/scope'

/** Creates a rule, or updates one when `id` is given. */
export function useSaveAlert(id: string | undefined, onSaved: () => void) {
  const { project } = useScope()
  const client = useQueryClient()
  const { id: organization } = useOrganization()
  return useMutation({
    mutationFn: (input: AlertInput) =>
      id ? api.updateAlert(project, id, input) : api.createAlert(project, input),
    onSuccess: async (_data, input) => {
      await Promise.all([
        // A rule for all projects also changes the page of the others
        client.invalidateQueries({ queryKey: ['alerts'] }),
        client.invalidateQueries({ queryKey: ['destinations', organization] }),
      ])
      toast.success(id ? `Saved ${input.name}` : `Created ${input.name}`)
      onSaved()
    },
    onError: (error) => toast.error(error.message),
  })
}

/** Updates the list right away and restores it if saving fails. */
function useOptimisticRules<T>(
  save: (project: string, value: T) => Promise<unknown>,
  apply: (rules: AlertRule[], value: T) => AlertRule[],
  done: (value: T) => string | undefined,
) {
  const { id: organization } = useOrganization()
  const { project } = useScope()
  const client = useQueryClient()
  const { queryKey } = queries.alerts(project)
  return useMutation({
    mutationFn: (value: T) => save(project, value),
    onMutate: async (value) => {
      await client.cancelQueries({ queryKey })
      const previous = client.getQueryData(queryKey)
      client.setQueryData(queryKey, (rules) => rules && apply(rules, value))
      return { previous }
    },
    onSuccess: (_data, value) => {
      const message = done(value)
      if (message) toast.success(message)
    },
    onError: (error, _value, context) => {
      client.setQueryData(queryKey, context?.previous)
      toast.error(error.message)
    },
    // The count in the menu changes too, and other projects when the rule is for all of them
    onSettled: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: ['alerts'] }),
        client.invalidateQueries({ queryKey: ['destinations', organization] }),
      ]),
  })
}

type Toggle = { rule: AlertRule; enabled: boolean }

export const useToggleAlert = () =>
  useOptimisticRules<Toggle>(
    (project, { rule, enabled }) => api.toggleAlert(project, rule.id, enabled),
    (rules, { rule, enabled }) =>
      rules.map((r) => (r.id === rule.id ? { ...r, enabled, firing: enabled && r.firing } : r)),
    // The switch already shows it for this project
    ({ rule, enabled }) =>
      rule.allProjects ? `Turned ${enabled ? 'on' : 'off'} ${rule.name} in all projects` : undefined,
  )

export const useDeleteAlert = () =>
  useOptimisticRules<string>(
    api.deleteAlert,
    (rules, id) => rules.filter((r) => r.id !== id),
    () => 'Rule deleted',
  )
