"use client"

// shadcn/ui Toaster (Sonner) themed with app CSS vars. Mount once at the app root; call toast() anywhere.
import {
  CircleCheckIcon,
  InfoIcon,
  Loader2Icon,
  OctagonXIcon,
  TriangleAlertIcon,
} from "lucide-react"
import { Toaster as Sonner, type ToasterProps } from "sonner"

const Toaster = ({ ...props }: ToasterProps) => {
  return (
    <Sonner
      position="top-center"
      className="toaster group"
      // Custom: restyle description/action buttons to match the app theme.
      toastOptions={{
        classNames: {
          // The library fades descriptions to ~60% — too faint on dark themes.
          description: "!text-muted-foreground !opacity-100 !text-[12.5px]",
          // Undo / Retry / View: the app's accent, not a stark white chip.
          actionButton:
            "!bg-primary !text-primary-foreground [.dark:not(.accent-black)_&]:!text-white !rounded-md !px-2.5 !font-semibold",
          cancelButton: "!bg-muted !text-foreground !rounded-md",
        },
      }}
      icons={{
        success: <CircleCheckIcon className="size-4" />,
        info: <InfoIcon className="size-4" />,
        warning: <TriangleAlertIcon className="size-4" />,
        error: <OctagonXIcon className="size-4" />,
        loading: <Loader2Icon className="size-4 animate-spin" />,
      }}
      style={
        {
          "--normal-bg": "var(--color-popover)",
          "--normal-text": "var(--color-popover-foreground)",
          "--normal-border": "var(--color-border)",
          "--success-bg": "var(--color-popover)",
          "--success-text": "var(--color-popover-foreground)",
          "--success-border": "var(--color-border)",
          "--error-bg": "var(--color-popover)",
          "--error-text": "var(--color-popover-foreground)",
          "--error-border": "var(--color-border)",
          "--info-bg": "var(--color-popover)",
          "--info-text": "var(--color-popover-foreground)",
          "--info-border": "var(--color-border)",
          "--warning-bg": "var(--color-popover)",
          "--warning-text": "var(--color-popover-foreground)",
          "--warning-border": "var(--color-border)",
          "--border-radius": "var(--radius)",
        } as React.CSSProperties
      }
      {...props}
    />
  )
}

export { Toaster }
