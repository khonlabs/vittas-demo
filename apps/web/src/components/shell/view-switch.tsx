import { Segmented } from '~/components/segmented'
import { AdvancedViewIcon, type Icon, NormalViewIcon } from '~/icons'
import { useView, type View } from '~/lib/view'

export const VIEWS: Record<View, { label: string; Icon: Icon }> = {
  normal: { label: 'Normal', Icon: NormalViewIcon },
  advanced: { label: 'Advanced', Icon: AdvancedViewIcon },
}

/** Chooses how much every page shows. */
export function ViewSwitch({ className }: { className?: string }) {
  const { view, setView } = useView()
  return (
    <Segmented
      label="View"
      className={className}
      value={view}
      onChange={setView}
      options={(['normal', 'advanced'] as const).map((value) => ({ value, label: VIEWS[value].label }))}
    />
  )
}
