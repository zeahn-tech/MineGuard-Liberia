import { useEffect, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { BellRing } from "lucide-react";
import { currentPushState, disablePush, enablePush, type PushState } from "@/lib/emergency";
import { PushDeviceTrustControl } from "@/components/notifications/PushDeviceTrust";

const COPY: Record<PushState, string> = {
  on: "Push notifications are on for this device. This one switch covers emergency alerts, Worker Voice and general notifications. They are best-effort and can be delayed or missed (no signal, battery saver, blocked notifications).",
  off: "Push notifications are off for this device, so nothing is pushed to it: no emergency alerts, Worker Voice or general notifications. You will only see them while MineGuard is open and online.",
  denied: "Notifications are blocked for this site in your browser, so nothing can be pushed to this device, emergency alerts included. Allow notifications in the browser's site settings if you want them.",
  unsupported: "This browser cannot receive push notifications. You will only see alerts while MineGuard is open and online, and everything stays in the notification bell.",
  insecure: "Push notifications need a secure (https) connection.",
  not_configured: "Push notifications are not set up for this MineGuard deployment yet. Alerts appear only while MineGuard is open and online.",
};

const SHORT: Record<PushState, string> = {
  on: "On for this device: emergency alerts, Worker Voice and general notifications.",
  off: "Off for this device. Alerts show only while MineGuard is open and online.",
  denied: "Blocked in your browser. Allow notifications in the site settings to receive them.",
  unsupported: "This browser cannot receive push notifications.",
  insecure: "Push notifications need a secure (https) connection.",
  not_configured: "Push notifications are not set up for this deployment yet.",
};

/** What the person sees. Turning push OFF asks first, because it silences emergency alerts on this device; turning it ON does not. */
export function PushSetupCardView({
  state,
  busy,
  err,
  onTurnOn,
  onTurnOff,
  deviceControl,
  compact = false,
}: {
  state: PushState;
  busy: boolean;
  err: string | null;
  onTurnOn: () => void | Promise<void>;
  onTurnOff: () => void | Promise<void>;
  /** shown while push is on: the "this is my own phone" choice */
  deviceControl?: ReactNode;
  /** short status line with the detail folded away (used on text-heavy screens) */
  compact?: boolean;
}) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  return (
    <section className="paper p-4" aria-labelledby="mg-push-h">
      <h3 id="mg-push-h" className="flex items-center gap-2 text-sm font-medium">
        <BellRing className="size-4" strokeWidth={1.5} aria-hidden /> Push notifications on this device
      </h3>
      {compact ? (
        <>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{SHORT[state]}</p>
          <details className="mt-2 text-xs text-muted-foreground">
            <summary className="cursor-pointer select-none py-1 text-foreground">More about push notifications</summary>
            <p className="mt-1 leading-relaxed">{COPY[state]}</p>
            {state === "on" && (
              <p className="mt-2 leading-relaxed">
                Turning this off stops <strong className="font-medium text-foreground">every</strong> push notification on this device,
                emergency alerts included. Your notification choices are kept, other devices are not affected, and the notification bell in
                the app still shows everything.
              </p>
            )}
            {state === "on" && deviceControl}
          </details>
        </>
      ) : (
        <>
      <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{COPY[state]}</p>
      {state === "on" && (
        <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
          Turning this off stops <strong className="font-medium text-foreground">every</strong> push notification on this device,
          emergency alerts included. Your notification choices are kept, other devices are not affected, and the notification bell in
          the app still shows everything. Signing out is different: see the choice below.
        </p>
      )}
      {state === "on" && deviceControl}
        </>
      )}
      {err && <p role="alert" className="mt-2 text-xs text-destructive">{err}</p>}
      {(state === "on" || state === "off") && (
        <Button
          className="mt-3 h-auto min-h-9 whitespace-normal py-2 text-left"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => (state === "on" ? setConfirmOpen(true) : void onTurnOn())}
        >
          {state === "on" ? "Turn off all push notifications" : "Turn on push notifications"}
        </Button>
      )}

      <AlertDialog open={confirmOpen} onOpenChange={(o) => { if (!busy) setConfirmOpen(o); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Turn off all push notifications on this device?</AlertDialogTitle>
            <AlertDialogDescription>
              This device will stop receiving emergency alerts, Worker Voice and general notifications until you turn push back on.
              You will still see them in the app's notification bell, but only while MineGuard is open and online. Other devices are
              not affected.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            {/* Cancel is the safe default: it receives focus when the dialog opens. */}
            <AlertDialogCancel disabled={busy}>Keep notifications on</AlertDialogCancel>
            <Button
              variant="outline"
              disabled={busy}
              onClick={async () => {
                try {
                  await onTurnOff();
                } finally {
                  setConfirmOpen(false);
                }
              }}
            >
              Turn off
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

export function PushSetupCard({ compact = false }: { compact?: boolean } = {}) {
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    void currentPushState().then(setState);
  }, []);
  if (!state) return null;
  const run = async (change: () => Promise<PushState>) => {
    setBusy(true);
    setErr(null);
    try {
      setState(await change());
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not change notification settings.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <PushSetupCardView
      state={state}
      busy={busy}
      err={err}
      compact={compact}
      deviceControl={<PushDeviceTrustControl />}
      onTurnOn={() => run(() => enablePush())}
      onTurnOff={() =>
        run(async () => {
          await disablePush();
          return "off";
        })
      }
    />
  );
}
