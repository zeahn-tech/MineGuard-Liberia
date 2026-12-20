// ---------------------------------------------------------------------------
// LICENCE CORRECTION — lets the Ministry administrator or registrar correct a licence number that is already on
// record. The database does the real work (mg_set_company_licence, migration 0065): it refuses a change without a
// reason of at least 5 characters, a duplicate, a bad format and a removal, and it saves the reason with the change.
// This dialog only collects the new number and the reason, shows old → new for review, and reports the database's
// answer. It never edits the expiry date, and there is no way to clear a number here.
// ---------------------------------------------------------------------------
import { useState } from "react";
import { Loader2, PencilLine } from "lucide-react";
import { toast } from "sonner";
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
import { Input } from "@/components/ui/input";
import { FormField } from "@/components/FormField";
import { errorSentence } from "@/lib/error-messages";
import { CORRECTION_REASON_MAX, LICENCE_FORMAT_WARNING, correctionProblems, licenceFormatRecognised, licenceProblem } from "@/lib/licence";

export default function LicenceCorrection({
  companyId,
  companyName,
  current,
  onCorrect,
}: {
  companyId: string;
  companyName: string;
  /** The licence number now on record. */
  current: string;
  onCorrect: (next: string, reason: string) => Promise<unknown>;
}) {
  const [open, setOpen] = useState(false);
  const [next, setNext] = useState("");
  const [reason, setReason] = useState("");
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState<string | undefined>();

  const problems = correctionProblems(current, next, reason);
  const canSave = !problems.number && !problems.reason && !busy;

  function reset() {
    setNext("");
    setReason("");
    setTouched(false);
    setServerError(undefined);
  }

  async function save() {
    setTouched(true);
    if (problems.number || problems.reason) return;
    setBusy(true);
    setServerError(undefined);
    try {
      await onCorrect(next.trim(), reason.trim());
      toast.success(`Licence number corrected for ${companyName}.`);
      setOpen(false);
      reset();
    } catch (e) {
      setServerError(errorSentence(e, { action: "correct the licence number" }));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button
        size="sm"
        variant="outline"
        className="w-fit"
        onClick={() => { reset(); setOpen(true); }}
        aria-label={`Correct the licence number of ${companyName}`}
      >
        <PencilLine className="size-3.5" /> Correct licence number
      </Button>

      <AlertDialog open={open} onOpenChange={(o) => { if (!busy) { setOpen(o); if (!o) reset(); } }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Correct the licence number of {companyName}?</AlertDialogTitle>
            <AlertDialogDescription>
              Use this only to fix a number that was entered wrongly. The expiry date on record is not changed, and a
              number cannot be removed. The reason is saved with the change.
            </AlertDialogDescription>
          </AlertDialogHeader>

          <p className="text-xs text-muted-foreground">
            On record now: <span className="font-medium text-foreground break-all">{current}</span>
          </p>

          <FormField label="Corrected licence number" id={`lic-fix-${companyId}`} error={touched ? problems.number : undefined} className="space-y-1">
            {(a11y) => (
              <Input {...a11y} value={next} maxLength={40} placeholder="Ministry licence number" autoComplete="off"
                onChange={(e) => { setNext(e.target.value); setServerError(undefined); }} />
            )}
          </FormField>
          {next.trim() && !licenceProblem(next) && !licenceFormatRecognised(next) && (
            <p className="text-xs text-amber-700 dark:text-amber-400">{LICENCE_FORMAT_WARNING}</p>
          )}

          <FormField label="Reason" id={`lic-fix-reason-${companyId}`} error={touched ? problems.reason : undefined} className="space-y-1">
            {(a11y) => (
              <Input {...a11y} value={reason} maxLength={CORRECTION_REASON_MAX} placeholder="For example: typing error on first entry"
                onChange={(e) => { setReason(e.target.value); setServerError(undefined); }} />
            )}
          </FormField>

          {!problems.number && next.trim() && (
            <p className="rounded-md border bg-muted/40 p-2 text-xs" role="status">
              Review: <span className="break-all">{current}</span> → <span className="break-all font-medium">{next.trim()}</span>
            </p>
          )}
          {serverError && <p className="text-sm text-destructive" role="alert">{serverError}</p>}

          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <Button onClick={() => void save()} disabled={busy || (touched && !canSave)}>
              {busy && <Loader2 className="size-4 animate-spin" />} Save correction
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
