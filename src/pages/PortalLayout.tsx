import { acknowledgeEmergency } from "@/lib/emergency";
import { SearchInput } from "@/components/ui/search-input";
import { useSpin } from "@/hooks/use-spin";
import { Siren,
  FlaskConical,
  BookOpen,
  CalendarClock,
  Mail,
  CircleHelp,
  ClipboardCheck,
} from "lucide-react";
import { LegalLinks } from "@/components/LegalLayout";
import { CopyrightLine } from "@/components/CopyrightLine";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { COUNTIES } from "@/lib/counties";
import type { Site } from "@/lib/types";
import { checkRoleAssignment } from "@/lib/role-assignment";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { useMutation, useQuery } from "@/lib/backend-react";
import { api, refreshAllData } from "@/lib/backend";
import { useLatest } from "@/lib/use-latest";
import { useAuth } from "@/hooks/use-auth";
import { BrandMark } from "@/components/BrandMark";
import { Button } from "@/components/ui/button";
import { sectionJump } from "@/lib/utils";
import NotificationBell from "@/components/NotificationBell";
import { GeneralPushBridge } from "@/components/notifications/GeneralPushBridge";
import { OfflineBanner } from "@/components/OfflineBanner";
import { LightPathProvider } from "@/components/PageLoading";
import { RouteBoundary } from "@/components/RouteBoundary";
import { useIntentLink, preloadSectionWhenIdle } from "@/lib/route-preload";
import { SessionGuard } from "@/components/SessionGuard";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  ClipboardList,
  CloudOff,
  Command,
  FileCheck2,
  HeartPulse,
  Loader2,
  Building2,
  Eye,
  MapPinPlus,
  UserRound,
  UsersRound,
  Landmark,
  BellRing,
  LayoutDashboard,
  Layers,
  Leaf,
  LogOut,
  Map,
  Menu,
  MessageSquareWarning,
  MessagesSquare,
  FileStack,
  Megaphone,
  RefreshCw,
  ScrollText,
  Scale,
  ShieldCheck,
  ShieldEllipsis,
  UserCog,
  Bug,
} from "lucide-react";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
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
import { toast } from "sonner";
import { toastError, toastSuccess } from "@/lib/feedback";
import {
  badgeLabel,
  formatBadge,
  staffRowCounts,
  type NavAttentionCounts,
} from "@/lib/nav-attention";

const NAV: { to: string; label: string; icon: typeof Map; adminOnly?: boolean; reviewerOnly?: boolean; developerOnly?: boolean; alsoActive?: string[] }[] = [
  { to: "/portal", label: "Command Center", icon: LayoutDashboard },
  { to: "/portal/sites", label: "Mining Sites", icon: Landmark },
  // The printable Summary Report is reached from Company Oversight; it keeps this row lit.
  { to: "/portal/licences", label: "Licence Expiry", icon: CalendarClock, reviewerOnly: true },
  { to: "/portal/exports", label: "Scheduled Exports", icon: Mail, reviewerOnly: true },
  { to: "/portal/oversight", label: "Company Oversight", icon: Eye, alsoActive: ["/portal/reports"] },
  { to: "/portal/map", label: "National Map", icon: Map },
  { to: "/portal/companies", label: "Companies", icon: Building2, adminOnly: true },
  { to: "/portal/notices", label: "Company Notices", icon: BellRing, adminOnly: true },
  { to: "/portal/site-requests", label: "Site Requests", icon: MapPinPlus, adminOnly: true },
  { to: "/portal/boundaries", label: "Map Boundaries", icon: Layers, adminOnly: true },
  { to: "/portal/inspections", label: "Field Inspections", icon: FileCheck2 },
  { to: "/portal/corrective-actions", label: "Corrective Actions", icon: ShieldCheck },
  { to: "/portal/incidents", label: "Incidents", icon: HeartPulse },
  { to: "/portal/emergency", label: "Emergency", icon: Siren },
  { to: "/portal/safety", label: "Safety Guidance", icon: BookOpen },
  { to: "/portal/jsa", label: "Job Safety Analysis", icon: ClipboardCheck },
  { to: "/portal/environment", label: "Environment", icon: Leaf },
  { to: "/portal/community", label: "Community Reports", icon: MessageSquareWarning },
  { to: "/portal/feedback", label: "Public Feedback", icon: MessagesSquare, reviewerOnly: true },
  { to: "/portal/content", label: "Public Content", icon: FileStack, reviewerOnly: true },
  { to: "/portal/voice-ministry", label: "Worker Reports", icon: Megaphone, reviewerOnly: true },
  { to: "/portal/audit", label: "Audit Log", icon: ScrollText },
  { to: "/portal/risk-config", label: "Risk Model", icon: Scale },
  { to: "/portal/templates", label: "Templates", icon: ClipboardList, adminOnly: true },
  { to: "/portal/profile", label: "My Profile", icon: UserRound },
  { to: "/portal/users", label: "Users", icon: UsersRound, adminOnly: true },
  { to: "/portal/security", label: "Account Security", icon: ShieldEllipsis },
  { to: "/portal/help", label: "Help Guides", icon: CircleHelp },
  { to: "/developer/test-data", label: "Test Data", icon: FlaskConical, developerOnly: true },
  { to: "/help/report", label: "Report a problem", icon: Bug },
];

