import { PublicHeader } from "@/components/PublicHeader";
import { CopyrightLine } from "@/components/CopyrightLine";
import {
  LEGAL_DOCS,
  LEGAL_PRODUCT,
  LEGAL_UPDATED,
  LEGAL_VERSION,
  formatLegalDate,
  legalContactEmail,
} from "@/lib/legal";
import { reopenConsent } from "@/lib/consent";
import { ArrowLeft } from "lucide-react";
import { useEffect, type ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router";

export type LegalSection = { id: string; title: string; body: ReactNode };

/** One consistent legal navigation, identical everywhere: two centred rows.
 *  Row 1: Terms of Use | Privacy Policy | Cookie Policy |
 *  Row 2: Help | About | Cookie settings
 *  Font size is inherited from the surrounding footer text (unchanged). */
export function LegalLinks({ className = "" }: { className?: string }) {
  const item = "underline-offset-4 hover:text-foreground hover:underline";
  const sep = (
    <span aria-hidden="true" className="text-border">
      |
    </span>
  );
  const row = "flex flex-wrap items-center justify-center gap-x-3";
  return (
    <nav
      aria-label="Legal"
      className={`flex flex-col items-center justify-center gap-y-1 text-center ${className}`}
    >
      <div className={row}>
        {LEGAL_DOCS.map((d) => (
          <span key={d.to} className="inline-flex items-center gap-3">
            <Link to={d.to} className={item}>
              {d.label}
            </Link>
            {sep}
          </span>
        ))}
      </div>
      <div className={row}>
        <Link to="/public/help" className={item}>
          Help
        </Link>
        {sep}
        <Link to="/public/about" className={item}>
          About
        </Link>
        {sep}
        <button type="button" onClick={reopenConsent} className={item}>
          Cookie settings
        </button>
      </div>
    </nav>
  );
}

/** Tab-style switcher between the legal documents, shown on each one. */
function LegalTabs() {
  const { pathname } = useLocation();
  return (
    <nav aria-label="Legal documents" className="mt-6 flex flex-nowrap gap-1 overflow-x-auto border-b border-border">
      {LEGAL_DOCS.map((d) => {
        const current = pathname === d.to;
        return (
          <Link
            key={d.to}
            to={d.to}
            aria-current={current ? "page" : undefined}
            className={`-mb-px min-h-9 shrink-0 whitespace-nowrap border-b-2 px-2 py-2 text-sm sm:px-3 ${
              current
                ? "border-foreground font-medium text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground"
            }`}
          >
            {d.label}
          </Link>
        );
      })}
    </nav>
  );
}

/** "email the program office at x" — or, when no address is configured, a
 *  pointer to the program office that provides access (never an invented one). */
export function ContactLine() {
  const email = legalContactEmail();
  return email ? (
    <>
      email the program office at{" "}
      <a className="underline underline-offset-4" href={`mailto:${email}`}>
        {email}
      </a>
    </>
  ) : (
    <>contact the MineGuard Liberia program office (the administrators who provide access to the platform)</>
  );
}

export function P({ children }: { children: ReactNode }) {
  return <p className="text-sm leading-relaxed text-foreground/90">{children}</p>;
}

export function UL({ children }: { children: ReactNode }) {
  return <ul className="list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-foreground/90 marker:text-muted-foreground">{children}</ul>;
}

export function Sub({ children }: { children: ReactNode }) {
  return <h3 className="pt-1 text-sm font-semibold">{children}</h3>;
}

/** Shared page shell for the Terms of Use and the Privacy Policy. */
export function LegalLayout({
  kicker,
  title,
  intro,
  sections,
}: {
  kicker: string;
  title: string;
  intro: ReactNode;
  sections: LegalSection[];
}) {
  const navigate = useNavigate();

  useEffect(() => {
    const previous = document.title;
    document.title = `${title} — ${LEGAL_PRODUCT}`;
    window.scrollTo(0, 0);
    return () => {
      document.title = previous;
    };
  }, [title]);

  // The app uses hash routing, so "#section" links would be read as routes:
  // scroll programmatically instead.
  const jump = (id: string) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "start" });
    el.focus({ preventScroll: true });
  };

  return (
    <div className="min-h-screen min-w-0 bg-background paper-grain">
      <PublicHeader width="3xl">
        <button
          type="button"
          onClick={() => (window.history.length > 1 ? navigate(-1) : navigate("/"))}
          className="inline-flex min-h-9 shrink-0 items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-4" aria-hidden="true" /> Back
        </button>
      </PublicHeader>

      <main className="mx-auto max-w-3xl min-w-0 px-4 py-10 md:px-8">
        <LegalTabs />
        <p className="kicker mt-8">{kicker}</p>
        <h1 className="display mt-2 text-3xl break-words md:text-4xl">{title}</h1>
        <p className="mt-2 text-xs text-muted-foreground">
          Version {LEGAL_VERSION} · Effective {formatLegalDate(LEGAL_UPDATED)}
        </p>
        <div className="mt-5 space-y-3">{intro}</div>

        <nav aria-label={`${title} contents`} className="paper mt-8 p-4">
          <p className="kicker mb-2">Contents</p>
          <ol className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
            {sections.map((s, i) => (
              <li key={s.id} className="min-w-0">
                <button
                  type="button"
                  onClick={() => jump(s.id)}
                  className="min-h-7 w-full text-left text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                >
                  {i + 1}. {s.title}
                </button>
              </li>
            ))}
          </ol>
        </nav>

        <div className="mt-10 space-y-10">
          {sections.map((s, i) => (
            <section key={s.id} aria-labelledby={`${s.id}-h`} className="min-w-0">
              <h2
                id={s.id}
                tabIndex={-1}
                className="display scroll-mt-6 border-b border-border pb-2 text-xl break-words outline-none"
              >
                <span id={`${s.id}-h`}>
                  {i + 1}. {s.title}
                </span>
              </h2>
              <div className="mt-4 space-y-3 break-words">{s.body}</div>
            </section>
          ))}
        </div>

        <footer className="mt-14 border-t border-border pt-6 text-xs text-muted-foreground">
          <LegalLinks />
          <p className="mt-3">
            {LEGAL_PRODUCT} · Terms, Privacy and Cookie Policy version {LEGAL_VERSION}, effective{" "}
            {formatLegalDate(LEGAL_UPDATED)}. Not an official Government of Liberia system;
            designed for potential government adoption.
          </p>
          <p className="mt-2">
            <Link to="/" className="underline underline-offset-4 hover:text-foreground">
              Home
            </Link>
          </p>
          <CopyrightLine className="mt-6" />
        </footer>
      </main>
    </div>
  );
}

