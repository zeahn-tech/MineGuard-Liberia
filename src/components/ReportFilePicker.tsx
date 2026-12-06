// ---------------------------------------------------------------------------
// The public report form's optional "supporting files" parts (migration 0076), kept as plain view components so they
// can be rendered and tested without the page's router, auth or data layer.
// ---------------------------------------------------------------------------
import { useRef } from "react";
import { AlertTriangle, Check, Loader2, Paperclip, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { MAX_REPORT_FILES, REPORT_FILE_ACCEPT, formatBytes } from "@/lib/report-evidence";

/** One file the reporter chose to send with the report. Held in memory only: nothing is saved on this device. */
export interface ChosenFile {
  key: string;
  file: File;
  status: "waiting" | "sending" | "sent" | "failed";
  message?: string;
  retryable?: boolean;
  metadataRemoved?: boolean;
}

export function ReportFilePicker({
  files,
  problems,
  onAdd,
  onRemove,
}: {
  files: ChosenFile[];
  problems: string[];
  onAdd: (list: FileList | null) => void;
  onRemove: (key: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="space-y-2">
      <Label htmlFor="report-files">Photos or files that support your report (optional)</Label>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" variant="outline" size="sm" disabled={files.length >= MAX_REPORT_FILES} onClick={() => input.current?.click()}>
          <Paperclip className="size-3.5" /> Add photos or files
        </Button>
        <input
          ref={input}
          id="report-files"
          type="file"
          multiple
          accept={REPORT_FILE_ACCEPT}
          className="sr-only"
          onChange={(e) => {
            onAdd(e.target.files);
            e.target.value = ""; // choosing the same file again must work
          }}
        />
        <span className="text-xs text-muted-foreground">Up to {MAX_REPORT_FILES} files, 10 MB each: photos, short video, audio or PDF.</span>
      </div>
      {files.length > 0 && (
        <ul className="divide-y divide-border rounded-md border">
          {files.map((c) => (
            <li key={c.key} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
              <span className="min-w-0 truncate">
                {c.file.name} <span className="text-xs text-muted-foreground">· {formatBytes(c.file.size)}</span>
              </span>
              <button type="button" aria-label={`Remove ${c.file.name}`} className="shrink-0 rounded p-1 text-muted-foreground hover:text-foreground" onClick={() => onRemove(c.key)}>
                <X className="size-4" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {problems.length > 0 && (
        <ul role="alert" className="space-y-1 text-xs text-destructive">
          {problems.map((m) => (
            <li key={m}>{m}</li>
          ))}
        </ul>
      )}
      <p className="text-xs leading-relaxed text-muted-foreground">
        Photos are sent smaller and the place, time and phone details stored inside them are removed. Videos, audio
        recordings and PDF files are sent exactly as they are and may still carry that information, so only send what
        you are comfortable sharing. Files are not saved on this device. They go to authorized personnel as unverified
        supporting material, not as proof of anything.
      </p>
    </div>
  );
}

export function ReportUploadStatus({ files, onRetry }: { files: ChosenFile[]; onRetry: (c: ChosenFile) => void }) {
  if (files.length === 0) return null;
  return (
    <div className="paper mx-auto mt-6 max-w-sm p-5 text-left" aria-live="polite">
      <p className="kicker">Your files</p>
      <ul className="mt-3 space-y-2">
        {files.map((c) => (
          <li key={c.key} className="flex items-start gap-2 text-sm">
            {c.status === "sent" ? (
              <Check className="mt-0.5 size-4 shrink-0 text-emerald-700" aria-hidden />
            ) : c.status === "failed" ? (
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
            ) : (
              <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin text-muted-foreground" aria-hidden />
            )}
            <span className="min-w-0 flex-1">
              <span className="block truncate">{c.file.name}</span>
              <span className="block text-xs text-muted-foreground">
                {c.status === "sent" && "Sent"}
                {c.status === "waiting" && "Waiting to send…"}
                {c.status === "sending" && "Sending…"}
                {c.status === "failed" && (c.message ?? "Could not be sent.")}
              </span>
              {c.status === "failed" && c.retryable && (
                <button type="button" className="mt-1 text-xs underline underline-offset-4" onClick={() => onRetry(c)}>
                  Try again
                </button>
              )}
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-xs text-muted-foreground">
        Keep this page open until every file shows Sent. Your report is already received; a file that did not send cannot
        be added later from here.
      </p>
    </div>
  );
}
