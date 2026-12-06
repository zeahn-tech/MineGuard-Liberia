import { useState } from "react";
import { ThumbsDown, ThumbsUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/backend";
import { hasVotedToday, markVotedToday, type HelpfulPage, type KeyValueStore } from "@/lib/ratings";

const store = (): KeyValueStore | null => {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
};

/** "Was this page helpful?" — anonymous, one tap, optional. Only a daily counter goes to the server;
 *  no account, device or address is recorded. */
export function HelpfulVote({ page }: { page: HelpfulPage }) {
  const [state, setState] = useState<"idle" | "busy" | "thanks" | "again" | "failed">(
    () => (hasVotedToday(page, store()) ? "again" : "idle"),
  );

  const vote = async (helpful: boolean) => {
    setState("busy");
    try {
      await api.records.recordPageHelpful({ page, helpful });
      markVotedToday(page, store());
      setState("thanks");
    } catch {
      setState("failed");
    }
  };

  return (
    <section aria-label="Was this page helpful?" className="mt-10 rounded-md border border-border p-4">
      {state === "thanks" || state === "again" ? (
        <p className="text-sm" role="status">
          {state === "thanks" ? "Thank you for your answer." : "Thank you — you have already answered for this page today."}
        </p>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm font-medium" id={`helpful-${page}`}>
            Was this page helpful?
          </p>
          <div className="flex gap-2" role="group" aria-labelledby={`helpful-${page}`}>
            <Button type="button" variant="outline" size="sm" disabled={state === "busy"} onClick={() => void vote(true)}>
              <ThumbsUp className="size-4" /> Yes
            </Button>
            <Button type="button" variant="outline" size="sm" disabled={state === "busy"} onClick={() => void vote(false)}>
              <ThumbsDown className="size-4" /> No
            </Button>
          </div>
          {state === "failed" && (
            <p role="status" className="w-full text-xs text-muted-foreground">
              Your answer could not be sent right now. You can try again in a moment.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
