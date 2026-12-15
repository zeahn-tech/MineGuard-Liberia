// ---------------------------------------------------------------------------
// COMPANY NOTICES (Ministry) — write one notice and send it to every company administrator at once, or only to
// the administrators of companies with a site in chosen counties (migration 0098).
//
// Safety by design: nothing is sent until the person has reviewed a summary and confirms; the audience size is
// shown BEFORE sending; a double click or a retry can never deliver twice (one request id per notice); and the
// database refuses anyone without the notices.broadcast permission, so the buttons here only mirror it.
// ---------------------------------------------------------------------------
import { CollapsibleNote } from "@/components/CollapsibleNote";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@/lib/backend-react";
import { api, type NoticeAudiencePreview, type NoticeSendResult, type NoticeSeverity, type SentNotice } from "@/lib/backend";
import { useAuth } from "@/hooks/use-auth";
import { StaffOnly } from "@/components/StaffOnly";
import { EmptyState } from "@/components/EmptyState";
import { PageLoading } from "@/components/PageLoading";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Textarea } from "@/components/ui/textarea";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { BellRing, Loader2, Send, ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import { COUNTIES } from "@/lib/counties";
import { NoticeReadChart } from "@/components/WorkflowCharts";
import { CHIP_BASE, levelChipClass } from "@/lib/severity";
import {
  NOTICE_LIMITS,
  NOTICE_SEVERITIES,
  audienceLabel,
  describeNoticeError,
  reachLabel,
  readLabel,
  severityLabel,
  severityLevel,
  validateNotice,
} from "@/lib/notices";

const fmt = (ms: number) => new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

export default function MinistryNotices() {
  return (
    <StaffOnly>
      <Inner />
    </StaffOnly>
  );
}

/** The audience count together with the audience it was counted for, so a stale answer is never shown for a newer choice. */
type PreviewState = { key: string; result: NoticeAudiencePreview | "error" } | null;

function Inner() {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const history = useQuery(api.notices.history, isAdmin ? undefined : "skip");

  if (!isAdmin) {
    return (
      <div className="p-4 md:p-8">
        <EmptyState
          icon={ShieldAlert}
          title="Ministry administrator required"
          why="Notices to companies are sent by Ministry administrators."
        />
      </div>
    );
  }

  return (
    <div className="min-w-0 space-y-8 p-4 md:p-8">
      <header>
        <p className="kicker">Ministry communication</p>
        <h1 className="display text-3xl">Notices to companies</h1>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted-foreground">
          Send one notice to the administrators of all approved companies at once. A sent notice cannot be changed or recalled.
        </p>
        <CollapsibleNote summary="Where the notice appears" className="max-w-2xl">
          <p>
            It appears in their notification bell and on their Ministry notices page, and as a push notification
            for those who turned that on. Check it before you send.
          </p>
        </CollapsibleNote>
      </header>

      <NoticeComposer previewAudience={api.notices.preview} sendNotice={api.notices.send} />

      <section aria-labelledby="sent-h" className="space-y-3">
        <h2 id="sent-h" className="display text-xl">Sent notices</h2>
        {history === undefined ? (
          <PageLoading shape="list" label="sent notices" />
        ) : history.length === 0 ? (
          <EmptyState icon={BellRing} title="No notices sent yet" why="Notices you send appear here with how many administrators received and read them." />
        ) : (
          <>
          <NoticeReadChart notices={history} />
          <ul className="space-y-3">
            {history.map((n) => <SentNoticeCard key={n.id} n={n} />)}
          </ul>
          </>
        )}
      </section>
    </div>
  );
}

export interface NoticeComposerProps {
  /** how many companies / administrators a notice to these counties would reach */
  previewAudience: (counties?: string[]) => Promise<NoticeAudiencePreview>;
  sendNotice: (args: { requestId: string; title: string; body: string; severity: NoticeSeverity; counties?: string[] }) => Promise<NoticeSendResult>;
}

/** The compose form, the live audience count and the confirm step. The backend calls come in as props. */
export function NoticeComposer({ previewAudience, sendNotice }: NoticeComposerProps) {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [severity, setSeverity] = useState<NoticeSeverity>("info");
  const [scope, setScope] = useState<"all" | "counties">("all");
  const [counties, setCounties] = useState<string[]>([]);
  const [touched, setTouched] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [sentInfo, setSentInfo] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewState>(null);
  const request = useRef<{ key: string; id: string } | null>(null);

  const audience = useMemo(() => (scope === "counties" ? counties : []), [scope, counties]);
  const problems = validateNotice({ title, body, severity, counties: audience });
  const noCounty = scope === "counties" && counties.length === 0;

  // how many people this would reach — refreshed (debounced) whenever the audience changes
  const audienceKey = audience.join("|");
  useEffect(() => {
    if (noCounty) return;
    let cancelled = false;
    const t = setTimeout(() => {
      previewAudience(audience).then(
        (value) => {
          if (!cancelled) setPreview({ key: audienceKey, result: value });
        },
        () => {
          if (!cancelled) setPreview({ key: audienceKey, result: "error" });
        },
      );
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [noCounty, audienceKey]);

  const counted = preview && preview.key === audienceKey ? preview.result : undefined; // undefined = still counting
  const reach = !noCounty && counted && counted !== "error" ? counted : null;
  const noRecipients = reach !== null && reach.recipients === 0;
  const hasProblems = Object.keys(problems).length > 0;
  const canReview = !hasProblems && !noCounty && reach !== null && !noRecipients && !sending;

  const toggleCounty = (c: string, on: boolean) =>
    setCounties((cur) => (on ? [...new Set([...cur, c])] : cur.filter((x) => x !== c)));

  const draftKey = JSON.stringify([title.trim(), body.trim(), severity, audienceKey]);
  const edited = () => setSentInfo(null);

  const review = () => {
    setTouched(true);
    if (!canReview) return;
    // one request id per notice: retrying the SAME notice reuses it, so it can never be delivered twice
    if (!request.current || request.current.key !== draftKey) request.current = { key: draftKey, id: crypto.randomUUID() };
    setConfirmOpen(true);
  };

  const send = async () => {
    if (!request.current || sending) return;
    setSending(true);
    try {
      const r = await sendNotice({
        requestId: request.current.id,
        title: title.trim(),
        body: body.trim(),
        severity,
        counties: audience,
      });
      setConfirmOpen(false);
      request.current = null;
      if (r.duplicate) {
        toast.info("This notice had already been sent. Nothing was delivered twice.");
      } else {
        toast.success("Notice sent.");
      }
      setSentInfo(`Sent to ${reachLabel(r.companies, r.recipients)}.`);
      setTitle("");
      setBody("");
      setSeverity("info");
      setScope("all");
      setCounties([]);
      setTouched(false);
    } catch (err) {
      setConfirmOpen(false);
      toast.error("The notice was not sent", { description: describeNoticeError(err), duration: 9000 });
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="space-y-8">
      {sentInfo && (
        <p role="status" className="paper flex items-start gap-2 p-4 text-sm">
          <BellRing className="mt-0.5 size-4 shrink-0 text-muted-foreground" strokeWidth={1.5} />
          <span>{sentInfo}</span>
        </p>
      )}

      <section aria-labelledby="compose-h" className="paper space-y-5 p-5 md:p-6">
        <h2 id="compose-h" className="display text-xl">New notice</h2>

        <div className="space-y-1.5">
          <Label htmlFor="notice-title">Title</Label>
          <Input
            id="notice-title"
            value={title}
            maxLength={NOTICE_LIMITS.titleMax}
            onChange={(e) => { setTitle(e.target.value); edited(); }}
            aria-invalid={touched && !!problems.title}
            aria-describedby="notice-title-help"
            autoComplete="off"
          />
          <p id="notice-title-help" className={`text-xs ${touched && problems.title ? "text-destructive" : "text-muted-foreground"}`}>
            {touched && problems.title ? problems.title : `${title.trim().length}/${NOTICE_LIMITS.titleMax} · A short headline companies will see first.`}
          </p>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="notice-body">Message</Label>
          <Textarea
            id="notice-body"
            rows={6}
            value={body}
            maxLength={NOTICE_LIMITS.bodyMax}
            onChange={(e) => { setBody(e.target.value); edited(); }}
            aria-invalid={touched && !!problems.body}
            aria-describedby="notice-body-help"
          />
          <p id="notice-body-help" className={`text-xs ${touched && problems.body ? "text-destructive" : "text-muted-foreground"}`}>
            {touched && problems.body ? problems.body : `${body.trim().length}/${NOTICE_LIMITS.bodyMax} · Plain text. Do not include passwords, personal data or confidential details.`}
          </p>
        </div>

        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Urgency</legend>
          <RadioGroup
            value={severity}
            onValueChange={(v) => { setSeverity(v as NoticeSeverity); edited(); }}
            className="grid gap-2 sm:grid-cols-3"
            aria-label="Urgency"
          >
            {NOTICE_SEVERITIES.map((s) => (
              <label
                key={s.id}
                htmlFor={`sev-${s.id}`}
                className={`flex cursor-pointer items-start gap-3 rounded-md border p-3 text-sm ${severity === s.id ? "border-foreground/60 bg-muted/40" : "border-border"}`}
              >
                <RadioGroupItem id={`sev-${s.id}`} value={s.id} className="mt-0.5" />
                <span className="min-w-0">
                  <span className="block">{s.label}</span>
                  <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">{s.help}</span>
                </span>
              </label>
            ))}
          </RadioGroup>
        </fieldset>

        <fieldset className="space-y-3">
          <legend className="text-sm font-medium">Who receives it</legend>
          <RadioGroup
            value={scope}
            onValueChange={(v) => { setScope(v as "all" | "counties"); edited(); }}
            className="grid gap-2 sm:grid-cols-2"
            aria-label="Who receives it"
          >
            <label htmlFor="scope-all" className={`flex cursor-pointer items-start gap-3 rounded-md border p-3 text-sm ${scope === "all" ? "border-foreground/60 bg-muted/40" : "border-border"}`}>
              <RadioGroupItem id="scope-all" value="all" className="mt-0.5" />
              <span>
                <span className="block">All approved companies</span>
                <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">Every company administrator in the country.</span>
              </span>
            </label>
            <label htmlFor="scope-counties" className={`flex cursor-pointer items-start gap-3 rounded-md border p-3 text-sm ${scope === "counties" ? "border-foreground/60 bg-muted/40" : "border-border"}`}>
              <RadioGroupItem id="scope-counties" value="counties" className="mt-0.5" />
              <span>
                <span className="block">Companies in selected counties</span>
                <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">Companies that have at least one site in those counties.</span>
              </span>
            </label>
          </RadioGroup>

          {scope === "counties" && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" size="sm" variant="outline" onClick={() => { setCounties([...COUNTIES]); edited(); }}>Select all</Button>
                <Button type="button" size="sm" variant="outline" onClick={() => { setCounties([]); edited(); }} disabled={counties.length === 0}>Clear</Button>
                <span className="text-xs text-muted-foreground">{counties.length} of {COUNTIES.length} selected</span>
              </div>
              <ul className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3" aria-label="Counties">
                {COUNTIES.map((c) => (
                  <li key={c} className="flex items-center gap-2">
                    <Checkbox
                      id={`county-${c}`}
                      checked={counties.includes(c)}
                      onCheckedChange={(v) => { toggleCounty(c, v === true); edited(); }}
                    />
                    <Label htmlFor={`county-${c}`} className="text-sm font-normal">{c}</Label>
                  </li>
                ))}
              </ul>
              {touched && noCounty && <p role="alert" className="text-xs text-destructive">Choose at least one county, or send to all companies.</p>}
            </div>
          )}

          <p aria-live="polite" className="rounded-md bg-muted/40 p-3 text-sm">
            {noCounty
              ? "Choose the counties to see how many administrators it reaches."
              : counted === undefined
                ? "Counting who would receive it…"
                : counted === "error"
                  ? "Could not count the audience. Check your connection and try again."
                  : counted.recipients === 0
                    ? "No company administrator matches this audience, so there is nobody to send to."
                    : `Reaches ${reachLabel(counted.companies, counted.recipients)}.`}
          </p>
        </fieldset>

        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" onClick={review} disabled={sending || (touched && !canReview)}>
            <Send className="size-4" strokeWidth={1.5} /> Review and send
          </Button>
          <span className="text-xs text-muted-foreground">You will see a summary and confirm before anything is sent.</span>
        </div>
      </section>

      <AlertDialog open={confirmOpen} onOpenChange={(o) => { if (!sending) setConfirmOpen(o); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Send this notice?</AlertDialogTitle>
            <AlertDialogDescription>
              {reach ? `It goes now to ${reachLabel(reach.companies, reach.recipients)}.` : "It goes now to the selected administrators."} It cannot be recalled or edited.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="min-w-0 space-y-2 rounded-md border border-border p-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span className={`${CHIP_BASE} ${levelChipClass(severityLevel(severity))}`}>{severityLabel(severity)}</span>
              <span className="text-xs text-muted-foreground">{audienceLabel(audience)}</span>
            </div>
            <p className="break-words">{title.trim()}</p>
            <p className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-muted-foreground">{body.trim()}</p>
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={sending}>Go back and edit</AlertDialogCancel>
            <Button type="button" onClick={() => void send()} disabled={sending}>
              {sending ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" strokeWidth={1.5} />}
              {sending ? "Sending…" : "Send notice"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function SentNoticeCard({ n }: { n: SentNotice }) {
  return (
    <li className="paper min-w-0 space-y-2 p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="min-w-0 break-words text-sm font-medium">{n.title}</span>
        <span className={`${CHIP_BASE} ${levelChipClass(severityLevel(n.severity))}`}>{severityLabel(n.severity)}</span>
      </div>
      <p className="whitespace-pre-wrap break-words text-sm">{n.body}</p>
      <p className="text-xs leading-relaxed text-muted-foreground">
        {fmt(n.sentAt)} · {n.sentByName} · {audienceLabel(n.counties)}
      </p>
      <p className="text-xs leading-relaxed text-muted-foreground">
        Delivered to {reachLabel(n.companyCount, n.recipientCount)} · {readLabel(n.readCount, n.recipientCount)}
      </p>
    </li>
  );
}
