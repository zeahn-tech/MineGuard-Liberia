import { useEffect, useRef, useState } from "react";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { setSignOutAsker, type SignOutChoice } from "@/lib/sign-out-flow";

/** What the person sees when signing out would stop push alerts on this device. Cancel is the focused, safe default. */
export function SignOutPushPromptView({ open, onChoose }: { open: boolean; onChoose: (c: SignOutChoice) => void }) {
  return (
    <AlertDialog open={open} onOpenChange={(o) => { if (!o) onChoose("cancel"); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Stop alerts on this device when you sign out?</AlertDialogTitle>
          <AlertDialogDescription>
            Push notifications are on for this device. If you sign out, it stops receiving emergency alerts and every other push
            notification until you sign in again.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <p className="text-xs leading-relaxed text-muted-foreground">
          If this is <strong className="font-medium text-foreground">your own phone</strong>, you can keep alerts on: after you sign
          out, you still get emergency alerts, saying only that you should open MineGuard — never the details. Do not choose this on
          a phone other people use.
        </p>
        <AlertDialogFooter className="gap-2 sm:gap-2">
          <AlertDialogCancel>Stay signed in</AlertDialogCancel>
          <Button variant="outline" onClick={() => onChoose("stop")}>Sign out and stop alerts</Button>
          <Button onClick={() => onChoose("keep")}>It's my phone: keep alerts on</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Mounted once at the app root. Registers itself as the asker used by the sign-out flow. */
export default function SignOutPushPrompt() {
  const [open, setOpen] = useState(false);
  const resolver = useRef<((c: SignOutChoice) => void) | null>(null);
  useEffect(() => {
    setSignOutAsker(() => new Promise<SignOutChoice>((resolve) => { resolver.current = resolve; setOpen(true); }));
    return () => { setSignOutAsker(null); resolver.current?.("cancel"); resolver.current = null; };
  }, []);
  const choose = (c: SignOutChoice) => {
    setOpen(false);
    resolver.current?.(c);
    resolver.current = null;
  };
  return <SignOutPushPromptView open={open} onChoose={choose} />;
}
