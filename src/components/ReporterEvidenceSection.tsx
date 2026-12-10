// ---------------------------------------------------------------------------
// REPORTER EVIDENCE (migration 0077) — files the person who made a community report sent with it.
// Shown to Ministry staff on the triage card, SEPARATE from "Staff verification evidence" (EvidenceSection).
// The cards look and behave like the inspection / incident evidence cards:
//  * a photo is shown right in the card (link fetched automatically, loading / error / "Try again" / "Reload" states);
//  * a PDF (or any other file) gets an icon tile with "Open" (view in a new tab) and "Download";
//  * every file also has an explicit "Download".
// What is different, on purpose, because these files come from the public:
//  * every file is labelled UNVERIFIED and shows exactly which safety checks ran (never stronger than what ran);
//  * only photos are drawn inside the app. A photo was re-written by the server (metadata removed, cut at its end
//    marker) before it was stored. PDFs open in the browser's own viewer in a NEW tab; video and audio are opened or
//    downloaded, not played inside the card;
//  * there is no uploader, no original file name and no location here: the server keeps none of them.
// ---------------------------------------------------------------------------
import { useCallback, useEffect, useState } from "react";
import { useQuery } from "@/lib/backend-react";
import { api } from "@/lib/backend";
import { Button } from "@/components/ui/button";
import { RefreshButton } from "@/components/RefreshButton";
import { toastError } from "@/lib/feedback";
import { useLatest } from "@/lib/use-latest";
import { formatBytes, scanLabel } from "@/lib/report-evidence";
import { URL_TTL_MS, MINT_TIMEOUT_MS, followLink, friendlyReason, limited, withTimeout } from "@/lib/signed-link";
import { Download, ExternalLink, FileText, ImageIcon, Loader2, Music, Video } from "lucide-react";
import type { ReporterFile } from "@/lib/types";

export type LinkMode = "view" | "download";
export type GetLink = (f: ReporterFile, mode: LinkMode) => Promise<string | null>;

const ICON = { photo: ImageIcon, video: Video, audio: Music, document: FileText } as const;

export default function ReporterEvidenceSection({ reportId }: { reportId: string }) {
  const files = useQuery(api.reporterEvidence.listForReport, { reportId });
  return <ReporterEvidenceView files={files} getLink={(f, mode) => api.reporterEvidence.getUrl(f._id, f.label, mode)} />;
}

/** Plain view (no data layer) so it can be rendered and tested on its own. */
export function ReporterEvidenceView({ files, getLink }: { files: ReporterFile[] | undefined; getLink: GetLink }) {
  return (
    <section className="min-w-0">
      <h3 className="display text-base">Reporter evidence</h3>
      <p className="mt-1 text-xs text-muted-foreground">
        Sent by the person who made this report. Unverified. Files are checked when they arrive, but unless a file says
        &ldquo;Antivirus scan&rdquo; that was not a full antivirus scan. Photos are shown here; PDFs and other files open in a
        new tab or download. Open files on a device you trust.
      </p>
      {files === undefined ? (
        <div role="status" className="flex items-center gap-2 py-3 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" aria-hidden /> Loading files…
        </div>
      ) : files.length === 0 ? (
        <p className="py-3 text-sm text-muted-foreground">The reporter did not send any files.</p>
      ) : (
        <ul className="mt-3 space-y-2">
          {files.map((f) => (
            <ReporterFileCard key={f._id} file={f} getLink={getLink} />
          ))}
        </ul>
      )}
    </section>
  );
}

type Minted = { url: string; at: number };

