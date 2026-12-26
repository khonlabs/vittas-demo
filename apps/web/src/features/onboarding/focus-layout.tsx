import type { ReactNode } from 'react'
import { BrandMark } from '~/components/shell/brand-mark'
import { TracePicture } from './trace-picture'

/** The one thing to do is on the right. Wide screens have room to show next to it what Vitthas is for, and that part stays in place. */
export const FocusLayout = ({ children }: { children: ReactNode }) => (
  <div className="grid min-h-dvh grid-rows-[auto_1fr] xl:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] xl:grid-rows-1">
    <div className="flex flex-col xl:sticky xl:top-0 xl:h-dvh xl:border-r">
      <p className="flex items-center gap-2.5 px-5 py-5 text-lg font-semibold sm:px-8">
        <BrandMark /> Vitthas
      </p>
      <div className="my-auto px-8 pb-16 max-xl:hidden">
        <p className="text-3xl leading-tight tracking-tight text-foreground">
          Find out why
          <br />
          your backend broke.
        </p>
        <TracePicture />
      </div>
    </div>
    <main className="min-w-0 px-4 pt-8 pb-16 sm:pt-[8vh] xl:pt-[14vh]">{children}</main>
  </div>
)
