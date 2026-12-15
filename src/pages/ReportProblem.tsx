import { useState } from "react";
import { Link, Navigate, useSearchParams } from "react-router";
import { ImagePlus, X } from "lucide-react";
import { toast } from "sonner";
import { useMutation, useQuery } from "@/lib/backend-react";
import { api, HELP_CATEGORIES } from "@/lib/backend";
import { HELP_DESCRIPTION_MAX, HELP_SUMMARY_MAX, helpTicketProblems } from "@/lib/help-ticket";
import { screenshotProblem } from "@/lib/help-screenshot";
import { useAuth } from "@/hooks/use-auth";
import { AuthLoading } from "@/components/RequireAuth";
import { FormField, invalidControlClass } from "@/components/FormField";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { toastError, toastProblem } from "@/lib/feedback";

/**
 * "Report a problem": a ticket form (name, email, summary, behaviour, category, optional attachment), readable only
 * by the developers.
 * Open to every signed-in, non-guest account (public, company, Ministry); the database enforces both sides.
 */
export default function ReportProblem() {
  const { isLoading, isAuthenticated, isGuest, user } = useAuth();
  const [params] = useSearchParams();
  const send = useMutation(api.help.submit);
  const isDeveloper = useQuery(api.help.isDeveloper);
  // Name and email start as the account's own (so developers can answer); the person may change them.
  const [nameEdit, setName] = useState<string | undefined>();
  const [emailEdit, setEmail] = useState<string | undefined>();
  const name = nameEdit ?? user?.name ?? "";
  const email = emailEdit ?? user?.email ?? "";
  const [summary, setSummary] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [fileProblem, setFileProblem] = useState<string | undefined>();
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  // the screen the person came from (passed by the link), so the developer knows where it happened
  const from = params.get("from") ?? undefined;

  if (isLoading) return <AuthLoading />;
  if (!isAuthenticated || isGuest) {
    return <Navigate to={`/auth?returnTo=${encodeURIComponent("/help/report")}`} replace />;
  }

  const problems = helpTicketProblems({ name, email, summary, description, category });
  const ready = Object.keys(problems).length === 0 && !fileProblem && !busy;
  // show a message once the person has typed something in the field, or after a failed send attempt
  const shown = (k: keyof typeof problems, value: string) => (touched || value.length > 0 ? problems[k] : undefined);

  const pick = (f: File | undefined) => {
    if (!f) return;
    const problem = screenshotProblem(f);
    setFileProblem(problem);
    setFile(problem ? null : f);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready) {
      setTouched(true);
      return;
    }
    setBusy(true);
    try {
      await send({
        name: name.trim(),
        email: email.trim(),
        summary: summary.trim(),
        description: description.trim(),
        category: category as (typeof HELP_CATEGORIES)[number]["value"],
        pagePath: from?.slice(0, 300),
        screenshot: file,
      });
      setSummary("");
      setDescription("");
      setCategory("");
      setFile(null);
      setTouched(false);
      setSent(true);
      toast.success("Sent to the developers.");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("RATE_LIMITED")) {
        toastProblem({
          what: "Your report was not sent.",
          whose: msg.replace(/^[A-Z_]+:\s*/, ""),
          fix: "What you typed is still here; send it again later.",
        });
      } else {
        toastError(err, { action: "send your report" });
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="mx-auto min-h-dvh max-w-2xl px-4 py-8 md:px-8">
      <Link to={from && from.startsWith("/") ? from : "/"} className="text-sm text-muted-foreground hover:text-foreground">
        ← Back
      </Link>
      {isDeveloper === true && (
        <Link to="/developer/help" className="ml-4 text-sm underline underline-offset-4">Developer inbox</Link>
      )}
      <h1 className="display mt-4 text-3xl">Report a problem</h1>
      <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
        Tell the developers what went wrong with the app. Only the developers can read this. It is not an emergency
        line and not a safety or community report.
      </p>

      {sent ? (
        <section className="paper mt-6 space-y-3 p-5">
          <p className="font-medium">Thank you. The developers have your report.</p>
          <Button variant="outline" onClick={() => setSent(false)}>Report another problem</Button>
        </section>
      ) : (
        <form onSubmit={submit} noValidate className="paper mt-6 space-y-5 p-5">
          <FormField label="Name" required id="hp-name" error={shown("name", name)} hint="Please use the name associated with your account.">
            {(a11y) => (
              <Input {...a11y} autoComplete="name" maxLength={120} placeholder="Your full name" value={name} onChange={(e) => setName(e.target.value)} />
            )}
          </FormField>

          <FormField label="Email" required id="hp-email" error={shown("email", email)} hint="To get a timely reply, use the email address associated with your account.">
            {(a11y) => (
              <Input {...a11y} type="email" autoComplete="email" inputMode="email" maxLength={254} placeholder="name@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />
            )}
          </FormField>

          <FormField label="How can we help you?" required id="hp-summary" error={shown("summary", summary)} hint="Brief summary of the issue">
            {(a11y) => (
              <Input {...a11y} maxLength={HELP_SUMMARY_MAX} placeholder="My incident list is not showing on my phone" value={summary} onChange={(e) => setSummary(e.target.value)} />
            )}
          </FormField>

          <FormField
            label="Describe the behavior you are experiencing and what you expect to see instead"
            required
            id="hp-description"
            error={shown("description", description)}
            hint="Provide a detailed description of the behavior you are seeing and what you expect to be happening."
          >
            {(a11y) => (
              <Textarea {...a11y} rows={6} maxLength={HELP_DESCRIPTION_MAX} placeholder="Provide the detailed behavior you're seeing and what you expect to be happening" value={description} onChange={(e) => setDescription(e.target.value)} />
            )}
          </FormField>

          <FormField label="Ticket category" required id="hp-category" error={shown("category", category)} hint="Select the category that best matches your issue">
            {(a11y) => (
              <select
                {...a11y}
                className={`w-full rounded-md border border-input bg-card px-3 py-2 text-sm ${invalidControlClass}`}
                value={category}
                onChange={(e) => setCategory(e.target.value)}
              >
                <option value="" disabled>Select a category</option>
                {HELP_CATEGORIES.map((c) => (
                  <option key={c.value} value={c.value}>{c.label}</option>
                ))}
              </select>
            )}
          </FormField>

          <FormField label="Attachment" id="hp-shot" error={fileProblem} hint="Optional. A screenshot of the problem: PNG, JPEG or WebP, up to 5 MB.">
            {(a11y) => (
              <div className="rounded-xl border-2 border-dashed border-border bg-muted/30 p-4">
                <input
                  {...a11y}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="block w-full text-sm"
                  onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ""; }}
                />
              </div>
            )}
          </FormField>
          {file && (
            <div className="flex items-center justify-between gap-3 rounded-md border p-2 text-sm">
              <span className="min-w-0 truncate">
                {file.name} ({Math.max(1, Math.round(file.size / 1024))} KB)
              </span>
              <button
                type="button"
                aria-label="Remove attachment"
                className="shrink-0 rounded-full p-1 hover:bg-muted"
                onClick={() => setFile(null)}
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          )}
          <p className="flex items-start gap-2 text-xs text-muted-foreground">
            <ImagePlus className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            A screenshot shows everything on your screen. Hide passwords, bank details and other people's private
            information before you send it.
          </p>
          <Button type="submit" disabled={busy}>{busy ? "Sending…" : "Send to the developers"}</Button>
        </form>
      )}
    </main>
  );
}