function ReporterFileCard({ file: f, getLink }: { file: ReporterFile; getLink: GetLink }) {
  const getLinkRef = useLatest(getLink);
  const fileRef = useLatest(f); // the live list re-emits new objects; only a different file (id) should fetch a new link
  const blocked = f.scanStatus === "quarantined"; // a flagged file is never fetched, shown, opened or downloaded
  const isImage = f.kind === "photo" && f.mimeType.startsWith("image/") && !blocked;
  const [minted, setMinted] = useState<Minted | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [mediaFailed, setMediaFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [reason, setReason] = useState<string | null>(null);
  const [busy, setBusy] = useState<LinkMode | null>(null);
  const scan = scanLabel(f);
  const Icon = ICON[f.kind] ?? FileText;

  const retry = () => {
    setState("loading");
    setMediaFailed(false);
    setAttempt((n) => n + 1);
  };

  const mint = useCallback(
    async (mode: LinkMode): Promise<{ url: string | null; why: string | null }> => {
      try {
        const u = await limited(() => withTimeout(getLinkRef.current(fileRef.current, mode), MINT_TIMEOUT_MS));
        if (!u) return { url: null, why: "The server returned no link for this file." };
        return { url: u, why: null };
      } catch (e) {
        return { url: null, why: friendlyReason(e) };
      }
    },
    [fileRef, getLinkRef],
  );

  // Photos only: fetch the link as soon as the card appears so the picture shows without a tap. Always ends in "ready"
  // or "error", never an endless spinner. Other files fetch a link only when staff tap Open or Download.
  useEffect(() => {
    if (!isImage) return;
    let cancelled = false;
    // A retry that fails instantly looks like a dead button; hold the busy state briefly so the person SEES it try again.
    const minBusy = attempt > 0 ? new Promise((r) => setTimeout(r, 700)) : Promise.resolve();
    void Promise.all([mint("view"), minBusy]).then(([r]) => {
      if (cancelled) return;
      if (r.url) setMinted({ url: r.url, at: Date.now() });
      setReason(r.why);
      setState(r.url ? "ready" : "error");
    });
    return () => {
      cancelled = true;
    };
  }, [isImage, f._id, mint, attempt]);

  // Links expire after ~2 minutes: reuse a fresh one for "Open" on a photo, otherwise make a new one on demand.
  const act = async (mode: LinkMode) => {
    if (blocked || busy) return;
    setBusy(mode);
    try {
      let url = mode === "view" && minted && Date.now() - minted.at < URL_TTL_MS ? minted.url : null;
      if (!url) {
        const r = await mint(mode);
        if (!r.url) throw new Error(r.why ?? "NOT_FOUND");
        url = r.url;
        if (mode === "view" && isImage) setMinted({ url, at: Date.now() });
      }
      followLink(url, mode === "download" ? f.label : undefined);
    } catch (err) {
      toastError(err, { action: mode === "download" ? "download this file" : "open this file" });
    } finally {
      setBusy(null);
    }
  };

  const url = minted?.url ?? null;
  return (
    <li className="min-w-0 border border-border p-3">
      {isImage && (
        <div className="mb-3 overflow-hidden border border-border bg-muted/40">
          {state === "loading" && (
            <div className="flex h-32 items-center justify-center text-xs text-muted-foreground" role="status">
              <Loader2 className="mr-2 size-4 animate-spin" /> Loading preview…
            </div>
          )}
          {state === "error" && (
            <div className="flex h-32 flex-col items-center justify-center gap-2 text-xs text-muted-foreground" role="alert">
              <span className="px-3 text-center">
                Couldn&apos;t load this file.
                {reason && <span className="mt-1 block break-words font-mono text-[11px]">{reason}</span>}
                {attempt > 0 && <span className="mt-1 block">Tried {attempt + 1} times.</span>}
              </span>
              <RefreshButton type="button" variant="outline" size="sm" onClick={() => retry()}>
                Try again
              </RefreshButton>
            </div>
          )}
          {state === "ready" && url && !mediaFailed && (
            <img
              src={url}
              alt={f.label}
              loading="lazy"
              onError={() => setMediaFailed(true)}
              className="block h-auto max-h-[85dvh] w-full object-contain"
            />
          )}
          {state === "ready" && mediaFailed && (
            <div className="flex h-24 flex-col items-center justify-center gap-2 text-xs text-muted-foreground" role="alert">
              <span>This file can&apos;t be previewed here.</span>
              <RefreshButton type="button" variant="outline" size="sm" onClick={() => retry()}>
                Reload
              </RefreshButton>
            </div>
          )}
        </div>
      )}
      <div className="flex flex-wrap items-start gap-3">
        {!isImage && (
          <span className="flex size-12 shrink-0 items-center justify-center border border-border bg-muted/40">
            <Icon className="size-5 text-muted-foreground" aria-hidden />
          </span>
        )}
        <span className="min-w-0 flex-1 basis-40">
          <span className="block truncate text-sm font-medium">{f.label}</span>
          <span className="mt-0.5 block text-xs text-muted-foreground">
            {f.kind} · {formatBytes(f.sizeBytes)} · {new Date(f.createdAt).toLocaleString()}
          </span>
          <span className="block text-xs text-muted-foreground">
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
        <span className="flex shrink-0 gap-2">
          <Button type="button" variant="outline" size="sm" disabled={blocked || busy !== null} onClick={() => void act("view")} title="Open in a new tab">
            {busy === "view" ? <Loader2 className="size-3.5 animate-spin" /> : <ExternalLink className="size-3.5" />} Open
          </Button>
          <Button type="button" variant="outline" size="sm" disabled={blocked || busy !== null} onClick={() => void act("download")} title="Download the file">
            {busy === "download" ? <Loader2 className="size-3.5 animate-spin" /> : <Download className="size-3.5" />} Download
          </Button>
        </span>
      </div>
    </li>
  );
}
