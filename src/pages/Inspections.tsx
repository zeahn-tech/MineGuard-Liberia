import { useEffect, useRef, useState, type RefObject } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { useKeysetPage, useMutation, useQuery } from "@/lib/backend-react";
import { api } from "@/lib/backend";
import { useAuth } from "@/hooks/use-auth";
import InspectionStatusBadge from "@/components/InspectionStatusBadge";
import { isStaffRole, ROLES, type TemplateSection } from "@/lib/types";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import {
  CloudUpload,
  Download,
  FilePlus2,
  MapPin,
  Plus,
  Save,
  Signal,
  WifiOff,
} from "lucide-react";
import {
  downloadFile,
  streamCsvFile,
  INSPECTION_EXPORT_COLUMNS,
} from "@/lib/export-csv";
import {
  deleteDraft,
  enqueueInspectionSubmission,
  ensureOfflineReady,
  newClientRef,
  readDraft,
  readDrafts,
  subscribeQueue,
  upsertDraft,
  type LocalDraft,
} from "@/lib/offline-queue";
import type { Doc } from "@/lib/entity-types";
import { PageLoading } from "@/components/PageLoading";
import { PermissionNotice } from "@/components/PermissionNotice";
import { toastError, toastSuccess } from "@/lib/feedback";
import { describeGeolocationError } from "@/lib/site-position";
import { FormField, invalidControlClass } from "@/components/FormField";
import { chooseProblem, focusField } from "@/lib/validation";
import { findMissingRequiredAnswers, templateFitsMineral } from "@/lib/template-schema";
import { QuestionControl } from "@/components/QuestionControl";
import { InspectionAssignments } from "@/components/InspectionAssignments";
import { InspectionWorkflowCharts } from "@/components/WorkflowCharts";
import { useNow } from "@/hooks/use-now";
import { readPendingEvidenceForParentRef, removePendingEvidence } from "@/lib/offline-evidence";
import { EmptyState } from "@/components/EmptyState";

type TemplateDoc = Doc<"inspectionTemplates">;
type SiteDoc = Doc<"sites">;

