// ---------------------------------------------------------------------------
// REPORTER EVIDENCE (migration 0077) — files the person who made a community report sent with it.
// Shown to Ministry staff on the triage card, SEPARATE from "Staff verification evidence" (EvidenceSection).
// Rules the screen keeps:
//  * every file is labelled UNVERIFIED and UNSCANNED: reporter material is a claim to be assessed, not proof;
//  * files are DOWNLOAD-ONLY, never previewed or rendered inside the app (no scanner exists yet);
//  * there is no uploader, no original file name and no location here — the server keeps none of them.
// ---------------------------------------------------------------------------
import { useState } from "react";
import { useQuery } from "@/lib/backend-react";
import { api } from "@/lib/backend";
import { Button } from "@/components/ui/button";
import { toastError } from "@/lib/feedback";
import { formatBytes, scanLabel } from "@/lib/report-evidence";
import { Download, FileText, ImageIcon, Loader2, Music, Video } from "lucide-react";
import type { ReporterFile } from "@/lib/types";

const ICON = { photo: ImageIcon, video: Video, audio: Music, document: FileText } as const;

export default function ReporterEvidenceSection({ reportId }: { reportId: string }) {
  const files = useQuery(api.reporterEvidence.listForReport, { reportId });
  const [opening, setOpening] = useState<string | null>(null);

  const open = async (f: ReporterFile) => {
    setOpening(f._id);
    try {
      const url = await api.reporterEvidence.getUrl(f._id, f.label);
      if (!url) throw new Error("NOT_FOUND");
      window.open(url, "_blank", "noopener,noreferrer");
    } catch (err) {
      toastError(err, { action: "open this file" });
    } finally {
      setOpening(null);
    }
  };

  return <ReporterEvidenceView files={files} opening={opening} onOpen={(f) => void open(f)} />;
}

/** Plain view (no data layer) so it can be rendered and tested on its own. */
export function ReporterEvidenceView({
  files,
  opening,
  onOpen,
}: {
  files: ReporterFile[] | undefined;
  opening: string | null;
  onOpen: (f: ReporterFile) => void;
}) {
  return (
    <section className="min-w-0">
      <h3 className="display text-base">Reporter evidence</h3>
      <p className="mt-1 text-xs text-muted-foreground">
        Sent by the person who made this report. Unverified. Files are checked when they arrive, but unless a file
        says "Antivirus scan" that was not a full antivirus scan. They download only and are never opened inside the
        app: open them on a device you trust.
      </p>
      {files === undefined ? (
        <div role="status" className="flex items-center gap-2 py-3 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" aria-hidden /> Loading files…
        </div>
      ) : files.length === 0 ? (
        <p className="py-3 text-sm text-muted-foreground">The reporter did not send any files.</p>
      ) : (
        <ul className="mt-3 divide-y divide-border rounded-md border">
          {files.map((f) => {
            const Icon = ICON[f.kind] ?? FileText;
            const scan = scanLabel(f);
            return (
              <li key={f._id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                <span className="flex min-w-0 items-center gap-2">
                  <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="min-w-0">
                    <span className="block truncate">{f.label}</span>
                    <span className="block text-xs text-muted-foreground">
                      {formatBytes(f.sizeBytes)} · {new Date(f.createdAt).toLocaleString()} ·{" "}
                      {f.kind === "photo"
                        ? f.metadataRemoved
                          ? "location and device data removed"
                          : "metadata not removed"
                        : "sent as received (may carry location or device data)"}
                    </span>
                    <span className={`block text-xs ${scan.tone === "danger" ? "text-destructive" : scan.tone === "care" ? "text-amber-700" : "text-emerald-700"}`}>
                      {scan.text}
                    </span>
                  </span>
                </span>
                <Button size="sm" variant="outline" disabled={opening === f._id} onClick={() => onOpen(f)}>
                  {opening === f._id ? <Loader2 className="size-3.5 animate-spin" /> : <Download className="size-3.5" />} Download
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
