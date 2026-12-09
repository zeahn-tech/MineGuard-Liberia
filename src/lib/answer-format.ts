/** Read-only rendering of an answer (inspection detail / review). */
export function formatAnswer(v: unknown): string | null {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (Array.isArray(v)) return v.length > 0 ? v.join(", ") : null;
  if (typeof v === "object" && Array.isArray((v as { strokes?: unknown }).strokes)) return "Signed";
  return String(v);
}
