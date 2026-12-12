import { useQuery } from "@/lib/backend-react";
import { AuditCharts } from "@/components/WorkflowCharts";
import { useNow } from "@/hooks/use-now";
import { api } from "@/lib/backend";
import { StaffOnly } from "@/components/StaffOnly";
import { PageLoading } from "@/components/PageLoading";
import { EmptyState } from "@/components/EmptyState";
import { ScrollText } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";

// Same text as Date#toLocaleString(), but one shared formatter: building a new one per row cost ~200 ms
// of main-thread time for 200 rows on a low-end phone.
const WHEN = new Intl.DateTimeFormat(undefined, {
  year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit",
});
const FIRST_ROWS = 50;

export default function Audit() {
  const entries = useQuery(api.stats.recentAuditLog, {});
  const now = useNow();
  const [showAll, setShowAll] = useState(false);
  const shown = entries && !showAll ? entries.slice(0, FIRST_ROWS) : entries;

  return (
    <StaffOnly>
    <div className="space-y-6">
      <header>
        <p className="kicker">Accountability</p>
        <h1 className="display text-3xl">Audit log</h1>
        <p className="mt-1 max-w-2xl text-sm leading-relaxed text-muted-foreground">
          Append-only record of consequential actions across the platform: who, what,
          when. Entries are written by the server on every state-changing operation.
        </p>
      </header>

      {entries === undefined ? (
        <PageLoading shape="table" label="audit log" />
      ) : entries.length === 0 ? (
        <EmptyState
          icon={ScrollText}
          title="No audit entries yet"
          why="Every sign-in, status change and review in your area is recorded here the moment it happens, and nothing has happened yet."
          action={{ label: "Open the command center", to: "/portal" }}
        />
      ) : (
        <>
        <AuditCharts entries={entries} now={now} />
        <div className="scrollbar-hide overflow-x-auto rounded-sm border border-border">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border bg-muted/40 text-left">
                <th className="px-4 py-2.5 font-medium">When</th>
                <th className="px-4 py-2.5 font-medium">Actor</th>
                <th className="px-4 py-2.5 font-medium">Action</th>
                <th className="px-4 py-2.5 font-medium">Summary</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {(shown ?? []).map((e) => (
                <tr key={e._id} className="align-top">
                  <td className="whitespace-nowrap px-4 py-3 text-xs text-muted-foreground">
                    {WHEN.format(e.createdAt)}
                  </td>
                  <td className="max-w-[180px] truncate px-4 py-3 text-xs">
                    {e.actorLabel}
                  </td>
                  <td className="px-4 py-3">
                    <span className="font-mono text-xs">{e.action}</span>
                  </td>
                  <td className="px-4 py-3">{e.summary}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </>
      )}
      {entries && !showAll && entries.length > FIRST_ROWS && (
        <Button variant="outline" onClick={() => setShowAll(true)}>
          Show all {entries.length} entries
        </Button>
      )}
    </div>
    </StaffOnly>
  );
}
