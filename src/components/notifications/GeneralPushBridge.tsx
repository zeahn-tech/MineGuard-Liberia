import { useEffect } from "react";
import { refreshPushRegistration } from "@/lib/emergency";

/**
 * Headless, mounted once in each signed-in layout. Re-registers THIS account's existing browser subscription when the app
 * opens or the browser rotates it. It never asks for permission and never creates a subscription: it only refreshes one
 * the person already turned on, and refuses a subscription that another account registered (see lib/push-lifecycle.ts).
 */
export function GeneralPushBridge() {
  useEffect(() => {
    void refreshPushRegistration();
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    const onMsg = (e: MessageEvent) => { if (e.data?.type === "mg-push-subscription-changed") void refreshPushRegistration(); };
    navigator.serviceWorker.addEventListener("message", onMsg);
    return () => navigator.serviceWorker.removeEventListener("message", onMsg);
  }, []);
  return null;
}
