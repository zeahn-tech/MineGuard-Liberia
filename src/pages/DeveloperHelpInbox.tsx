import { useEffect, useState } from "react";
import { Link } from "react-router";
import { useMutation, useQuery } from "@/lib/backend-react";
import { api, type HelpRequest, type HelpRequestStatus } from "@/lib/backend";
import { useAuth } from "@/hooks/use-auth";
import { AuthLoading } from "@/components/RequireAuth";
import { PageLoading } from "@/components/PageLoading";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Inbox, ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import { toastError } from "@/lib/feedback";
import { helpCategoryLabel } from "@/lib/help-ticket";

const STATUS_LABEL: Record<HelpRequestStatus, string> = {
  new: "New",
  in_progress: "In progress",
  resolved: "Resolved",
  wont_fix: "Won't fix",
};
const fmt = (ms: number) => new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

function Screenshot({ path }: { path: string }) {
  const [url, setUrl] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    api.help.screenshotUrl(path).then((u) => { if (alive) setUrl(u); });
    return () => { alive = false; };
  }, [path]);
  if (url === undefined) return <Skeleton className="h-40 w-64" aria-label="Screenshot is loading" role="status" />;
  if (!url) return <p className="text-xs text-muted-foreground">The screenshot could not be loaded.</p>;
  return (
    <a href={url} target="_blank" rel="noreferrer noopener">
      <img src={url} alt="Screenshot sent with this report" className="max-h-72 rounded-md border" />
    </a>
  );
}

function Row({ r }: { r: HelpRequest }) {
  const setStatus = useMutation(api.help.setStatus);
  const [note, setNote] = useState(r.developerNote ?? "");
  const [busy, setBusy] = useState(false);
  const move = async (status: HelpRequestStatus) => {
    setBusy(true);
    try {
      await setStatus({ id: r.id, status, note: note.trim() || undefined });
      toast.success("Saved.");
    } catch (e) {
      toastError(e, { action: "save the status" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="paper space-y-3 p-4">
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <Badge variant={r.status === "new" ? "default" : "outline"}>{STATUS_LABEL[r.status]}</Badge>
        <span>{fmt(r.createdAt)}</span>
        <span>{r.reporterName ?? "Deleted account"}{r.reporterRole ? ` · ${r.reporterRole}` : ""}</span>
      </div>
      {r.summary && <p className="font-medium">{r.summary}</p>}
      {r.category && <p className="text-xs text-muted-foreground">Category: {helpCategoryLabel(r.category) ?? r.category}</p>}
      <p className="whitespace-pre-wrap text-sm">{r.description}</p>
      {(r.contactName || r.contactEmail) && (
        <p className="break-all text-xs text-muted-foreground">
          Reply to: {r.contactName}{r.contactEmail && <> &lt;<a className="underline underline-offset-4" href={`mailto:${r.contactEmail}`}>{r.contactEmail}</a>&gt;</>}
        </p>
      )}
      {r.pagePath && <p className="break-all text-xs text-muted-foreground">Screen: {r.pagePath}</p>}
      {r.userAgent && <p className="break-all text-xs text-muted-foreground">Device: {r.userAgent}</p>}
      {r.screenshotPath && <Screenshot path={r.screenshotPath} />}
      <Textarea rows={2} maxLength={2000} placeholder="Private note (only developers see it)" value={note} onChange={(e) => setNote(e.target.value)} />
      <div className="flex flex-wrap gap-2">
        {(Object.keys(STATUS_LABEL) as HelpRequestStatus[]).filter((s) => s !== r.status).map((s) => (
          <Button key={s} size="sm" variant="outline" disabled={busy} onClick={() => move(s)}>
            Mark {STATUS_LABEL[s].toLowerCase()}
          </Button>
        ))}
      </div>
    </li>
  );
}

/** Developer-only inbox of "Report a problem" submissions. The database refuses everyone else. */
export default function DeveloperHelpInbox() {
  const { isLoading } = useAuth();
  const isDeveloper = useQuery(api.help.isDeveloper);
  const [status, setStatus] = useState<HelpRequestStatus | undefined>();
  const items = useQuery(api.help.inbox, isDeveloper ? { status } : "skip");
  // Opening the inbox is reading the new-report notifications: clear them (and the "Report a problem" menu count).
  const bell = useQuery(api.records.listNotifications, isDeveloper ? {} : "skip") as ReadonlyArray<{ notificationId: string; kind?: string; read?: boolean }> | undefined;
  const markRead = useMutation(api.records.markNotificationRead);
  const unreadTickets = (bell ?? []).filter((n) => n.kind === "help_ticket" && !n.read).map((n) => n.notificationId).join(",");
  useEffect(() => {
    if (!unreadTickets) return;
    for (const id of unreadTickets.split(",")) void markRead(id);
  }, [unreadTickets, markRead]);

  if (isLoading || isDeveloper === undefined) return <AuthLoading />;
  if (!isDeveloper) {
    return (
      <main className="flex min-h-dvh items-center justify-center p-6">
        <div className="max-w-sm space-y-3 text-center">
          <ShieldAlert className="mx-auto h-8 w-8 text-muted-foreground" aria-hidden="true" />
          <p className="display text-lg">Developers only</p>
          <p className="text-sm text-muted-foreground">This page is for the app's developers.</p>
          <Link to="/" className="text-sm underline underline-offset-4">Go home</Link>
        </div>
      </main>
    );
  }
  return (
    <main className="mx-auto max-w-3xl px-4 py-8 md:px-8">
      <h1 className="display text-3xl">Problem reports</h1>
      <div className="mt-4 flex flex-wrap gap-2" role="group" aria-label="Filter by status">
        <Button size="sm" variant={status === undefined ? "default" : "outline"} onClick={() => setStatus(undefined)}>All</Button>
        {(Object.keys(STATUS_LABEL) as HelpRequestStatus[]).map((s) => (
          <Button key={s} size="sm" variant={status === s ? "default" : "outline"} onClick={() => setStatus(s)}>{STATUS_LABEL[s]}</Button>
        ))}
      </div>
      <div className="mt-6">
        {items === undefined ? (
          <PageLoading />
        ) : items.length === 0 ? (
          <EmptyState icon={Inbox} title="No problem reports" why="Reports appear here when someone sends one." />
        ) : (
          <ul className="space-y-4">{items.map((r) => <Row key={r.id} r={r} />)}</ul>
        )}
      </div>
    </main>
  );
}
