// ---------------------------------------------------------------------------
// LICENCE EXPIRY (migration 0111) — the Ministry's register of when each company's licence ends. Shared by the Ministry
// portal (/portal/licences: administrators and supervisors) and the registrar's workspace (/registry/licences).
// Administrators, registrars and supervisors may record, change or clear a date; the database checks the permission,
// requires a reason for a change, writes the audit log, and warns the company and the Ministry 30 days before the last
// valid day. Expired first, then expiring soon, so the work that is due is at the top.
// ---------------------------------------------------------------------------
import { EmptyState } from "@/components/EmptyState";
import { NoResults } from "@/components/NoResults";
import { PageLoading } from "@/components/PageLoading";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DatePicker } from "@/components/ui/date-picker";
import { SearchInput } from "@/components/ui/search-input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { api, type LicenceExpiryRow } from "@/lib/backend";
import { useMutation, useQuery } from "@/lib/backend-react";
import { errorSentence } from "@/lib/error-messages";
import {
  EXPIRY_FUTURE_DAYS, EXPIRY_MAX_REASON, EXPIRY_PAST_DAYS, LICENCE_WARN_DAYS, expiryDateProblem, expiryLabel, expiryReasonProblem, expiryState, formatExpiry,
  type ExpiryState,
} from "@/lib/licence-expiry";
import { addDays, format } from "date-fns";
import { useState } from "react";
import { toast } from "sonner";

const FILTERS: { id: "all" | ExpiryState; label: string }[] = [
  { id: "all", label: "All" },
  { id: "expired", label: "Expired" },
  { id: "expiring_soon", label: "Expiring soon" },
  { id: "none", label: "Not recorded" },
  { id: "valid", label: "Valid" },
];

function stateBadge(state: ExpiryState) {
  if (state === "expired") return "destructive" as const;
  return "outline" as const;
}

