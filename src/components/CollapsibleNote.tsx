import type { ReactNode } from "react";

/** Long explanatory or legal text kept one tap away, so the screen stays clean.
 *  Nothing is removed: the full text is inside. */
export function CollapsibleNote({
  summary,
  children,
  className = "",
}: {
  summary: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <details className={`text-xs text-muted-foreground ${className}`}>
      <summary className="cursor-pointer select-none py-1 text-foreground">{summary}</summary>
      <div className="mt-1 space-y-2 leading-relaxed">{children}</div>
    </details>
  );
}
