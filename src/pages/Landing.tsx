import { LegalLinks } from "@/components/LegalLayout";
import { CopyrightLine } from "@/components/CopyrightLine";
import { Link } from "react-router";
import { ApprovedStatistics } from "@/components/ApprovedStatistics";
import { useAuth } from "@/hooks/use-auth";
import { BrandMark } from "@/components/BrandMark";
import { Button } from "@/components/ui/button";
import { ShareAppButton } from "@/components/ShareAppDialog";
import { sectionJump } from "@/lib/utils";
import {
  ArrowRight,
  BellRing,
  Building2,
  CalendarClock,
  ChartColumn,
  ClipboardCheck,
  FileCheck2,
  HardHat,
  HeartPulse,
  Landmark,
  Leaf,
  Map,
  Megaphone,
  MessageSquareWarning,
  ScrollText,
  ShieldCheck,
  Siren,
  Users,
  WifiOff,
} from "lucide-react";

const MODULES = [
  { icon: Landmark, title: "Site Registry", desc: "A single authoritative ledger of mining sites with county, operator, mineral and lifecycle status." },
  { icon: FileCheck2, title: "Inspections & Corrective Actions", desc: "Configurable templates, GPS capture and an offline queue, followed through finding, corrective action and verification." },
  { icon: HeartPulse, title: "Incident Management", desc: "Fatalities, injuries, near misses and environmental events — documented, not dramatized." },
  { icon: Leaf, title: "Environmental Monitoring", desc: "Observations carry an explicit verification state: observed, measured, verified, unverified, alleged." },
  { icon: MessageSquareWarning, title: "Community Reporting", desc: "A public channel for concerns. Every report is triaged by a human; a report is never a verdict." },
  { icon: Megaphone, title: "Worker Voice", desc: "Workers raise safety and labour concerns to their company, or confidentially to the Ministry. Two separate channels." },
  { icon: Map, title: "National Map", desc: "Sites, incidents and observations on one map, with verified data kept visually distinct from reports." },
  { icon: Siren, title: "Emergency Alerts", desc: "A supplementary coordination aid for company teams. It does not replace sirens, radios or approved emergency procedures." },
  { icon: ChartColumn, title: "Safety Analytics", desc: "Company teams see incidents by severity, location and weekday, and compare against an anonymous national benchmark." },
  { icon: ClipboardCheck, title: "Job Safety Analysis", desc: "Company teams record hazards, controls and PPE before the work starts. A supervisor reviews each JSA, and the Ministry can see submitted ones in its oversight scope." },
  { icon: ShieldCheck, title: "Licence Oversight", desc: "The Ministry keeps a register of when each company's licence ends, with a warning 30 days ahead. Every change needs a reason and is audited." },
  { icon: BellRing, title: "Notices & Push Alerts", desc: "The Ministry can send one notice to company administrators. Opt-in push alerts carry no sensitive content; details stay inside the signed-in app." },
  { icon: CalendarClock, title: "Scheduled Exports", desc: "Schedule a recurring CSV export and download it from inside the app when it is ready. Email delivery is available once configured." },
  { icon: ScrollText, title: "Audit Log", desc: "Every consequential action is recorded: who, what, when. Append-only, reviewable." },
  { icon: WifiOff, title: "Offline Operations", desc: "Field submissions queue locally and sync with server-side dedupe. Nothing is silently lost." },
];

const AUDIENCES = [
  { icon: Users, title: "Communities and the public", desc: "Report a concern and follow it with a tracking code. Read Ministry-approved safety information. No account needed; an optional account lets you track your own reports and send feedback.", to: "/report", cta: "Report a concern" },
  { icon: HardHat, title: "Workers", desc: "Raise unsafe practices or labour concerns through Worker Voice, to your company or confidentially to the Ministry.", to: "/voice", cta: "Open Worker Voice" },
  { icon: Building2, title: "Company teams", desc: "Manage your sites, findings, corrective actions, incidents and team in one workspace. Join with an invitation.", to: "/auth", cta: "Company sign-in" },
  { icon: Landmark, title: "Ministry staff", desc: "Review reports, inspections and explainable risk indicators across counties, with a full audit trail.", to: "/auth", cta: "Staff sign-in" },
];

const NAV_LINKS = [
  { to: "/public", label: "Safety information" },
  { to: "/report", label: "Report a concern" },
  { to: "/voice", label: "Worker Voice" },
  { to: "/public/help", label: "Help" },
  { to: "/public/about", label: "About" },
];

