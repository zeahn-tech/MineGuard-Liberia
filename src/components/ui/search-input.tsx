"use client"

// ---------------------------------------------------------------------------
// SEARCH INPUT — the one search box for the whole app: a magnifier icon inside
// the field on the left, and a clear (x) button on the right once something is
// typed. Use it for every "search / filter by text" field so they all look the
// same. Props are the normal <input> props; always give it an aria-label (or a
// visible <Label htmlFor>) because the icon is decorative.
// ---------------------------------------------------------------------------

import * as React from "react"
import { Search, X } from "lucide-react"

import { cn } from "@/lib/utils"
import { Input } from "@/components/ui/input"

type SearchInputProps = Omit<React.ComponentProps<"input">, "type" | "value" | "onChange"> & {
  value: string
  /** Receives the new text (not the event). */
  onValueChange: (value: string) => void
  /** Classes for the outer wrapper (width, margins). `className` styles the input itself. */
  containerClassName?: string
}

function SearchInput({
  value,
  onValueChange,
  containerClassName,
  className,
  disabled,
  ...props
}: SearchInputProps) {
  const ref = React.useRef<HTMLInputElement>(null)

  return (
    <div data-slot="search-input" className={cn("relative min-w-0", containerClassName)}>
      <Search
        aria-hidden="true"
        className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
      />
      <Input
        {...props}
        ref={ref}
        type="search"
        inputMode="search"
        enterKeyHint="search"
        autoComplete="off"
        disabled={disabled}
        value={value}
        onChange={(e) => onValueChange(e.target.value)}
        className={cn(
          "pl-9 pr-9 [&::-webkit-search-cancel-button]:appearance-none [&::-webkit-search-decoration]:appearance-none",
          className
        )}
      />
      {value && !disabled && (
        <button
          type="button"
          aria-label="Clear search"
          onClick={() => {
            onValueChange("")
            ref.current?.focus()
          }}
          className="absolute right-1.5 top-1/2 flex size-6 -translate-y-1/2 items-center justify-center rounded-sm text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          <X aria-hidden="true" className="size-3.5" />
        </button>
      )}
    </div>
  )
}

export { SearchInput }
