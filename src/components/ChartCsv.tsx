import { chartCsv, downloadFile } from "@/lib/export-csv";

/** "Download CSV" under a chart: the full series, including anything the picture groups or cuts off. */
export function ChartCsv({ name, headers, rows }: { name: string; headers: string[]; rows: (string | number)[][] }) {
  if (rows.length === 0) return null;
  return (
    <button
      type="button"
      className="mt-1 block min-h-11 cursor-pointer touch-manipulation text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground active:opacity-60 print:hidden"
      aria-label={`Download CSV: ${name}`}
      onClick={() => downloadFile(chartCsv(name, headers, rows))}
    >
      Download CSV
    </button>
  );
}
