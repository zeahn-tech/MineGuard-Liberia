import { BellRing, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";

/** One-tap offer shown after sign-in when this phone already allows notifications but this account has none yet. */
export function PushSignInPromptView({
  busy,
  err,
  onTurnOn,
  onNotNow,
}: {
  busy: boolean;
  err: string | null;
  onTurnOn: () => void | Promise<void>;
  onNotNow: () => void;
}) {
  return (
    <section role="region" aria-labelledby="mg-pushprompt-h" className="paper mb-4 p-4">
      <h3 id="mg-pushprompt-h" className="flex items-center gap-2 text-sm font-medium">
        <BellRing className="size-4" strokeWidth={1.5} aria-hidden /> Turn on notifications for this account?
      </h3>
      <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
        This device allows notifications, but they are not turned on for your account yet. Turn them on to be alerted here when
        something needs your attention. Messages never show details; you sign in to see them. You can change this any time in
        your profile.
      </p>
      {err && <p role="alert" className="mt-2 text-xs text-destructive">{err}</p>}
      <div className="mt-3 flex flex-col gap-2 sm:flex-row">
        <Button size="sm" className="h-auto min-h-9 w-full whitespace-normal py-2 sm:w-auto" disabled={busy} onClick={() => void onTurnOn()}>
          {busy && <Loader2 className="size-4 animate-spin" />} Turn on notifications
        </Button>
        <Button size="sm" variant="ghost" className="h-auto min-h-9 w-full py-2 sm:w-auto" disabled={busy} onClick={onNotNow}>
          Not now
        </Button>
      </div>
    </section>
  );
}
