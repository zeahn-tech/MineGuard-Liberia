// ---------------------------------------------------------------------------
// OPERATOR LAYOUT — the shell of the /operate/* section (Priority B §20).
//
// Deliberately NOT PortalLayout: the operator section is its own routed
// subtree with its own nav, its own header identity, and its own gate
// (RequireOperator). Staff surfaces are unreachable from here by routing,
// and the staff portal is unreachable from here by the same structure —
// not by a conditionally-hidden nav item.
//
// Offline field submission: operators work at sites with unreliable
// connectivity, so incident submissions support the offline queue
// (persist-locally-first, clientRef dedupe on sync) exactly like the staff
// inspection flow.
// ---------------------------------------------------------------------------

import { useSpin } from "@/hooks/use-spin";
import { acknowledgeEmergency } from "@/lib/emergency";
import { EmergencyBanner } from "@/components/emergency/EmergencyBanner";
import { Siren,
  BookOpen,
  ClipboardCheck,
  Megaphone,
  Inbox,
  Landmark,
} from "lucide-react";
import { BrandMark } from "@/components/BrandMark";
import { CopyrightLine } from "@/components/CopyrightLine";
import { LegalLinks } from "@/components/LegalLayout";
import { Button } from "@/components/ui/button";
import { ShareAppButton } from "@/components/ShareAppDialog";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import NotificationBell from "@/components/NotificationBell";
import { GeneralPushBridge } from "@/components/notifications/GeneralPushBridge";
import CompanyLicenceNotice from "@/components/CompanyLicenceNotice";
import { OfflineBanner } from "@/components/OfflineBanner";
import { LightPathProvider } from "@/components/PageLoading";
import { SessionGuard } from "@/components/SessionGuard";
import { RequireOperator } from "@/components/RequireAuth";
import { useAuth } from "@/hooks/use-auth";
import {
  ensureOfflineReady,
  readQueue,
  subscribeQueue,
  type QueueItem,
  type SyncApi,
} from "@/lib/offline-queue";
import {
  startSyncScheduler,
  type SchedulerResult,
  type SyncScheduler,
} from "@/lib/offline-sync";
import { QueueManagerButton } from "@/components/QueueManager";
import { sectionJump } from "@/lib/utils";
import { api, refreshAllData } from "@/lib/backend";
import { useLatest } from "@/lib/use-latest";
import { useMutation, useQuery } from "@/lib/backend-react";
import {
  BarChart3,
  BellRing,
  Building2,
  ClipboardList,
  CloudOff,
  FileCheck2,
  HeartPulse,
  History,
  LogOut,
  Menu,
  RefreshCw,
  ShieldCheck,
  ShieldEllipsis,
  MapPinPlus,
  Upload,
  UserRound,
  Users,
  Bug,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, NavLink, Outlet, useNavigate } from "react-router";
import { RouteBoundary } from "@/components/RouteBoundary";
import { useIntentLink, preloadSectionWhenIdle } from "@/lib/route-preload";
import { toast } from "sonner";
import { toastError } from "@/lib/feedback";
import { canWorkCorrectiveActions } from "@/lib/corrective-actions";
import { reviewerSites } from "@/lib/voice-review";
import { orgRoleLabel } from "@/lib/org-roles";
import {
  badgeLabel,
  formatBadge,
  operatorRowCounts,
  type OperatorAttentionCounts,
} from "@/lib/nav-attention";

