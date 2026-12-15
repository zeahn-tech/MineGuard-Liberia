import { useCallback, useRef, useState } from "react";
import { api } from "@/lib/backend";
import { useMutation } from "@/lib/backend-react";
import { toastError, toastSuccess } from "@/lib/feedback";
import type { Incident } from "@/lib/types";

export type IncidentStatus = Incident["status"];

/** Workflow states of an incident record (NOT severity). */
export const INCIDENT_STATUS_OPTIONS: { value: IncidentStatus; label: string }[] = [
  { value: "reported", label: "Reported" },
  { value: "investigating", label: "Investigating" },
  { value: "closed", label: "Closed" },
];

const LABELS = Object.fromEntries(INCIDENT_STATUS_OPTIONS.map((o) => [o.value, o.label])) as Record<
  IncidentStatus,
  string
>;

/**
 * Status changes that show on screen the moment they are chosen.
 *
 * The new value is applied locally first (optimistic), the save runs in the
 * background, and a failed save puts the previous value back with a clear
 * message. Rapid successive changes on one incident are safe: only the most
 * recent request may revert the display.
 */
export function useIncidentStatusChange() {
  const setStatus = useMutation(api.records.setIncidentStatus);
  const [overrides, setOverrides] = useState<Record<string, IncidentStatus>>({});
  const [pending, setPending] = useState<Record<string, boolean>>({});
  const latest = useRef<Record<string, number>>({});

  /** The status to display: the local choice if there is one, else the stored one. */
  const statusOf = useCallback(
    (id: string, stored: IncidentStatus): IncidentStatus => overrides[id] ?? stored,
    [overrides],
  );

  /** Forget the local choice once the stored value has caught up with it. */
  const settle = useCallback((id: string, stored: IncidentStatus) => {
    setOverrides((prev) => {
      if (prev[id] === undefined || prev[id] !== stored) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }, []);

  const change = useCallback(
    async (id: string, current: IncidentStatus, next: IncidentStatus) => {
      if (next === current) return;
      const ticket = (latest.current[id] ?? 0) + 1;
      latest.current[id] = ticket;
      setOverrides((prev) => ({ ...prev, [id]: next }));
      setPending((prev) => ({ ...prev, [id]: true }));
      try {
        await setStatus({ incidentId: id, status: next });
        if (latest.current[id] === ticket) {
          toastSuccess({ title: `Status set to ${LABELS[next].toLowerCase()}` });
        }
      } catch (e) {
        if (latest.current[id] === ticket) {
          setOverrides((prev) => ({ ...prev, [id]: current }));
          toastError(e, { action: "update the incident status" });
        }
      } finally {
        if (latest.current[id] === ticket) {
          setPending((prev) => {
            const rest = { ...prev };
            delete rest[id];
            return rest;
          });
        }
      }
    },
    [setStatus],
  );

  return { statusOf, change, settle, isPending: (id: string) => pending[id] === true };
}