export default function LicenceExpiry() {
  const rows = useQuery(api.companies.licenceExpiryList);
  const save = useMutation(api.companies.setLicenceExpiry);
  const [now] = useState(() => new Date()); // one clock reading per visit
  const [filter, setFilter] = useState<"all" | ExpiryState>("all");
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<LicenceExpiryRow | null>(null);
  const [date, setDate] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  if (rows === undefined) return <PageLoading shape="list" label="licence expiry" />;
  if (rows === null) {
    return (
      <EmptyState title="Licence expiry is not available to your account"
        why="Only the Ministry administrator, registrar and supervisor can record licence expiry dates. If you should have access, ask an administrator." />
    );
  }

  const counts: Record<ExpiryState, number> = { none: 0, valid: 0, expiring_soon: 0, expired: 0 };
  for (const r of rows) counts[expiryState(r.expiresOn, now)] += 1;
  const q = query.trim().toLowerCase();
  const shown = rows.filter((r) =>
    (filter === "all" || expiryState(r.expiresOn, now) === filter)
    && (!q || r.name.toLowerCase().includes(q) || r.licenceNumber.toLowerCase().includes(q)));

  const open = (r: LicenceExpiryRow) => { setEditing(r); setDate(r.expiresOn ?? ""); setReason(""); setError(undefined); };
  const needsReason = !!editing?.expiresOn;
  const bound = (days: number) => format(addDays(now, days), "yyyy-MM-dd"); // the database window: last 5 years, next 20

  async function submit(clear: boolean) {
    if (!editing) return;
    const dateProblem = clear ? undefined : expiryDateProblem(date, now);
    const reasonProblem = expiryReasonProblem(reason, needsReason);
    if (dateProblem || reasonProblem) { setError(dateProblem ?? reasonProblem); return; }
    setBusy(true);
    try {
      await save({ organizationId: editing.organizationId, expiresOn: clear ? null : date, reason });
      toast.success(clear ? "Expiry date cleared." : "Expiry date saved.");
      setEditing(null);
    } catch (e) {
      setError(errorSentence(e, { action: "save the expiry date" }));
    } finally { setBusy(false); }
  }

  return (
    <div className="min-w-0 space-y-4">
      <header>
        <p className="kicker">Licences</p>
        <h1 className="display text-3xl">Licence expiry</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Record the last valid day of each company&rsquo;s licence. The company and the Ministry are warned {LICENCE_WARN_DAYS} days before it.
        </p>
      </header>

      {/* One tidy block: three tiles on the first row, two on the second on a phone; all five side by side from tablet up. */}
      <div className="grid grid-cols-6 gap-2 sm:grid-cols-5" role="group" aria-label="Filter by expiry state">
        {FILTERS.map((f, i) => {
          const active = filter === f.id;
          const count = f.id === "all" ? rows.length : counts[f.id];
          return (
            <Button key={f.id} type="button" size="sm" variant={active ? "default" : "outline"} aria-pressed={active}
              onClick={() => setFilter(f.id)}
              className={`h-auto min-w-0 flex-col gap-0.5 px-2 py-2 ${i < 3 ? "col-span-2" : "col-span-3"} sm:col-span-1`}>
              <span className="text-base font-semibold leading-none tabular-nums">{count}</span>
              <span className="w-full truncate text-[11px] leading-tight">{f.label}</span>
            </Button>
          );
        })}
      </div>

      <SearchInput value={query} onValueChange={setQuery} placeholder="Search by company or licence number"
        aria-label="Search by company or licence number" maxLength={80} />

      {rows.length === 0 ? (
        <EmptyState title="No licensed companies" why="A company appears here once the registrar has recorded its licence number." />
      ) : shown.length === 0 ? (
        <NoResults query={query || FILTERS.find((f) => f.id === filter)?.label || ""} onClear={() => { setQuery(""); setFilter("all"); }} />
      ) : (
        <ul className="space-y-2">
          {shown.map((r) => {
            const st = expiryState(r.expiresOn, now);
            return (
              <li key={r.organizationId} className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-md border bg-card p-3">
                <div className="min-w-0">
                  <p className="break-words text-sm font-medium">{r.name}</p>
                  <p className="text-xs text-muted-foreground">Licence {r.licenceNumber}{r.expiresOn ? ` · ends ${formatExpiry(r.expiresOn)}` : ""}</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant={stateBadge(st)}>{expiryLabel(r.expiresOn, now)}</Badge>
                  <Button type="button" size="sm" variant="outline" onClick={() => open(r)}>{r.expiresOn ? "Change date" : "Set date"}</Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <Dialog open={!!editing} onOpenChange={(o) => { if (!o && !busy) setEditing(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editing?.expiresOn ? "Change expiry date" : "Set expiry date"}</DialogTitle>
            <DialogDescription>{editing?.name} &middot; licence {editing?.licenceNumber}</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="licence-expiry-date">Last valid day</Label>
              <DatePicker id="licence-expiry-date" value={date} yearDropdown min={bound(-EXPIRY_PAST_DAYS)} max={bound(EXPIRY_FUTURE_DAYS)}
                onChange={(v) => { setDate(v); setError(undefined); }} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="licence-expiry-reason">{needsReason ? "Reason (required)" : "Note (optional)"}</Label>
              <Textarea id="licence-expiry-reason" value={reason} maxLength={EXPIRY_MAX_REASON} rows={3}
                placeholder={needsReason ? "For example: renewal certificate received" : "Where the date comes from"}
                onChange={(e) => { setReason(e.target.value); setError(undefined); }} />
            </div>
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          </div>
          <DialogFooter className="gap-2 sm:justify-between">
            {editing?.expiresOn ? (
              <Button type="button" variant="ghost" disabled={busy} onClick={() => submit(true)}>Clear date</Button>
            ) : <span />}
            <span className="flex gap-2">
              <Button type="button" variant="outline" disabled={busy} onClick={() => setEditing(null)}>Cancel</Button>
              <Button type="button" disabled={busy || !date} onClick={() => submit(false)}>{busy ? "Saving…" : "Save"}</Button>
            </span>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
