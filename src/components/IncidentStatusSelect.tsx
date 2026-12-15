import { INCIDENT_STATUS_OPTIONS, type IncidentStatus } from "@/hooks/use-incident-status";

/** Dropdown for an incident's status. Native <select>: reliable on phones, keyboard and screen readers. */
export function IncidentStatusSelect({
  value,
  onChange,
  pending = false,
  label,
  className = "",
}: {
  value: IncidentStatus;
  onChange: (next: IncidentStatus) => void;
  pending?: boolean;
  /** Accessible name, e.g. "Status for incident at MGL-SINOE-0001". */
  label: string;
  className?: string;
}) {
  return (
    <select
      aria-label={label}
      aria-busy={pending || undefined}
      className={`rounded-sm border border-input bg-card px-2.5 py-1.5 font-mono text-xs capitalize transition-opacity ${
        pending ? "opacity-70" : ""
      } ${className}`}
      value={value}
      onChange={(e) => onChange(e.target.value as IncidentStatus)}
    >
      {INCIDENT_STATUS_OPTIONS.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}
