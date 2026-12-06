import { useEffect, useState } from "react";
import { authUserId } from "@/lib/supabase";
import { currentPushState, enablePush, refreshPushRegistration } from "@/lib/emergency";
import { describePushError } from "@/lib/general-push";
import { readPushPromptSnooze, shouldOfferPush, snoozePushPrompt } from "@/lib/push-lifecycle";
import { PushSignInPromptView } from "./PushSignInPrompt";
import { usePushPromptActions } from "./usePushPromptActions";

const NOT_ON = "push-not-on";

/**
 * Mounted once in each signed-in layout.
 *  1. Re-registers THIS account's existing browser subscription when the app opens or the browser rotates it. It never asks
 *     for permission and never creates a subscription (see lib/push-lifecycle.ts for the shared-device rules).
 *  2. After that, if the browser already allows notifications but this account has none on this device (typical after a sign-out
 *     or an account switch), offers a one-tap turn-on. The offer itself never prompts the browser; only the button does.
 */
export function GeneralPushBridge() {
  const [offer, setOffer] = useState(false);
  useEffect(() => {
    let alive = true;
    void (async () => {
      await refreshPushRegistration();
      const uid = authUserId();
      if (!uid || !alive) return;
      const state = await currentPushState();
      const permission = typeof Notification === "undefined" ? "unsupported" : Notification.permission;
      if (alive && shouldOfferPush({ state, permission, snooze: readPushPromptSnooze(uid), now: Date.now() })) setOffer(true);
    })();
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return () => { alive = false; };
    const onMsg = (e: MessageEvent) => { if (e.data?.type === "mg-push-subscription-changed") void refreshPushRegistration(); };
    navigator.serviceWorker.addEventListener("message", onMsg);
    return () => { alive = false; navigator.serviceWorker.removeEventListener("message", onMsg); };
  }, []);

  const a = usePushPromptActions({
    enable: async () => { if ((await enablePush()) !== "on") throw new Error(NOT_ON); },
    snooze: () => { const uid = authUserId(); if (uid) snoozePushPrompt(uid, Date.now()); },
    hide: () => setOffer(false),
    fail: (m) => (m === NOT_ON ? "Notifications could not be turned on. Check this site's notification settings in your browser." : describePushError(m)),
  });
  if (!offer) return null;
  return <PushSignInPromptView busy={a.busy} err={a.err} onTurnOn={a.turnOn} onNotNow={a.notNow} />;
}
