import { useRef, useState } from "react";
import { Link } from "react-router";
import { useMutation, useQuery } from "@/lib/backend-react";
import { useAuth } from "@/hooks/use-auth";
import { Checkbox } from "@/components/ui/checkbox";
import { api } from "@/lib/backend";
import { PublicHeader } from "@/components/PublicHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { AlertTriangle, Check, Loader2, Paperclip, ShieldCheck, X } from "lucide-react";
import { FormField } from "@/components/FormField";
import { toastError, toastProblem } from "@/lib/feedback";
import { COMMUNITY_FIELD_ORDER, validateCommunityReport, type CommunityField } from "@/lib/form-rules";
import { firstInvalid, focusField, hasErrors, type FieldErrors } from "@/lib/validation";
import {
  MAX_REPORT_FILES,
  REPORT_FILE_ACCEPT,
  checkChosenFiles,
  formatBytes,
  preparePhoto,
  uploadReportFile,
} from "@/lib/report-evidence";

/** One file the reporter chose to send with the report. Held in memory only — nothing is saved on this device. */
interface ChosenFile {
  key: string;
  file: File;
  status: "waiting" | "sending" | "sent" | "failed";
  message?: string;
  retryable?: boolean;
  metadataRemoved?: boolean;
}

const CATEGORIES = [
  { value: "suspected_illegal_mining", label: "Suspected illegal mining" },
  { value: "pollution", label: "Pollution" },
  { value: "environmental_damage", label: "Environmental damage" },
  { value: "safety_concern", label: "Safety concern" },
  { value: "land_concern", label: "Land concern" },
  { value: "unauthorized_activity", label: "Unauthorized activity" },
  { value: "other", label: "Other mining-related concern" },
] as const;

const COUNTIES = [
  "Bomi", "Bong", "Gbarpolu", "Grand Bassa", "Grand Cape Mount", "Grand Gedeh",
  "Grand Kru", "Lofa", "Margibi", "Maryland", "Montserrado", "Nimba",
  "River Cess", "River Gee", "Sinoe",
];

const COMMUNITY_IDS: Record<CommunityField, string> = {
  category: "category",
  county: "county",
  description: "description",
  phone: "phone",
  latitude: "lat",
  longitude: "lng",
};

