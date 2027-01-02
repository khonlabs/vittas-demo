import { TextLink } from '~/components/page'
import { useCurrentUser } from '~/lib/session'

type RepairAdviceProps = { broken: 'disk' | 'worker' }

/** What to do when Vittas itself doesn't work. Only the person who runs it can do anything about it. */
export function RepairAdvice({ broken }: RepairAdviceProps) {
  const { isOperator } = useCurrentUser()
  if (!isOperator) return 'Tell the person who installed Vittas.'
  if (broken === 'disk')
    return (
      <>
        See what to do in <TextLink to="/server/storage">Storage</TextLink>.
      </>
    )
  return (
    <>
      Run <code className="font-medium">docker compose logs worker</code> to see why.
    </>
  )
}
