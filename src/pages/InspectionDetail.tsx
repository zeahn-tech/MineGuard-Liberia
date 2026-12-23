import { levelTextClass } from "@/lib/severity";
import RecordJsaLinks from "@/components/jsa/RecordJsaLinks";
import { DatePicker } from "@/components/ui/date-picker";
import { useParams, Link } from "react-router";
import { useQuery, useMutation } from "@/lib/backend-react";
import { api } from "@/lib/backend";
import { useAuth } from "@/hooks/use-auth";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useState } from "react";
import { toast } from "sonner";
import { ArrowLeft, MapPin } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { Doc, Id } from "@/lib/entity-types";
import {
  TIMING_LABEL,
  mayAttachToInspection,
  mayRecordFinding,
  mayWithdrawEvidence,
  timingAgainstInspection,
} from "@/lib/evidence-governance";
import { isStaffRole } from "@/lib/types";
import InspectionStatusBadge from "@/components/InspectionStatusBadge";
import EvidenceSection from "@/components/EvidenceSection";
import { SignatureView } from "@/components/SignaturePad";
import { photoCaption } from "@/lib/photo-answer";
import { PageLoading } from "@/components/PageLoading";
import { toastError } from "@/lib/feedback";
import { formatAnswer } from "@/lib/answer-format";

const SEV_STYLES: Record<string, string> = {
  low: levelTextClass("low"),
  medium: levelTextClass("medium"),
  high: levelTextClass("high"),
  critical: levelTextClass("critical"),
};

