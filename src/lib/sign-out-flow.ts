// ---------------------------------------------------------------------------
// Signing out while push is on (migration 0090).
//
// On a device where push is ON and the person has not said it is their own phone, signing out stops every push notification
// there — emergency alerts included. Rather than let that happen silently, the person is asked once, at the moment it matters:
//   keep  -> "this is my own phone": alerts keep arriving after sign-out, with no details, until they sign in again;
//   stop  -> sign out and stop alerts on this device (the shared-device rule);
//   cancel-> stay signed in.
// Nothing here can block a sign-out for long: the lookup is time-boxed, any failure signs out normally, and a missing prompt
// (not yet loaded) signs out normally.
// ---------------------------------------------------------------------------
import { currentPushState, getPushDeviceStatus, setPushDeviceTrust, type PushDeviceStatus, type PushDeviceTrust, type PushState } from "./emergency";

export type SignOutChoice = "keep" | "stop" | "cancel";
export type SignOutAsker = () => Promise<SignOutChoice>;

let asker: SignOutAsker | null = null;
/** The mounted prompt registers itself here; it unregisters on unmount. */
export function setSignOutAsker(a: SignOutAsker | null): void { asker = a; }

export interface SignOutFlowDeps {
  pushState(): Promise<PushState>;
  deviceStatus(): Promise<PushDeviceStatus>;
  setTrust(t: PushDeviceTrust): Promise<void>;
  ask: SignOutAsker | null;
}
const realDeps = (): SignOutFlowDeps => ({ pushState: currentPushState, deviceStatus: getPushDeviceStatus, setTrust: setPushDeviceTrust, ask: asker });

export const SIGN_OUT_LOOKUP_BUDGET_MS = 1500;

/** True only when asking is useful: push is on here, registered for this account, and the device is not marked personal. */
export async function needsSignOutChoice(d: Pick<SignOutFlowDeps, "pushState" | "deviceStatus">): Promise<boolean> {
  if ((await d.pushState()) !== "on") return false;
  const s = await d.deviceStatus();
  return s.registered && s.trust === "shared";
}

/**
 * Runs the prompt (when useful), then `signOut`. Resolves true when the person was signed out, false when they cancelled.
 * Never rejects because of the prompt logic; a rejection from `signOut` itself propagates, as it always did.
 */
export async function runSignOutFlow(signOut: () => Promise<void>, deps: SignOutFlowDeps = realDeps(), budgetMs = SIGN_OUT_LOOKUP_BUDGET_MS): Promise<boolean> {
  let choice: SignOutChoice = "stop";
  try {
    if (deps.ask) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const needs = await Promise.race([
        needsSignOutChoice(deps).catch(() => false),
        new Promise<boolean>((r) => { timer = setTimeout(() => r(false), budgetMs); }),
      ]);
      if (timer) clearTimeout(timer);
      if (needs) choice = await deps.ask();
    }
  } catch { choice = "stop"; }
  if (choice === "cancel") return false;
  if (choice === "keep") await deps.setTrust("personal").catch(() => { /* cannot be saved right now: the safe default (stop) applies */ });
  await signOut();
  return true;
}
