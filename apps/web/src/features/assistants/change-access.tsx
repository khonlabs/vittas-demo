import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { Assistant } from '@vitthas/contracts'
import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '~/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '~/components/ui/dialog'
import { api } from '~/lib/api'
import { queries } from '~/lib/queries'
import { OrganizationChoice } from './organization-choice'

/** Chooses other organizations for an assistant that is connected already. */
export function ChangeAccess({ assistant: { id, name, organizations } }: { assistant: Assistant }) {
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const [chosen, setChosen] = useState(organizations)
  const update = useMutation({
    mutationFn: () => api.updateAssistant({ id, organizations: chosen }),
    onSuccess: async () => {
      await queryClient.invalidateQueries(queries.assistants())
      setOpen(false)
      toast.success(`Changed what ${name} can read`)
    },
    onError: (error) => toast.error(error.message),
  })
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setChosen(organizations)
        setOpen(next)
      }}
    >
      <DialogTrigger render={<Button variant="outline" aria-label={`Change what ${name} can read`} />}>
        Change
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="leading-snug">What can {name} read?</DialogTitle>
          <DialogDescription>
            It reads every project of the organizations you choose. A change applies right away.
          </DialogDescription>
        </DialogHeader>
        <OrganizationChoice value={chosen} onChange={setChosen} />
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
          <Button
            focusableWhenDisabled
            disabled={update.isPending || chosen.length === 0}
            onClick={() => update.mutate()}
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
