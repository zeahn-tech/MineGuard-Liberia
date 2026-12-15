import { useEffect, useMemo, useState } from "react";
import { Link, Navigate, useSearchParams } from "react-router";
import { ImagePlus, X } from "lucide-react";
import { toast } from "sonner";
import { useMutation, useQuery } from "@/lib/backend-react";
import { api } from "@/lib/backend";
import { screenshotProblem } from "@/lib/help-screenshot";
import { useAuth } from "@/hooks/use-auth";
import { AuthLoading } from "@/components/RequireAuth";
import { FormField } from "@/components/FormField";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { toastError, toastProblem } from "@/lib/feedback";

/**
 * "Report a problem": a description and an optional screenshot, readable only by the developers.
 * Open to every signed-in, non-guest account (public, company, Ministry); the database enforces both sides.
 */
export default function ReportProblem() {
  const { isLoading, isAuthenticated, isGuest } = useAuth();
  const [params] = useSearchParams();
  const send = useMutation(api.help.submit);
  const isDeveloper = useQuery(api.help.isDeveloper);
  const [description, setDescription] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [fileProblem, setFileProblem] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  // the screen the person came from (passed by the link), so the developer knows where it happened
  const from = params.get("from") ?? undefined;
  const preview = useMemo(() => (file ? URL.createObjectURL(file) : null), [file]);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  if (isLoading) return <AuthLoading />;
  if (!isAuthenticated || isGuest) {
    return <Navigate to={`/auth?returnTo=${encodeURIComponent("/help/report")}`} replace />;
  }

  const descProblem = description.trim().length > 0 && description.trim().length < 10 ? "Use at least 10 characters." : undefined;
  const ready = description.trim().length >= 10 && !fileProblem && !busy;

  const pick = (f: File | undefined) => {
    if (!f) return;
    const problem = screenshotProblem(f);
    setFileProblem(problem);
    setFile(problem ? null : f);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    try {
      await send({ description: description.trim(), pagePath: from?.slice(0, 300), screenshot: file });
      setDescription("");
      setFile(null);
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
        <form onSubmit={submit} className="paper mt-6 space-y-4 p-5">
          <FormField label="What happened?" required id="hp-description" error={descProblem} hint="What you did, what you expected, and what you saw instead.">
            {(a11y) => (
              <Textarea {...a11y} rows={6} maxLength={2000} value={description} onChange={(e) => setDescription(e.target.value)} />
            )}
          </FormField>

          <FormField label="Screenshot (optional)" id="hp-shot" error={fileProblem} hint="PNG, JPEG or WebP, up to 5 MB.">
            {(a11y) => (
              <input
                {...a11y}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="block w-full text-sm"
                onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ""; }}
              />
            )}
          </FormField>
          {preview && (
            <div className="relative inline-block">
              <img src={preview} alt="Your screenshot, as it will be sent" className="max-h-56 rounded-md border" />
              <button
                type="button"
                aria-label="Remove screenshot"
                className="absolute right-1 top-1 rounded-full bg-background/90 p-1 shadow"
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
          <Button type="submit" disabled={!ready}>{busy ? "Sending…" : "Send to the developers"}</Button>
        </form>
      )}
    </main>
  );
}
