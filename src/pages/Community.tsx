import { useState } from "react";
import { useMutation, useQuery } from "@/lib/backend-react";
import { api } from "@/lib/backend";
import { useAuth } from "@/hooks/use-auth";
import { StaffOnly } from "@/components/StaffOnly";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";
import { ShieldAlert } from "lucide-react";
import EvidenceSection from "@/components/EvidenceSection";
import ReporterEvidenceSection from "@/components/ReporterEvidenceSection";
import { PageLoading } from "@/components/PageLoading";
import { toastError } from "@/lib/feedback";
import { EmptyState } from "@/components/EmptyState";
import { CheckCheck, Inbox } from "lucide-react";

export default function Community() {
  const reports = useQuery(api.records.listCommunityReports);
  const triage = useMutation(api.records.triageCommunityReport);
  const { user } = useAuth();
  const isReviewer = user?.role === "admin" || user?.role === "supervisor";
  const [notes, setNotes] = useState<Record<string, string>>({});

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      toast.success(ok);
    } catch (e) {
      toastError(e, { action: "complete that action" });
    }
  };

  const pending = (reports ?? []).filter(
    (r) => r.status === "submitted" || r.status === "under_review",
  );
  const decided = (reports ?? []).filter(
    (r) => r.status === "verified" || r.status === "dismissed" || r.status === "referred",
  );

  return (
    <StaffOnly>
    <div className="space-y-8">
      <header>
        <p className="kicker">Public channel · triage</p>
        <h1 className="display text-3xl">Community reports</h1>
        <p className="mt-1 max-w-2xl text-sm leading-relaxed text-muted-foreground">
          Reports from the public are concerns to be assessed. Verification is a human
          decision made here and recorded in the audit log. A report never becomes an
          accusation of guilt automatically.
        </p>
      </header>

      <section>
        <h2 className="display border-b border-border pb-2 text-lg">
          Awaiting triage ({pending.length})
        </h2>
        {!reports ? (
          <PageLoading shape="list" label="community reports" compact />
        ) : pending.length === 0 ? (
          <EmptyState
            icon={Inbox}
            title="The queue is clear"
            why="No community reports are waiting for review. New ones from the public appear here the moment they are submitted."
            action={{ label: "Open the public report form", to: "/report" }}
          />
        ) : (
          <ul className="divide-y divide-border">
            {pending.map((r) => (
              <li key={r._id} className="py-4">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="text-sm font-medium">
                    <span className="font-mono text-xs">{r.trackingCode}</span> ·{" "}
                    {r.category.replace(/_/g, " ")}
                  </p>
                  <span className="text-xs text-muted-foreground">
                    {new Date(r.createdAt).toLocaleString()}
                  </span>
                </div>
                <p className="mt-1.5 text-sm leading-relaxed">{r.description}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {r.county}
                  {r.district ? ` · ${r.district}` : ""}
                  {r.community ? ` · ${r.community}` : ""}
                  {r.contactPhone ? ` · contact: ${r.contactPhone}` : " · no contact provided"}
                </p>

                {isReviewer ? (
                  <div className="mt-3 space-y-2">
                    <Textarea
                      rows={2}
                      placeholder="Triage note (recorded with the decision)…"
                      value={notes[r._id] ?? ""}
                      onChange={(e) => setNotes({ ...notes, [r._id]: e.target.value })}
                    />
                    <div className="flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          act(
                            () => triage({ reportId: r._id, decision: "under_review", note: notes[r._id] || undefined }),
                            "Marked under review",
                          )
                        }
                      >
                        Start review
                      </Button>
                      <Button
                        size="sm"
                        onClick={() =>
                          act(
                            () => triage({ reportId: r._id, decision: "verified", note: notes[r._id] || undefined }),
                            "Report verified",
                          )
                        }
                      >
                        Verify
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          act(
                            () => triage({ reportId: r._id, decision: "referred", note: notes[r._id] || undefined }),
                            "Report referred",
                          )
                        }
                      >
                        Refer
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          act(
                            () => triage({ reportId: r._id, decision: "dismissed", note: notes[r._id] || undefined }),
                            "Report dismissed",
                          )
                        }
                      >
                        Dismiss
                      </Button>
                    </div>
                  </div>
                ) : (
                  <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
                    <ShieldAlert className="size-3.5" /> Reviewer role required to triage.
                  </p>
                )}

                {/* 0077: files the REPORTER sent (unverified; photos shown in the card, PDFs open in a tab, all downloadable). Kept apart from staff evidence below. */}
                <div className="mt-3 border-t border-border pt-3">
                  <ReporterEvidenceSection reportId={r._id} />
                </div>

                {/* EVD-1: staff attach supporting files directly to the
                    community report (site-less parent — the 0013 policies
                    scope these rows to staff accounts). */}
                <div className="mt-3 border-t border-border pt-3">
                  <EvidenceSection
                    parentType="community_report"
                    parentId={r._id}
                    title="Staff verification evidence"
                    hint="Files added by ministry staff while verifying this report — not sent by the reporter."
                  />
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h2 className="display border-b border-border pb-2 text-lg">
          Decided ({decided.length})
        </h2>
        {decided.length === 0 ? (
          <EmptyState
            icon={CheckCheck}
            title="No decided reports yet"
            why="Reports you accept or reject move here, with the decision and who made it recorded."
          />
        ) : (
          <ul className="divide-y divide-border">
            {decided.map((r) => (
              <li key={r._id} className="py-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="text-sm">
                    <span className="font-mono text-xs">{r.trackingCode}</span> ·{" "}
                    {r.category.replace(/_/g, " ")} ·{" "}
                    <span className="stamp">{r.status}</span>
                  </p>
                  <span className="text-xs text-muted-foreground">
                    {r.reviewedAt ? new Date(r.reviewedAt).toLocaleDateString() : ""}
                  </span>
                </div>
                {r.triageNote && (
                  <p className="mt-1 text-xs italic text-muted-foreground">“{r.triageNote}”</p>
                )}
              </li>
            ))}        </ul>
      )}
      </section>
    </div>
    </StaffOnly>
  );
}
