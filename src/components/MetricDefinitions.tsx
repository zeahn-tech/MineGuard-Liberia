import { METRIC_DEFINITIONS, type MetricKey } from "@/lib/metric-definitions";

/** "How these figures are counted", closed until the reader asks. */
export function MetricDefinitions({ keys }: { keys: MetricKey[] }) {
  return (
    <details className="border border-border bg-card p-3 text-xs print:hidden">
      <summary className="cursor-pointer text-muted-foreground">How these figures are counted</summary>
      <dl className="mt-2 space-y-2">
        {keys.map((k) => (
          <div key={k}>
            <dt className="font-medium">{METRIC_DEFINITIONS[k][0]}</dt>
            <dd className="text-muted-foreground">{METRIC_DEFINITIONS[k][1]}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}
