// ---------------------------------------------------------------------------
// SCHEDULED EXPORTS (migration 0112) — Ministry staff schedule a CSV that is emailed to THEIR OWN sign-in address.
// Shared by the Ministry portal (/portal/exports) and the registrar's workspace (/registry/exports). There is no recipient
// field by design. Administrators may schedule both reports; supervisors and registrars the licence register. The database
// checks every call, re-checks at every run that the owner may still receive the report, and switches a schedule off if not.
// ---------------------------------------------------------------------------
import { EmptyState } from "@/components/EmptyState";
import { PageLoading } from "@/components/PageLoading";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useAuth } from "@/hooks/use-auth";
import { api, type ExportReport } from "@/lib/backend";
import { useMutation, useQuery } from "@/lib/backend-react";
import { errorSentence } from "@/lib/error-messages";
import { REPORT_OPTIONS, WEEKDAYS, frequencyLabel, lastRunLabel, nextRunLabel, reportLabel, reportsFor } from "@/lib/export-schedule";
import { useState } from "react";
import { toast } from "sonner";

const SELECT = "h-9 w-full rounded-md border border-input bg-background px-3 text-sm";

export default function ScheduledExports() {
  const { user } = useAuth();
  const rows = useQuery(api.exportSchedules.mine);
  const create = useMutation(api.exportSchedules.create);
  const setEnabled = useMutation(api.exportSchedules.setEnabled);
  const remove = useMutation(api.exportSchedules.remove);
  const allowed = reportsFor(user?.role);
  const [report, setReport] = useState<ExportReport | "">("");
  const [frequency, setFrequency] = useState<"weekly" | "monthly">("weekly");
  const [weekday, setWeekday] = useState(1);
  const [monthDay, setMonthDay] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();

  if (rows === undefined) return <PageLoading shape="list" label="scheduled exports" />;
  if (allowed.length === 0) {
    return <EmptyState title="Scheduled exports are not available to your account"
      why="Administrators, supervisors and registrars can schedule exports. If you should have access, ask an administrator." />;
  }
  const chosen = (report || allowed[0]) as ExportReport;

  async function add() {
    setBusy(true);
    setError(undefined);
    try {
      await create(frequency === "weekly" ? { report: chosen, frequency, weekday } : { report: chosen, frequency, monthDay });
      toast.success("Scheduled. The first email goes out at the next run.");
    } catch (e) {
      setError(errorSentence(e, { action: "schedule the export" }));
    } finally { setBusy(false); }
  }
  async function act(fn: () => Promise<unknown>, done: string) {
    try { await fn(); toast.success(done); } catch (e) { toast.error(errorSentence(e, { action: "update the schedule" })); }
  }

  return (
    <div className="min-w-0 space-y-6">
      <header>
        <p className="kicker">Reports</p>
        <h1 className="display text-3xl">Scheduled exports</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
          Get a CSV by email on a schedule. It is sent only to the address you sign in with{user?.email ? ` (${user.email})` : ""}, at 06:00 Liberia time.
        </p>
      </header>

      <section aria-labelledby="new-schedule" className="space-y-3 rounded-md border bg-card p-4">
        <h2 id="new-schedule" className="text-base font-medium">New schedule</h2>
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="space-y-1.5">
            <Label htmlFor="exp-report">Report</Label>
            <select id="exp-report" className={SELECT} value={chosen} onChange={(e) => setReport(e.target.value as ExportReport)}>
              {REPORT_OPTIONS.filter((o) => allowed.includes(o.id)).map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
            </select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="exp-frequency">How often</Label>
            <select id="exp-frequency" className={SELECT} value={frequency} onChange={(e) => setFrequency(e.target.value as "weekly" | "monthly")}>
              <option value="weekly">Every week</option>
              <option value="monthly">Every month</option>
            </select>
          </div>
          {frequency === "weekly" ? (
            <div className="space-y-1.5">
              <Label htmlFor="exp-weekday">On</Label>
              <select id="exp-weekday" className={SELECT} value={weekday} onChange={(e) => setWeekday(Number(e.target.value))}>
                {WEEKDAYS.map((d, i) => <option key={d} value={i + 1}>{d}</option>)}
              </select>
            </div>
          ) : (
            <div className="space-y-1.5">
              <Label htmlFor="exp-monthday">On day</Label>
              <select id="exp-monthday" className={SELECT} value={monthDay} onChange={(e) => setMonthDay(Number(e.target.value))}>
                {Array.from({ length: 28 }, (_, i) => i + 1).map((d) => <option key={d} value={d}>{d}</option>)}
              </select>
            </div>
          )}
        </div>
        <p className="text-xs text-muted-foreground">{REPORT_OPTIONS.find((o) => o.id === chosen)?.note}</p>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <Button type="button" onClick={add} disabled={busy}>{busy ? "Scheduling…" : "Schedule"}</Button>
      </section>

      <section aria-labelledby="my-schedules" className="space-y-3">
        <h2 id="my-schedules" className="text-base font-medium">Your schedules</h2>
        {rows.length === 0 ? (
          <EmptyState title="No scheduled exports" why="Choose a report and how often above. The CSV arrives by email at 06:00 Liberia time." />
        ) : (
          <ul className="space-y-2">
            {rows.map((s) => (
              <li key={s.id} className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-md border bg-card p-3">
                <div className="min-w-0">
                  <p className="break-words text-sm font-medium">{reportLabel(s.report)}</p>
                  <p className="text-xs text-muted-foreground">{frequencyLabel(s)}{s.enabled ? ` · next ${nextRunLabel(s.nextRunAt)}` : ""}</p>
                  <p className={`text-xs ${s.lastStatus === "failed" || s.lastStatus === "blocked" ? "text-destructive" : "text-muted-foreground"}`}>{lastRunLabel(s)}</p>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  {!s.enabled && <Badge variant="outline">Off</Badge>}
                  <span className="flex items-center gap-2">
                    <Switch id={`on-${s.id}`} checked={s.enabled} aria-label={`${reportLabel(s.report)} schedule on or off`}
                      onCheckedChange={(v) => act(() => setEnabled({ id: s.id, enabled: v }), v ? "Schedule on." : "Schedule off.")} />
                  </span>
                  <Button type="button" size="sm" variant="outline" onClick={() => act(() => remove({ id: s.id }), "Schedule deleted.")}>Delete</Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