const OPERATOR_NAV = [
  { to: "/operate", label: "Overview", icon: ClipboardList, end: true },
  { to: "/operate/sites", label: "My Sites", icon: Building2 },
  { to: "/operate/findings", label: "Findings", icon: FileCheck2 },
  { to: "/operate/corrective-actions", label: "Corrective Actions", icon: ShieldCheck, caOnly: true },
  { to: "/operate/incidents", label: "Incidents", icon: HeartPulse },
  { to: "/operate/emergency", label: "Emergency", icon: Siren },
  { to: "/operate/safety", label: "Safety Guidance", icon: BookOpen },
  { to: "/operate/jsa", label: "Job Safety Analysis", icon: ClipboardCheck },
  { to: "/operate/voice", label: "Worker Voice", icon: Megaphone },
  { to: "/operate/voice-review", label: "Voice review", icon: Inbox, voiceReviewOnly: true },
  { to: "/operate/ministry-requests", label: "Ministry requests", icon: Landmark, voiceReviewOnly: true },
  { to: "/operate/notices", label: "Ministry notices", icon: BellRing, adminOnly: true },
  { to: "/operate/team", label: "Manage Team", icon: Users, adminOnly: true },
  { to: "/operate/site-requests", label: "Site requests", icon: MapPinPlus, adminOnly: true },
  { to: "/operate/analytics", label: "Safety analytics", icon: BarChart3 },
  { to: "/operate/activity", label: "Activity", icon: History, adminOnly: true },
  { to: "/operate/company", label: "Company profile", icon: Building2 },
  { to: "/operate/import", label: "Import workers", icon: Upload, onboardOnly: true },
  { to: "/operate/profile", label: "My Profile", icon: UserRound },
  { to: "/operate/security", label: "Account Security", icon: ShieldEllipsis },
  { to: "/help/report", label: "Report a problem", icon: Bug },
];

/** The red count pill at the right edge of a menu row: hidden at 0, "99+" when large. White on red, regular weight. */
function OperatorNavBadge({ count }: { count: number }) {
  const text = formatBadge(count);
  if (!text) return null;
  return (
    <span
      data-testid="nav-badge"
      role="status"
      aria-label={badgeLabel(count)}
      className="ml-auto inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-red-600 px-1.5 text-[11px] font-normal leading-none text-white tabular-nums"
    >
      {text}
    </span>
  );
}

function OperatorNavLinks({
  items,
  counts,
  onNavigate,
}: {
  items: readonly { to: string; label: string; icon: typeof Building2; end?: boolean }[];
  /** Waiting-item counts per row (route → number); a row with none shows no badge. */
  counts?: Readonly<Record<string, number>>;
  onNavigate?: () => void;
}) {
  const intentLink = useIntentLink(onNavigate);
  return (
    <>
      {items.map((item) => (
        <NavLink
          key={item.to}
          to={item.to}
          end={"end" in item ? (item as { end?: boolean }).end : false}
          {...intentLink(item.to)}
          className={({ isActive }) =>
            `flex items-center gap-2.5 rounded-sm px-3 py-2 text-sm transition-colors ${
              isActive
                ? "bg-accent font-medium text-accent-foreground"
                : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"
            }`
          }
        >
          <item.icon className="size-4" strokeWidth={1.5} />
          <span className="min-w-0 flex-1 truncate">{item.label}</span>
          <OperatorNavBadge count={counts?.[item.to] ?? 0} />
        </NavLink>
      ))}
    </>
  );
}