// ---------------------------------------------------------------------------
// LIST + NEW INSPECTION
// ---------------------------------------------------------------------------
export default function Inspections() {
  // SEC-4 v2: the list consumes the SERVER-SIDE keyset page (migration
  // 0014): 500-row windows resumable by cursor. The whole-table list query
  // stays as the fallback/other-surfaces source (SiteDetail joins, export
  // fallback path) — no behavior change visible at pilot scale.
  const feed = useKeysetPage(
    (before) =>
      api.inspections.inspectionsPage({ before: before as never, limit: 500 }),
    1,
  );
  const inspections = feed.rows;
  const sites = useQuery(api.sites.list);
  const templates = useQuery(api.inspections.listTemplates);
  const assignments = useQuery(api.inspections.listAssignments);
  const now = useNow();
  const { user } = useAuth();
  // Draft creation is staff-only (rules); operators browse their sites'
  // inspections read-only.
  const isStaff = isStaffRole(user?.role);
  // Who decides what is inspected: administrators and supervisors may record an
  // unscheduled inspection; an inspector starts what they were assigned (0088).
  const canStartUnscheduled =
    user?.role === ROLES.ADMIN || user?.role === ROLES.SUPERVISOR;
  const navigate = useNavigate();
  const [localDrafts, setLocalDrafts] = useState<LocalDraft[]>([]);
  const [open, setOpen] = useState(false);
  // The dialog is controlled (no Radix trigger), so focus must be returned to
  // the opener by hand or keyboard users land back at the top of the page.
  const newBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    // Bail out when nothing changed: readDrafts() returns a fresh array every
    // call, so a bare setState re-rendered this whole page on every poll tick.
    const refresh = () =>
      setLocalDrafts((prev) => {
        const next = readDrafts();
        return prev.length === next.length && prev.every((d, i) => d === next[i])
          ? prev
          : next;
      });
    // Load the durable (IndexedDB) drafts first, then mirror mutations.
    void ensureOfflineReady().then(refresh);
    const off = subscribeQueue(refresh);
    const i = setInterval(refresh, 1500);
    return () => {
      off();
      clearInterval(i);
    };
  }, []);

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end sm:justify-between">
        <div>
          <p className="kicker">Field operations</p>
          <h1 className="display text-3xl">Inspections</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Offline-capable. Drafts persist on this device; submissions queue and sync
            automatically with server-side dedupe.
          </p>
        </div>
        {canStartUnscheduled && (
          <Button ref={newBtnRef} onClick={() => setOpen(true)} disabled={!templates?.length}>
            <FilePlus2 className="size-4" /> New inspection
          </Button>
        )}
        <Button
          variant="outline"
          disabled={!inspections?.length}
          onClick={() => {
            toast.promise(
              (async () => {
                // Export STREAMS the keyset pages (§9 + SEC-4: no unscoped
                // path — the row source IS the caller's RLS visibility — and
                // no whole-table buffer). Byte-identical File as before.
                const rows = await streamCsvFile(
                  api.exports.streamInspections(),
                  INSPECTION_EXPORT_COLUMNS,
                  "inspections",
                );
                downloadFile(rows);
                return rows.name;
              })(),
              {
                loading: "Exporting…",
                success: (name) => `Exported ${String(name)}.`,
                error: (e) => (e instanceof Error ? e.message : "Export failed"),
              },
            );
          }}
        >
          <Download className="size-4" /> Export CSV
        </Button>
      </header>

      {isStaff && <InspectionAssignments drafts={localDrafts} />}

      {isStaff && inspections && (
        <InspectionWorkflowCharts assignments={assignments} inspections={inspections} now={now} />
      )}

      {feed.hasMore && (
        <div className="flex justify-center">
          <Button variant="outline" size="sm" disabled={feed.loading} onClick={feed.loadMore}>
            {feed.loading ? "Loading…" : "Load more inspections"}
          </Button>
        </div>
      )}

      {localDrafts.length > 0 && (
        <section>
          <h2 className="display flex items-center gap-2 border-b border-border pb-2 text-lg">
            <WifiOff className="size-4" /> On this device ({localDrafts.length})
          </h2>
          <ul className="divide-y divide-border">
            {localDrafts.map((d) => (
              <li key={d.clientRef} className="flex items-center justify-between gap-3 py-3">
                <div>
                  <p className="text-sm font-medium">{d.siteCode}</p>
                  <p className="text-xs text-muted-foreground">
                    Edited {new Date(d.updatedAt).toLocaleString()} · saved locally
                  </p>
                </div>
                <div className="flex gap-2">
                  <Button asChild size="sm" variant="outline">
                    <Link to={`/portal/inspections/local/${d.clientRef}`}>Open</Link>
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      // A discard that cannot be persisted must say so —
                      // the draft stays listed instead of vanishing.
                      // Photos taken for this draft live in the evidence queue;
                      // discarding the draft discards them too.
                      readPendingEvidenceForParentRef(d.clientRef)
                        .then((ph) => Promise.all(ph.map((x) => removePendingEvidence(x.id))))
                        .then(() => deleteDraft(d.clientRef))
                        .then(() => setLocalDrafts(readDrafts()))
                        .catch((e) =>
                          toast.error(
                            e instanceof Error
                              ? e.message
                              : "Could not discard the draft",
                          ),
                        );
                    }}
                  >
                    Discard
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section>
        <h2 className="display border-b border-border pb-2 text-lg">All inspections</h2>
        {!inspections ? (
          <PageLoading shape="list" label="inspections" compact />
        ) : inspections.length === 0 ? (
          <EmptyState
            icon={FilePlus2}
            title="No inspections yet"
            why={
              !isStaff
                ? "Inspections appear here once an inspector submits one for a site in your area."
                : !canStartUnscheduled
                  ? "You start the inspections assigned to you — they appear under “Assigned to you” above. If nothing is assigned, contact your supervisor."
                  : templates && templates.length > 0
                    ? "Each inspection starts as a draft saved on this device and is submitted when you're ready, so it works without a connection."
                    : "Inspections are built from published templates, and none is published yet. An administrator publishes one first."
            }
            action={
              !canStartUnscheduled
                ? undefined
                : templates && templates.length > 0
                  ? { label: "Start an inspection", onClick: () => setOpen(true) }
                  : user?.role === ROLES.ADMIN
                    ? { label: "Go to Templates", to: "/portal/templates" }
                    : undefined
            }
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="mt-1 w-full text-sm">
              <thead>
                <tr className="border-b border-border text-left">
                  <th className="px-2 py-2.5 font-medium">Site</th>
                  <th className="hidden px-2 py-2.5 font-medium md:table-cell">County</th>
                  <th className="px-2 py-2.5 font-medium">Created</th>
                  <th className="px-2 py-2.5 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {inspections.map((i) => (
                  <tr
                    key={i._id}
                    tabIndex={0}
                    aria-label={`Open inspection for ${i.siteName}`}
                    className="cursor-pointer hover:bg-accent/50 focus-visible:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
                    onClick={() => navigate(`/portal/inspections/${i._id}`)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        navigate(`/portal/inspections/${i._id}`);
                      }
                    }}
                  >
                    <td className="px-2 py-3">
                      <div className="font-mono text-xs">{i.siteCode}</div>
                      <div className="font-medium">{i.siteName}</div>
                      {(i.revisionNumber ?? 1) > 1 && (
                        <Badge variant="outline" className="mt-1 mr-1 text-[10px]">
                          Revision {i.revisionNumber}
                        </Badge>
                      )}
                      {isStaff && i.assigned === false && (
                        <Badge variant="secondary" className="mt-1 text-[10px]">
                          Unassigned
                        </Badge>
                      )}
                    </td>
                    <td className="hidden px-2 py-3 md:table-cell">{i.county}</td>
                    <td className="px-2 py-3">{new Date(i.createdAt).toLocaleDateString()}</td>
                    <td className="px-2 py-3">
                      <InspectionStatusBadge status={i.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {open && (
        <NewInspectionDialog
          sites={sites ?? []}
          templates={(templates ?? []) as TemplateDoc[]}
          onClose={() => setOpen(false)}
          returnFocusTo={newBtnRef}
        />
      )}
    </div>
  );
}

function NewInspectionDialog({
  sites,
  templates,
  onClose,
  returnFocusTo,
}: {
  sites: (SiteDoc & { openActions?: number })[];
  templates: TemplateDoc[];
  onClose: () => void;
  returnFocusTo: RefObject<HTMLElement | null>;
}) {
  const navigate = useNavigate();
  const [siteId, setSiteId] = useState("");
  const [templateId, setTemplateId] = useState<string>(templates[0]?._id ?? "");
  const [siteError, setSiteError] = useState<string | undefined>();
  const [templateError, setTemplateError] = useState<string | undefined>();
  // A template can be limited to certain minerals; offer only those that fit
  // the chosen site (the database enforces the same rule).
  const chosenSite = sites.find((s) => s._id === siteId);
  const available = chosenSite
    ? templates.filter((t) => templateFitsMineral(t, chosenSite.mineralType))
    : templates;

  const start = async () => {
    const siteIssue = chooseProblem(siteId, "the site you are inspecting");
    const templateIssue = available.some((t) => t._id === templateId)
      ? undefined
      : templates.length === 0
        ? "No inspection template is available yet. An administrator needs to publish one first."
        : available.length === 0
          ? "No published template is set up for this site's mineral. Ask an administrator."
          : "Choose the inspection template from the list.";
    setSiteError(siteIssue);
    setTemplateError(templateIssue);
    if (siteIssue || templateIssue) {
      focusField(siteIssue ? "new-insp-site" : "new-insp-template");
      return;
    }
    const site = sites.find((s) => s._id === siteId);
    const clientRef = newClientRef();
    try {
      // Durable-or-throw: navigating to a draft the device could not store
      // would strand the inspector on an empty form.
      await upsertDraft({
        clientRef,
        siteId,
        siteCode: site?.code ?? "site",
        templateId,
        // Pin the layout this inspection is answered on, so a later template
        // edit cannot re-interpret the answers (positional keys).
        templateVersion: templates.find((t) => t._id === templateId)?.version,
        answers: {},
        updatedAt: Date.now(),
      });
    } catch (e) {
      toastError(e, { action: "save the draft on this device" });
      return;
    }
    navigate(`/portal/inspections/local/${clientRef}`);
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="paper"
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          returnFocusTo.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>New field inspection</DialogTitle>
          <DialogDescription>
            The draft is saved on this device immediately; it syncs when you submit.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <FormField label="Site" required id="new-insp-site" error={siteError}>
            {(a11y) => (
              <select
                {...a11y}
                className={`w-full rounded-sm border border-input bg-card px-3 py-2 text-sm ${invalidControlClass}`}
                value={siteId}
                onChange={(e) => {
                  setSiteId(e.target.value);
                  if (siteError) setSiteError(chooseProblem(e.target.value, "the site you are inspecting"));
                  const next = sites.find((s) => s._id === e.target.value);
                  const fit = next
                    ? templates.filter((t) => templateFitsMineral(t, next.mineralType))
                    : templates;
                  if (!fit.some((t) => t._id === templateId)) setTemplateId(fit[0]?._id ?? "");
                  setTemplateError(undefined);
                }}
              >
                <option value="">Select site…</option>
                {sites.map((s) => (
                  <option key={s._id} value={s._id}>
                    {s.code} — {s.name}
                  </option>
                ))}
              </select>
            )}
          </FormField>
          <FormField label="Template" required id="new-insp-template" error={templateError}>
            {(a11y) => (
              <select
                {...a11y}
                className={`w-full rounded-sm border border-input bg-card px-3 py-2 text-sm ${invalidControlClass}`}
                value={templateId}
                onChange={(e) => {
                  setTemplateId(e.target.value);
                  if (templateError) setTemplateError(undefined);
                }}
              >
                {available.map((t) => (
                  <option key={t._id} value={t._id}>
                    {t.name}
                  </option>
                ))}
              </select>
            )}
          </FormField>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={() => void start()}>
            <Plus className="size-4" /> Start draft
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// FIELD FORM (offline-capable) — routed at /portal/inspections/local/:clientRef
// ---------------------------------------------------------------------------
export function LocalInspectionForm() {
  const { clientRef } = useParams<{ clientRef: string }>();
  const sites = useQuery(api.sites.list);
  const templates = useQuery(api.inspections.listTemplates);
  const navigate = useNavigate();
  const syncCreateDraft = useMutation(api.inspections.createDraft);
  const syncUpdateDraft = useMutation(api.inspections.updateDraft);
  const syncSubmit = useMutation(api.inspections.submit);
  const [draft, setDraft] = useState<LocalDraft | null>(null);
  const [draftLoading, setDraftLoading] = useState(true);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [gps, setGps] = useState<{ lat: number; lng: number; acc: number } | null>(null);
  // Why GPS capture failed, so the screen can explain and offer a way on.
  const [gpsProblem, setGpsProblem] = useState<{ denied: boolean; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  // The draft lives in IndexedDB now (OFF-1) — load it after the durable
  // store is ready instead of synchronously during render.
  useEffect(() => {
    let alive = true;
    void ensureOfflineReady().then(() => {
      if (!alive) return;
      setDraft(clientRef ? readDraft(clientRef) ?? null : null);
      setDraftLoading(false);
    });
    return () => {
      alive = false;
    };
  }, [clientRef]);

  // A draft keeps working if its template is unpublished after it was started:
  // fall back to a by-id lookup (the published list no longer contains it).
  const draftTemplateId = draft?.templateId;
  const publishedTemplate = templates?.find((t) => t._id === draftTemplateId);
  const fetchedTemplate = useQuery(
    api.inspections.getTemplate,
    draftTemplateId && templates !== undefined && !publishedTemplate
      ? { templateId: draftTemplateId as string }
      : "skip",
  );
  const template = publishedTemplate ?? fetchedTemplate ?? undefined;
  // The draft keeps the layout it was started on even if the template has
  // been edited since (answers are keyed by position).
  const pinnedVersion = draft?.templateVersion;
  const versionDiffers =
    pinnedVersion !== undefined && template !== undefined && template.version !== pinnedVersion;
  const pinnedLayout = useQuery(
    api.inspections.getTemplateVersion,
    draftTemplateId && versionDiffers
      ? { templateId: draftTemplateId as string, version: pinnedVersion as number }
      : "skip",
  );
  const sections: TemplateSection[] = versionDiffers
    ? pinnedLayout === null
      ? (template?.sections ?? [])
      : (pinnedLayout?.sections ?? [])
    : (template?.sections ?? []);
  const [showRequired, setShowRequired] = useState(false);
  const missingKeys = new Set(findMissingRequiredAnswers(sections, draft?.answers));
  const site = sites?.find((s) => s._id === draft?.siteId);

  const saveDraft = (patch: Partial<LocalDraft>) => {
    if (!draft || !clientRef) return;
    const next = { ...draft, ...patch, updatedAt: Date.now() };
    setDraft(next);
    // Optimistic in memory, durable or explained: a failed write raises a
    // persistent banner + toast so the user never believes a change was
    // saved when it was not (OFF-2).
    upsertDraft(next)
      .then(() => setSaveError(null))
      .catch((e) => {
        const msg = e instanceof Error ? e.message : "storage unavailable";
        setSaveError(msg);
        toastError(e, { action: "keep this draft on the device" });
      });
  };

  const captureGps = () => {
    if (!navigator.geolocation) {
      setGpsProblem({ denied: false, text: "This device or browser can't provide a location." });
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const g = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          acc: pos.coords.accuracy,
        };
        setGps(g);
        setGpsProblem(null);
        saveDraft({ latitude: g.lat, longitude: g.lng, gpsAccuracyM: g.acc });
        toast.success("GPS captured");
      },
      (err) => setGpsProblem({ denied: err.code === 1, text: describeGeolocationError(err.code) }),
      { enableHighAccuracy: true, timeout: 15000 },
    );
  };

  const submit = async () => {
    if (!draft || !clientRef) return;
    // Required questions are enforced here AND in the database (0078); check
    // first so the inspector is shown exactly which ones are left.
    const missing = findMissingRequiredAnswers(sections, draft.answers);
    if (missing.length > 0) {
      setShowRequired(true);
      toast.error(
        missing.length === 1
          ? "One required question is still unanswered."
          : `${missing.length} required questions are still unanswered.`,
      );
      document
        .getElementById(`qwrap-${missing[0]}`)
        ?.scrollIntoView({ block: "center", behavior: "smooth" });
      return;
    }
    setSaving(true);
    try {
      // 1. Enqueue FIRST — persisted before any network attempt. Awaited so
      //    a device that cannot store the item rejects here.
      await enqueueInspectionSubmission({
        clientRef,
        siteId: draft.siteId,
        siteCode: draft.siteCode,
        templateId: draft.templateId,
        templateVersion: draft.templateVersion ?? template?.version,
        // The assignment this inspection fulfils. Dropping it here was the cause
        // of ASSIGNMENT_REQUIRED rejections and of assigned work showing as
        // "Unassigned" with its assignment left open.
        assignmentId: draft.assignmentId,
        answers: draft.answers,
        notes: draft.notes,
        latitude: draft.latitude,
        longitude: draft.longitude,
        gpsAccuracyM: draft.gpsAccuracyM,
        capturedAt: Date.now(),
      });
      // 2. Try immediate sync; if offline it stays queued and syncs on reconnect.
      const { syncQueue } = await import("@/lib/offline-queue");
      const result = await syncQueue({
        createDraft: (args) => syncCreateDraft(args as never) as unknown as Promise<string>,
        updateDraft: (args) => syncUpdateDraft(args as never) as unknown as Promise<void>,
        submit: (args) => syncSubmit(args as never) as unknown as Promise<void>,
      });
      if (result.synced > 0) {
        toastSuccess({
          title: draft.latitude != null ? "Inspection submitted, with GPS." : "Inspection submitted.",
          reassure: "It's saved with your findings and is ready for review.",
        });
      } else {
        toastSuccess({
          title: "Saved on this device.",
          reassure: "You're offline, so it will be submitted automatically when you reconnect — nothing is lost.",
        });
      }
      navigate("/portal/inspections");
    } catch (e) {
      const msg = e instanceof Error ? e.message : "";
      if (msg.includes("NOT_SAVED")) {
        // The device could not persist the submission — it is NOT queued
        // and NOT submitted. Stay on the form so nothing appears lost.
        setSaveError(msg);
        toast.error(
          "Submission was NOT saved on this device — free up storage and try again.",
        );
        return;
      }
      // Any other failure: submission remains queued locally; nothing lost.
      toast.info("Saved and queued — will sync when online.");
      navigate("/portal/inspections");
    } finally {
      setSaving(false);
    }
  };

  if (draftLoading) {
    return (
      <PageLoading shape="form" label="your draft" local compact />
    );
  }

  if (!draft) {
    return (
      <p className="py-16 text-center text-sm text-muted-foreground">
        Draft not found on this device.{" "}
        <Link to="/portal/inspections" className="underline">Back to inspections</Link>
      </p>
    );
  }

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
        <div>
          <p className="kicker">Field inspection · draft on device</p>
          <h1 className="display mt-1 text-2xl">{site ? site.name : draft.siteCode}</h1>
          <p className="text-xs text-muted-foreground">
            {template?.name} · autosaves locally as you type
          </p>
          {versionDiffers && (
            <p className="mt-1 text-xs text-muted-foreground">
              This template was updated after you started. You are finishing the version you
              began with.
            </p>
          )}
        </div>
        <div className="flex flex-col items-stretch gap-2 sm:items-end">
          <div className="flex gap-2">
            <Button variant="outline" onClick={captureGps}>
              <MapPin className="size-4" /> {gps || draft.latitude != null ? "Re-capture GPS" : "Capture GPS"}
            </Button>
          </div>
          {(gps || draft.latitude != null) && (
            <p className="text-xs text-muted-foreground">
              {gps
                ? `${gps.lat.toFixed(5)}, ${gps.lng.toFixed(5)} (±${Math.round(gps.acc)}m)`
                : `${draft.latitude?.toFixed(5)}, ${draft.longitude?.toFixed(5)}`}
            </p>
          )}
        </div>
      </header>

      {gpsProblem && (
        <PermissionNotice
          title={gpsProblem.denied ? "Location access is blocked" : "Couldn't get your location"}
          why="GPS records where the inspection was carried out. Your position is read once, when you press Capture GPS — it isn't tracked."
          howToAllow={
            gpsProblem.denied
              ? "Allow location for this site in your browser's settings, then press Capture GPS again."
              : gpsProblem.text
          }
        >
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={captureGps}>
              Try again
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setGpsProblem(null)}>
              Continue without GPS
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            Without it, the inspection is still saved and submitted — just without a location.
          </p>
        </PermissionNotice>
      )}

      {/* OFF-2: a failed on-device write blocks any "saved" impression —
          the banner stays until the next successful persist. */}
      {saveError && (
        <p className="flex items-start gap-2 border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
          <WifiOff className="mt-0.5 size-4 shrink-0" />
          <span>
            Some changes were <strong>not saved on this device</strong> — the
            browser refused the write ({saveError}). Export or copy anything
            important, then free up storage and re-enter it.
          </span>
        </p>
      )}

      {/* Sections */}
      <div className="space-y-8">
        {sections.map((sec, si) => (
          <section key={si}>
            <h2 className="display border-b border-border pb-2 text-lg">{sec.title}</h2>
            <div className="mt-4 space-y-5">
              {sec.questions.map((q, qi) => {
                const key = `${si}:${qi}`;
                const val = draft.answers[key];
                return (
                  <div key={key} id={`qwrap-${key}`} className="space-y-1.5">
                    <Label htmlFor={`q-${key}`}>
                      {q.label}
                      {q.required && <span className="text-destructive"> *</span>}
                    </Label>
                    {showRequired && missingKeys.has(key) && (
                      <p role="alert" className="text-xs text-destructive">
                        This question is required.
                      </p>
                    )}
                    <QuestionControl
                      q={q}
                      id={`q-${key}`}
                      photo={{ clientRef: clientRef as string, siteId: draft.siteId, questionKey: key }}
                      value={val}
                      onChange={(next) =>
                        saveDraft({ answers: { ...draft.answers, [key]: next } })
                      }
                    />
                  </div>
                );
              })}
            </div>
          </section>
        ))}

        <section>
          <h2 className="display border-b border-border pb-2 text-lg">Inspector notes</h2>
          <Textarea
            className="mt-4"
            rows={4}
            value={draft.notes ?? ""}
            onChange={(e) => saveDraft({ notes: e.target.value })}
            placeholder="Context, observations, follow-up needed…"
          />
        </section>
      </div>

      <div className="flex flex-col gap-2 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-between">
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Signal className="size-3.5" />
          Saved locally {new Date(draft.updatedAt).toLocaleTimeString()} · submissions
          queue if offline
        </p>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => navigate("/portal/inspections")}>
            <Save className="size-4" /> Keep as draft
          </Button>
          <Button onClick={submit} disabled={saving}>
            <CloudUpload className="size-4" /> {saving ? "Submitting…" : "Submit for review"}
          </Button>
        </div>
      </div>
    </div>
  );
}
