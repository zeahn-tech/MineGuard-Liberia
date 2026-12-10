import { useEffect, useState } from "react";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { getPushDeviceStatus, setPushDeviceTrust, type PushDeviceTrust } from "@/lib/emergency";

/** Presentation only: the person's statement about THIS device. */
export function PushDeviceTrustView({
  trust,
  busy,
  err,
  onChange,
}: {
  trust: PushDeviceTrust;
  busy: boolean;
  err: string | null;
  onChange: (next: PushDeviceTrust) => void;
}) {
  return (
    <div className="mt-3 rounded-md border border-border/60 p-3" role="group" aria-label="After you sign out">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <Label htmlFor="mg-push-personal" className="text-sm">This is my own phone: keep alerts on after I sign out</Label>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            {trust === "personal"
              ? "On. After you sign out, or MineGuard signs you out for inactivity, this phone still receives emergency alerts and the notifications you chose. They say only that you should open MineGuard, never the details."
              : "Off. Signing out stops every push notification on this device, emergency alerts included. If MineGuard signs you out for inactivity, this device still gets alerts without details until you sign in."}
          </p>
          <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">Turn this on only for a phone that nobody else uses.</p>
        </div>
        <Switch id="mg-push-personal" checked={trust === "personal"} disabled={busy}
          onCheckedChange={(v) => onChange(v ? "personal" : "shared")} aria-label="Keep alerts on after I sign out (my own phone)" />
      </div>
      {err && <p role="alert" className="mt-2 text-xs text-destructive">{err}</p>}
    </div>
  );
}

/** Loads and saves the choice. Renders nothing until the server confirms this device is registered (older database: nothing). */
export function PushDeviceTrustControl() {
  const [trust, setTrust] = useState<PushDeviceTrust | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void getPushDeviceStatus().then((s) => { if (alive && s.registered) setTrust(s.trust); });
    return () => { alive = false; };
  }, []);
  if (!trust) return null;
  const change = async (next: PushDeviceTrust) => {
    setBusy(true); setErr(null);
    const before = trust;
    setTrust(next);
    try { await setPushDeviceTrust(next); }
    catch { setTrust(before); setErr("Could not save this choice. Check your connection and try again."); }
    finally { setBusy(false); }
  };
  return <PushDeviceTrustView trust={trust} busy={busy} err={err} onChange={(n) => void change(n)} />;
}
