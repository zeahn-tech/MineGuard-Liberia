import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Camera, ImagePlus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import CameraCapture, { type CameraCaptureResult } from "@/components/CameraCapture";
import {
  enqueuePendingEvidence,
  readPendingEvidenceForParentRef,
  removePendingEvidence,
  type PendingEvidence,
} from "@/lib/offline-evidence";
import { MAX_PHOTOS_PER_QUESTION } from "@/lib/template-schema";
import { MAX_PHOTO_BYTES, photoCaption } from "@/lib/photo-answer";

/**
 * Photo question. Each photo is saved on the device immediately (the existing
 * offline evidence queue) against this inspection's local reference, and is
 * uploaded to the evidence store right after the inspection syncs. The answer
 * itself is just the list of photo markers.
 */
export function PhotoAnswer({
  questionKey,
  value,
  onChange,
  clientRef,
  siteId,
  disabled,
}: {
  questionKey: string;
  value: unknown;
  onChange: (next: string[] | undefined) => void;
  clientRef: string;
  siteId: string;
  disabled?: boolean;
}) {
  const markers = Array.isArray(value) ? (value as string[]) : [];
  const [local, setLocal] = useState<PendingEvidence[]>([]);
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [camera, setCamera] = useState(false);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    const all = await readPendingEvidenceForParentRef(clientRef);
    setLocal(all.filter((e) => e.caption === photoCaption(questionKey)));
  }, [clientRef, questionKey]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loads from IndexedDB
    void reload();
  }, [reload]);

  // Object URLs for the thumbnails; always revoked.
  useEffect(() => {
    const next: Record<string, string> = {};
    for (const e of local) next[e.id] = URL.createObjectURL(e.blob);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- derived from IndexedDB blobs
    setUrls(next);
    return () => Object.values(next).forEach((u) => URL.revokeObjectURL(u));
  }, [local]);

  const add = async (blob: Blob, fileName: string, mimeType: string) => {
    if (markers.length >= MAX_PHOTOS_PER_QUESTION) {
      toast.error(`You can add up to ${MAX_PHOTOS_PER_QUESTION} photos here.`);
      return;
    }
    if (!mimeType.startsWith("image/")) {
      toast.error("Choose an image file.");
      return;
    }
    if (blob.size > MAX_PHOTO_BYTES) {
      toast.error("That photo is over 25 MB. Choose a smaller one.");
      return;
    }
    setBusy(true);
    try {
      const entry = await enqueuePendingEvidence({
        parentType: "inspection",
        parentId: "",
        parentRef: clientRef,
        siteId,
        fileName,
        mimeType,
        blob,
        caption: photoCaption(questionKey),
        capturedAt: Date.now(),
      });
      onChange([...markers, entry.id]);
      await reload();
    } catch {
      // Never claim a photo is saved when the device could not store it.
      toast.error("This photo could not be saved on your device. Free some space and try again.");
    } finally {
      setBusy(false);
    }
  };

  const onCaptured = (r: CameraCaptureResult) => {
    void add(r.blob, r.fileName, r.mimeType);
  };

  const remove = async (id: string) => {
    try {
      await removePendingEvidence(id);
    } catch {
      toast.error("Could not remove that photo. Try again.");
      return;
    }
    const next = markers.filter((m) => m !== id);
    onChange(next.length > 0 ? next : undefined);
    await reload();
  };

  const syncedCount = markers.filter((m) => !local.some((e) => e.id === m)).length;

  return (
    <div className="space-y-2">
      {(local.length > 0 || syncedCount > 0) && (
        <ul className="flex flex-wrap gap-2">
          {local.map((e) => (
            <li key={e.id} className="relative">
              {urls[e.id] && (
                <img
                  src={urls[e.id]}
                  alt="Photo taken for this question"
                  className="size-20 rounded-sm border border-border object-cover"
                />
              )}
              {!disabled && (
                <button
                  type="button"
                  aria-label="Remove this photo"
                  className="absolute -right-1.5 -top-1.5 rounded-full border border-border bg-card p-0.5"
                  onClick={() => void remove(e.id)}
                >
                  <X className="size-3" />
                </button>
              )}
            </li>
          ))}
          {syncedCount > 0 && (
            <li className="self-center text-xs text-muted-foreground">
              {syncedCount} photo{syncedCount === 1 ? "" : "s"} already saved
            </li>
          )}
        </ul>
      )}
      {camera ? (
        <CameraCapture onCaptured={onCaptured} onClose={() => setCamera(false)} />
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled || busy || markers.length >= MAX_PHOTOS_PER_QUESTION}
            onClick={() => setCamera(true)}
          >
            <Camera className="mr-1.5 size-4" strokeWidth={1.5} /> Take a photo
          </Button>
          <label
            className={`inline-flex cursor-pointer items-center rounded-sm border border-input bg-card px-3 py-1.5 text-sm ${
              disabled || busy || markers.length >= MAX_PHOTOS_PER_QUESTION ? "pointer-events-none opacity-50" : ""
            }`}
          >
            <ImagePlus className="mr-1.5 size-4" strokeWidth={1.5} /> Choose from device
            <input
              type="file"
              accept="image/*"
              className="sr-only"
              disabled={disabled || busy}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void add(file, file.name || "photo.jpg", file.type || "image/jpeg");
              }}
            />
          </label>
        </div>
      )}
    </div>
  );
}
