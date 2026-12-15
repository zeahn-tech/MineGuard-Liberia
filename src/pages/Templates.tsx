// ---------------------------------------------------------------------------
// INSPECTION TEMPLATE EDITOR — §11: inspection design is configurable
// without a code change.
//
// Admin surface: create/edit templates (sections → questions → answer
// types boolean/text/select/number, required flags, select options),
// publish/unpublish, archive (refused while inspections reference the
// template). The shape contract lives in src/lib/template-schema.ts and is
// enforced BOTH live in the editor and authoritatively in the data layer
// (saveTemplate re-validates before persisting — the UI is never trusted).
//
// The stored shape is exactly what the field draft flow renders
// (answers keyed `${sectionIndex}:${questionIndex}`), so a template saved
// here is immediately usable on-device, offline included.
// ---------------------------------------------------------------------------

import { CollapsibleNote } from "@/components/CollapsibleNote";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useMutation, useQuery } from "@/lib/backend-react";
import { api, validateTemplateSections } from "@/lib/backend";
import { describeTemplateError, normalizeMineralTypes } from "@/lib/template-schema";
import { QuestionControl } from "@/components/QuestionControl";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { InspectionTemplate, TemplateSection } from "@/lib/types";
import {
  Archive,
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Copy,
  Eye,
  FileCheck2,
  Loader2,
  Plus,
  Save,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { toast } from "sonner";
import { PageLoading } from "@/components/PageLoading";
import { EmptyState } from "@/components/EmptyState";
import { ClipboardList } from "lucide-react";
import { toastSuccess } from "@/lib/feedback";

function blankQuestion(): TemplateSection["questions"][number] {
  return { label: "", answerType: "boolean", required: true };
}

function blankSection(): TemplateSection {
  return { title: "", questions: [blankQuestion()] };
}

function friendlyError(err: unknown, fallback: string): string {
  const msg = err instanceof Error ? err.message : "";
  if (typeof navigator !== "undefined" && navigator.onLine === false)
    return "You're offline — reconnect and try again. Template changes need a connection.";
  const described = describeTemplateError(msg.match(/TEMPLATE_[A-Z0-9_]+/)?.[0] ?? null);
  if (described) return described;
  if (msg.includes("TEMPLATE_IN_USE"))
    return "This template is used by existing inspections — it cannot be archived (history keeps its shape). Unpublish it instead.";
  if (msg.includes("FORBIDDEN"))
    return "Only administrators can change inspection templates.";
  if (/network|failed to fetch|unavailable/i.test(msg))
    return "Could not reach the server — check your connection and try again.";
  return fallback;
}

// ---------------------------------------------------------------------------
// LIST
// ---------------------------------------------------------------------------

export function TemplateList() {
  const templatesQ = useQuery(api.inspections.listTemplatesAll);
  const setActive = useMutation(api.inspections.setTemplateActive);
  const archive = useMutation(api.inspections.archiveTemplate);
  const saveCopy = useMutation(api.inspections.saveTemplate);
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState<InspectionTemplate | null>(null);

  const templates = templatesQ ?? [];

  const toggleActive = async (t: InspectionTemplate) => {
    setBusy(true);
    try {
      await setActive({ templateId: t._id, active: !t.active });
      toast.success(t.active ? "Template unpublished — no longer offered for new drafts." : "Template published — offered for new drafts.");
    } catch (err) {
      toast.error(friendlyError(err, "Could not change the template."));
    } finally {
      setBusy(false);
    }
  };

  // Start a new template from an existing one: same questions, unpublished,
  // opened straight in the editor. The original is untouched.
  const duplicate = async (t: InspectionTemplate) => {
    setBusy(true);
    try {
      const id = await saveCopy({
        name: `Copy of ${t.name}`.slice(0, 120),
        description: t.description,
        active: false,
        sections: JSON.parse(JSON.stringify(t.sections)),
        mineralTypes: t.mineralTypes,
      });
      toast.success("Copied — it's unpublished until you publish it.");
      navigate(`/portal/templates/${id}`);
    } catch (err) {
      toast.error(friendlyError(err, "Could not copy the template."));
      setBusy(false);
    }
  };

  const doArchive = async (t: InspectionTemplate) => {
    setBusy(true);
    try {
      await archive({ templateId: t._id });
      toast.success("Template archived — it no longer appears in any list.");
    } catch (err) {
      toast.error(friendlyError(err, "Could not archive the template."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="kicker">Administration</p>
          <h1 className="display text-2xl break-words">Inspection templates</h1>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            Inspection design is data, not code: sections, questions and
            answer types are defined here and immediately offered to field
            inspectors — offline devices included.
          </p>
        </div>
        <Link to="/portal/templates/new">
          <Button disabled={busy}>
            <Plus className="mr-1.5 size-4" strokeWidth={1.5} />
            New template
          </Button>
        </Link>
      </div>

      {templatesQ === undefined && (
        <PageLoading shape="list" label="templates" />
      )}
      {templatesQ !== undefined && templates.length === 0 && (
        <EmptyState
          icon={ClipboardList}
          title="No inspection templates yet"
          why="Inspectors can only start an inspection from a published template, so none can be carried out until one exists."
          action={{ label: "Create the first template", to: "/portal/templates/new" }}
        />
      )}

      <div className="space-y-3">
        {templates.map((t) => {
          const qCount = t.sections.reduce((n, s) => n + s.questions.length, 0);
          return (
            <Card key={t._id} className="paper min-w-0 rounded-none border-border shadow-none">
              <CardContent className="flex min-w-0 flex-wrap items-center gap-3 px-4 pt-4 sm:px-6">
                <FileCheck2 className="size-5 shrink-0 text-muted-foreground" strokeWidth={1.5} />
                <div className="min-w-0 flex-1 basis-48">
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium break-words">
                    {t.name}
                    <span
                      className={`rounded border px-1.5 py-0.5 text-[10px] uppercase tracking-wide ${
                        t.active
                          ? "border-primary/40 bg-primary/10 text-primary"
                          : "border-border bg-muted text-muted-foreground"
                      }`}
                    >
                      {t.active ? "published" : "unpublished"}
                    </span>
                  </p>
                  <p className="text-xs break-words text-muted-foreground">
                    {t.sections.length} section{t.sections.length === 1 ? "" : "s"} · {qCount} question{qCount === 1 ? "" : "s"}
                    {t.mineralTypes && t.mineralTypes.length > 0 ? ` · ${t.mineralTypes.join(", ")} sites only` : ""}
                    {t.description ? ` · ${t.description}` : ""}
                  </p>
                </div>
                <div className="ml-auto flex flex-wrap gap-2">
                  <Link to={`/portal/templates/${t._id}`}>
                    <Button variant="outline" size="sm" disabled={busy}>
                      Edit
                    </Button>
                  </Link>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    aria-label={`Duplicate template ${t.name}`}
                    title="Duplicate (starts unpublished)"
                    onClick={() => void duplicate(t)}
                  >
                    <Copy className="size-3.5" />
                  </Button>
                  <Button variant="outline" size="sm" disabled={busy} onClick={() => void toggleActive(t)}>
                    {t.active ? "Unpublish" : "Publish"}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    aria-label={`Archive template ${t.name}`}
                    title="Archive template (never deleted — kept for history)"
                    onClick={() => setConfirmArchive(t)}
                  >
                    <Archive className="size-3.5" />
                  </Button>
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>

      <AlertDialog
        open={confirmArchive !== null}
        onOpenChange={(o) => {
          if (!o && !busy) setConfirmArchive(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Archive “{confirmArchive?.name}”?</AlertDialogTitle>
            <AlertDialogDescription>
              The template disappears from every list and can no longer be used for new
              inspections. It is never deleted — the record stays for audit. Templates
              already used by inspections cannot be archived; unpublish those instead.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Keep template</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={(e) => {
                e.preventDefault();
                const t = confirmArchive;
                if (t) void doArchive(t).then(() => setConfirmArchive(null));
              }}
            >
              {busy ? "Archiving…" : "Archive"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

// ---------------------------------------------------------------------------
// EDITOR
// ---------------------------------------------------------------------------

/** Parse "Good, Fair,, Poor" into trimmed, non-empty, de-duplicated choices. */
function parseOptions(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of text.split(",")) {
    const o = raw.trim();
    const key = o.toLowerCase();
    if (o.length > 0 && !seen.has(key)) {
      seen.add(key);
      out.push(o);
    }
  }
  return out;
}

/** Comma-separated choices field. It keeps the raw text locally so typing a comma (or a
 *  trailing space) is never stripped mid-edit; the parsed list is sent up on every change. */
function OptionsInput({
  id,
  options,
  onChange,
  disabled,
}: {
  id: string;
  options: string[];
  onChange: (options: string[]) => void;
  disabled?: boolean;
}) {
  const [text, setText] = useState(options.join(", "));
  const [prevOptions, setPrevOptions] = useState(options);
  // Re-sync only when the list changes from outside (question removed/reordered, template
  // reloaded), never as a result of the user's own typing.
  if (prevOptions !== options) {
    setPrevOptions(options);
    const current = parseOptions(text);
    if (current.length !== options.length || current.some((o, i) => o !== options[i])) {
      setText(options.join(", "));
    }
  }
  return (
    <Input
      id={id}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        onChange(parseOptions(e.target.value));
      }}
      onBlur={() => setText(parseOptions(text).join(", "))}
      placeholder="Good, Fair, Poor"
      disabled={disabled}
      autoCapitalize="sentences"
      autoCorrect="off"
    />
  );
}

function TemplateEditorForm({ existing }: { existing?: InspectionTemplate }) {
  const navigate = useNavigate();
  const save = useMutation(api.inspections.saveTemplate);

  const [name, setName] = useState(existing?.name ?? "");
  const [description, setDescription] = useState(existing?.description ?? "");
  const [active, setActive] = useState(existing?.active ?? false);
  const [mineralText, setMineralText] = useState((existing?.mineralTypes ?? []).join(", "));
  const [previewOpen, setPreviewOpen] = useState(false);
  const mineralList = useMemo(() => normalizeMineralTypes(mineralText.split(",")), [mineralText]);
  const [sections, setSections] = useState<TemplateSection[]>(
    existing ? JSON.parse(JSON.stringify(existing.sections)) : [blankSection()],
  );
  const [busy, setBusy] = useState(false);
  const [openSection, setOpenSection] = useState<number>(0);

  // Live validation feedback — the same validator the data layer enforces.
  const validationError = useMemo(() => validateTemplateSections(sections), [sections]);
  const validationMessage = describeTemplateError(validationError);
  const dirty =
    !existing ||
    name !== existing.name ||
    description !== (existing.description ?? "") ||
    active !== existing.active ||
    JSON.stringify(mineralList) !== JSON.stringify(normalizeMineralTypes(existing.mineralTypes)) ||
    JSON.stringify(sections) !== JSON.stringify(existing.sections);

  const [confirmLeave, setConfirmLeave] = useState(false);

  // Unsaved edits: warn on tab close / reload, and confirm before the in-app
  // "All templates" link throws them away.
  const hasUnsaved = existing
    ? dirty
    : name.trim() !== "" ||
      description.trim() !== "" ||
      mineralText.trim() !== "" ||
      JSON.stringify(sections) !== JSON.stringify([blankSection()]);
  useEffect(() => {
    if (!hasUnsaved || busy) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [hasUnsaved, busy]);

  const setSection = (si: number, patch: Partial<TemplateSection>) => {
    setSections((arr) => arr.map((s, i) => (i === si ? { ...s, ...patch } : s)));
  };

  const setQuestion = (si: number, qi: number, patch: Partial<TemplateSection["questions"][number]>) => {
    setSections((arr) =>
      arr.map((s, i) =>
        i === si
          ? { ...s, questions: s.questions.map((q, j) => (j === qi ? { ...q, ...patch } : q)) }
          : s,
      ),
    );
  };

  const addSection = () => {
    setSections((arr) => [...arr, blankSection()]);
    setOpenSection(sections.length);
  };

  const addQuestion = (si: number) => {
    setSection(si, { questions: [...sections[si].questions, blankQuestion()] });
  };

  const moveSection = (si: number, dir: -1 | 1) => {
    const j = si + dir;
    if (j < 0 || j >= sections.length) return;
    const arr = [...sections];
    [arr[si], arr[j]] = [arr[j], arr[si]];
    setSections(arr);
    setOpenSection(j);
  };

  const doSave = async () => {
    setBusy(true);
    try {
      const id = await save({
        templateId: existing?._id,
        name,
        description: description || undefined,
        active,
        sections,
        mineralTypes: mineralList,
      });
      toastSuccess(
        existing
          ? { title: "Template saved.", reassure: "Your changes are saved." }
          : {
              title: "Template created.",
              reassure: active
                ? "It's published and offered for new inspection drafts."
                : "It's saved but not published yet, so inspectors can't use it until you publish it from the list.",
            },
      );
      navigate(`/portal/templates`, { replace: existing ? undefined : true, state: { savedId: id } });
    } catch (err) {
      toast.error(friendlyError(err, "Could not save the template."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-w-0 space-y-4">
      <Link
        to="/portal/templates"
        onClick={(e) => {
          if (hasUnsaved && !busy) {
            e.preventDefault();
            setConfirmLeave(true);
          }
        }}
        className="inline-flex items-center gap-1 text-sm text-muted-foreground underline-offset-4 hover:underline"
      >
        <ArrowLeft className="size-3.5" /> All templates
      </Link>

      <div className="flex flex-wrap items-end justify-between gap-x-3 gap-y-3">
        <div className="min-w-0">
          <p className="kicker">Administration</p>
          <h1 className="display text-2xl break-words">
            {existing ? `Edit: ${existing.name}` : "New inspection template"}
          </h1>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            disabled={busy || validationError !== null}
            onClick={() => setPreviewOpen(true)}
            title="See the form exactly as an inspector will, using your unsaved changes"
          >
            <Eye className="mr-1.5 size-4" strokeWidth={1.5} /> Preview
          </Button>
          <Button disabled={busy || !dirty || validationError !== null || !name.trim()} onClick={() => void doSave()}>
            {busy ? <Loader2 className="mr-1.5 size-4 animate-spin" /> : <Save className="mr-1.5 size-4" strokeWidth={1.5} />}
            {existing ? "Save changes" : "Create template"}
          </Button>
        </div>
      </div>

      <TemplatePreviewDialog
        open={previewOpen}
        onOpenChange={setPreviewOpen}
        name={name}
        sections={sections}
      />

      {/* Identity */}
      <Card className="paper min-w-0 rounded-none border-border shadow-none">
        <CardContent className="grid min-w-0 grid-cols-1 gap-3 px-4 pt-4 sm:grid-cols-2 sm:px-6">
          <div className="min-w-0 space-y-1.5">
            <Label htmlFor="tpl-name">Template name</Label>
            <Input
              id="tpl-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Quarterly Tailings Facility Check"
              disabled={busy}
              maxLength={120}
            />
          </div>
          <div className="min-w-0 space-y-1.5">
            <Label htmlFor="tpl-active">Availability</Label>
            <Select
              value={active ? "published" : "draft"}
              onValueChange={(v) => setActive(v === "published")}
              disabled={busy}
            >
              <SelectTrigger id="tpl-active" className="w-full min-w-0">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="draft">Unpublished — not offered for new drafts</SelectItem>
                <SelectItem value="published">Published — offered to field inspectors</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="min-w-0 space-y-1.5 sm:col-span-2">
            <Label htmlFor="tpl-desc">Description (optional)</Label>
            <Input
              id="tpl-desc"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="What this inspection covers"
              disabled={busy}
            />
          </div>
          <div className="min-w-0 space-y-1.5 sm:col-span-2">
            <Label htmlFor="tpl-minerals">Only for these minerals (optional)</Label>
            <Input
              id="tpl-minerals"
              value={mineralText}
              onChange={(e) => setMineralText(e.target.value)}
              placeholder="e.g. Gold, Diamond — leave empty to use at every site"
              disabled={busy}
            />
            <p className="text-xs text-muted-foreground">
              Comma-separated. Inspectors only see this template, and it can only be assigned,
              for sites whose mineral matches. Sites with no mineral recorded won&apos;t match.
            </p>
          </div>
        </CardContent>
      </Card>

      {/* Validation feedback */}
      {validationError && hasUnsaved && (
        <p
          role="alert"
          className="rounded border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
          {validationMessage ?? "Some template details need attention before it can be saved."}
        </p>
      )}

      {/* Sections */}
      <div className="space-y-3">
        {sections.map((sec, si) => (
          <Card key={si} className="paper min-w-0 rounded-none border-border shadow-none">
            <CardHeader
              role="button"
              tabIndex={0}
              aria-expanded={openSection === si}
              className="min-w-0 cursor-pointer px-4 pb-2 sm:px-6 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
              onClick={() => setOpenSection(openSection === si ? -1 : si)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setOpenSection(openSection === si ? -1 : si);
                }
              }}
            >
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                {openSection === si ? (
                  <ChevronUp className="size-4 shrink-0 text-muted-foreground" />
                ) : (
                  <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
                )}
                <CardTitle className="display min-w-0 flex-1 basis-40 text-base leading-snug break-words">
                  Section {si + 1}
                  {sec.title ? `: ${sec.title}` : " (untitled)"}
                </CardTitle>
                <span className="shrink-0 text-xs whitespace-nowrap text-muted-foreground">
                  {sec.questions.length} question{sec.questions.length === 1 ? "" : "s"}
                </span>
                <div className="ml-auto flex shrink-0 gap-1" onClick={(e) => e.stopPropagation()}>
                  <Button variant="ghost" size="icon" className="size-7" disabled={si === 0 || busy} onClick={() => moveSection(si, -1)} aria-label="Move section up">
                    <ChevronUp className="size-3.5" />
                  </Button>
                  <Button variant="ghost" size="icon" className="size-7" disabled={si === sections.length - 1 || busy} onClick={() => moveSection(si, 1)} aria-label="Move section down">
                    <ChevronDown className="size-3.5" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-7"
                    disabled={busy || sections.length === 1}
                    onClick={() => setSections((arr) => arr.filter((_, i) => i !== si))}
                    aria-label="Remove section"
                  >
                    <X className="size-3.5" />
                  </Button>
                </div>
              </div>
            </CardHeader>
            {openSection === si && (
              <CardContent className="min-w-0 space-y-3 px-4 sm:px-6">
                <div className="min-w-0 space-y-1.5">
                  <Label htmlFor={`sec-title-${si}`}>Section title</Label>
                  <Input
                    id={`sec-title-${si}`}
                    value={sec.title}
                    onChange={(e) => setSection(si, { title: e.target.value })}
                    placeholder="e.g. Structural integrity"
                    disabled={busy}
                    maxLength={120}
                  />
                </div>

                <div className="min-w-0 space-y-2">
                  {sec.questions.map((q, qi) => (
                    <div key={qi} className="min-w-0 rounded border border-border bg-muted/30 p-3">
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
                        <div className="min-w-0 space-y-1.5">
                          <Label htmlFor={`q-label-${si}-${qi}`}>Question {qi + 1}</Label>
                          <Input
                            id={`q-label-${si}-${qi}`}
                            value={q.label}
                            onChange={(e) => setQuestion(si, qi, { label: e.target.value })}
                            placeholder="e.g. Is the decant tower clear of debris?"
                            disabled={busy}
                            maxLength={300}
                          />
                        </div>
                        <div className="min-w-0 space-y-1.5">
                          <Label htmlFor={`q-type-${si}-${qi}`}>Answer type</Label>
                          <Select
                            value={q.answerType}
                            onValueChange={(v) => setQuestion(si, qi, { answerType: v as TemplateSection["questions"][number]["answerType"] })}
                            disabled={busy}
                          >
                            <SelectTrigger id={`q-type-${si}-${qi}`} className="w-full sm:w-40">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="boolean">Yes / No</SelectItem>
                              <SelectItem value="text">Text</SelectItem>
                              <SelectItem value="number">Number</SelectItem>
                              <SelectItem value="select">Choice list (pick one)</SelectItem>
                              <SelectItem value="multiselect">Choice list (pick several)</SelectItem>
                              <SelectItem value="date">Date</SelectItem>
                              <SelectItem value="photo">Photo (one or more)</SelectItem>
                              <SelectItem value="signature">Signature</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                      </div>
                      {(q.answerType === "select" || q.answerType === "multiselect") && (
                        <div className="mt-2 min-w-0 space-y-1.5">
                          <Label htmlFor={`q-opts-${si}-${qi}`}>Choices (comma-separated)</Label>
                          <OptionsInput
                            id={`q-opts-${si}-${qi}`}
                            options={q.options ?? []}
                            onChange={(options) => setQuestion(si, qi, { options })}
                            disabled={busy}
                          />
                        </div>
                      )}
                      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
                        <label className="flex items-center gap-1.5 text-sm">
                          <input
                            type="checkbox"
                            checked={q.required}
                            onChange={(e) => setQuestion(si, qi, { required: e.target.checked })}
                            disabled={busy}
                          />
                          Required
                        </label>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="ml-auto text-muted-foreground"
                          disabled={busy || sec.questions.length === 1}
                          onClick={() =>
                            setSection(si, { questions: sec.questions.filter((_, j) => j !== qi) })
                          }
                        >
                          <Trash2 className="mr-1 size-3.5" /> Remove question
                        </Button>
                      </div>
                    </div>
                  ))}
                  <Button variant="outline" size="sm" disabled={busy} onClick={() => addQuestion(si)}>
                    <Plus className="mr-1.5 size-3.5" strokeWidth={1.5} />
                    Add question
                  </Button>
                </div>
              </CardContent>
            )}
          </Card>
        ))}
        <Button variant="outline" disabled={busy} onClick={addSection}>
          <Plus className="mr-1.5 size-4" strokeWidth={1.5} />
          Add section
        </Button>
      </div>

      <CollapsibleNote summary="Versions, archiving and audit">
        <p>
          Changing a template&apos;s questions creates a new version; inspections already
          started keep the version they began with. Templates already used by submitted inspections can only be
          unpublished, never archived or deleted (history keeps its shape).
          Archiving is this app&apos;s delete: the row, its history and its audit
          trail stay server-side — rows are never removed. Every change is
          attributed in the audit trail. Shape is re-validated server-side on
          save; this editor cannot persist a template the field app cannot
          render.
        </p>
      </CollapsibleNote>

      <AlertDialog open={confirmLeave} onOpenChange={setConfirmLeave}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard unsaved changes?</AlertDialogTitle>
            <AlertDialogDescription>
              You have edits to this template that have not been saved. If you leave now they
              will be lost.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction onClick={() => navigate("/portal/templates")}>
              Discard changes
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** The form exactly as an inspector sees it (same controls), with the editor's
 *  UNSAVED changes. Answers are local to the dialog and never stored. */
function TemplatePreviewDialog({
  open,
  onOpenChange,
  name,
  sections,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  name: string;
  sections: TemplateSection[];
}) {
  const [answers, setAnswers] = useState<Record<string, unknown>>({});
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        onOpenChange(o);
        if (!o) setAnswers({});
      }}
    >
      <DialogContent className="paper max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Preview: {name.trim() || "Untitled template"}</DialogTitle>
          <DialogDescription>
            This is what an inspector will see. Try it out — nothing here is saved.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-6">
          {sections.map((sec, si) => (
            <section key={si}>
              <h3 className="display border-b border-border pb-2 text-base">
                {sec.title.trim() || `Section ${si + 1}`}
              </h3>
              <div className="mt-3 space-y-4">
                {sec.questions.map((q, qi) => {
                  const key = `${si}:${qi}`;
                  return (
                    <div key={key} className="space-y-1.5">
                      <Label htmlFor={`pv-${key}`}>
                        {q.label.trim() || `Question ${qi + 1}`}
                        {q.required && <span className="text-destructive"> *</span>}
                      </Label>
                      <QuestionControl
                        q={q}
                        id={`pv-${key}`}
                        value={answers[key]}
                        onChange={(next) => setAnswers((a) => ({ ...a, [key]: next }))}
                      />
                    </div>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function TemplateEditor() {
  const { templateId } = useParams();
  const templatesQ = useQuery(
    templateId ? api.inspections.listTemplatesAll : api.inspections.listTemplatesAll,
    templateId ? { templateId } : undefined,
  );
  const existing = (templatesQ ?? []).find((t) => t._id === templateId);

  if (templateId && templatesQ !== undefined && !existing) {
    return (
      <div>
        <p className="text-sm text-muted-foreground">
          Template not found. It may have been archived.
        </p>
      </div>
    );
  }

  if (templatesQ === undefined) {
    return (
      <PageLoading shape="form" label="template" />
    );
  }

  return <TemplateEditorForm key={templateId ?? "new"} existing={templateId ? existing : undefined} />;
}
