import { useRef } from "react";
import { Star } from "lucide-react";
import { STAR_LABELS } from "@/lib/ratings";

/** A 1–5 rating control. One radio group: arrow keys move and select, Tab enters and leaves the group once,
 *  and every star says its meaning ("3 of 5, Good") to a screen reader. */
export function StarRating({
  value,
  onChange,
  label,
  disabled = false,
  readOnly = false,
}: {
  value: number;
  onChange?: (score: number) => void;
  label: string;
  disabled?: boolean;
  readOnly?: boolean;
}) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const focusable = value >= 1 && value <= 5 ? value : 1;

  const move = (to: number) => {
    const next = Math.min(5, Math.max(1, to));
    onChange?.(next);
    refs.current[next - 1]?.focus();
  };

  return (
    <div role="radiogroup" aria-label={label} className="inline-flex items-center gap-1">
      {[1, 2, 3, 4, 5].map((n) => {
        const on = n <= value;
        return (
          <button
            key={n}
            ref={(el) => {
              refs.current[n - 1] = el;
            }}
            type="button"
            role="radio"
            aria-checked={value === n}
            aria-label={`${n} of 5, ${STAR_LABELS[n - 1]}`}
            tabIndex={n === focusable ? 0 : -1}
            disabled={disabled || readOnly}
            onClick={() => onChange?.(n)}
            onKeyDown={(e) => {
              if (e.key === "ArrowRight" || e.key === "ArrowUp") {
                e.preventDefault();
                move((value || 0) + 1);
              } else if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
                e.preventDefault();
                move((value || 2) - 1);
              }
            }}
            className="inline-flex size-10 items-center justify-center rounded-md text-foreground outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:hover:bg-transparent"
          >
            <Star className="size-6" strokeWidth={1.5} fill={on ? "currentColor" : "none"} aria-hidden="true" />
          </button>
        );
      })}
    </div>
  );
}
