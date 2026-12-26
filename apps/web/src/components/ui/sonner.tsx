import { Toaster as Sonner, type ToasterProps } from "sonner"
import { InfoIcon, IssueIcon, OkIcon, SpinnerIcon, WarningIcon } from "~/icons"

import { useUi } from "~/stores/ui"

const Toaster = ({ ...props }: ToasterProps) => {
  const theme = useUi((s) => s.theme)

  return (
    <Sonner
      theme={theme}
      // Clear of the bottom bar on small screens
      mobileOffset={{ bottom: "5rem" }}
      className="toaster group font-sans!"
      icons={{
        success: (
          <OkIcon />
        ),
        info: (
          <InfoIcon />
        ),
        warning: (
          <WarningIcon />
        ),
        error: (
          <IssueIcon />
        ),
        loading: (
          <SpinnerIcon />
        ),
      }}
      style={
        {
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--foreground)",
          "--normal-border": "var(--input)",
          "--border-radius": "var(--radius)",
        } as React.CSSProperties
      }
      toastOptions={{
        classNames: {
          toast: "shadow-none!",
        },
      }}
      {...props}
    />
  )
}

export { Toaster }
