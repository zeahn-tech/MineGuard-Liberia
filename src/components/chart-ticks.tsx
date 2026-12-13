// Category labels under column charts. recharts draws them on one line, so with four or more columns on a phone
// they run into each other ("Awaiting review" + "Approved"). This tick splits a label over up to three short
// lines and shortens anything longer, so neighbours never touch.
import type { ReactElement } from "react";
import { wrapLabel } from "@/lib/chart-labels";

interface TickProps { x?: number; y?: number; payload?: { value?: string | number } }

export function WrappedTick({ x = 0, y = 0, payload }: TickProps): ReactElement {
  const lines = wrapLabel(String(payload?.value ?? ""));
  return (
    <text x={x} y={y} textAnchor="middle" fill="currentColor" className="fill-muted-foreground" fontSize={10}>
      {lines.map((l, i) => <tspan key={i} x={x} dy={i === 0 ? 12 : 11}>{l}</tspan>)}
    </text>
  );
}