/** Sentinel: the profile gate has not yet looked at any `user` value. */
const GATE_UNSET = Symbol("profile-gate-unset");

export default function PortalLayout() {
  const { user, signOut } = useAuth();
  const navigate = useNavigate();
  const [showProvision, setShowProvision] = useState(false);
  const [showProfile, setShowProfile] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [manualSpin, spinSync] = useSpin();
  const syncSpin = syncing || manualSpin;

  // Admin-only provisioning state
  const [targetEmail, setTargetEmail] = useState("");
  const [targetRole, setTargetRole] = useState<string>("inspector");
  const [targetScope, setTargetScope] = useState<string>("national");
  const [targetCounty, setTargetCounty] = useState("");
  const [targetSites, setTargetSites] = useState<string[]>([]);
  const [siteFilter, setSiteFilter] = useState("");
  const [provisioning, setProvisioning] = useState(false);
  const [provisionTried, setProvisionTried] = useState(false);

  const isAdmin = user?.role === "admin";

  // Warm the common pages while the browser is idle so a tab click never waits on a download.
  useEffect(() => preloadSectionWhenIdle("/portal"), []);

  // First-run provisioning: first admin can assign roles; seed available to staff.
  const seedData = useMutation(api.seed.seedIfEmpty);
  const provision = useMutation(api.stats.provisionByEmail);
  const syncCreateDraft = useMutation(api.inspections.createDraft);
  const syncUpdateDraft = useMutation(api.inspections.updateDraft);
  const syncSubmit = useMutation(api.inspections.submit);
  const syncReportIncident = useMutation(api.records.reportIncident);
  const syncReportObservation = useMutation(api.records.reportObservation);
  const syncRespondCa = useMutation(api.inspections.respondCorrectiveAction);
  const syncUploadEvidence = useMutation(api.evidence.upload);
  const syncApi = useMemo(
    () => ({
      createDraft: syncCreateDraft,
      updateDraft: syncUpdateDraft,
      submit: syncSubmit,
      reportIncident: syncReportIncident,
      reportObservation: syncReportObservation,
      respondCorrectiveAction: syncRespondCa,
    }),
    [syncCreateDraft, syncUpdateDraft, syncSubmit, syncReportIncident, syncReportObservation, syncRespondCa],
  );

  // Profile completion gate: EVERY signed-in user must complete a profile
  // (not just staff) — the first email account to do so becomes the platform
  // administrator via the server-side bootstrap. Without this, a fresh
  // install could never create its first admin.
  // Derived on the render that first sees a new `user` (React's "adjust state
  // while rendering" pattern) — same once-per-user-change semantics as the
  // effect it replaces, without an extra commit + re-render.
  const [gateUser, setGateUser] = useState<typeof user | typeof GATE_UNSET>(GATE_UNSET);
  if (user !== gateUser) {
    setGateUser(user);
    if (user && user.profileComplete !== true) setShowProfile(true);
  }

  // NOTE (§20 structural split): operators no longer pass through here at
  // all — RequireStaff bounces them to /operate before this layout renders.
  // The old conditional-nav and root-redirect logic is gone.

  // Offline queue state (OFF-1/3): the scheduler owns startup / visibility /
  // online triggers, backoff timing and single-flight; this effect only
  // mirrors the durable queue into the header badge.
  const schedulerRef = useRef<SyncScheduler | null>(null);
  const apiRef = useLatest(syncApi);
  const uploadRef = useLatest(syncUploadEvidence);

  const announce = useCallback((r: SchedulerResult) => {
    const synced = (r.queue?.synced ?? 0) + (r.evidence?.synced ?? 0);
    const conflicts = r.queue?.conflicts ?? 0;
    const dead = (r.queue?.dead ?? 0) + (r.evidence?.dead ?? 0);
    const failed = (r.queue?.failed ?? 0) + (r.evidence?.failed ?? 0);
    if (synced > 0)
      toast.success(`Synced ${synced} queued item(s)`);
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
    // Proxy through the ref so a fresh useMutation identity never restarts
    // the scheduler (the scheduler must outlive renders).
    const api: SyncApi = {
      createDraft: (a) => apiRef.current.createDraft(a),
      updateDraft: (a) => apiRef.current.updateDraft(a),
      submit: (a) => apiRef.current.submit(a),
      reportIncident: (a) => apiRef.current.reportIncident(a),
      reportObservation: (a) => apiRef.current.reportObservation(a),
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
      // Refresh doubles as "re-read what's on screen": pull fresh server data
      // for whichever screen is open, not just flush the offline queue.
      refreshAllData();
      // Success/failure toasts come from announce() via onResult; this
      // branch only narrates the "nothing left to send" case.
      const synced = (r.queue?.synced ?? 0) + (r.evidence?.synced ?? 0);
      const failed = (r.queue?.failed ?? 0) + (r.evidence?.failed ?? 0);
      if (synced === 0 && failed === 0) {
        if (readQueue().filter((q) => q.status !== "done").length === 0)
          toast.success("Up to date — queue is empty and data refreshed");
        else
          toast.info("Nothing ready to send right now — items stay queued");
      }
      setQueue(readQueue());
    } finally {
      setSyncing(false);
    }
  };

  const pendingItems = useMemo(() => queue.filter((q) => q.status !== "done"), [queue]);

  const handleSeed = async () => {
    // Production builds carry no demo seeding (doc 14 deploy checklist item 4):
    // the button is not rendered and the path is refused here as defense in
    // depth — synthetic records must never enter a production tenant.
    if (import.meta.env.VITE_MINEGUARD_ENV === "production") {
      toast.error("Demo seeding is disabled in production deployments.");
      return;
    }
    try {
      const result = await seedData({});
      if (result?.seeded) toast.success("Demo data seeded (synthetic records)");
      else toast.info("Database already contains data — seed skipped");
    } catch (e) {
      toastError(e, { action: "load the demo data" });
    }
  };

  const roleCheck = checkRoleAssignment({
    email: targetEmail, role: targetRole, scope: targetScope, county: targetCounty, siteIds: targetSites, selfEmail: user?.email,
  });
  const pickingSites = showProvision && roleCheck.scope === "site";
  const siteRows = useQuery(api.sites.list, pickingSites ? undefined : "skip") as Site[] | undefined;
  const visibleSites = (siteRows ?? []).filter((s) => {
    const q = siteFilter.trim().toLowerCase();
    return !q || `${s.name} ${s.code} ${s.county}`.toLowerCase().includes(q);
  });
  const closeProvision = (open: boolean) => {
    if (provisioning) return;
    setShowProvision(open);
    if (!open) {
      setTargetEmail("");
      setTargetRole("inspector");
      setTargetScope("national");
      setTargetCounty("");
      setTargetSites([]);
      setSiteFilter("");
      setProvisionTried(false);
    }
  };

  const handleProvision = async () => {
    if (provisioning) return;
    setProvisionTried(true);
    if (!roleCheck.ok) return;
    setProvisioning(true);
    try {
      await provision({
        email: roleCheck.email,
        // Company people (operators) join by invitation from their company, never through
        // this dialog: it assigns GOVERNMENT roles only.
        role: targetRole as "admin" | "supervisor" | "inspector" | "registrar",
        // a registrar is always national (the database enforces it too)
        scope: roleCheck.scope,
        county: roleCheck.county,
        siteIds: roleCheck.siteIds,
      });
      toastSuccess({ title: `Role assigned to ${roleCheck.email}.`, reassure: "The assignment is recorded in the audit log." });
      setProvisioning(false);
      closeProvision(false);
    } catch (e) {
      setProvisioning(false);
      toastError(e, { action: "assign that role" });
    }
  };

  // hides the entry only; the database decides who may use the screen
  const isDeveloper = useQuery(api.help.isDeveloper);
  const navItems = NAV.filter(
    (i) => (!i.adminOnly || user?.role === "admin") && (!i.reviewerOnly || user?.role === "admin" || user?.role === "supervisor")
      && (!i.developerOnly || isDeveloper === true),
  );

  // "Needs attention" counts for the menu rows (migration 0092) — live, scoped by the caller's own access.
  const attentionQ = useQuery(api.navAttention.counts) as NavAttentionCounts | undefined;
  // New problem reports (developers only) show on "Report a problem"; they come from the bell's notifications.
  const bellQ = useQuery(api.records.listNotifications) as ReadonlyArray<{ kind?: string; read?: boolean }> | undefined;
  const rowCounts = useMemo(
    () => staffRowCounts(attentionQ, bellQ, navItems.map((i) => i.to)),
    [attentionQ, bellQ, navItems],
  );
  const attentionTotal = Object.values(rowCounts).reduce((a, b) => a + b, 0);

  return (
    <div className="min-h-screen bg-background">
      <SessionGuard />
      {/* Accessibility: keyboard users skip the sidebar straight to content */}
      <a
        href="#main-content"
        onClick={sectionJump("main-content")}
        className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded-sm focus:border focus:border-border focus:bg-card focus:px-3 focus:py-1.5 focus:text-sm"
      >
        Skip to main content
      </a>
      <div className="mx-auto flex min-h-screen w-full max-w-[1400px]">
        {/* Sidebar */}
        <aside className="hidden w-60 shrink-0 flex-col border-r border-border bg-sidebar md:flex print:!hidden">
          <div className="flex items-center gap-2 border-b border-border px-4 py-5">
            <BrandMark className="size-6" />
            {/* Same wordmark treatment as the landing page and the mobile drawer. */}
            <span className="display min-w-0 text-sm whitespace-nowrap">MineGuard Liberia</span>
            <span className="ml-auto shrink-0 stamp text-[9px] text-muted-foreground">V1.0</span>
          </div>
          <nav className="flex-1 space-y-1 overflow-y-auto px-2 py-4">
            <NavLinks items={navItems} counts={rowCounts} />
          </nav>
          <div className="border-t border-border p-3">
            <div className="mb-2 px-2 text-[11px] leading-snug text-muted-foreground">
              <span className="font-medium text-foreground">{user?.email}</span>
              <br />
              {user?.role ?? "unassigned"} · {user?.scope ?? "—"}
            </div>
            {user && user.profileComplete !== true && (
              <Button
                variant="outline"
                size="sm"
                className="mb-2 w-full justify-start"
                onClick={() => setShowProfile(true)}
              >
                <FileCheck2 className="size-3.5" /> Complete profile
              </Button>
            )}
            {isAdmin && (
              <Button
                variant="outline"
                size="sm"
                className="mb-2 w-full justify-start"
                onClick={() => setShowProvision(true)}
              >
                <UserCog className="size-3.5" /> Assign roles
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              className="w-full justify-start text-muted-foreground"
              onClick={async () => {
                if (!(await signOut())) return;
                navigate("/");
              }}
            >
              <LogOut className="size-3.5" /> Sign out
            </Button>
            <div className="mt-2 border-t border-border pt-2">
              <NotificationBell side="top" align="start" />
            </div>
          </div>
        </aside>

        {/* Main */}
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-20 border-b border-border bg-background/95 backdrop-blur print:hidden">
            <div className="flex items-center gap-3 px-4 py-3 md:px-6">
              <button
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
              <Link to="/portal" className="display text-sm md:hidden">
                MineGuard Liberia
              </Link>
              <div className="ml-auto flex items-center gap-2">
                {/* Mobile-only bell: on ≥md the sidebar footer bell serves
                    staff/admins; below md the sidebar is hidden, so the
                    notification entry point must live in the header. */}
                <div className="md:hidden">
                  <NotificationBell />
                </div>
                <QueueManagerButton
                  label={`Queue${pendingItems.length > 0 ? ` · ${pendingItems.length}` : ""}`}
                />
                {pendingItems.length > 0 ? (
                  <button
                    onClick={handleSyncNow}
                    disabled={syncing}
                    className="flex items-center gap-1.5 rounded uppercase tracking-wide border border-destructive/40 bg-destructive/5 px-2.5 py-1.5 text-xs font-medium text-destructive transition-colors hover:bg-destructive/10"
                  >
                    <CloudOff className="size-3.5" />
                    {/* Keep the label compact on phones so the bell beside it
                        stays visible; full wording on ≥sm. */}
                    <span>
                      {pendingItems.length} queued
                      <span className="hidden sm:inline"> offline</span>
                    </span>
                    <span className="hidden sm:inline">
                      {syncing ? " — syncing…" : " — tap to sync"}
                    </span>
                  </button>
                ) : (
                  <button
                    onClick={handleSyncNow}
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
            <OfflineBanner variant="app" pending={pendingItems.length} />
          </header>
          <main id="main-content" tabIndex={-1} className="min-w-0 flex-1 px-4 py-6 md:px-8 md:py-8">
            {/* The light path a loading screen offers on a poor connection:
                incident reports are saved on the device first, so they work
                however weak the signal is. */}
            <LightPathProvider
              value={{
                label: "Report an incident",
                to: "/portal/incidents",
                hint: "Reports are saved on this device first and sent when your connection allows.",
              }}
            >
              <GeneralPushBridge />
              <RouteBoundary>
                <Outlet />
              </RouteBoundary>
            </LightPathProvider>
          </main>

          <footer className="border-t border-border bg-muted px-4 py-4 text-[11px] text-muted-foreground md:px-8">
            <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-end">
              <LegalLinks />
            </div>
            <CopyrightLine className="mt-3" />
          </footer>
        </div>
      </div>

      {/* Profile completion dialog. The ✕ (and Escape/backdrop) now dismiss
          it — unassigned accounts can still browse the portal, and the
          "Complete profile" button in the sidebar/drawer reopens this dialog. */}
      <Dialog open={showProfile} onOpenChange={setShowProfile}>
        <DialogContent className="paper">
          <DialogHeader>
            <DialogTitle>Complete your staff profile</DialogTitle>
            <DialogDescription>
              Your job title and organization. Your role and access scope are assigned by a
              program administrator.
            </DialogDescription>
          </DialogHeader>
          <ProfileForm onDone={() => setShowProfile(false)} />
        </DialogContent>
      </Dialog>

      {/* Mobile navigation drawer — slides in from the left, mirrors the
          desktop sidebar. Tapping a link navigates and slides it back. */}
      <Sheet open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
        <SheetContent
          side="left"
          instantClose
          className="w-72 bg-sidebar p-0 sm:max-w-[18rem]"
        >
          <SheetHeader className="shrink-0 border-b border-border py-5 pr-14 pl-4 text-left">
            <SheetTitle className="flex items-center gap-2 text-sm">
              <BrandMark className="size-5" />
              {/* Same wordmark treatment as the landing page: serif, bold, mixed case. */}
              <span className="display min-w-0 whitespace-nowrap">MineGuard Liberia</span>
              <span className="stamp ml-auto shrink-0 text-[9px] text-muted-foreground">
                V1.0
              </span>
            </SheetTitle>
            <SheetDescription className="truncate text-[11px]">
              {user?.email ?? ""}
              <br />
              {user?.role ?? "unassigned"} · {user?.scope ?? "—"}
            </SheetDescription>
          </SheetHeader>
          <nav className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2 py-4">
            <NavLinks
              items={navItems}
              counts={rowCounts}
              onNavigate={() => setMobileNavOpen(false)}
            />
          </nav>
          <div className="shrink-0 space-y-2 border-t border-border bg-sidebar p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
            {user && user.profileComplete !== true && (
              <Button
                variant="outline"
                size="sm"
                className="w-full justify-start"
                onClick={() => {
                  setMobileNavOpen(false);
                  setShowProfile(true);
                }}
              >
                <FileCheck2 className="size-3.5" /> Complete profile
              </Button>
            )}
            {isAdmin && (
              <Button
                variant="outline"
                size="sm"
                className="w-full justify-start"
                onClick={() => {
                  setMobileNavOpen(false);
                  setShowProvision(true);
                }}
              >
                <UserCog className="size-3.5" /> Assign roles
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              className="w-full justify-start text-muted-foreground"
              onClick={async () => {
                setMobileNavOpen(false);
                if (!(await signOut())) return;
                navigate("/");
              }}
            >
              <LogOut className="size-3.5" /> Sign out
            </Button>
          </div>
        </SheetContent>
      </Sheet>

      {/* Admin provisioning dialog */}
      <Dialog open={showProvision} onOpenChange={closeProvision}>
        <DialogContent className="paper">
          <DialogHeader>
            <DialogTitle>Assign platform role</DialogTitle>
            <DialogDescription>
              Server-side authorization is derived from this assignment. All changes are
              audit logged.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="prov-email">User email</Label>
              <Input
                id="prov-email"
                type="email"
                inputMode="email"
                autoComplete="off"
                autoCapitalize="none"
                value={targetEmail}
                onChange={(e) => setTargetEmail(e.target.value)}
                placeholder="officer@example.gov"
                aria-invalid={provisionTried && !!roleCheck.problems.email}
              />
              {provisionTried && roleCheck.problems.email && <p className="text-xs text-destructive">{roleCheck.problems.email}</p>}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="min-w-0 space-y-1.5">
                <Label>Role</Label>
                <Select
                  value={targetRole}
                  onValueChange={(v) => {
                    setTargetRole(v);
                    if (v === "registrar") setTargetScope("national");
                  }}
                >
                  <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="admin">Admin</SelectItem>
                    <SelectItem value="supervisor">Supervisor</SelectItem>
                    <SelectItem value="inspector">Inspector</SelectItem>
                    <SelectItem value="registrar">Company registrar</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="min-w-0 space-y-1.5">
                <Label>Scope</Label>
                <Select value={roleCheck.scope} onValueChange={setTargetScope} disabled={targetRole === "registrar" || targetRole === "admin"}>
                  <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="national">National</SelectItem>
                    <SelectItem value="county">County</SelectItem>
                    <SelectItem value="site">Site</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            {targetRole === "registrar" && (
              <p className="rounded-md border bg-muted/40 p-3 text-xs leading-relaxed text-muted-foreground">
                A company registrar authorizes companies and appoints their first administrator. It has
                no access to sites, incidents, inspections, audit records or any company&apos;s workforce,
                and it is always national. Anyone currently in a company is removed from it.
              </p>
            )}
            {roleCheck.scope === "county" && (
              <div className="space-y-1.5">
                <Label>County</Label>
                <Select value={targetCounty} onValueChange={setTargetCounty}>
                  <SelectTrigger className="w-full" aria-invalid={provisionTried && !!roleCheck.problems.county}>
                    <SelectValue placeholder="Choose the county" />
                  </SelectTrigger>
                  <SelectContent>
                    {COUNTIES.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
                  </SelectContent>
                </Select>
                {provisionTried && roleCheck.problems.county && <p className="text-xs text-destructive">{roleCheck.problems.county}</p>}
              </div>
            )}
            {pickingSites && (
              <div className="space-y-1.5">
                <Label htmlFor="prov-site-filter">Sites this person covers ({targetSites.length} chosen)</Label>
                <SearchInput id="prov-site-filter" value={siteFilter} onValueChange={setSiteFilter} placeholder="Search by name, code or county" />
                <div className="max-h-48 overflow-y-auto rounded-md border border-border">
                  {siteRows === undefined && <div role="status" className="flex items-center gap-2 p-3 text-xs text-muted-foreground"><Loader2 className="size-3 animate-spin" aria-hidden="true" />Loading sites</div>}
                  {siteRows !== undefined && visibleSites.length === 0 && <p className="p-3 text-xs text-muted-foreground">No sites match.</p>}
                  {visibleSites.map((s) => {
                    const on = targetSites.includes(s._id);
                    return (
                      <label key={s._id} className="flex cursor-pointer items-start gap-2 border-b border-border/60 px-3 py-2 text-sm last:border-b-0">
                        <input
                          type="checkbox"
                          className="mt-1"
                          checked={on}
                          onChange={() => setTargetSites((cur) => (on ? cur.filter((x) => x !== s._id) : [...cur, s._id]))}
                        />
                        <span>{s.name}<span className="block text-xs text-muted-foreground">{s.code} · {s.county}</span></span>
                      </label>
                    );
                  })}
                </div>
                {provisionTried && roleCheck.problems.sites && <p className="text-xs text-destructive">{roleCheck.problems.sites}</p>}
              </div>
            )}
            {roleCheck.problems.self && <p className="rounded-md border border-destructive/40 p-3 text-xs text-destructive">{roleCheck.problems.self}</p>}
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={provisioning} onClick={() => closeProvision(false)}>
              Cancel
            </Button>
            <Button onClick={handleProvision} disabled={!targetEmail.trim() || provisioning || !!roleCheck.problems.self}>
              {provisioning ? "Assigning…" : "Assign role"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Dev seed — admin only, non-production builds only (doc 14 item 4) */}
      {isAdmin && import.meta.env.VITE_MINEGUARD_ENV !== "production" && (
        <SeedButton onSeed={handleSeed} />
      )}
    </div>
  );
}

// Shared navigation list: rendered in the desktop sidebar and the mobile
// drawer so both surfaces always show the same tabs.
function NavLinks({
  items,
  counts,
  onNavigate,
}: {
  items: typeof NAV;
  /** Waiting-item counts per row; a row with none shows no badge. */
  counts?: Readonly<Record<string, number>>;
  onNavigate?: () => void;
}) {
  const intentLink = useIntentLink(onNavigate);
  const { pathname } = useLocation();
  return (
    <>
      {items.map((item) => (
        <NavLink
          key={item.to}
          to={item.to}
          end={item.to === "/portal"}
          {...intentLink(item.to)}
          className={({ isActive }) =>
            `flex items-center gap-2.5 rounded-sm px-3 py-2 text-sm transition-colors ${
              isActive || !!item.alsoActive?.some((p) => pathname === p || pathname.startsWith(`${p}/`))
                ? "bg-accent font-medium text-accent-foreground"
                : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"
            }`
          }
        >
          <item.icon className="size-4" strokeWidth={1.5} />
          <span className="min-w-0 flex-1 truncate">{item.label}</span>
          <NavBadge count={counts?.[item.to] ?? 0} />
        </NavLink>
      ))}
    </>
  );
}

/** The red count pill at the right edge of a menu row: hidden at 0, "99+" when large. White on red, regular weight. */
function NavBadge({ count }: { count: number }) {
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

function SeedButton({ onSeed }: { onSeed: () => void }) {
  return (
    <button
      onClick={onSeed}
      className="fixed bottom-4 right-4 z-30 flex items-center gap-1.5 rounded uppercase tracking-wide border border-border bg-card px-3 py-2 text-xs text-muted-foreground shadow-sm transition-colors hover:bg-accent"
    >
      <Command className="size-3.5" /> Load demo data
    </button>
  );
}

function ProfileForm({ onDone }: { onDone: () => void }) {
  const [jobTitle, setJobTitle] = useState("");
  const [organization, setOrganization] = useState("");
  const [saving, setSaving] = useState(false);
  const complete = useMutation(api.stats.completeProfile);

  const save = async () => {
    if (saving) return;
    setSaving(true);
    try {
      await complete({
        jobTitle: jobTitle || "Field Officer",
        organization: organization || "MineGuard Program",
      });
      toast.success("Profile saved");
      onDone();
    } catch (e) {
      // Normalized via backendError(), but belt-and-braces: a non-Error
      // rejection (plain PostgREST object, network failure, …) stringifies as
      // "[object Object]" — never show that to the user.
      const raw = e instanceof Error ? e.message : String(e);
      const msg = !raw || raw === "[object Object]" ? "" : raw;
      const friendly =
        msg === "FORBIDDEN"
          ? "You don't have permission to complete this profile. Contact a program administrator."
          : msg === "UNAUTHENTICATED"
            ? "Your session has expired — please sign in again."
            : msg.startsWith("Your account has no profile row")
              ? msg
              : msg.includes("row-level security") || msg.includes("42501")
                ? "Server rejected the profile update (permission boundary)."
                : msg.includes("UNREGISTERED_USER")
                  ? "Your account has no profile row yet — reload the page and try again."
                  : msg.includes("GUEST_ACCOUNT")
                    ? "Guest accounts cannot complete a staff profile. Sign up with an email account."
                    : msg || "Failed to save profile — please try again.";
      toast.error(friendly);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <Label htmlFor="pf-title">Job title</Label>
        <Input id="pf-title" value={jobTitle} onChange={(e) => setJobTitle(e.target.value)} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="pf-org">Organization</Label>
        <Input id="pf-org" value={organization} onChange={(e) => setOrganization(e.target.value)} />
      </div>
      <Button className="w-full" onClick={save} disabled={saving}>
        {saving ? (
          <>
            <Loader2 className="size-4 animate-spin" /> Saving…
          </>
        ) : (
          "Save profile"
        )}
      </Button>
    </div>
  );
}


