import { useCallback, useEffect, useRef, useState } from "react";
import { Paperclip } from "lucide-react";
import { Button } from "@/components/ui/button";
import { supabase } from "@/lib/supabase";

type Photo = { id: string; file_name: string; storage_path: string; url?: string };
const BUCKET = "jsa-photos";
const ignore = () => {};

/** Photos of the work area. `onCount` gets null when this deployment has no photo table yet. */
export function JsaPhotos({ jsaId, onCount = ignore, readOnly = false }: { jsaId: string; onCount?: (n: number | null) => void; readOnly?: boolean }) {
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const load = useCallback(async () => {
    try {
    const { data, error } = await supabase.from("jsa_photos").select("id, file_name, storage_path").eq("jsa_id", jsaId).order("created_at");
    if (error) { onCount(null); return; }
    const rows = await Promise.all((data ?? []).map(async (p) => ({ ...(p as Photo), url: (await supabase.storage.from(BUCKET).createSignedUrl(p.storage_path as string, 600)).data?.signedUrl })));
    setPhotos(rows); onCount(rows.length);
    } catch { onCount(null); }
  }, [jsaId, onCount]);
  useEffect(() => { void Promise.resolve().then(load); }, [load]);

  const add = async (files: File[]) => {
    setBusy(true); setErr(null);
    try {
      const uid = (await supabase.auth.getUser()).data.user?.id;
      for (const file of files.slice(0, 3 - photos.length)) {
        if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 10485760) throw new Error("Use JPEG, PNG or WebP photos of 10 MB or less.");
        const id = crypto.randomUUID();
        const path = `${uid}/${id}__${file.name.replace(/[^\w.-]/g, "_").slice(-80)}`;
        const sha256 = [...new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer()))].map((b) => b.toString(16).padStart(2, "0")).join("");
        const up = await supabase.storage.from(BUCKET).upload(path, file, { contentType: file.type });
        if (up.error) throw new Error("A photo could not be uploaded. Check your connection and try again.");
        const row = await supabase.from("jsa_photos").insert({ id, jsa_id: jsaId, storage_path: path, file_name: file.name.slice(-120), mime_type: file.type, size_bytes: file.size, sha256 });
        if (row.error) { await supabase.storage.from(BUCKET).remove([path]); throw new Error("A photo could not be saved. A JSA holds at most 3."); }
      }
    } catch (e) { setErr((e as Error).message); }
    await load(); setBusy(false);
  };
  const remove = async (p: Photo) => {
    const { error } = await supabase.from("jsa_photos").delete().eq("id", p.id);
    if (error) setErr("That photo could not be removed.");
    else await supabase.storage.from(BUCKET).remove([p.storage_path]);
    await load();
  };
  return (
    <section className="space-y-2">
      <p className="text-sm font-medium">Photos of the work area: {photos.length} of 3{readOnly ? "" : " (at least 1 required)"}</p>
      <ul className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">{photos.map((p) => (
        <li key={p.id} className="min-w-0 space-y-2 border border-border p-3">
          {p.url && (
            <a href={p.url} target="_blank" rel="noreferrer" className="block overflow-hidden border border-border bg-muted/40">
              <img src={p.url} alt={p.file_name} loading="lazy" className="block h-auto max-h-[85dvh] w-full object-contain" />
            </a>
          )}
          <p className="truncate text-sm font-medium">{p.file_name}</p>
          {!readOnly && <Button type="button" variant="outline" size="sm" onClick={() => remove(p)}>Remove</Button>}
        </li>))}</ul>
      {!readOnly && (
        <div>
          <Button type="button" variant="outline" size="sm" disabled={busy || photos.length >= 3} onClick={() => input.current?.click()}>
            <Paperclip className="size-3.5" /> {busy ? "Adding photos…" : "Add photos"}
          </Button>
          <input ref={input} type="file" aria-label="Add photos" accept="image/jpeg,image/png,image/webp" multiple className="sr-only" tabIndex={-1}
            disabled={busy || photos.length >= 3} onChange={(e) => { void add([...(e.target.files ?? [])]); e.target.value = ""; }} />
        </div>
      )}
      {err && <p role="alert" className="text-sm text-destructive">{err}</p>}
    </section>
  );
}
