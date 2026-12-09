// ---------------------------------------------------------------------------
// SITE CHANGE DIALOG (migration 0077) — assign, remove or move a person between sites.
// Every change needs a written reason. Before a removal or move the dialog shows what the
// change affects (last site, open JSAs, JSA auto-approval). The server re-checks everything;
// this dialog is guidance, not the gate.
// ---------------------------------------------------------------------------

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/lib/backend";
import { toastError } from "@/lib/feedback";
import type { SiteImpact } from "@/lib/types";
import { AlertTriangle, Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";

export type SiteChangeMode = "assign" | "remove" | "move";

export interface SiteChangeTarget {
  memberId: string;
  name: string;
  mode: SiteChangeMode;
}

export const REASON_MIN = 5;
export const REASON_MAX = 500;

export function SiteChangeDialog(props: {
  target: SiteChangeTarget | null;
  siteId: string;
  siteName: string;
  otherSites: { id: string; name: string }[];
  isCompanyAdmin: boolean;
  onClose: () => void;
}) {
  const { target } = props;
  // keyed so every open starts with a clean form
  return target ? <SiteChangeBody key={`${target.memberId}:${target.mode}`} {...props} target={target} /> : null;
}

function SiteChangeBody({
  target,
  siteId,
  siteName,
  otherSites,
  isCompanyAdmin,
  onClose,
}: {
  target: SiteChangeTarget;
  siteId: string;
  siteName: string;
  /** Sites the signed-in person can move someone to (the server still checks each one). */
  otherSites: { id: string; name: string }[];
  isCompanyAdmin: boolean;
  onClose: () => void;
}) {
  const [reason, setReason] = useState("");
  const [toSite, setToSite] = useState("");
  const [confirmWide, setConfirmWide] = useState(false);
  const [impact, setImpact] = useState<SiteImpact | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (target.mode === "assign") return;
    let live = true;
    api.workforce
      .siteImpact({ memberId: target.memberId, siteId })
      .then((i) => live && setImpact(i))
      .catch(() => undefined); // facts are advisory; the server still enforces every rule
    return () => {
      live = false;
    };
  }, [target, siteId]);

  const { mode, name, memberId } = target;
  const trimmed = reason.trim();
  const reasonOk = trimmed.length >= REASON_MIN && trimmed.length <= REASON_MAX;
  const lastSiteBlocked = mode === "remove" && impact?.lastSite === true && !(isCompanyAdmin && confirmWide);
  const moveNeedsTarget = mode === "move" && !toSite;
  const canSubmit = reasonOk && !busy && !lastSiteBlocked && !moveNeedsTarget;

  const title = mode === "assign" ? `Assign ${name}` : mode === "remove" ? `Remove ${name}` : `Move ${name}`;
  const verb = mode === "assign" ? "Assign" : mode === "remove" ? "Remove" : "Move";

  async function submit() {
    setBusy(true);
    try {
      if (mode === "assign") await api.workforce.assignSite({ memberId, siteId, reason: trimmed });
      else if (mode === "remove")
        await api.workforce.unassignSite({ memberId, siteId, reason: trimmed, allowCompanyWide: impact?.lastSite === true && confirmWide });
      else await api.workforce.moveSite({ memberId, fromSiteId: siteId, toSiteId: toSite, reason: trimmed });
      toast.success(mode === "assign" ? "Assigned. They have been notified." : mode === "remove" ? "Removed. They have been notified." : "Moved. They have been notified.");
      onClose();
    } catch (e) {
      toastError(e, { action: "update the assignment" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => (!o && !busy ? onClose() : undefined)}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {mode === "assign" && `Give ${name} access to ${siteName}.`}
            {mode === "remove" && `${name} will no longer be assigned to ${siteName}.`}
            {mode === "move" && `${name} leaves ${siteName} and joins the site you choose, in one step.`}{" "}
            They and the company administrators are notified, and your reason is included.
          </DialogDescription>
        </DialogHeader>

        {mode === "move" && (
          <div className="space-y-1">
            <label htmlFor="site-move-target" className="text-sm font-medium">Move to</label>
            <select
              id="site-move-target"
              value={toSite}
              onChange={(e) => setToSite(e.target.value)}
              className="h-10 w-full rounded border border-border bg-background px-3 text-sm"
            >
              <option value="">Choose a site…</option>
              {otherSites.map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
            {otherSites.length === 0 && (
              <p className="text-xs text-muted-foreground">You manage no other site, so there is nowhere to move them. Ask a company administrator.</p>
            )}
          </div>
        )}

        {mode !== "assign" && impact && (
          <div className="space-y-2 text-sm">
            {mode === "remove" && impact.lastSite && (
              <div role="alert" className="rounded border border-destructive/40 bg-destructive/5 p-3">
                <p className="flex items-start gap-2 font-medium"><AlertTriangle className="mt-0.5 size-4 shrink-0" />This is their only site.</p>
                <p className="mt-1 text-muted-foreground">
                  Without a site assignment, this person can open every site of the company. Assign or move them to another site instead.
                </p>
                {isCompanyAdmin ? (
                  <label className="mt-2 flex items-start gap-2">
                    <input type="checkbox" className="mt-1" checked={confirmWide} onChange={(e) => setConfirmWide(e.target.checked)} />
                    <span>I understand and want to remove their last site anyway.</span>
                  </label>
                ) : (
                  <p className="mt-2 text-muted-foreground">Only a company administrator can do this.</p>
                )}
              </div>
            )}
            {(impact.draftJsas > 0 || impact.pendingJsas > 0) && (
              <p className="flex items-start gap-2 rounded border border-border p-3">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                <span>
                  They have {impact.draftJsas} draft and {impact.pendingJsas} submitted JSA(s) at this site. The records stay here and
                  they will not be able to prepare new JSAs here.
                </span>
              </p>
            )}
            {impact.losesAutoApproval && (
              <p className="flex items-start gap-2 rounded border border-border p-3">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                <span>As a site manager or safety officer, their JSAs here stop being approved automatically.</span>
              </p>
            )}
          </div>
        )}

        <div className="space-y-1">
          <label htmlFor="site-change-reason" className="text-sm font-medium">Reason (required)</label>
          <Textarea
            id="site-change-reason"
            value={reason}
            maxLength={REASON_MAX}
            rows={3}
            onChange={(e) => setReason(e.target.value)}
            placeholder="For example: crew rotation to the north pit"
          />
          <p className="text-xs text-muted-foreground">
            {trimmed.length < REASON_MIN ? `At least ${REASON_MIN} characters. ` : ""}
            {reason.length}/{REASON_MAX}
          </p>
        </div>

        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button onClick={() => void submit()} disabled={!canSubmit}>
            {busy && <Loader2 className="size-3.5 animate-spin" />}
            {verb}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
