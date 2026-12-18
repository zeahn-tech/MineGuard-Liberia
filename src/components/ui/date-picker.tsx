"use client"

// ---------------------------------------------------------------------------
// DATE PICKER — the one date control for the whole app. It is the same picker
// the Licence grace period card uses: an outline button with a calendar icon
// that opens a calendar popover. Replace every native <input type="date"> with
// this so the picker looks and behaves the same on every screen and every
// phone (native pickers differ per device and browser).
//
// Values are plain "yyyy-MM-dd" strings (what <input type="date"> produced), so
// existing state, validation and API code keep working unchanged.
// ---------------------------------------------------------------------------

import * as React from "react"
import { format, isValid, parse } from "date-fns"
import { CalendarDays } from "lucide-react"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Calendar } from "@/components/ui/calendar"
import { Input } from "@/components/ui/input"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/** "yyyy-MM-dd" -> local Date, or undefined when blank / not a real date. */
export function parseIsoDate(value: string | undefined | null): Date | undefined {
  if (!value || !ISO_DATE.test(value)) return undefined
  const d = parse(value, "yyyy-MM-dd", new Date())
  return isValid(d) ? d : undefined
}

/** Local Date -> "yyyy-MM-dd". */
export function toIsoDate(d: Date): string {
  return format(d, "yyyy-MM-dd")
}

type DatePickerProps = Omit<
  React.ComponentProps<"button">,
  "value" | "onChange" | "type" | "children"
> & {
  /** "yyyy-MM-dd", or "" for no date. */
  value: string
  onChange: (value: string) => void
  /** Earliest / latest selectable day, "yyyy-MM-dd". */
  min?: string
  max?: string
  placeholder?: string
  /** Adds a "Clear date" link under the calendar for optional fields. */
  clearable?: boolean
  /** Month and year drop-downs instead of arrows, for ranges many years wide. */
  yearDropdown?: boolean
}

function DatePicker({
  value,
  onChange,
  min,
  max,
  placeholder = "Choose a date",
  clearable = false,
  yearDropdown = false,
  className,
  disabled,
  ...buttonProps
}: DatePickerProps) {
  const [open, setOpen] = React.useState(false)
  const selected = parseIsoDate(value)
  const minDate = parseIsoDate(min)
  const maxDate = parseIsoDate(max)

  const blocked = [
    ...(minDate ? [{ before: minDate }] : []),
    ...(maxDate ? [{ after: maxDate }] : []),
  ]

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          {...buttonProps}
          type="button"
          variant="outline"
          disabled={disabled}
          data-slot="date-picker"
          className={cn("w-full justify-start sm:w-64", className)}
        >
          <CalendarDays className="size-4" />{" "}
          {selected ? format(selected, "d MMMM yyyy") : placeholder}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-0" align="start">
        <Calendar
          mode="single"
          selected={selected}
          onSelect={(d) => {
            // Clicking the selected day again would deselect it; keep it instead.
            if (!d) return
            onChange(toIsoDate(d))
            setOpen(false)
          }}
          disabled={blocked.length ? blocked : undefined}
          defaultMonth={selected ?? minDate ?? maxDate ?? new Date()}
          {...(yearDropdown
            ? {
                captionLayout: "dropdown" as const,
                startMonth: minDate,
                endMonth: maxDate,
              }
            : {})}
        />
        {clearable && selected && (
          <div className="border-t px-3 py-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="w-full"
              onClick={() => {
                onChange("")
                setOpen(false)
              }}
            >
              Clear date
            </Button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}

/**
 * Date and time ("yyyy-MM-ddTHH:mm", what <input type="datetime-local"> produced):
 * the same calendar picker for the day, plus a time box beside it.
 */
function DateTimePicker({
  value,
  onChange,
  min,
  max,
  placeholder,
  clearable,
  defaultTime = "09:00",
  className,
  disabled,
  ...buttonProps
}: Omit<DatePickerProps, "yearDropdown"> & { defaultTime?: string }) {
  const [datePart = "", timePart = ""] = value ? value.split("T") : []
  const time = timePart.slice(0, 5)

  return (
    <div className={cn("flex flex-col gap-2 sm:flex-row", className)}>
      <DatePicker
        {...buttonProps}
        value={datePart}
        min={min?.slice(0, 10)}
        max={max?.slice(0, 10)}
        placeholder={placeholder}
        clearable={clearable}
        disabled={disabled}
        onChange={(d) => onChange(d ? `${d}T${time || defaultTime}` : "")}
      />
      <Input
        type="time"
        aria-label="Time"
        value={time}
        disabled={disabled || !datePart}
        onChange={(e) => onChange(datePart ? `${datePart}T${e.target.value || defaultTime}` : "")}
        className="w-full sm:w-32"
      />
    </div>
  )
}

export { DatePicker, DateTimePicker }
