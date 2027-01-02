import { Dialog } from '@base-ui/react/dialog'
import type { AlertRule } from '@vittas/contracts'
import { type ReactElement, useRef, useState } from 'react'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '~/components/ui/sheet'
import { pageHeading } from '~/lib/focus'
import { RuleForm } from './rule-form'
import type { AlertTemplate } from './templates'

/** Lets any button on the page open the form for a new rule, with a template as its payload. */
export const newRule = Dialog.createHandle<AlertTemplate>()

/** The form that `newRule` opens. It is apart from the buttons, because a template leaves the page once it is used. */
export function NewRuleSheet({ latest }: { latest?: AlertRule }) {
  const saved = useRef(false)
  const close = () => {
    saved.current = true
    newRule.close()
  }
  return (
    <Sheet
      handle={newRule}
      onOpenChange={(open) => {
        if (open) saved.current = false
      }}
    >
      {({ payload: template }) => (
        <SheetContent
          className="w-full! gap-0 sm:max-w-md!"
          finalFocus={() => (saved.current ? pageHeading() : true)}
        >
          <SheetHeader className="p-5">
            <SheetTitle className="text-lg font-semibold">Create rule</SheetTitle>
            <SheetDescription>
              See right away what it would have told you in the last 24 hours.
            </SheetDescription>
          </SheetHeader>
          <RuleForm template={template} latest={latest} onSaved={close} />
        </SheetContent>
      )}
    </Sheet>
  )
}

export function EditRuleSheet({ rule, trigger }: { rule: AlertRule; trigger: ReactElement }) {
  const [open, setOpen] = useState(false)
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger render={trigger} />
      <SheetContent className="w-full! gap-0 sm:max-w-md!">
        <SheetHeader className="p-5">
          <SheetTitle className="text-lg font-semibold">Edit rule</SheetTitle>
          <SheetDescription>
            {rule.allProjects && 'This rule is for all projects, so a change counts in each of them. '}
            If you change the condition, watching starts over when you save.
          </SheetDescription>
        </SheetHeader>
        <RuleForm rule={rule} onSaved={() => setOpen(false)} />
      </SheetContent>
    </Sheet>
  )
}