export default function Landing() {
  const { isAuthenticated: signedIn, isGuest, isLoading } = useAuth();
  // A guest is an anonymous session: the landing page treats them as signed out so Staff sign-in stays reachable.
  const isAuthenticated = signedIn && !isGuest;

  return (
    <div className="min-h-screen bg-background paper-grain">
      {/* Masthead — sticky, like the portal, registry and operator top bars,
          so sign-in and the section links stay in reach while scrolling. */}
      <header className="sticky top-0 z-20 border-b border-foreground/80 bg-background/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-3 md:px-8">
          <div className="flex items-center gap-2">
            <BrandMark className="size-5" />
            <span className="display text-lg">MineGuard Liberia</span>
          </div>
          <nav className="hidden items-center gap-5 text-sm text-muted-foreground lg:flex">
            <a href="#audiences" onClick={sectionJump("audiences")} className="hover:text-foreground">Who it is for</a>
            <a href="#capabilities" onClick={sectionJump("capabilities")} className="hover:text-foreground">Capabilities</a>
            <a href="#principles" onClick={sectionJump("principles")} className="hover:text-foreground">Principles</a>
            <Link to="/public" className="hover:text-foreground">Safety information</Link>
            <Link to="/report" className="hover:text-foreground">Report a concern</Link>
            <Link to="/voice" className="hover:text-foreground">Worker Voice</Link>
            <Link to="/public/help" className="hover:text-foreground">Help</Link>
            <Link to="/public/about" className="hover:text-foreground">About</Link>
          </nav>
          <div className="flex items-center gap-2">
            <ShareAppButton variant="ghost" iconOnlyOnMobile />
            {!isLoading && isAuthenticated && (
              <Button asChild variant="outline" size="sm">
                <Link to="/portal">Open portal</Link>
              </Button>
            )}
            <Button asChild size="sm">
              <Link to={isAuthenticated ? "/portal" : "/auth"}>
                {isAuthenticated ? "Command Center" : "Staff sign-in"}
                <ArrowRight className="size-3.5" />
              </Link>
            </Button>
          </div>
        </div>
        {/* Double editorial rule */}
        <div className="mx-auto max-w-6xl px-4 md:px-8">
          <div className="border-t border-foreground/20" />
        </div>
        {/* Phones: the desktop nav is hidden, so the same links stay reachable as a scrolling row. */}
        <nav aria-label="Site sections" className="mx-auto flex max-w-6xl gap-4 overflow-x-auto px-4 py-2 text-sm text-muted-foreground lg:hidden">
          {NAV_LINKS.map((l) => (
            <Link key={l.to} to={l.to} className="shrink-0 whitespace-nowrap hover:text-foreground">{l.label}</Link>
          ))}
        </nav>
      </header>
      <main id="main-content">

      {/* Hero */}
      <section className="mx-auto max-w-6xl px-4 pb-14 pt-16 md:px-8 md:pt-24">
        <div className="max-w-3xl">
          <p className="kicker">National mining oversight · Government-ready architecture</p>
          <h1 className="display mt-4 text-4xl md:text-6xl">
            Mining oversight, engineered for evidence.
          </h1>
          <p className="mt-6 text-lg leading-relaxed text-muted-foreground">
            MineGuard Liberia is a unified platform for authorized personnel to register
            mining sites, document inspections and incidents, track corrective actions,
            monitor environmental conditions, and receive concerns from communities and
            workers — with every record attributable, time-stamped, and auditable.
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-3">
            <Button asChild size="lg">
              <Link to="/auth">
                Staff sign-in <ArrowRight className="size-4" />
              </Link>
            </Button>
            <Button asChild size="lg" variant="outline">
              <Link to="/report">Report a community concern</Link>
            </Button>
            <Button asChild size="lg" variant="ghost">
              <Link to="/voice">Worker Voice</Link>
            </Button>
          </div>
          <p className="mt-4 text-xs leading-relaxed text-muted-foreground">
            Designed for potential government adoption. This is not an official Government
            of Liberia system, and no government approval is claimed or implied.
          </p>
        </div>

        {/* Public statistics: only figures the Ministry approved for release (no live counts, no fake
            numbers). The strip disappears until a statistics set has been published. */}
        <div className="mt-14 border-y border-border empty:hidden">
          <ApprovedStatistics compact />
        </div>
      </section>

      {/* Who it is for */}
      <section id="audiences" className="mx-auto max-w-6xl scroll-mt-14 px-4 py-14 md:px-8">
        <div className="border-t-2 border-foreground/70 pt-3">
          <p className="kicker">Who it is for</p>
          <h2 className="display mt-2 text-3xl md:text-4xl">
            One platform, four ways in.
          </h2>
        </div>
        <div className="mt-10 grid gap-px overflow-hidden rounded-sm border border-border bg-border sm:grid-cols-2 lg:grid-cols-4">
          {AUDIENCES.map((a) => (
            <div key={a.title} className="flex flex-col bg-card p-6">
              <a.icon className="size-5" strokeWidth={1.5} />
              <h3 className="display mt-4 text-base">{a.title}</h3>
              <p className="mt-2 flex-1 text-sm leading-relaxed text-muted-foreground">{a.desc}</p>
              <Link to={a.to} className="mt-4 inline-flex items-center gap-1 text-sm underline underline-offset-4 hover:text-foreground">
                {a.cta} <ArrowRight className="size-3.5" />
              </Link>
            </div>
          ))}
        </div>
      </section>

      {/* Capabilities */}
      <section id="capabilities" className="mx-auto max-w-6xl scroll-mt-14 px-4 py-14 md:px-8">
        <div className="border-t-2 border-foreground/70 pt-3">
          <p className="kicker">Capabilities</p>
          <h2 className="display mt-2 text-3xl md:text-4xl">
            One platform, the full oversight chain.
          </h2>
        </div>
        <div className="mt-10 grid gap-px overflow-hidden rounded-sm border border-border bg-border sm:grid-cols-2 lg:grid-cols-3">
          {MODULES.map((m) => (
            <div key={m.title} className="bg-card p-6">
              <m.icon className="size-5" strokeWidth={1.5} />
              <h3 className="display mt-4 text-base">{m.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{m.desc}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Principles */}
      <section id="principles" className="mx-auto max-w-6xl scroll-mt-14 px-4 py-14 md:px-8">
        <div className="border-t-2 border-foreground/70 pt-3">
          <p className="kicker">Operating principles</p>
          <h2 className="display mt-2 text-3xl md:text-4xl">
            Trust is a design requirement.
          </h2>
        </div>
        <div className="mt-10 grid gap-8 md:grid-cols-3">
          {[
            {
              t: "Server-side authorization",
              d: "Access is derived from role, organization, and geographic scope on every request, and accounts with two-factor sign-in are enforced in the database. The interface never grants permission by hiding buttons.",
            },
            {
              t: "Data with provenance",
              d: "Records carry authorship, timestamps, and lifecycle status. History is corrected forward — important records are never silently deleted.",
            },
            {
              t: "Verification before assertion",
              d: "Environmental data distinguishes observed from measured, verified, unverified, and alleged. Community reports remain concerns until a human verifies them.",
            },
          ].map((p) => (
            <div key={p.t} className="border-t border-border pt-4">
              <h3 className="display text-lg">{p.t}</h3>
              <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{p.d}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Public reporting */}
      <section className="mx-auto max-w-6xl px-4 pb-14 md:px-8">
        <div className="border-y border-foreground/80">
          <div className="grid gap-8 p-8 md:grid-cols-2 md:p-12">
            <div>
              <p className="kicker">For communities</p>
              <h2 className="display mt-2 text-2xl md:text-3xl">
                See something? Report it — safely.
              </h2>
              <p className="mt-4 text-sm leading-relaxed text-muted-foreground">
                Community members can report suspected illegal mining, pollution, safety
                concerns, or land issues. You receive a tracking code and can follow the
                status. Reports are reviewed by authorized personnel; a report is a
                concern, never an automatic accusation.
              </p>
            </div>
            <div className="flex flex-col justify-center gap-3">
              <Button asChild>
                <Link to="/report">
                  Submit a report <ArrowRight className="size-4" />
                </Link>
              </Button>
              <Button asChild variant="outline">
                <Link to="/report/track">Track an existing report</Link>
              </Button>
            </div>
          </div>
        </div>
      </section>

      </main>
      <footer className="border-t border-border bg-muted">
        <div className="mx-auto flex max-w-6xl flex-col gap-2 px-4 py-8 text-xs text-muted-foreground md:flex-row md:items-center md:justify-between md:px-8">
          <span>
            MineGuard Liberia — v1.0 · Government-ready architecture, designed for
            potential government adoption.
          </span>
          <LegalLinks className="mt-3 md:mt-0 md:justify-end" />
        </div>
        <CopyrightLine className="px-4 pb-8 md:px-8" />
      </footer>
    </div>
  );
}

