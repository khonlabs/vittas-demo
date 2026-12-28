import { Link } from '@tanstack/react-router'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '~/components/ui/dropdown-menu'
import { useSignOut } from '~/hooks/use-sign-out'
import { AccountIcon, SettingsIcon, SignOutIcon } from '~/icons'
import { firstLetter } from '~/lib/format'
import { useCurrentUser } from '~/lib/session'
import { type Theme, useUi } from '~/stores/ui'
import { THEMES } from './themes'

export function AccountMenu() {
  const { name, email, isOperator } = useCurrentUser()
  const signOut = useSignOut()
  const theme = useUi((s) => s.theme)
  const setTheme = useUi((s) => s.setTheme)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`Account and theme: ${name}`}
        className="grid size-8 shrink-0 place-items-center border bg-accent text-xs font-semibold outline-none hover:border-input focus-visible:ring-2 focus-visible:ring-ring aria-expanded:border-input"
      >
        <span aria-hidden>{firstLetter(name)}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <div className="border-b px-3 py-2.5 text-xs leading-snug">
          <p className="truncate font-medium">{name}</p>
          <p className="truncate text-muted-foreground">{email}</p>
        </div>
        <DropdownMenuRadioGroup value={theme} onValueChange={(next: Theme) => setTheme(next)}>
          {THEMES.map(({ value, label, Icon }) => (
            <DropdownMenuRadioItem key={value} value={value} className="h-9 gap-3 pl-3">
              <Icon /> {label} theme
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem className="h-9 gap-3 pl-3" render={<Link to="/account" />}>
          <AccountIcon /> My account
        </DropdownMenuItem>
        {isOperator && (
          <DropdownMenuItem className="h-9 gap-3 pl-3" render={<Link to="/server/email" />}>
            <SettingsIcon /> Server settings
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          className="h-9 gap-3 pl-3"
          disabled={signOut.isPending}
          onClick={() => signOut.mutate()}
        >
          <SignOutIcon /> Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
