// ---------------------------------------------------------------------------
// MINISTRY NOTICES (company administrators, migration 0095): the notices the Ministry has sent to company
// administrators, newest first. Each administrator reads their own copy; dismissing a notice from the bell
// does not remove it from this page. Opening this page marks what is shown as read.
// ---------------------------------------------------------------------------
import { useEffect } from "react";
import { api } from "@/lib/backend";
import { useQuery } from "@/lib/backend-react";
import { EmptyState } from "@/components/EmptyState";
import { PageLoading } from "@/components/PageLoading";
import { BellRing, ShieldAlert } from "lucide-react";
import { CHIP_BASE, levelChipClass } from "@/lib/severity";
import { severityLabel, severityLevel } from "@/lib/notices";

const fmt = (ms: number) => new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

export default function OperatorNotices() {
  const me = useQuery(api.workforce.myMembership);
  const isAdmin = !!me && me.orgRole === "company_admin" && me.memberStatus === "active";
  const notices = useQuery(api.notices.received, isAdmin ? undefined : "skip");

  // opening the page is reading: mark what is on screen as read (own inbox only; failures are harmless)
  const unreadKey = (notices ?? []).filter((n) => !n.read).map((n) => n.notificationId).join(",");
  useEffect(() => {
    if (!unreadKey) return;
    for (const id of unreadKey.split(",")) void api.records.markNotificationRead(id).catch(() => undefined);
  }, [unreadKey]);

  if (me === undefined) return <div className="p-4 md:p-6"><PageLoading shape="list" label="notices" /></div>;
  if (!isAdmin) {
    return (
      <div className="p-4 md:p-6">
        <div className="paper flex items-start gap-3 p-6">
          <ShieldAlert className="mt-0.5 size-4 shrink-0 text-muted-foreground" strokeWidth={1.5} />
          <p className="text-sm">Ministry notices are sent to company administrators.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-w-0 space-y-6 p-4 md:p-6">
      <header className="min-w-0">
        <p className="kicker">{me.organizationName}</p>
        <h1 className="display mt-1 text-2xl sm:text-3xl">Ministry notices</h1>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted-foreground">
          Notices the Ministry sends to company administrators, newest first.
        </p>
      </header>

      {notices === undefined ? (
        <PageLoading shape="list" label="notices" />
      ) : notices.length === 0 ? (
        <EmptyState icon={BellRing} title="No notices yet" why="When the Ministry sends a notice to company administrators, it appears here and in your notification bell." />
      ) : (
        <ul className="space-y-3">
          {notices.map((n) => (
            <li key={n.notificationId} className="paper min-w-0 space-y-2 p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 break-words text-sm font-medium">{n.title}</span>
                <span className="flex items-center gap-2">
                  {!n.read && <span className={`${CHIP_BASE} border-primary/50 bg-primary/10 text-primary`}>New</span>}
                  <span className={`${CHIP_BASE} ${levelChipClass(severityLevel(n.severity))}`}>{severityLabel(n.severity)}</span>
                </span>
              </div>
              <p className="whitespace-pre-wrap break-words text-sm">{n.body}</p>
              <p className="text-xs text-muted-foreground">From the Ministry · {fmt(n.receivedAt)}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
