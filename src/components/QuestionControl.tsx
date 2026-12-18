import { Input } from "@/components/ui/input";
import { DatePicker } from "@/components/ui/date-picker";
import { Textarea } from "@/components/ui/textarea";
import { PhotoAnswer } from "@/components/PhotoAnswer";
import { SignaturePad } from "@/components/SignaturePad";
import type { TemplateSection } from "@/lib/types";

type Question = TemplateSection["questions"][number];

/**
 * The input for one template question, by answer type. Shared by the live
 * inspection form and the template editor's preview so the two can never
 * drift apart. `onChange(undefined)` clears the answer.
 */
export function QuestionControl({
  q,
  id,
  value,
  onChange,
  disabled,
  photo,
}: {
  q: Question;
  id: string;
  value: unknown;
  onChange: (next: unknown) => void;
  disabled?: boolean;
  /** Where photos for this inspection are stored; absent in the editor preview. */
  photo?: { clientRef: string; siteId: string; questionKey: string };
}) {
  switch (q.answerType) {
    case "photo":
      return photo ? (
        <PhotoAnswer
          questionKey={photo.questionKey}
          value={value}
          onChange={onChange}
          clientRef={photo.clientRef}
          siteId={photo.siteId}
          disabled={disabled}
        />
      ) : (
        <p className="rounded-sm border border-dashed border-border p-3 text-sm text-muted-foreground">
          Inspectors take or choose photos here. (Not available in the preview.)
        </p>
      );
    case "signature":
      return <SignaturePad id={id} value={value} onChange={onChange} disabled={disabled} />;
    case "boolean":
      return (
        <div className="flex gap-2">
          {[
            { v: true, l: "Yes" },
            { v: false, l: "No" },
          ].map((o) => (
            <button
              key={String(o.v)}
              type="button"
              disabled={disabled}
              aria-pressed={value === o.v}
              onClick={() => onChange(o.v)}
              className={`rounded uppercase tracking-wide border px-4 py-1.5 text-sm transition-colors ${
                value === o.v
                  ? "border-foreground bg-foreground text-background"
                  : "border-border bg-card hover:bg-accent"
              }`}
            >
              {o.l}
            </button>
          ))}
        </div>
      );
    case "select":
      return (
        <select
          id={id}
          disabled={disabled}
          className="w-full max-w-sm rounded-sm border border-input bg-card px-3 py-2 text-sm"
          value={typeof value === "string" ? value : ""}
          onChange={(e) => onChange(e.target.value)}
        >
          <option value="">Select…</option>
          {(q.options ?? []).map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      );
    case "multiselect": {
      const chosen = Array.isArray(value) ? (value as string[]) : [];
      return (
        <div id={id} role="group" className="flex flex-wrap gap-x-4 gap-y-1.5">
          {(q.options ?? []).map((o) => (
            <label key={o} className="flex items-center gap-1.5 text-sm">
              <input
                type="checkbox"
                disabled={disabled}
                checked={chosen.includes(o)}
                onChange={(e) => {
                  const next = e.target.checked
                    ? (q.options ?? []).filter((x) => chosen.includes(x) || x === o)
                    : chosen.filter((x) => x !== o);
                  onChange(next.length > 0 ? next : undefined);
                }}
              />
              {o}
            </label>
          ))}
        </div>
      );
    }
    case "number":
      return (
        <Input
          type="number"
          id={id}
          disabled={disabled}
          className="max-w-[180px]"
          value={typeof value === "number" ? value : ""}
          onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))}
        />
      );
    case "date":
      return (
        <DatePicker
          id={id}
          disabled={disabled}
          clearable
          className="sm:w-52"
          value={typeof value === "string" ? value : ""}
          onChange={(v) => onChange(v === "" ? undefined : v)}
        />
      );
    default:
      return (
        <Textarea
          rows={2}
          id={id}
          disabled={disabled}
          value={typeof value === "string" ? value : ""}
          onChange={(e) => onChange(e.target.value)}
        />
      );
  }
}
