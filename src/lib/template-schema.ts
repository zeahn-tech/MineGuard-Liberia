// ---------------------------------------------------------------------------
// TEMPLATE VALIDATION — §11 configurable inspection design.
//
// The template editor (admin UI) and the data layer (saveTemplate) share
// this validator so the shape contract lives in exactly one place. The
// contract matters beyond storage: the field draft flow keys answers as
// `${sectionIndex}:${questionIndex}` and renders controls from answerType —
// a malformed template would break field submissions at the worst possible
// moment (inspector on-site, offline).
//
// Validation policy: REJECT anything that would not render or would render
// as an unanswerable question. Select questions must carry options (the
// draft select renders only from options); required questions must be
// answerable; labels must be non-empty. Everything else is permitted —
// including arbitrary extra JSON fields, because the schema is stored as
// jsonb and future question types must not require a migration.
// ---------------------------------------------------------------------------

import type { InspectionTemplate, TemplateSection } from "./types";

const ANSWER_TYPES = ["boolean", "text", "select", "number", "date", "multiselect", "photo", "signature"] as const;

/** Returns null when valid, otherwise a stable error token describing the
 *  first problem found (UI shows these verbatim; tests assert them). */
export function validateTemplateSections(
  sections: unknown,
): string | null {
  if (!Array.isArray(sections)) return "TEMPLATE_SECTIONS_INVALID";
  if (sections.length === 0) return "TEMPLATE_SECTIONS_EMPTY";
  if (sections.length > 30) return "TEMPLATE_SECTIONS_TOO_MANY";

  for (let si = 0; si < sections.length; si++) {
    const sec = sections[si] as Partial<TemplateSection> | null;
    if (!sec || typeof sec !== "object") return `TEMPLATE_SECTION_${si}_INVALID`;
    if (typeof sec.title !== "string" || !sec.title.trim())
      return `TEMPLATE_SECTION_${si}_TITLE_REQUIRED`;
    if (sec.title.length > 120) return `TEMPLATE_SECTION_${si}_TITLE_TOO_LONG`;
    if (!Array.isArray(sec.questions)) return `TEMPLATE_SECTION_${si}_QUESTIONS_INVALID`;
    if (sec.questions.length === 0) return `TEMPLATE_SECTION_${si}_QUESTIONS_EMPTY`;
    if (sec.questions.length > 60) return `TEMPLATE_SECTION_${si}_QUESTIONS_TOO_MANY`;

    for (let qi = 0; qi < sec.questions.length; qi++) {
      const q = sec.questions[qi] as Partial<InspectionTemplate["sections"][number]["questions"][number]> | null;
      if (!q || typeof q !== "object") return `TEMPLATE_Q_${si}_${qi}_INVALID`;
      if (typeof q.label !== "string" || !q.label.trim())
        return `TEMPLATE_Q_${si}_${qi}_LABEL_REQUIRED`;
      if (q.label.length > 300) return `TEMPLATE_Q_${si}_${qi}_LABEL_TOO_LONG`;
      if (!ANSWER_TYPES.includes(q.answerType as (typeof ANSWER_TYPES)[number]))
        return `TEMPLATE_Q_${si}_${qi}_ANSWER_TYPE_INVALID`;
      if (q.answerType === "select" || q.answerType === "multiselect") {
        if (!Array.isArray(q.options) || q.options.length === 0)
          return `TEMPLATE_Q_${si}_${qi}_OPTIONS_REQUIRED`;
        if (q.options.some((o) => typeof o !== "string" || !o.trim()))
          return `TEMPLATE_Q_${si}_${qi}_OPTIONS_INVALID`;
      }
      if (typeof q.required !== "boolean") return `TEMPLATE_Q_${si}_${qi}_REQUIRED_FLAG_INVALID`;
    }
  }
  return null;
}

/** Plain-language version of a validateTemplateSections / saveTemplate token,
 *  for the editor UI. The tokens themselves stay stable (the data layer and
 *  tests assert them); only the display text is friendly. Unknown tokens fall
 *  back to a generic sentence rather than leaking an internal code. */
