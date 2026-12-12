import { useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { CalendarClock, ClipboardCheck, Plus } from "lucide-react";
import { api } from "@/lib/backend";
import { useMutation, useQuery } from "@/lib/backend-react";
import { useAuth } from "@/hooks/use-auth";
import { useNow } from "@/hooks/use-now";
import {
  isAssignmentOverdue,
  ROLES,
  type InspectionAssignment,
  type InspectionTemplate,
  type Site,
} from "@/lib/types";
import { templateFitsMineral } from "@/lib/template-schema";
import { newClientRef, upsertDraft, type LocalDraft } from "@/lib/offline-queue";
import { toastError } from "@/lib/feedback";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

const DAY = 24 * 60 * 60 * 1000;

function assignmentError(err: unknown): string {
  const msg = err instanceof Error ? err.message : "";
  if (typeof navigator !== "undefined" && navigator.onLine === false)
    return "You're offline — reconnect and try again. Assignments need a connection.";
  if (msg.includes("TEMPLATE_NOT_FOR_SITE"))
    return "That template isn't used for this site's mineral. Choose another template.";
  if (msg.includes("ASSIGNMENT_TEMPLATE_UNAVAILABLE"))
    return "That template isn't published. Publish it first, or choose another.";
  if (msg.includes("ASSIGNEE_NOT_STAFF")) return "Inspections can only be assigned to staff.";
  if (msg.includes("ASSIGNEE_NO_ACCESS")) return "That person can't work at this site. Choose someone whose area covers it.";
  if (msg.includes("ASSIGNMENT_CLOSED")) return "This assignment is already closed.";
  if (msg.includes("ASSIGNMENT_NOTE_TOO_LONG")) return "Keep the note under 500 characters.";
  if (msg.includes("ASSIGNMENT_DUE_REQUIRED")) return "Choose a due date.";
  if (msg.includes("FORBIDDEN")) return "Only administrators and supervisors can assign inspections.";
  return "Could not save the assignment. Try again.";
}

/** yyyy-mm-dd in the user's local time. */
function toDateInput(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** A due date means "by the end of that day", local time. */
function endOfDay(dateInput: string): number {
  return new Date(`${dateInput}T23:59:59`).getTime();
}

function dueLabel(a: InspectionAssignment, now: number): string {
  const when = new Date(a.dueAt).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
  if (a.status !== "open") return `Due ${when}`;
  if (isAssignmentOverdue(a, now)) {
    const days = Math.max(1, Math.ceil((now - a.dueAt) / DAY));
    return `Overdue by ${days} day${days === 1 ? "" : "s"} · was due ${when}`;
  }
  const days = Math.ceil((a.dueAt - now) / DAY);
  return days <= 1 ? `Due today · ${when}` : `Due in ${days} days · ${when}`;
}

function StatusPill({ a, now }: { a: InspectionAssignment; now: number }) {
  const overdue = isAssignmentOverdue(a, now);
  const label = overdue ? "overdue" : a.status;
  const cls = overdue
    ? "border-destructive/50 bg-destructive/10 text-destructive"
    : a.status === "open"
      ? "border-primary/40 bg-primary/10 text-primary"
      : "border-border bg-muted text-muted-foreground";
  return (
    <span className={`rounded border px-1.5 py-0.5 text-[10px] uppercase tracking-wide ${cls}`}>
      {label}
    </span>
  );
}

/**
 * Inspection assignments (migration 0079). Staff see what they've been asked to
 * inspect and start it in one tap; administrators and supervisors also assign,
 * reschedule and cancel, and see what is overdue.
 */
export function InspectionAssignments({ drafts }: { drafts: LocalDraft[] }) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const now = useNow();
  const isReviewer = user?.role === ROLES.ADMIN || user?.role === ROLES.SUPERVISOR;
  const assignments = useQuery(api.inspections.listAssignments);
  const sites = useQuery(api.sites.list);
  const templates = useQuery(api.inspections.listTemplates);
  const staff = useQuery(api.inspections.listAssignableStaff, isReviewer ? {} : "skip");
  const cancel = useMutation(api.inspections.cancelAssignment);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<InspectionAssignment | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [showClosed, setShowClosed] = useState(false);

  const siteOf = (id: string) => sites?.find((s) => s._id === id);
  const templateOf = (id: string) => templates?.find((t) => t._id === id);
  const personOf = (id: string) => {
    if (id === user?.uid) return "you";
    const p = staff?.find((s) => s.id === id);
    return p?.name || p?.email || "staff member";
  };

  const mine = useMemo(
    () => (assignments ?? []).filter((a) => a.assigneeId === user?.uid && a.status === "open"),
    [assignments, user?.uid],
  );
  const managed = useMemo(
    () => (assignments ?? []).filter((a) => !(a.assigneeId === user?.uid && !isReviewer)),
    [assignments, user?.uid, isReviewer],
  );
  const openManaged = managed.filter((a) => a.status === "open");
  const closedManaged = managed
    .filter((a) => a.status !== "open")
    .sort((a, b) => (b.completedAt ?? b.cancelledAt ?? 0) - (a.completedAt ?? a.cancelledAt ?? 0))
    .slice(0, 10);

  const start = async (a: InspectionAssignment) => {
    const existing = drafts.find((d) => d.assignmentId === a._id);
    if (existing) {
      navigate(`/portal/inspections/local/${existing.clientRef}`);
      return;
    }
    const tmpl = templateOf(a.templateId);
    if (!tmpl) {
      toast.error("This template is no longer published. Ask whoever assigned it to you.");
      return;
    }
    const clientRef = newClientRef();
    // A revision of a rejected inspection starts from the earlier answers, on the
    // template version they were given against. Photos and signatures are not
    // carried over (the rejected record keeps its own files). Needs a connection;
    // without one the revision still starts, blank.
    let seed: Awaited<ReturnType<typeof api.inspections.revisionSeed>> = null;
    if (a.revisesInspectionId) {
      try {
        seed = await api.inspections.revisionSeed({ assignmentId: a._id });
      } catch {
        seed = null;
      }
      if (!seed)
        toast.info(
          "Couldn't load your earlier answers (are you offline?). The revision starts blank.",
        );
    }
    try {
      await upsertDraft({
        clientRef,
        siteId: a.siteId,
        siteCode: siteOf(a.siteId)?.code ?? "site",
        templateId: a.templateId,
        templateVersion: seed?.templateVersion ?? tmpl.version,
        assignmentId: a._id,
        answers: seed?.answers ?? {},
        notes: seed?.notes,
        updatedAt: Date.now(),
      });
    } catch (e) {
      toastError(e, { action: "save the draft on this device" });
      return;
    }
    navigate(`/portal/inspections/local/${clientRef}`);
  };

  const doCancel = async (a: InspectionAssignment) => {
    setBusyId(a._id);
    try {
      await cancel({ assignmentId: a._id });
      toast.success("Assignment cancelled.");
    } catch (e) {
      toast.error(assignmentError(e));
    } finally {
      setBusyId(null);
    }
  };

  if (!assignments || (mine.length === 0 && !isReviewer)) return null;

  const row = (a: InspectionAssignment, opts: { forMe: boolean }) => {
    const site = siteOf(a.siteId);
    const tmpl = templateOf(a.templateId);
    const started = drafts.some((d) => d.assignmentId === a._id);
    return (
      <li
        key={a._id}
        className="flex min-w-0 flex-wrap items-center gap-3 border-b border-border py-3 last:border-b-0"
      >
        <div className="min-w-0 flex-1 basis-56">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium break-words">
            {site ? `${site.code} — ${site.name}` : "Site"}
            <StatusPill a={a} now={now} />
          </p>
          <p className="text-xs break-words text-muted-foreground">
            {tmpl?.name ?? "Inspection template"}
            {!opts.forMe && ` · assigned to ${personOf(a.assigneeId)}`}
            {" · "}
            {dueLabel(a, now)}
          </p>
          {a.revisesInspectionId && (
            <p className="mt-1 text-xs font-medium text-orange-800 dark:text-orange-300">
              Revision of a rejected inspection
            </p>
          )}
          {a.note && <p className="mt-1 text-xs break-words">{a.note}</p>}
        </div>
        <div className="ml-auto flex flex-wrap gap-2">
          {opts.forMe && a.status === "open" && (
            <Button size="sm" onClick={() => void start(a)}>
              {started ? "Continue" : "Start"}
            </Button>
          )}
          {isReviewer && a.status === "open" && (
            <>
              <Button
                size="sm"
                variant="outline"
                disabled={busyId === a._id}
                onClick={() => setEditing(a)}
              >
                Reschedule
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={busyId === a._id}
                onClick={() => void doCancel(a)}
              >
                Cancel
              </Button>
            </>
          )}
        </div>
      </li>
    );
  };

  return (
    <div className="space-y-4">
      {mine.length > 0 && (
        <section aria-labelledby="my-assignments" className="paper border border-border p-4 sm:p-6">
          <h2 id="my-assignments" className="display flex items-center gap-2 text-lg">
            <ClipboardCheck className="size-4" /> Assigned to you
          </h2>
          <ul className="mt-2">{mine.map((a) => row(a, { forMe: true }))}</ul>
        </section>
      )}

      {isReviewer && (
        <section aria-labelledby="all-assignments" className="paper border border-border p-4 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="all-assignments" className="display flex items-center gap-2 text-lg">
              <CalendarClock className="size-4" /> Assignments
            </h2>
            <Button size="sm" onClick={() => setCreating(true)}>
              <Plus className="size-4" /> Assign inspection
            </Button>
          </div>
          {openManaged.length === 0 ? (
            <p className="mt-2 text-sm text-muted-foreground">
              Nothing is waiting to be inspected. Assign an inspection to a team member with a
              due date and it will appear here and on their screen.
            </p>
          ) : (
            <ul className="mt-2">
              {openManaged
                .slice()
                .sort((a, b) => a.dueAt - b.dueAt)
                .map((a) => row(a, { forMe: a.assigneeId === user?.uid }))}
            </ul>
          )}
          {closedManaged.length > 0 && (
            <div className="mt-3">
              <button
                type="button"
                className="text-xs text-muted-foreground underline"
                onClick={() => setShowClosed((v) => !v)}
              >
                {showClosed ? "Hide" : "Show"} recently closed ({closedManaged.length})
              </button>
              {showClosed && <ul className="mt-1">{closedManaged.map((a) => row(a, { forMe: false }))}</ul>}
            </div>
          )}
        </section>
      )}

      {creating && (
        <AssignDialog
          onClose={() => setCreating(false)}
          sites={sites ?? []}
          templates={templates ?? []}
        />
      )}
      {editing && <RescheduleDialog assignment={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function AssignDialog({
  onClose,
  sites,
  templates,
}: {
  onClose: () => void;
  sites: Site[];
  templates: InspectionTemplate[];
}) {
  const create = useMutation(api.inspections.createAssignment);
  const [siteId, setSiteId] = useState("");
  const [templateId, setTemplateId] = useState("");
  const [assigneeId, setAssigneeId] = useState("");
  const now = useNow();
  const [due, setDue] = useState(() => toDateInput(Date.now() + 7 * DAY));
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  const site = sites.find((s) => s._id === siteId);
  const fit = site ? templates.filter((t) => templateFitsMineral(t, site.mineralType)) : templates;
  // The database lists only staff who can actually work at the chosen site.
  const people = useQuery(api.inspections.listAssignableStaff, siteId ? { siteId } : "skip") ?? [];

  const submit = async () => {
    if (!siteId) return setError("Choose the site to inspect.");
    if (!fit.some((t) => t._id === templateId)) return setError("Choose a template that fits this site.");
    if (!assigneeId) return setError("Choose who should do the inspection.");
    if (!due) return setError("Choose a due date.");
    setError(undefined);
    setBusy(true);
    try {
      await create({ siteId, templateId, assigneeId, dueAt: endOfDay(due), note });
      toast.success("Inspection assigned.");
      onClose();
    } catch (e) {
      setError(assignmentError(e));
    } finally {
      setBusy(false);
    }
  };

  const selectCls = "w-full rounded-sm border border-input bg-card px-3 py-2 text-sm";
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="paper">
        <DialogHeader>
          <DialogTitle>Assign an inspection</DialogTitle>
          <DialogDescription>
            The person sees it under “Assigned to you” and starts it in one tap. It completes when
            they submit the inspection.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="asg-site">Site</Label>
            <select
              id="asg-site"
              className={selectCls}
              value={siteId}
              onChange={(e) => {
                setSiteId(e.target.value);
                setTemplateId("");
                setAssigneeId("");
              }}
            >
              <option value="">Select site…</option>
              {sites.map((s) => (
                <option key={s._id} value={s._id}>
                  {s.code} — {s.name}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="asg-template">Template</Label>
            <select
              id="asg-template"
              className={selectCls}
              value={templateId}
              onChange={(e) => setTemplateId(e.target.value)}
            >
              <option value="">Select template…</option>
              {fit.map((t) => (
                <option key={t._id} value={t._id}>
                  {t.name}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="asg-person">Assign to</Label>
            <select
              id="asg-person"
              className={selectCls}
              value={assigneeId}
              onChange={(e) => setAssigneeId(e.target.value)}
            >
              <option value="">Select person…</option>
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name || p.email} · {p.role}
                </option>
              ))}
            </select>
            {siteId && people.length === 0 && (
              <p className="text-xs text-muted-foreground">
                No inspector or supervisor covers this site&apos;s area yet.
              </p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="asg-due">Due by</Label>
            <Input
              id="asg-due"
              type="date"
              className="max-w-[200px]"
              min={toDateInput(now)}
              value={due}
              onChange={(e) => setDue(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="asg-note">Note (optional)</Label>
            <Textarea
              id="asg-note"
              rows={2}
              maxLength={500}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Anything the inspector should focus on"
            />
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={() => void submit()} disabled={busy}>
            {busy ? "Assigning…" : "Assign"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RescheduleDialog({
  assignment,
  onClose,
}: {
  assignment: InspectionAssignment;
  onClose: () => void;
}) {
  const update = useMutation(api.inspections.updateAssignment);
  const [due, setDue] = useState(toDateInput(assignment.dueAt));
  const [note, setNote] = useState(assignment.note ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();

  const save = async () => {
    if (!due) return setError("Choose a due date.");
    setBusy(true);
    try {
      await update({ assignmentId: assignment._id, dueAt: endOfDay(due), note });
      toast.success("Assignment updated.");
      onClose();
    } catch (e) {
      setError(assignmentError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="paper">
        <DialogHeader>
          <DialogTitle>Reschedule</DialogTitle>
          <DialogDescription>Change the due date or the note for this assignment.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="rs-due">Due by</Label>
            <Input
              id="rs-due"
              type="date"
              className="max-w-[200px]"
              value={due}
              onChange={(e) => setDue(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="rs-note">Note</Label>
            <Textarea
              id="rs-note"
              rows={2}
              maxLength={500}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={() => void save()} disabled={busy}>
            {busy ? "Saving…" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
