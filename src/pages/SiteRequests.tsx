// ---------------------------------------------------------------------------
// SITE REQUESTS — Ministry review (administrators, migrations 0037 and 0068). Approving opens a
// review: the Ministry may correct the details, then ONE database call registers the site (code,
// county, position inside Liberia, no duplicate), links it to the request and tells the company —
// all or nothing. Declining needs a reason the company sees.
// ---------------------------------------------------------------------------

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { COUNTIES } from "@/lib/counties";
import { parsePositionInput } from "@/lib/site-position";
import { CountyPositionNotice } from "@/components/CountyPositionNotice";
import { needsCountyConfirmation, useCountyCheck } from "@/hooks/use-county-check";
import { useAuth } from "@/hooks/use-auth";
import { api } from "@/lib/backend";
import { SiteRequestCharts } from "@/components/WorkflowCharts";
import { useQuery } from "@/lib/backend-react";
import type { SiteRequest, SiteRequestApprovalEdits } from "@/lib/types";
import { Check, Loader2, ShieldAlert, X } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import { errorSentence } from "@/lib/error-messages";
import { PageLoading } from "@/components/PageLoading";

function ApproveDialog({
  r,
  open,
  onOpenChange,
}: {
  r: SiteRequest;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={open} onOpenChange={(o) => (busy ? undefined : onOpenChange(o))}>
      <DialogContent className="paper max-h-[85vh] overflow-y-auto">
        {/* the form lives inside the dialog content, which is unmounted when closed: every opening starts from the request as submitted */}
        <ApproveForm r={r} busy={busy} setBusy={setBusy} onClose={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

function ApproveForm({
  r,
  busy,
  setBusy,
  onClose,
}: {
  r: SiteRequest;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onClose: () => void;
}) {
  const [mismatchOk, setMismatchOk] = useState(false);
  const [form, setForm] = useState({
    name: r.name,
    county: r.county,
    district: r.district ?? "",
    community: r.community ?? "",
    mineralType: r.mineralType ?? "",
    latitude: r.latitude === undefined ? "" : String(r.latitude),
    longitude: r.longitude === undefined ? "" : String(r.longitude),
    // the site's own notes start EMPTY: the company's message (r.notes) stays on the request and is not copied to the site
    notes: "",
    decisionNote: "",
  });
  const [error, setError] = useState<string | null>(null);
  const countyState = useCountyCheck(form.county, form.latitude, form.longitude);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => {
    setMismatchOk(false);
    setForm((f) => ({ ...f, [k]: e.target.value }));
  };

  async function submit() {
    if (busy) return;
    setError(null);
    if (form.name.trim().length < 2) return setError("The site name must be at least 2 characters.");
    const pos = parsePositionInput(form.latitude, form.longitude);
    if (pos.kind === "error") return setError(pos.error);
    if (needsCountyConfirmation(countyState) && !mismatchOk) {
      return setError("The position is outside the chosen county. Correct the county or the position, or confirm that it is right.");
    }
    const edits: SiteRequestApprovalEdits = {
      name: form.name,
      county: form.county,
      district: form.district,
      community: form.community,
      mineralType: form.mineralType,
      notes: form.notes,
      latitude: pos.kind === "ok" ? pos.latitude : null,
      longitude: pos.kind === "ok" ? pos.longitude : null,
      decisionNote: form.decisionNote,
      acceptCountyMismatch: mismatchOk || undefined,
    };
    setBusy(true);
    try {
      await api.siteRequests.approve(r, edits);
      toast.success(`${form.name.trim()} registered for ${r.companyName}.`);
      onClose();
    } catch (e) {
      // nothing was created: the database applies the approval as a whole or not at all
      setError(errorSentence(e, { action: "approve the request" }));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Approve and register</DialogTitle>
        <DialogDescription>
          Check the details for {r.companyName}. You can correct them before the site is registered; the company is told what you
          changed. If anything fails, nothing is created.
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1 sm:col-span-2">
          <Label htmlFor={`ap-name-${r.id}`}>Site name *</Label>
          <Input id={`ap-name-${r.id}`} value={form.name} maxLength={120} onChange={set("name")} />
        </div>
        <div className="space-y-1">
          <Label htmlFor={`ap-county-${r.id}`}>County *</Label>
          <Select value={form.county} onValueChange={(v) => setForm((f) => ({ ...f, county: v }))}>
            <SelectTrigger id={`ap-county-${r.id}`} aria-label="County"><SelectValue placeholder="Choose the county" /></SelectTrigger>
            <SelectContent>{COUNTIES.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label htmlFor={`ap-mineral-${r.id}`}>Mineral type</Label>
          <Input id={`ap-mineral-${r.id}`} value={form.mineralType} maxLength={80} onChange={set("mineralType")} />
        </div>
        <div className="space-y-1">
          <Label htmlFor={`ap-district-${r.id}`}>District</Label>
          <Input id={`ap-district-${r.id}`} value={form.district} maxLength={120} onChange={set("district")} />
        </div>
        <div className="space-y-1">
          <Label htmlFor={`ap-community-${r.id}`}>Community</Label>
          <Input id={`ap-community-${r.id}`} value={form.community} maxLength={120} onChange={set("community")} />
        </div>
        <div className="space-y-1">
          <Label htmlFor={`ap-lat-${r.id}`}>Latitude</Label>
          <Input id={`ap-lat-${r.id}`} inputMode="decimal" value={form.latitude} onChange={set("latitude")} />
        </div>
        <div className="space-y-1">
          <Label htmlFor={`ap-lng-${r.id}`}>Longitude (west is negative)</Label>
          <Input id={`ap-lng-${r.id}`} inputMode="decimal" value={form.longitude} onChange={set("longitude")} />
        </div>
        <div className="sm:col-span-2">
          <CountyPositionNotice
            county={form.county}
            latitude={form.latitude}
            longitude={form.longitude}
            onUseCounty={(c) => { setMismatchOk(false); setForm((f) => ({ ...f, county: c })); }}
            confirmed={mismatchOk}
            onConfirmChange={setMismatchOk}
          />
        </div>
        {r.notes && (
          <div className="rounded-md border bg-muted/40 p-3 text-sm sm:col-span-2">
            <p className="text-xs font-medium text-muted-foreground">Company's message to the Ministry (stays on this request)</p>
            <p className="mt-1 whitespace-pre-wrap break-words">{r.notes}</p>
          </div>
        )}
        <div className="space-y-1 sm:col-span-2">
          <Label htmlFor={`ap-notes-${r.id}`}>Site notes (optional)</Label>
          <Input id={`ap-notes-${r.id}`} value={form.notes} maxLength={1000} onChange={set("notes")} />
          <p className="text-xs text-muted-foreground">Shown on the site record. The company's message above is not copied there.</p>
        </div>
        <div className="space-y-1 sm:col-span-2">
          <Label htmlFor={`ap-note-${r.id}`}>Note for the company (optional)</Label>
          <Input id={`ap-note-${r.id}`} value={form.decisionNote} maxLength={500} onChange={set("decisionNote")} />
        </div>
      </div>
      {error && <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}
      <DialogFooter>
        <Button variant="outline" disabled={busy} onClick={onClose}>Cancel</Button>
        <Button disabled={busy} onClick={() => void submit()}>
          {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Check className="size-3.5" />} Approve and register
        </Button>
      </DialogFooter>
    </>
  );
}

function Row({ r }: { r: SiteRequest }) {
  const [busy, setBusy] = useState(false);
  const [declining, setDeclining] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [note, setNote] = useState("");

  async function decline() {
    setBusy(true);
    try {
      await api.siteRequests.reject({ requestId: r.id, note });
      toast.success("Request declined.");
      setDeclining(false);
    } catch (e) {
      toast.error(errorSentence(e, { action: "decline the request" }));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardContent className="space-y-3 pt-4">
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="break-words text-sm font-medium">{r.name}</p>
            <p className="text-xs text-muted-foreground">
              {r.companyName} · {r.county}{r.district ? ` · ${r.district}` : ""}{r.community ? ` · ${r.community}` : ""}
              {r.mineralType ? ` · ${r.mineralType}` : ""}
            </p>
            {r.latitude !== undefined && <p className="text-xs text-muted-foreground">Position {r.latitude}, {r.longitude}</p>}
            {r.notes && <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-relaxed">{r.notes}</p>}
            {r.decisionNote && <p className="mt-1 break-words text-sm leading-relaxed">Decision note: {r.decisionNote}</p>}
          </div>
          <Badge variant={r.status === "approved" ? "secondary" : r.status === "pending" ? "outline" : "destructive"}>{r.status}</Badge>
        </div>
        {r.status === "approved" && r.siteId && (
          <Link className="text-xs underline" to={`/portal/sites/${r.siteId}`}>Open the registered site</Link>
        )}
        {r.status === "pending" && !declining && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={busy} onClick={() => setReviewing(true)}>
              <Check className="size-3.5" /> Review and approve
            </Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => setDeclining(true)}><X className="size-3.5" /> Decline…</Button>
          </div>
        )}
        {r.status === "pending" && declining && (
          <div className="space-y-2">
            <Label htmlFor={`note-${r.id}`}>Reason (the company will see this)</Label>
            <Input id={`note-${r.id}`} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
            <div className="flex gap-2">
              <Button size="sm" variant="destructive" disabled={busy || note.trim().length < 5} onClick={() => void decline()}>
                {busy && <Loader2 className="size-3.5 animate-spin" />} Decline request
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setDeclining(false)}>Back</Button>
            </div>
          </div>
        )}
      </CardContent>
      {r.status === "pending" && <ApproveDialog r={r} open={reviewing} onOpenChange={setReviewing} />}
    </Card>
  );
}

export default function SiteRequests() {
  const { user } = useAuth();
  const requests = useQuery(api.siteRequests.list);
  if (!user) return null;
  if (user.role !== "admin") {
    return (
      <div className="paper flex items-start gap-3 p-6">
        <ShieldAlert className="mt-0.5 size-4 shrink-0 text-muted-foreground" strokeWidth={1.5} />
        <p className="text-sm">Reviewing site requests is limited to Ministry administrators.</p>
      </div>
    );
  }
  const pending = (requests ?? []).filter((r) => r.status === "pending");
  const done = (requests ?? []).filter((r) => r.status !== "pending" && r.status !== "cancelled").slice(0, 30);

  return (
    <div className="min-w-0 space-y-6">
      <header>
        <p className="kicker">Administration</p>
        <h1 className="display mt-1 text-2xl sm:text-3xl">Site requests</h1>
        <p className="mt-2 max-w-2xl text-sm text-muted-foreground">Companies ask; you register. Approving creates the site in Mining sites.</p>
      </header>
      {requests === undefined ? <PageLoading shape="list" label="site requests" /> : (
        <>
          <SiteRequestCharts requests={requests} />
          <section className="space-y-3" aria-label="Waiting for review">
            <h2 className="text-sm font-semibold">Waiting for review ({pending.length})</h2>
            {pending.length === 0 ? <p className="text-sm text-muted-foreground">Nothing waiting.</p> : pending.map((r) => <Row key={r.id} r={r} />)}
          </section>
          {done.length > 0 && (
            <section className="space-y-3" aria-label="Decided">
              <h2 className="text-sm font-semibold">Recently decided</h2>
              {done.map((r) => <Row key={r.id} r={r} />)}
            </section>
          )}
        </>
      )}
    </div>
  );
}