export function describeTemplateError(token: string | null): string | null {
  if (!token) return null;
  const sec = /^TEMPLATE_SECTION_(\d+)_(.+)$/.exec(token);
  if (sec) {
    const n = Number(sec[1]) + 1;
    switch (sec[2]) {
      case "TITLE_REQUIRED":
        return `Section ${n} needs a title.`;
      case "TITLE_TOO_LONG":
        return `Section ${n}'s title is too long (120 characters maximum).`;
      case "QUESTIONS_EMPTY":
        return `Section ${n} needs at least one question.`;
      case "QUESTIONS_TOO_MANY":
        return `Section ${n} has too many questions (60 maximum).`;
      default:
        return `Section ${n} is not valid.`;
    }
  }
  const q = /^TEMPLATE_Q_(\d+)_(\d+)_(.+)$/.exec(token);
  if (q) {
    const where = `Section ${Number(q[1]) + 1}, question ${Number(q[2]) + 1}`;
    switch (q[3]) {
      case "LABEL_REQUIRED":
        return `${where} needs a question text.`;
      case "LABEL_TOO_LONG":
        return `${where} is too long (300 characters maximum).`;
      case "OPTIONS_REQUIRED":
        return `${where} is a choice question — add at least one choice.`;
      case "OPTIONS_INVALID":
        return `${where} has an empty choice — fill it in or remove it.`;
      case "ANSWER_TYPE_INVALID":
        return `${where} has an unsupported answer type.`;
      default:
        return `${where} is not valid.`;
    }
  }
  switch (token) {
    case "TEMPLATE_SECTIONS_EMPTY":
      return "Add at least one section.";
    case "TEMPLATE_SECTIONS_TOO_MANY":
      return "Too many sections (30 maximum).";
    case "TEMPLATE_NAME_REQUIRED":
      return "Give the template a name.";
    case "TEMPLATE_NAME_TOO_LONG":
      return "The template name is too long (120 characters maximum).";
    case "TEMPLATE_SECTIONS_INVALID":
      return "The template layout is not valid.";
    default:
      return null;
  }
}

/** Keys (`sectionIndex:questionIndex`) of required questions that have no
 *  usable answer. The same rule runs in the database (migration 0078,
 *  mg_count_missing_required) so the form, the queue and a direct API call all
 *  agree: boolean = any true/false; number = a number; text = non-blank;
 *  select = one of the options. */
export function findMissingRequiredAnswers(
  sections: TemplateSection[],
  answers: Record<string, unknown> | undefined,
): string[] {
  const missing: string[] = [];
  sections.forEach((sec, si) => {
    sec.questions.forEach((q, qi) => {
      if (!q.required) return;
      const a = answers?.[`${si}:${qi}`];
      let ok: boolean;
      switch (q.answerType) {
        case "boolean":
          ok = typeof a === "boolean";
          break;
        case "number":
          ok = typeof a === "number" && Number.isFinite(a);
          break;
        case "select":
          ok = typeof a === "string" && (q.options ?? []).includes(a);
          break;
        case "date":
          ok = typeof a === "string" && /^\d{4}-\d{2}-\d{2}$/.test(a);
          break;
        case "multiselect":
          ok =
            Array.isArray(a) &&
            a.length > 0 &&
            a.every((x) => typeof x === "string" && (q.options ?? []).includes(x));
          break;
        case "text":
          ok = typeof a === "string" && a.trim() !== "";
          break;
        case "photo":
          ok =
            Array.isArray(a) &&
            a.length >= 1 &&
            a.length <= MAX_PHOTOS_PER_QUESTION &&
            a.every((x) => typeof x === "string");
          break;
        case "signature":
          ok = isSignatureAnswer(a);
          break;
        default:
          ok = a !== undefined && a !== null; // unknown type: any answer
      }
      if (!ok) missing.push(`${si}:${qi}`);
    });
  });
  return missing;
}

/** Normalises the mineral list a template is limited to: trimmed, de-duplicated
 *  (case-insensitive), empties dropped. Empty result = every site. */
export function normalizeMineralTypes(input: readonly string[] | undefined | null): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of input ?? []) {
    const v = raw.trim();
    if (!v || seen.has(v.toLowerCase())) continue;
    seen.add(v.toLowerCase());
    out.push(v);
  }
  return out;
}

/** True when a template may be used at a site with this mineral (mirrors the
 *  database rule mg_template_fits_site). */
export function templateFitsMineral(
  template: { mineralTypes?: readonly string[] },
  siteMineral: string | undefined | null,
): boolean {
  const list = template.mineralTypes ?? [];
  if (list.length === 0) return true;
  const m = (siteMineral ?? "").trim().toLowerCase();
  return m !== "" && list.some((x) => x.trim().toLowerCase() === m);
}

/** At most this many photos per photo question (mirrors the database rule). */
export const MAX_PHOTOS_PER_QUESTION = 10;

/** The pad keeps at most this many points per signature. Worst case (every
 *  coordinate three digits) that is ~14 KB, safely inside the 20 KB the
 *  database allows; 2500 points could reach 23 KB and be unsubmittable. */
export const MAX_SIGNATURE_POINTS = 1500;

/** A drawn signature: {w, h, strokes: [[ [x,y], ... ], ...]}. */
export interface SignatureAnswer {
  w: number;
  h: number;
  strokes: number[][][];
}

/** True when `a` is a signature with at least one stroke of two or more points
 *  (the database additionally caps the stored size at 20 KB). */
export function isSignatureAnswer(a: unknown): a is SignatureAnswer {
  if (!a || typeof a !== "object") return false;
  const strokes = (a as { strokes?: unknown }).strokes;
  if (!Array.isArray(strokes)) return false;
  if (JSON.stringify(a).length > 20000) return false;
  return strokes.some((st) => Array.isArray(st) && st.length >= 2);
}
