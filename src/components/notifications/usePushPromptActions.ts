import { useState } from "react";

export function usePushPromptActions(opts: { enable: () => Promise<unknown>; snooze: () => void; hide: () => void; fail: (m: string) => string }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return {
    busy,
    err,
    turnOn: async () => {
      setBusy(true);
      setErr(null);
      try { await opts.enable(); opts.hide(); }
      catch (e) { setErr(opts.fail(e instanceof Error ? e.message : String(e))); }
      finally { setBusy(false); }
    },
    notNow: () => { opts.snooze(); opts.hide(); },
  };
}
