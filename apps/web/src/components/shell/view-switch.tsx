import { Segmented } from '~/components/segmented'
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from '~/components/ui/sidebar'
import { AdvancedViewIcon, NormalViewIcon } from '~/icons'
import { useView, type View } from '~/lib/view'

export const VIEWS: Record<View, { label: string; Icon: typeof NormalViewIcon }> = {
  normal: { label: 'Normal', Icon: NormalViewIcon },
  advanced: { label: 'Advanced', Icon: AdvancedViewIcon },
}

/** Chooses how much every page shows. */
export function ViewSwitch() {
  const { view, setView } = useView()
  const other = view === 'normal' ? 'advanced' : 'normal'
  const { label, Icon } = VIEWS[other]
  return (
    <>
      <Segmented
        label="View"
        className="w-full group-data-[collapsible=icon]:hidden"
        value={view}
        onChange={setView}
        options={(['normal', 'advanced'] as const).map((value) => ({ value, label: VIEWS[value].label }))}
      />
      <SidebarMenu className="hidden group-data-[collapsible=icon]:flex">
        <SidebarMenuItem>
          <SidebarMenuButton
            tooltip={`Switch to ${label}`}
            aria-label={`Switch to ${label}`}
            onClick={() => setView(other)}
          >
            <Icon />
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    </>
  )
}
