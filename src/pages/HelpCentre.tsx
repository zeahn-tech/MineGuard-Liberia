// ---------------------------------------------------------------------------
// HELP GUIDES — one page for the three shells (/portal/help, /registry/help, /operate/help). Role-based "How do I…?" answers from
// lib/help-guides.ts: no data, no network. Each guide opens in place and links to the screen it describes.
// ---------------------------------------------------------------------------
import { SearchInput } from "@/components/ui/search-input";
import { NoResults } from "@/components/NoResults";
import { guidesFor, searchGuides } from "@/lib/help-guides";
import { useState } from "react";
import { Link, useLocation } from "react-router";

export default function HelpCentre() {
  const path = useLocation().pathname;
  const operate = path.startsWith("/operate");
  const registry = path.startsWith("/registry");
  const [query, setQuery] = useState("");
  const shown = searchGuides(guidesFor(operate ? "company" : registry ? "registrar" : "ministry"), query);

  return (
    <div className={`min-w-0 space-y-4 ${operate ? "p-4 md:p-6" : ""}`}>
      <header>
        <p className="kicker">Help</p>
        <h1 className="display text-3xl">Help guides</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Short answers for {operate ? "your company's" : registry ? "company registry" : "Ministry"} work. Tap a question to open it.
        </p>
      </header>

      <SearchInput
        value={query}
        onValueChange={setQuery}
        placeholder="Search the guides"
        aria-label="Search the guides"
        maxLength={80}
      />

      {shown.length === 0 ? (
        <NoResults query={query} onClear={() => setQuery("")} hint="Try a single word such as incident, notice or team." />
      ) : (
        <ul className="space-y-2">
          {shown.map((g) => (
            <li key={g.id}>
              <details className="group rounded-md border bg-card p-3">
                <summary className="cursor-pointer list-none text-sm font-medium marker:content-none">{g.title}</summary>
                <div className="mt-3 space-y-3 text-sm">
                  {g.who && <p className="text-xs text-muted-foreground">Who can do this: {g.who}</p>}
                  <ol className="list-decimal space-y-1.5 pl-5">
                    {g.steps.map((s) => <li key={s}>{s}</li>)}
                  </ol>
                  <Link to={g.to} className="inline-block text-xs underline underline-offset-2">Open {g.menu}</Link>
                </div>
              </details>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