export default function CommunitySubmit() {
  const submit = useMutation(api.records.submitCommunityReport);
  // Linking a report to an account is an explicit, opt-in choice offered only to a VERIFIED public
  // account (the server decides; this value only shapes what the page offers). Anyone else — and
  // anyone who leaves the box unticked — reports anonymously exactly as before.
  const { isAuthenticated } = useAuth();
  const accessClass = useQuery(api.account.accessClass, isAuthenticated ? undefined : "skip");
  const canLink = accessClass === "public_user";
  const [linkToAccount, setLinkToAccount] = useState(false);
  const [category, setCategory] = useState<string>("");
  const [county, setCounty] = useState<string>("");
  const [district, setDistrict] = useState("");
  const [community, setCommunity] = useState("");
  const [description, setDescription] = useState("");
  const [phone, setPhone] = useState("");
  const [lat, setLat] = useState("");
  const [lng, setLng] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ trackingCode: string; linked: boolean } | null>(null);
  const [errors, setErrors] = useState<FieldErrors<CommunityField>>({});
  const [attempted, setAttempted] = useState(false);
  // Optional supporting files (migration 0076). The report is sent FIRST and gets its tracking code; the files follow,
  // one at a time, so a slow connection can never lose the report itself.
  const [files, setFiles] = useState<ChosenFile[]>([]);
  const [fileProblems, setFileProblems] = useState<string[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);
  const nextKey = useRef(0);

  const addFiles = (list: FileList | null) => {
    if (!list || list.length === 0) return;
    const { accepted, problems } = checkChosenFiles(files.map((c) => c.file), Array.from(list));
    setFileProblems(problems);
    if (accepted.length > 0) {
      setFiles((cur) => [...cur, ...accepted.map((file) => ({ key: `f${nextKey.current++}`, file, status: "waiting" as const }))]);
    }
    if (fileInput.current) fileInput.current.value = "";
  };
  const removeFile = (key: string) => setFiles((cur) => cur.filter((c) => c.key !== key));
  const patchFile = (key: string, patch: Partial<ChosenFile>) =>
    setFiles((cur) => cur.map((c) => (c.key === key ? { ...c, ...patch } : c)));

  /** Send one file for this report. Photos are shrunk first (which also drops location data). */
  const sendFile = async (code: string, item: ChosenFile) => {
    patchFile(item.key, { status: "sending", message: undefined });
    const prepared = await preparePhoto(item.file);
    const out = await uploadReportFile(code, prepared);
    if (out.ok) patchFile(item.key, { status: "sent", metadataRemoved: out.metadataRemoved });
    else patchFile(item.key, { status: "failed", message: out.message, retryable: out.retryable });
  };
  const sendAll = async (code: string, items: ChosenFile[]) => {
    for (const item of items) await sendFile(code, item);
  };

  // Re-check live once the person has tried to submit, so a fixed field clears
  // its own message straight away.
  const recheck = (patch: Partial<Record<CommunityField, string>>) => {
    if (!attempted) return;
    setErrors(validateCommunityReport({ category, county, description, phone, latitude: lat, longitude: lng, ...patch }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const found = validateCommunityReport({ category, county, description, phone, latitude: lat, longitude: lng });
    setErrors(found);
    setAttempted(true);
    if (hasErrors(found)) {
      const first = firstInvalid(found, COMMUNITY_FIELD_ORDER);
      if (first) focusField(COMMUNITY_IDS[first]);
      return;
    }
    setBusy(true);
    try {
      const r = await submit({
        category: category as (typeof CATEGORIES)[number]["value"],
        description: description.trim(),
        county,
        district: district || undefined,
        community: community || undefined,
        latitude: lat ? Number(lat) : undefined,
        longitude: lng ? Number(lng) : undefined,
        contactPhone: phone || undefined,
        linkToAccount: canLink && linkToAccount,
      });
      setResult({ trackingCode: r.trackingCode, linked: canLink && linkToAccount });
      window.scrollTo({ top: 0, behavior: "smooth" });
      // The report is safely received. Now send any supporting files (never blocks or undoes the report).
      if (files.length > 0) void sendAll(r.trackingCode, files);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("DUPLICATE")) {
        toastProblem({
          what: "You already sent this report.",
          whose: "An identical report from your account in the last 24 hours is already on file.",
          fix: "Open My reports to follow it, or change the description if this is a different concern.",
        });
      } else if (msg.includes("RATE_LIMITED")) {
        toastProblem({
          what: "Too many reports in a short time.",
          whose: "This is a safety limit, not a fault with your report.",
          fix: "Wait a minute, then press Submit again — what you typed is still here.",
        });
      } else {
        // Nothing is saved on this device for anonymous reports, so be plain
        // that it was NOT sent and that the form still holds their words.
        toastError(err, { action: "send your report" });
      }
    } finally {
      setBusy(false);
    }
  };

  if (result) {
    return (
      <div className="min-h-screen bg-background paper-grain">
        <div className="mx-auto max-w-2xl px-4 py-20 text-center md:px-8">
          <ShieldCheck className="mx-auto size-10" strokeWidth={1.5} />
          <h1 className="display mt-6 text-3xl">Report received</h1>
          <p className="mt-4 text-sm leading-relaxed text-muted-foreground">
            Your report has been recorded and queued for review by authorized
            personnel. A report is a concern under assessment — it does not
            constitute a finding or accusation against any party.
          </p>
          <div className="paper mx-auto mt-8 max-w-sm p-6">
            <p className="kicker">Your tracking code</p>
            <p className="stat-figure mt-2 text-3xl tracking-wide">
              {result.trackingCode}
            </p>
            <p className="mt-3 text-xs text-muted-foreground">
              Save this code. You can check status at any time without signing in.
              {result.linked && " This report is also saved under My reports in your account."}
            </p>
          </div>
          {files.length > 0 && (
            <div className="paper mx-auto mt-6 max-w-sm p-5 text-left" aria-live="polite">
              <p className="kicker">Your files</p>
              <ul className="mt-3 space-y-2">
                {files.map((c) => (
                  <li key={c.key} className="flex items-start gap-2 text-sm">
                    {c.status === "sent" ? (
                      <Check className="mt-0.5 size-4 shrink-0 text-emerald-700" aria-hidden />
                    ) : c.status === "failed" ? (
                      <AlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
                    ) : (
                      <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin text-muted-foreground" aria-hidden />
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{c.file.name}</span>
                      <span className="block text-xs text-muted-foreground">
                        {c.status === "sent" && "Sent"}
                        {c.status === "waiting" && "Waiting to send…"}
                        {c.status === "sending" && "Sending…"}
                        {c.status === "failed" && (c.message ?? "Could not be sent.")}
                      </span>
                      {c.status === "failed" && c.retryable && (
                        <button
                          type="button"
                          className="mt-1 text-xs underline underline-offset-4"
                          onClick={() => void sendFile(result.trackingCode, c)}
                        >
                          Try again
                        </button>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
              <p className="mt-3 text-xs text-muted-foreground">
                Keep this page open until every file shows Sent. Your report is already received; a file that did
                not send cannot be added later from here.
              </p>
            </div>
          )}
          <div className="mt-8 flex flex-wrap justify-center gap-3">
            <Button asChild>
              <Link to={`/report/track?code=${result.trackingCode}`}>
                Track this report
              </Link>
            </Button>
            {result.linked && (
              <Button asChild variant="outline">
                <Link to="/account/reports">My reports</Link>
              </Button>
            )}
            <Button asChild variant="outline">
              <Link to="/">Back to home</Link>
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background paper-grain">
      <PublicHeader width="3xl">
        <Link to="/report/track" className="inline-flex min-h-9 shrink-0 items-center text-sm text-muted-foreground hover:text-foreground">
          Track a report
        </Link>
      </PublicHeader>

      <main className="mx-auto max-w-3xl px-4 py-10 md:px-8">
        <p className="kicker">Public reporting channel</p>
        <h1 className="display mt-2 text-3xl md:text-4xl">Report a mining concern</h1>
        <p className="mt-4 text-sm leading-relaxed text-muted-foreground">
          Use this form to report suspected illegal mining, pollution, environmental
          damage, safety or land concerns. No account is required. Your report will
          be reviewed by authorized personnel — submission starts a human review
          process, not an enforcement action.
        </p>

        <form onSubmit={handleSubmit} noValidate className="paper mt-8 space-y-5 p-6">
          <FormField label="What are you reporting?" required id={COMMUNITY_IDS.category} error={errors.category}>
            {(a11y) => (
              <Select value={category} onValueChange={(v) => { setCategory(v); recheck({ category: v }); }}>
                <SelectTrigger {...a11y}>
                  <SelectValue placeholder="Select a category" />
                </SelectTrigger>
                <SelectContent>
                  {CATEGORIES.map((c) => (
                    <SelectItem key={c.value} value={c.value}>
                      {c.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </FormField>

          <div className="grid gap-4 md:grid-cols-3">
            <FormField label="County" required id={COMMUNITY_IDS.county} error={errors.county}>
              {(a11y) => (
                <Select value={county} onValueChange={(v) => { setCounty(v); recheck({ county: v }); }}>
                  <SelectTrigger {...a11y}>
                    <SelectValue placeholder="Select county" />
                  </SelectTrigger>
                  <SelectContent>
                    {COUNTIES.map((c) => (
                      <SelectItem key={c} value={c}>
                        {c}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </FormField>
            <div className="space-y-1.5">
              <Label htmlFor="district">District</Label>
              <Input id="district" value={district} onChange={(e) => setDistrict(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="community">Community</Label>
              <Input id="community" value={community} onChange={(e) => setCommunity(e.target.value)} />
            </div>
          </div>

          <FormField label="What did you observe?" required id={COMMUNITY_IDS.description} error={errors.description}>
            {(a11y) => (
              <Textarea
                {...a11y}
                rows={5}
                value={description}
                onChange={(e) => { setDescription(e.target.value); recheck({ description: e.target.value }); }}
                placeholder="Describe what you saw, when, and where. Include any landmarks that could help verification."
              />
            )}
          </FormField>

          <div className="grid gap-4 md:grid-cols-3">
            <FormField label="Contact phone (optional)" id={COMMUNITY_IDS.phone} error={errors.phone}>
              {(a11y) => (
                <Input
                  {...a11y}
                  type="tel"
                  value={phone}
                  onChange={(e) => { setPhone(e.target.value); recheck({ phone: e.target.value }); }}
                  placeholder="+231 77 000 0000"
                />
              )}
            </FormField>
            <FormField label="GPS latitude (optional)" id={COMMUNITY_IDS.latitude} error={errors.latitude}>
              {(a11y) => (
                <Input {...a11y} inputMode="decimal" value={lat}
                  onChange={(e) => { setLat(e.target.value); recheck({ latitude: e.target.value }); }} placeholder="7.4" />
              )}
            </FormField>
            <FormField label="GPS longitude (optional)" id={COMMUNITY_IDS.longitude} error={errors.longitude}>
              {(a11y) => (
                <Input {...a11y} inputMode="decimal" value={lng}
                  onChange={(e) => { setLng(e.target.value); recheck({ longitude: e.target.value }); }} placeholder="-9.5" />
              )}
            </FormField>
          </div>

          <div className="space-y-2">
            <Label htmlFor="report-files">Photos or files that support your report (optional)</Label>
            <div className="flex flex-wrap items-center gap-3">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={files.length >= MAX_REPORT_FILES}
                onClick={() => fileInput.current?.click()}
              >
                <Paperclip className="size-3.5" /> Add photos or files
              </Button>
              <input
                ref={fileInput}
                id="report-files"
                type="file"
                multiple
                accept={REPORT_FILE_ACCEPT}
                className="sr-only"
                onChange={(e) => addFiles(e.target.files)}
              />
              <span className="text-xs text-muted-foreground">
                Up to {MAX_REPORT_FILES} files, 10 MB each: photos, short video, audio or PDF.
              </span>
            </div>
            {files.length > 0 && (
              <ul className="divide-y divide-border rounded-md border">
                {files.map((c) => (
                  <li key={c.key} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                    <span className="min-w-0 truncate">
                      {c.file.name} <span className="text-xs text-muted-foreground">· {formatBytes(c.file.size)}</span>
                    </span>
                    <button
                      type="button"
                      aria-label={`Remove ${c.file.name}`}
                      className="shrink-0 rounded p-1 text-muted-foreground hover:text-foreground"
                      onClick={() => removeFile(c.key)}
                    >
                      <X className="size-4" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {fileProblems.length > 0 && (
              <ul role="alert" className="space-y-1 text-xs text-destructive">
                {fileProblems.map((m) => (
                  <li key={m}>{m}</li>
                ))}
              </ul>
            )}
            <p className="text-xs leading-relaxed text-muted-foreground">
              Photos are sent smaller and the place, time and phone details stored inside them are removed.
              Videos, audio recordings and PDF files are sent exactly as they are and may still carry that
              information, so only send what you are comfortable sharing. Files are not saved on this device. They
              go to authorized personnel as unverified supporting material, not as proof of anything.
            </p>
          </div>

          {canLink && (
            <label className="flex items-start gap-3 rounded-md border p-3 text-sm">
              <Checkbox
                checked={linkToAccount}
                onCheckedChange={(v) => setLinkToAccount(v === true)}
                className="mt-0.5"
              />
              <span>
                <span className="font-medium">Link this report to my account</span>
                <span className="mt-1 block text-xs text-muted-foreground">
                  Lets you follow it under My reports. Leave it unticked to report anonymously —
                  nothing then connects the report to you.
                </span>
              </span>
            </label>
          )}

          <p className="text-xs leading-relaxed text-muted-foreground">
            By submitting, you confirm the information is accurate to the best of your
            knowledge. False reports undermine community trust. Contact details are
            optional and are used only for follow-up questions. See our{" "}
            <Link to="/privacy" className="underline underline-offset-4 hover:text-foreground">
              Privacy Policy
            </Link>{" "}
            and{" "}
            <Link to="/terms" className="underline underline-offset-4 hover:text-foreground">
              Terms of Use
            </Link>
            .
          </p>

          {attempted && Object.values(errors).some(Boolean) && (
            <p role="alert" className="text-sm text-destructive">
              {Object.values(errors).filter(Boolean).length === 1
                ? "One field needs attention"
                : `${Object.values(errors).filter(Boolean).length} fields need attention`}{" "}
              — marked above. Nothing has been sent yet.
            </p>
          )}

          <Button type="submit" size="lg" disabled={busy}>
            {busy ? "Submitting…" : "Submit report"}
          </Button>
        </form>
      </main>
    </div>
  );
}
