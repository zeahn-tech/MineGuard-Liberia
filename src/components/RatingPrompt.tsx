import { useId, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { StarRating } from "@/components/StarRating";
import { COMMENT_MAX, STAR_LABELS, commentProblem, scoreProblem, serverSentence } from "@/lib/ratings";
import { toastError, toastProblem, toastSuccess } from "@/lib/feedback";

const DOMAIN_ERRORS = /^(RATE_LIMITED|NOT_AVAILABLE|NOT_FOUND|FORBIDDEN|INVALID_INPUT|UNAUTHENTICATED)/;

/**
 * "How was this?" — optional, never blocks anything. Shows the person's own earlier rating (they can
 * change it) or asks for one: pick 1–5 stars, optionally add a short comment, save.
 * `onSubmit` does the saving; this component owns only the interaction.
 */
export function RatingPrompt({
  title,
  hint,
  existing,
  onSubmit,
}: {
  title: string;
  hint?: string;
  existing?: { score: number; comment?: string };
  onSubmit: (score: number, comment: string) => Promise<void>;
}) {
  const uid = useId();
  const [saved, setSaved] = useState<{ score: number; comment?: string } | null>(null);
  const current = saved ?? existing;
  const [editing, setEditing] = useState(false);
  const [score, setScore] = useState(0);
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);

  const cProblem = commentProblem(comment);
  const ready = !scoreProblem(score) && !cProblem && !busy;

  const open = () => {
    setScore(current?.score ?? 0);
    setComment(current?.comment ?? "");
    setEditing(true);
  };

  const save = async () => {
    if (!ready) return;
    setBusy(true);
    try {
      await onSubmit(score, comment.trim());
      setSaved({ score, comment: comment.trim() || undefined });
      setEditing(false);
      toastSuccess({ title: "Thank you for your rating.", reassure: "It helps the Ministry improve this service. You can change it later." });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (DOMAIN_ERRORS.test(msg)) {
        toastProblem({
          what: "Your rating was not saved.",
          whose: serverSentence(err, "The service could not accept it."),
          fix: "What you chose is still here; try again.",
        });
      } else {
        toastError(err, { action: "save your rating" });
      }
    } finally {
      setBusy(false);
    }
  };

  if (current && !editing) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
        <p className="text-sm">
          <span className="text-muted-foreground">Your rating: </span>
          <span className="font-medium">
            {current.score} of 5 · {STAR_LABELS[current.score - 1]}
          </span>
        </p>
        <Button type="button" variant="ghost" size="sm" onClick={open}>
          Change
        </Button>
      </div>
    );
  }

  if (!editing) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
        <div>
          <p className="text-sm font-medium">{title}</p>
          {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
        </div>
        <Button type="button" variant="outline" size="sm" onClick={open}>
          Rate
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-3 border-t border-border pt-3">
      <p id={`${uid}-t`} className="text-sm font-medium">
        {title}
      </p>
      <StarRating value={score} onChange={setScore} label={title} disabled={busy} />
      {score > 0 && (
        <p className="text-xs text-muted-foreground" aria-live="polite">
          {score} of 5 · {STAR_LABELS[score - 1]}
        </p>
      )}
      <div className="space-y-1">
        <label htmlFor={`${uid}-c`} className="text-xs text-muted-foreground">
          Comment (optional, up to {COMMENT_MAX} characters)
        </label>
        <Textarea
          id={`${uid}-c`}
          rows={3}
          value={comment}
          maxLength={COMMENT_MAX}
          disabled={busy}
          aria-invalid={cProblem ? true : undefined}
          aria-describedby={cProblem ? `${uid}-e` : undefined}
          onChange={(e) => setComment(e.target.value)}
        />
        {cProblem && (
          <p id={`${uid}-e`} role="alert" className="text-xs text-destructive">
            {cProblem}
          </p>
        )}
        <p className="text-xs text-muted-foreground">
          This rates the service you received, not any company. Plain text only. Do not include passwords or bank details.
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" disabled={!ready} onClick={() => void save()}>
          {busy && <Loader2 className="size-4 animate-spin" />} Save rating
        </Button>
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setEditing(false)}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