export default function OperatorLayout() {
  const { user, signOut } = useAuth();
  const membership = useQuery(api.workforce.myMembership);
  // Warm the common pages while the browser is idle so a tab click never waits on a download.
  useEffect(() => preloadSectionWhenIdle("/operate"), []);
  const isCompanyAdmin = membership?.orgRole === "company_admin" && membership.memberStatus === "active";
  const isOfficer = membership?.orgRole === "onboarding_officer" && membership.memberStatus === "active";
  const canWorkCa = canWorkCorrectiveActions(membership);
  // "Voice review" is for the people the DATABASE lets review Worker Voice reports (company administrators, and the
  // site manager / safety officers assigned to a site). Unknown until the server answers, so it stays hidden until then.
  // The menu is a courtesy; the review functions and row-level security refuse everyone else regardless.
  const [canReviewVoice, setCanReviewVoice] = useState(false);
  const membershipKey = membership ? `${membership.orgRole}:${membership.memberStatus}` : null;
  useEffect(() => {
    if (!membershipKey) return;
    let live = true;
    void reviewerSites().then((s) => { if (live) setCanReviewVoice(s.length > 0); }, () => { if (live) setCanReviewVoice(false); });
    return () => { live = false; };
  }, [membershipKey]);
  const navItems = useMemo(
    () =>
      OPERATOR_NAV.filter((i) => {
        if ("voiceReviewOnly" in i && i.voiceReviewOnly) return canReviewVoice;
        if ("adminOnly" in i && i.adminOnly) return isCompanyAdmin;
        if ("onboardOnly" in i && i.onboardOnly) return isCompanyAdmin || isOfficer;
        if ("caOnly" in i && i.caOnly) return canWorkCa;
        return true;
      }),
    [isCompanyAdmin, isOfficer, canWorkCa, canReviewVoice],
  );
  // "Needs attention" counts for the menu rows (migration 0093) — live, scoped by the caller's own access.
  const attentionQ = useQuery(api.navAttention.operatorCounts) as OperatorAttentionCounts | undefined;
  // ...plus the unread in-app notifications (the bell) on the rows that have no server count, as in the Ministry menu.
  const bellQ = useQuery(api.records.listNotifications) as ReadonlyArray<{ linkTo?: string; kind?: string; read?: boolean }> | undefined;
  const rowCounts = useMemo(
    () => operatorRowCounts(attentionQ, bellQ, navItems.map((i) => i.to)),
    [attentionQ, bellQ, navItems],
  );
  const attentionTotal = Object.values(rowCounts).reduce((a, b) => a + b, 0);
  const navigate = useNavigate();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [manualSpin, spinSync] = useSpin();
  const syncSpin = syncing || manualSpin;

  const syncReportIncident = useMutation(api.records.reportIncident);
  const syncRespondCa = useMutation(api.inspections.respondCorrectiveAction);
  const syncUploadEvidence = useMutation(api.evidence.upload);
  const syncApi = useMemo(
    () => ({
      reportIncident: syncReportIncident,
      respondCorrectiveAction: syncRespondCa,
    }),
    [syncReportIncident, syncRespondCa],
  );

  // OFF-3 scheduler: startup / visibility / online triggers with exponential
  // backoff + jitter; the effect only mirrors the durable queue into the
  // header badge (parity with the staff portal, OFF-5).
  const schedulerRef = useRef<SyncScheduler | null>(null);
  const apiRef = useLatest(syncApi);
  const uploadRef = useLatest(syncUploadEvidence);

  const announce = useCallback((r: SchedulerResult) => {
    const synced = (r.queue?.synced ?? 0) + (r.evidence?.synced ?? 0);
    const conflicts = r.queue?.conflicts ?? 0;
    const dead = (r.queue?.dead ?? 0) + (r.evidence?.dead ?? 0);
    const failed = (r.queue?.failed ?? 0) + (r.evidence?.failed ?? 0);
    if (synced > 0) toast.success(`Synced ${synced} queued item(s)`);
    if (conflicts > 0)
      toast.error(
        `${conflicts} item(s) hit a server conflict — open the queue to resolve them.`,
      );
    if (dead > 0)
      toast.error(`${dead} item(s) rejected or parked — open the queue to review.`);
    else if (failed > 0 && r.forced)
      toast.error(`${failed} submission(s) failed — will retry with backoff.`);
  }, []);

  useEffect(() => {
    const refresh = () => setQueue(readQueue());
    void ensureOfflineReady().then(refresh);
    const off = subscribeQueue(refresh);
    const api: SyncApi = {
      reportIncident: (a) => apiRef.current.reportIncident(a),
      respondCorrectiveAction: (a) => apiRef.current.respondCorrectiveAction(a),
      acknowledgeEmergency: (a) => acknowledgeEmergency(a),
    };
    const scheduler = startSyncScheduler({
      api,
      upload: (a) => uploadRef.current(a),
      onResult: (r) => {
        announce(r);
        refresh();
      },
      onError: (e) =>
        toastError(e, { action: "sync your saved work in the background" }),
    });
    schedulerRef.current = scheduler;
    return () => {
      off();
      scheduler.dispose();
      schedulerRef.current = null;
    };
  }, [announce, apiRef, uploadRef]);

  const pendingCount = queue.filter((q) => q.status !== "done").length;

  const handleSignOut = async () => {
    setMobileNavOpen(false);
    if (!(await signOut())) return;
    navigate("/");
  };

  const handleSyncNow = async () => {
    spinSync();
    const scheduler = schedulerRef.current;
    if (!scheduler) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      toast.info("You're offline — queued items will send automatically once you reconnect");
      setQueue(readQueue());
      return;
    }
    setSyncing(true);
    try {
      const r = await scheduler.syncNow();
      refreshAllData();
      const synced = (r.queue?.synced ?? 0) + (r.evidence?.synced ?? 0);
      const failed = (r.queue?.failed ?? 0) + (r.evidence?.failed ?? 0);
      if (synced === 0 && failed === 0) {
        if (pendingCount === 0)
          toast.success("Up to date — queue is empty and data refreshed");
        else toast.info("Nothing ready to send right now — items stay queued");
      }
      setQueue(readQueue());
    } finally {
      setSyncing(false);
    }
  };

  const identity = `${orgRoleLabel(membership?.orgRole, "Company member")} · ${user?.operatorName ?? membership?.organizationName ?? "—"}`;

  return (
    <RequireOperator>
      <div className="min-h-dvh bg-background">
        <SessionGuard />
        {/* Accessibility: keyboard users skip the sidebar straight to content */}
        <a
          href="#main-content"
          onClick={sectionJump("main-content")}
          className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded-sm focus:border focus:border-border focus:bg-card focus:px-3 focus:py-1.5 focus:text-sm"
        >
          Skip to main content
        </a>
        <div className="mx-auto flex min-h-dvh w-full max-w-[1400px]">
          {/* Sidebar (≥md) */}
          <aside className="hidden w-60 shrink-0 flex-col border-r border-border bg-sidebar md:flex print:!hidden">
            <div className="flex items-center gap-2 border-b border-border px-4 py-5">
              <BrandMark className="size-6" />
              <div>
                <div className="display text-sm leading-tight">MineGuard</div>
                <div className="kicker text-[10px]">Operator access</div>
              </div>
              <span className="ml-auto stamp text-[9px] text-muted-foreground">V1.0</span>
            </div>
            <nav aria-label="Operator" className="flex-1 space-y-1 overflow-y-auto px-2 py-4">
              <OperatorNavLinks items={navItems} counts={rowCounts} />
            </nav>
            <div className="border-t border-border p-3">
              <div className="mb-2 px-2 text-[11px] leading-snug text-muted-foreground">
                <span className="font-medium text-foreground">{user?.email}</span>
                <br />
                {identity}
              </div>
              <ShareAppButton
                variant="ghost"
                className="w-full justify-start text-muted-foreground"
              />
              <Button
                variant="ghost"
                size="sm"
                className="w-full justify-start text-muted-foreground"
                onClick={() => void handleSignOut()}
              >
                <LogOut className="size-3.5" /> Sign out
              </Button>
              <div className="mt-2 border-t border-border pt-2">
                <NotificationBell side="top" align="start" />
              </div>
            </div>
          </aside>

          {/* Main column */}
          <div className="flex min-w-0 flex-1 flex-col">
            {/* Top bar — sticky and identical in structure to the staff portal
                and registry shells: it stays in view while the page scrolls. */}
            <header className="sticky top-0 z-20 border-b border-border bg-background/95 backdrop-blur print:hidden">
              <div className="flex items-center gap-3 px-4 py-3 md:px-6">
                <button
                  type="button"
                  onClick={() => setMobileNavOpen(true)}
                  className="relative rounded border border-border p-2 text-foreground transition-colors hover:bg-accent md:hidden"
                  aria-label="Open navigation menu"
                >
                  <Menu className="size-5" strokeWidth={1.5} />
                  {attentionTotal > 0 && (
                    <>
                      <span
                        aria-hidden="true"
                        className="absolute -right-1 -top-1 size-2.5 rounded-full border border-background bg-red-600"
                      />
                      <span className="sr-only">{badgeLabel(attentionTotal)}</span>
                    </>
                  )}
                </button>
                <Link to="/operate" className="display text-sm md:hidden">
                  MineGuard Liberia
                </Link>
                <p className="kicker hidden md:block">
                  {membership?.organizationName ?? "Operator portal"}
                </p>
                <div className="ml-auto flex items-center gap-2">
                  {/* Mobile-only bell: on ≥md the sidebar footer bell serves the
                      operator; below md the sidebar is hidden, so the
                      notification entry point must live in the header. */}
                  <div className="md:hidden">
                    <NotificationBell />
                  </div>
                  <QueueManagerButton
                    label={`Queue${pendingCount > 0 ? ` · ${pendingCount}` : ""}`}
                  />
                  {pendingCount > 0 ? (
                    <button
                      type="button"
                      onClick={() => void handleSyncNow()}
                      disabled={syncing}
                      className="flex items-center gap-1.5 rounded uppercase tracking-wide border border-destructive/40 bg-destructive/5 px-2.5 py-1.5 text-xs font-medium text-destructive transition-colors hover:bg-destructive/10"
                    >
                      <CloudOff className="size-3.5" />
                      {/* Keep the label compact on phones so the bell beside it
                          stays visible; full wording on ≥sm. */}
                      <span>
                        {pendingCount} queued
                        <span className="hidden sm:inline"> offline</span>
                      </span>
                      <span className="hidden sm:inline">
                        {syncing ? " — syncing…" : " — tap to sync"}
                      </span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void handleSyncNow()}
                      disabled={syncing}
                      aria-label="Refresh — sync queue and reload data"
                      title="Refresh — sync queue and reload data"
                      className="flex items-center gap-1.5 rounded uppercase tracking-wide border border-border px-2.5 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent"
                    >
                      <RefreshCw className={`size-3.5 ${syncSpin ? "animate-spin" : ""}`} />
                      {/* icon-only on phones: the full label overflowed 320px */}
                      <span className="hidden sm:inline">Queue synced</span>
                    </button>
                  )}
                </div>
              </div>
              <OfflineBanner variant="app" pending={pendingCount} />
            </header>

            <main id="main-content" tabIndex={-1} className="min-w-0 flex-1">
              {membership && membership.companyStatus !== "approved" && (
                <p role="status" className="mb-4 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm">
                  {membership.organizationName} is currently {membership.companyStatus.replace("_", " ")}.
                  Access to company records is paused by the Ministry; nothing has been deleted.
                </p>
              )}
              <EmergencyBanner basePath="/operate" />
              {/* Light path on a poor connection: reports are saved on the device
                  first and sent when the signal allows. */}
              <LightPathProvider
                value={{
                  label: "Report an incident",
                  to: "/operate/incidents",
                  hint: "Reports are saved on this device first and sent when your connection allows.",
                }}
              >
                <div className="px-4 pt-4 empty:hidden md:px-6"><CompanyLicenceNotice variant="banner" /></div>
                <GeneralPushBridge />
                <RouteBoundary>
                  <Outlet />
                </RouteBoundary>
              </LightPathProvider>
            </main>

            {/* Same footer as the Ministry portal: legal links, then the copyright line. */}
            <footer className="border-t border-border bg-muted px-4 py-4 text-[11px] text-muted-foreground md:px-8 print:hidden">
              <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-end">
                <LegalLinks />
              </div>
              <CopyrightLine className="mt-3" />
            </footer>
          </div>
        </div>

        {/* Mobile navigation drawer — slides in from the left, mirrors the
            desktop sidebar (same component as the staff portal and registry).
            Tapping a link navigates and slides it back. */}
        <Sheet open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
          <SheetContent side="left" instantClose className="w-72 bg-sidebar p-0 sm:max-w-[18rem]">
            <SheetHeader className="shrink-0 border-b border-border py-5 pr-14 pl-4 text-left">
              <SheetTitle className="flex items-center gap-2 text-sm">
                <BrandMark className="size-5" />
                <span className="display min-w-0 whitespace-nowrap">MineGuard Liberia</span>
                <span className="stamp ml-auto shrink-0 text-[9px] text-muted-foreground">V1.0</span>
              </SheetTitle>
              <SheetDescription className="truncate text-[11px]">
                {user?.email ?? ""}
                <br />
                {identity}
              </SheetDescription>
            </SheetHeader>
            <nav aria-label="Operator" className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2 py-4">
              <OperatorNavLinks
                items={navItems}
                counts={rowCounts}
                onNavigate={() => setMobileNavOpen(false)}
              />
            </nav>
            <div className="shrink-0 space-y-2 border-t border-border bg-sidebar p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
              <ShareAppButton
                variant="ghost"
                className="w-full justify-start text-muted-foreground"
              />
              <Button
                variant="ghost"
                size="sm"
                className="w-full justify-start text-muted-foreground"
                onClick={() => void handleSignOut()}
              >
                <LogOut className="size-3.5" /> Sign out
              </Button>
            </div>
          </SheetContent>
        </Sheet>
      </div>
    </RequireOperator>
  );
}
