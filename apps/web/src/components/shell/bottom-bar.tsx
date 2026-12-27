import { Link } from '@tanstack/react-router'
import { cn } from 'cn'
import { useState } from 'react'
import { Drawer, DrawerContent, DrawerTitle } from '~/components/ui/drawer'
import { MenuIcon } from '~/icons'
import { CountBadge } from './count-badge'
import { useNav } from './use-nav'
import { ViewSwitch } from './view-switch'

const ITEM =
  'relative flex h-14 flex-1 flex-col items-center justify-center gap-1 text-center text-[11px] leading-none outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset [&_svg]:size-5'

/** The most used pages within reach of a thumb. The menu has all of them. */
export function BottomBar() {
  const nav = useNav()
  const [menuOpen, setMenuOpen] = useState(false)
  return (
    <>
      <nav
        aria-label="Shortcuts"
        className="fixed inset-x-0 bottom-0 z-20 flex border-t bg-background/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md lg:hidden"
      >
        {nav
          .filter((item) => item.pinned)
          .map(({ to, label, Icon, disabled, active, count, urgent }) => (
            <Link
              key={to}
              to={to}
              disabled={disabled}
              aria-current={active ? 'page' : undefined}
              className={cn(
                ITEM,
                disabled && 'opacity-60',
                active
                  ? 'font-medium after:absolute after:inset-x-3 after:-top-px after:h-0.5 after:bg-primary'
                  : 'text-muted-foreground',
              )}
            >
              <Icon />
              {label}
              {count > 0 && (
                <CountBadge count={count} urgent={urgent} className="absolute top-1 left-1/2 ml-1" />
              )}
            </Link>
          ))}
        <button type="button" onClick={() => setMenuOpen(true)} className={cn(ITEM, 'text-muted-foreground')}>
          <MenuIcon />
          Menu
        </button>
      </nav>
      <Drawer open={menuOpen} onOpenChange={setMenuOpen}>
        <DrawerContent className="lg:hidden">
          <DrawerTitle className="sr-only">Menu</DrawerTitle>
          <nav aria-label="All pages" className="p-2">
            {nav.map(({ to, label, Icon, disabled, active, count, urgent }) => (
              <Link
                key={to}
                to={to}
                disabled={disabled}
                aria-current={active ? 'page' : undefined}
                onClick={() => setMenuOpen(false)}
                className="flex h-11 items-center gap-3 px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring aria-disabled:opacity-60 aria-[current]:bg-accent aria-[current]:font-medium"
              >
                <Icon /> <span className="flex-1">{label}</span>
                {count > 0 && <CountBadge count={count} urgent={urgent} />}
              </Link>
            ))}
          </nav>
          <div className="border-t p-4">
            <ViewSwitch className="w-full" />
          </div>
        </DrawerContent>
      </Drawer>
    </>
  )
}
