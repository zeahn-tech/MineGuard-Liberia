import { useEffect, useState } from "react";
import { BellRing, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { currentPushState, enablePush, type PushState } from "@/lib/emergency";
import { PushDeviceTrustControl } from "./PushDeviceTrust";
import { describePushError, getPushPrefs, PUSH_CATEGORIES, setPushPref, type PushPrefs } from "@/lib/general-push";

const DEVICE_COPY: Record<PushState, string> = {
  on: "Notifications are allowed on this device.",
  off: "Notifications are not turned on for this device yet. Your choices below are saved, but nothing will be pushed here until you allow notifications.",
  denied: "Notifications are blocked for this site in your browser. Allow them in the browser's site settings, then come back to this page.",
  unsupported: "This browser cannot receive push notifications. You will still see everything in the app's notification bell.",
  insecure: "Push notifications need a secure (https) connection.",
  not_configured: "Push notifications are not set up for this MineGuard deployment yet. You will still see everything in the app's notification bell.",
};

/** Category choices for general push notifications. Separate from the in-app bell and from emergency / Voice alerts. */
export function GeneralPushCard() {
  const [prefs, setPrefs] = useState<PushPrefs | null>(null);
  const [unavailable, setUnavailable] = useState<string | null>(null);
  const [device, setDevice] = useState<PushState | null>(null);
  const [busyCat, setBusyCat] = useState<string | null>(null);
  const [enabling, setEnabling] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    void currentPushState().then(setDevice);
    getPushPrefs().then(setPrefs, (e) => setUnavailable(describePushError(e)));
  }, []);

  if (unavailable) {
    return (
      <section className="paper p-4" aria-labelledby="mg-gpush-h">
        <h3 id="mg-gpush-h" className="flex items-center gap-2 text-sm font-medium"><BellRing className="size-4" strokeWidth={1.5} aria-hidden /> Push notifications</h3>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{unavailable}</p>
      </section>
    );
  }
  if (!prefs || !device) return null;

  const toggle = async (id: string, next: boolean) => {
    setBusyCat(id); setErr(null);
    const before = prefs;
    setPrefs({ ...prefs, [id]: next });
    try { await setPushPref(id, next); }
    catch (e) { setPrefs(before); setErr(describePushError(e)); }
    finally { setBusyCat(null); }
  };
  const allow = async () => {
    setEnabling(true); setErr(null);
    try { setDevice(await enablePush()); }
    catch (e) { setErr(describePushError(e)); setDevice(await currentPushState()); }
    finally { setEnabling(false); }
  };

  return (
    <section className="paper p-4" aria-labelledby="mg-gpush-h">
      <h3 id="mg-gpush-h" className="flex items-center gap-2 text-sm font-medium">
        <BellRing className="size-4" strokeWidth={1.5} aria-hidden /> Push notifications
      </h3>
      <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
        Push notifications can wake this device when something needs your attention. They only ever say that you have something to
        review, never what it is: you sign in to see the details. They may be delayed or missed (no signal, battery saver, blocked
        notifications), so the notification bell in the app stays the full record. These choices do not change emergency alerts or
        Worker Voice notifications, which follow their own rules.
      </p>

      {/* Phones: text on top, full-width button below. From sm up: text and button side by side. (A wrapping row with a
          flex-1 paragraph let the text shrink to a thin column beside the button while no button fit on the line.) */}
      <div className="mt-3 flex flex-col gap-3 rounded-md border border-border/60 p-3 sm:flex-row sm:items-center" role="group" aria-label="This device">
        <p className="min-w-0 text-xs leading-relaxed sm:flex-1" aria-live="polite">
          <span className="font-medium">This device: </span>{DEVICE_COPY[device]}
        </p>
        {device === "off" && (
          <Button size="sm" variant="outline" className="h-auto min-h-9 w-full whitespace-normal py-2 text-center sm:w-auto sm:shrink-0" onClick={() => void allow()} disabled={enabling}>
            {enabling && <Loader2 className="size-4 animate-spin" />} Allow notifications on this device
          </Button>
        )}
      </div>
      {device === "on" && <PushDeviceTrustControl />}
      {device === "on" && (
        <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
          To stop all push notifications on this device, emergency alerts included, use “Turn off all push notifications” on the
          Emergency alerts page, or your browser's site settings. Your choices here are kept, and the notification bell is not affected.
        </p>
      )}

      <ul className="mt-3 divide-y divide-border/60" aria-label="Notification types">
        {PUSH_CATEGORIES.map((c) => (
          <li key={c.id} className="flex items-start justify-between gap-3 py-2.5">
            <div className="min-w-0">
              <Label htmlFor={`gp-${c.id}`} className="text-sm">{c.label}</Label>
              <p className="text-xs leading-relaxed text-muted-foreground">{c.help}</p>
            </div>
            <Switch id={`gp-${c.id}`} checked={prefs[c.id] === true} disabled={busyCat === c.id}
              onCheckedChange={(v) => void toggle(c.id, v)} aria-label={c.label} />
          </li>
        ))}
      </ul>
      <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
        Employee details, incident and community report details, and Worker or Ministry Voice report details are never sent as push notifications.
      </p>
      {err && <p role="alert" className="mt-2 text-xs text-destructive">{err}</p>}
    </section>
  );
}