export default function InspectionDetail() {
  const { inspectionId } = useParams<{ inspectionId: string }>();
  const inspection = useQuery(
    api.inspections.get,
    inspectionId ? { inspectionId: inspectionId as Id<"inspections"> } : "skip",
  );
  const findings = useQuery(
    api.inspections.listFindingsForInspection,
    inspectionId ? { inspectionId: inspectionId as Id<"inspections"> } : "skip",
  );
  // Resolve by id, NOT from the published list: an unpublished template must
  // keep rendering the answers of inspections already recorded against it.
  const inspectionTemplateId = inspection?.templateId;
  const template = useQuery(
    api.inspections.getTemplate,
    inspectionTemplateId ? { templateId: inspectionTemplateId as string } : "skip",
  );
  // Answers are keyed by position, so they are laid out against the exact
  // template version the inspection was started on (0078), not today's.
  const pinnedVersion = inspection?.templateVersion;
  const versionLayout = useQuery(
    api.inspections.getTemplateVersion,
    inspectionTemplateId && pinnedVersion !== undefined
      ? { templateId: inspectionTemplateId as string, version: pinnedVersion }
      : "skip",
  );
  const layoutSections = versionLayout?.sections ?? template?.sections ?? [];
  // "<section>:<question>" -> the question's wording, so a photo card in the
  // Evidence section says which question it answers.
  const questionLabels: Record<string, string> = {};
  layoutSections.forEach((sec, si) =>
    sec.questions.forEach((q, qi) => {
      questionLabels[`${si}:${qi}`] = q.label;
    }),
  );
  const revisionCtx = useQuery(
    api.inspections.getRevisionContext,
    inspectionId ? { inspectionId: inspectionId as Id<"inspections"> } : "skip",
  );
  const withdrawEvidence = useMutation(api.evidence.withdraw);
  const review = useMutation(api.inspections.review);
  const addFinding = useMutation(api.inspections.addFinding);
  const updateFindingStatus = useMutation(api.inspections.updateFindingStatus);
  const openCa = useMutation(api.inspections.openCorrectiveAction);
  const { user } = useAuth();

  const isReviewer = user?.role === "admin" || user?.role === "supervisor";
  // Finding creation and corrective-action opening are staff-only (rules);
  // operators acknowledge findings and view the compliance chain.
  const isStaff = isStaffRole(user?.role);
  const [reviewNote, setReviewNote] = useState("");
  const [findingForm, setFindingForm] = useState({ title: "", description: "", severity: "medium" });
  const [caForm, setCaForm] = useState<{ findingId: string; description: string; dueAt: string } | null>(null);

  if (!inspectionId) return <p className="text-sm text-muted-foreground">No inspection selected.</p>;
  if (inspection === undefined)
    return <PageLoading shape="detail" label="inspection" />;
  if (inspection === null)
    return <p className="py-16 text-center text-sm text-muted-foreground">Not found or access denied.</p>;

  // Who may add files / findings to this record, and when (see evidence-governance).
  const actor = { uid: user?.uid, role: user?.role };
  const attach = mayAttachToInspection(actor, inspection);
  const canRecordFinding = mayRecordFinding(user?.role, inspection);
  const attachLockedNotice =
    inspection.status === "approved"
      ? "This inspection is approved, so its evidence is locked. An administrator can add an addendum."
      : inspection.status === "under_review"
        ? "This inspection is under review, so its evidence is locked. Supervisors and administrators can add files."
        : "Only the inspector who recorded this inspection, a supervisor or an administrator can add files.";

  const answers = (inspection.answers ?? {}) as Record<string, unknown>;
  const act = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      toast.success(ok);
    } catch (e) {
      toastError(e, { action: "complete that action" });
    }
  };

  return (
    <div className="space-y-8">
      <div>
        <Button asChild variant="ghost" size="sm" className="-ml-2 text-muted-foreground">
          <Link to="/portal/inspections">
            <ArrowLeft className="size-4" /> Inspections
          </Link>
        </Button>
      </div>

      <header className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
        <div>
          <p className="kicker">Inspection record</p>
          <h1 className="display mt-1 text-2xl">
            {new Date(inspection.createdAt).toLocaleDateString()} ·{" "}
            {template?.name ?? "Inspection"}
          </h1>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <InspectionStatusBadge status={inspection.status} />
            {inspection.submittedAt && (
              <span className="text-xs text-muted-foreground">
                Submitted {new Date(inspection.submittedAt).toLocaleString()}
              </span>
            )}
            {inspection.reviewedAt && (
              <span className="text-xs text-muted-foreground">
                Reviewed {new Date(inspection.reviewedAt).toLocaleString()}
              </span>
            )}
          </div>
        </div>
        {isReviewer && inspection.status === "under_review" && (
          <div className="flex flex-col gap-2 sm:flex-row">
            <Button
              onClick={() =>
                act(
                  () => review({ inspectionId: inspectionId as Id<"inspections">, decision: "approved", note: reviewNote || undefined }),
                  "Inspection approved",
                )
              }
            >
              Approve
            </Button>
            <Button
              variant="outline"
              onClick={() =>
                act(
                  () => review({ inspectionId: inspectionId as Id<"inspections">, decision: "rejected", note: reviewNote.trim() }),
                  "Inspection rejected — the inspector has been told and a revision was opened for them",
                )
              }
              disabled={!reviewNote.trim()}
              title={reviewNote.trim() ? undefined : "Write what must be corrected first"}
            >
              Reject
            </Button>
          </div>
        )}
      </header>

      {isReviewer && inspection.status === "under_review" && (
        <div className="paper p-4">
          <Label>Review note (recorded with decision)</Label>
          <Textarea
            className="mt-2"
            rows={2}
            value={reviewNote}
            onChange={(e) => setReviewNote(e.target.value)}
            placeholder="Required to reject: say what must be corrected. Optional when approving."
          />
          <p className="mt-2 text-xs text-muted-foreground">
            Rejecting sends this note to the inspector and opens a revision for them under
            &ldquo;Assigned to you&rdquo;. This record stays as it is.
          </p>
        </div>
      )}

      {/* Revision lineage: a rejected inspection is never edited; the correction is
          a new inspection linked to it (migration 0095). */}
      {inspection.revisionOf && revisionCtx?.previous && (
        <div className="paper space-y-1 p-4 text-sm">
          <p className="kicker">Revision {inspection.revisionNumber ?? revisionCtx.previous.revisionNumber + 1}</p>
          <p>
            This inspection corrects a rejected one.{" "}
            <Link
              to={`/portal/inspections/${revisionCtx.previous._id}`}
              className="underline underline-offset-2"
            >
              View the rejected inspection
            </Link>
          </p>
          {revisionCtx.previous.reviewNote && (
            <p className="text-muted-foreground">
              Reason it was rejected: {revisionCtx.previous.reviewNote}
            </p>
          )}
        </div>
      )}
      {inspection.status === "rejected" && (
        <div className="paper space-y-2 border-l-2 border-destructive/60 p-4 text-sm">
          <p className="kicker">Rejected — this record is closed</p>
          {revisionCtx?.next ? (
            <p>
              Revision {revisionCtx.next.revisionNumber} replaced it (
              {revisionCtx.next.status.replace(/_/g, " ")}).{" "}
              <Link
                to={`/portal/inspections/${revisionCtx.next._id}`}
                className="underline underline-offset-2"
              >
                Open the revision
              </Link>
            </p>
          ) : user?.uid === inspection.inspectorId ? (
            <>
              <p>
                A revision is waiting for you under &ldquo;Assigned to you&rdquo;. It starts with your
                earlier answers; photos and signatures must be captured again.
              </p>
              <Button asChild size="sm">
                <Link to="/portal/inspections">Go to my assignments</Link>
              </Button>
            </>
          ) : (
            <p className="text-muted-foreground">
              The inspector was told and a revision was opened for them. If none appears under
              &ldquo;Assigned to you&rdquo;, assign one from the Inspections page.
            </p>
          )}
        </div>
      )}

      {/* Provenance */}
      <section className="grid gap-3 text-xs text-muted-foreground sm:grid-cols-3">
        <div className="border border-border p-3">
          <p className="kicker mb-1">Location provenance</p>
          {inspection.latitude != null ? (
            <p className="flex items-center gap-1">
              <MapPin className="size-3.5" />
              {inspection.latitude.toFixed(5)}, {inspection.longitude?.toFixed(5)}
              {inspection.gpsAccuracyM != null && ` (±${Math.round(inspection.gpsAccuracyM)}m)`}
            </p>
          ) : (
            "No GPS captured"
          )}
        </div>
        <div className="border border-border p-3">
          <p className="kicker mb-1">Template</p>
          <p>{template?.name ?? "—"}</p>
        </div>
        <div className="border border-border p-3">
          <p className="kicker mb-1">Client reference</p>
          <p className="font-mono">{inspection.clientRef ?? "direct entry"}</p>
        </div>
      </section>

      {/* Answers */}
      <section>
        <h2 className="display border-b border-border pb-2 text-lg">Recorded answers</h2>
        <div className="mt-4 space-y-6">
          {template === null && (
            <p className="text-sm text-muted-foreground">
              The template this inspection was recorded with is no longer available, so the
              individual answers cannot be laid out.
            </p>
          )}
          {layoutSections.map((sec, si) => (
            <div key={si}>
              <h3 className="text-sm font-semibold">{sec.title}</h3>
              <dl className="mt-2 divide-y divide-border">
                {sec.questions.map((q, qi) => {
                  const key = `${si}:${qi}`;
                  const v = answers[key];
                  return (
                    <div
                      key={key}
                      className={
                        // A signature needs the whole card width; short answers
                        // (and the "see Evidence" note for photos) sit beside the question.
                        q.answerType === "signature"
                          ? "grid min-w-0 grid-cols-1 gap-2 py-3 text-sm"
                          : "grid grid-cols-2 gap-4 py-2 text-sm"
                      }
                    >
                      <dt className="text-muted-foreground">{q.label}</dt>
                      <dd className="min-w-0">
                        {q.answerType === "signature" && v ? (
                          <SignatureView value={v} />
                        ) : q.answerType === "photo" ? (
                          <QuestionPhotos
                            inspectionId={inspection._id}
                            questionKey={key}
                            expected={Array.isArray(v) ? v.length : 0}
                          />
                        ) : (
                          (formatAnswer(v) ?? <span className="text-muted-foreground">—</span>)
                        )}
                      </dd>
                    </div>
                  );
                })}
              </dl>
            </div>
          ))}
        </div>
        {inspection.notes && (
          <div className="mt-6 border-l-2 border-border pl-4">
            <p className="kicker">Inspector notes</p>
            <p className="mt-1 text-sm leading-relaxed">{inspection.notes}</p>
          </div>
        )}
        {inspection.reviewNote && (
          <div className="mt-4 border-l-2 border-destructive/40 pl-4">
            <p className="kicker">Review note</p>
            <p className="mt-1 text-sm leading-relaxed">{inspection.reviewNote}</p>
          </div>
        )}
      </section>

      {/* Evidence — online-only uploads, tenant-scoped by rules + data layer */}
      <EvidenceSection
        parentType="inspection"
        parentId={inspection._id}
        siteId={inspection.siteId}
        questionLabels={questionLabels}
        canAttach={attach.allowed}
        attachNotice={
          attach.addendum
            ? "This inspection is approved. Files added now are recorded as an addendum after approval."
            : undefined
        }
        lockedNotice={attachLockedNotice}
        noteFor={(ev) => {
          const t = timingAgainstInspection(ev.capturedAt, inspection);
          return t ? TIMING_LABEL[t] : undefined;
        }}
        canWithdraw={(ev) => mayWithdrawEvidence(actor, inspection, ev)}
        onWithdraw={async (ev, reason) => {
          try {
            await withdrawEvidence({ evidenceId: ev._id, reason });
            toast.success("File withdrawn — it stays in the record with your reason");
          } catch (e) {
            toastError(e, { action: "withdraw that file" });
            throw e; // keep the reason form open
          }
        }}
      />

      {/* Job safety analyses: explicit references from this inspection's findings, plus same-site same-day context */}
      <RecordJsaLinks kind="inspection" id={inspection._id} siteId={inspection.siteId} />

      {/* Findings */}
      <section className="min-w-0">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-border pb-2">
          <h2 className="display shrink-0 text-lg">Findings</h2>
          <span className="min-w-0 text-xs text-muted-foreground">
            Inspection → finding → corrective action → verification
          </span>
        </div>

        {findings === undefined ? (
          <PageLoading shape="list" label="findings" rows={2} compact />
        ) : findings.length === 0 ? (
          <p className="py-4 text-sm text-muted-foreground">No findings recorded.</p>
        ) : (
          <ul className="divide-y divide-border">
            {findings.map((f: Doc<"findings">) => (
              <li key={f._id} className="py-4">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="min-w-0 text-sm font-medium break-words">
                    {f.title}
                    {timingAgainstInspection(f.createdAt, inspection) === "after_approval" && (
                      <span className="ml-2 text-xs font-medium text-orange-800 dark:text-orange-300">
                        Recorded after approval
                      </span>
                    )}
                  </p>
                  <div className="flex shrink-0 items-center gap-2">
                    <span className={`stamp ${SEV_STYLES[f.severity]}`}>{f.severity}</span>
                    <Badge variant="outline" className="font-mono text-[10px]">
                      {f.status}
                    </Badge>
                  </div>
                </div>
                {f.description && (
                  <p className="mt-1 text-sm break-words text-muted-foreground">{f.description}</p>
                )}

                <div className="mt-2">
                  <RecordJsaLinks kind="finding" id={f._id} siteId={inspection.siteId} canEdit={canRecordFinding} title="Referenced JSA" />
                </div>

                {/* Finding status transitions */}
                <div className="mt-2 flex flex-wrap gap-2">
                  {f.status === "open" && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => act(() => updateFindingStatus({ findingId: f._id, status: "acknowledged" }), "Acknowledged")}
                    >
                      Acknowledge
                    </Button>
                  )}
                  {isStaff && (f.status === "acknowledged" || f.status === "open") && (
                    <>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => act(() => updateFindingStatus({ findingId: f._id, status: "resolved" }), "Marked resolved")}
                      >
                        Mark resolved
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setCaForm({ findingId: f._id, description: "", dueAt: "" })}
                      >
                        Open corrective action…
                      </Button>
                    </>
                  )}
                  {f.status === "resolved" && isReviewer && (
                    <Button
                      size="sm"
                      onClick={() => act(() => updateFindingStatus({ findingId: f._id, status: "verified" }), "Verified")}
                    >
                      Verify
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}

        {/* Add finding — staff-only (rules gate finding creation); an inspector
            can no longer add one once the inspection is approved. */}
        {isStaff && !canRecordFinding && (
          <p className="mt-6 text-xs text-muted-foreground">
            This inspection is approved. A supervisor or administrator can still record a finding.
          </p>
        )}
        {isStaff && canRecordFinding && (
        <div className="paper mt-6 p-4">
          <p className="kicker">Record a finding</p>
          <div className="mt-3 grid gap-3 sm:grid-cols-3">
            <div className="space-y-1.5 sm:col-span-2">
              <Label>Title</Label>
              <Input
                value={findingForm.title}
                onChange={(e) => setFindingForm({ ...findingForm, title: e.target.value })}
                placeholder="Short factual description"
              />
            </div>
            <div className="space-y-1.5">
              <Label>Severity</Label>
              <select
                className="w-full rounded-sm border border-input bg-card px-3 py-2 text-sm"
                value={findingForm.severity}
                onChange={(e) => setFindingForm({ ...findingForm, severity: e.target.value })}
              >
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
                <option value="critical">Critical</option>
              </select>
            </div>
            <div className="space-y-1.5 sm:col-span-3">
              <Label>Description</Label>
              <Input
                value={findingForm.description}
                onChange={(e) => setFindingForm({ ...findingForm, description: e.target.value })}
              />
            </div>
          </div>
          <Button
            className="mt-3"
            size="sm"
            disabled={!findingForm.title}
            onClick={() =>
              act(async () => {
                await addFinding({
                  inspectionId: inspectionId as Id<"inspections">,
                  title: findingForm.title,
                  description: findingForm.description || undefined,
                  severity: findingForm.severity as "low" | "medium" | "high" | "critical",
                });
                setFindingForm({ title: "", description: "", severity: "medium" });
              }, "Finding recorded")
            }
          >
            Record finding
          </Button>
        </div>
        )}
      </section>

      {/* Corrective action dialog */}
      {caForm && (
        <Dialog open onOpenChange={() => setCaForm(null)}>
          <DialogContent className="paper">
            <DialogHeader>
              <DialogTitle>Open corrective action</DialogTitle>
              <DialogFooter>
                <Button variant="outline" onClick={() => setCaForm(null)}>Cancel</Button>
                <Button
                  disabled={!caForm.description || !caForm.dueAt}
                  onClick={() =>
                    act(async () => {
                      await openCa({
                        findingId: caForm.findingId as never,
                        description: caForm.description,
                        dueAt: new Date(caForm.dueAt).getTime(),
                      });
                      setCaForm(null);
                    }, "Corrective action opened")
                  }
                >
                  Open action
                </Button>
              </DialogFooter>
            </DialogHeader>
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label>Action required</Label>
                <Textarea
                  rows={3}
                  value={caForm.description}
                  onChange={(e) => setCaForm({ ...caForm, description: e.target.value })}
                  placeholder="What must the operator do, concretely?"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ca-deadline">Deadline</Label>
                <DatePicker
                  id="ca-deadline"
                  value={caForm.dueAt}
                  onChange={(v) => setCaForm({ ...caForm, dueAt: v })}
                />
              </div>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

/** The photos attached to one photo question (their evidence rows carry the
 *  question's caption). The images themselves live in the Evidence section; the
 *  answer only says how many there are and points there. They upload after the
 *  inspection syncs, so a photo the inspector took may still be on their device
 *  for a short while. */
function QuestionPhotos({
  inspectionId,
  questionKey,
  expected,
}: {
  inspectionId: string;
  questionKey: string;
  expected: number;
}) {
  const evidence = useQuery(api.evidence.listForParent, {
    parentType: "inspection",
    parentId: inspectionId,
  });
  const mine = (evidence ?? []).filter((e) => e.caption === photoCaption(questionKey));
  if (evidence === undefined) return <span className="text-muted-foreground">Loading photos…</span>;
  if (mine.length === 0) {
    return (
      <span className="text-muted-foreground">
        {expected > 0
          ? `${expected} photo${expected === 1 ? "" : "s"} still uploading from the inspector's device`
          : "—"}
      </span>
    );
  }
  return (
    <button
      type="button"
      className="text-left underline underline-offset-2"
      onClick={() =>
        document.getElementById("evidence")?.scrollIntoView({ behavior: "smooth", block: "start" })
      }
    >
      {mine.length} photo{mine.length === 1 ? "" : "s"} — see Evidence
    </button>
  );
}
