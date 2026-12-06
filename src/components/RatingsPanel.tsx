import { useState } from "react";
import { api } from "@/lib/backend";
import { useQuery } from "@/lib/backend-react";
import { PageLoading } from "@/components/PageLoading";
import { Button } from "@/components/ui/button";
import {
  HELPFUL_PAGE_LABEL,
  RATING_KIND_LABEL,
  STAR_LABELS,
  changeSincePrevious,
  helpfulShare,
  type RatingGroup,
} from "@/lib/ratings";

const PERIODS = [
  { days: 30, label: "30 days" },
  { days: 90, label: "90 days" },
  { days: 365, label: "1 year" },
] as const;

const fmt = (ms: number) => new Date(ms).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });

/** Vertical bars, one per rating (1–5), height = share of the group's ratings. */
function Distribution({ g }: { g: RatingGroup }) {
  if (!g.distribution) return null;
  const max = Math.max(1, ...Object.values(g.distribution));
  return (
    <div role="img" aria-label={`Ratings from 1 to 5: ${([1, 2, 3, 4, 5] as const).map((n) => `${g.distribution![String(n) as "1"]} gave ${n}`).join(", ")}`} className="mt-3 flex h-24 items-end gap-2">
      {([1, 2, 3, 4, 5] as const).map((n) => {
        const c = g.distribution![String(n) as "1"];
        return (
          <div key={n} className="flex h-full flex-1 flex-col items-center justify-end gap-1">
            <span className="text-[11px] tabular-nums text-muted-foreground">{c}</span>
            <div className="w-full rounded-sm bg-foreground/70" style={{ height: `${Math.max(2, Math.round((c / max) * 100))}%` }} />
            <span className="text-[11px] text-muted-foreground">{n}</span>
          </div>
        );
      })}
    </div>
  );
}

/** Ministry reviewers: how people rate the service. A group with fewer ratings than the minimum shows its
 *  count only (the database withholds the rest), so a single person can never be picked out. These figures
 *  describe SERVICE QUALITY. They say nothing about any company and feed no risk score or enforcement. */
export function RatingsPanel() {
  const [days, setDays] = useState<number>(90);
  const summary = useQuery(api.records.ratingsSummary, { days });

  return (
    <section aria-labelledby="ratings-h" className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="kicker">Service quality</p>
          <h2 id="ratings-h" className="display text-xl">
            How people rate the service
          </h2>
        </div>
        <div className="flex gap-1" role="group" aria-label="Period">
          {PERIODS.map((p) => (
            <Button key={p.days} type="button" size="sm" variant={days === p.days ? "default" : "outline"} aria-pressed={days === p.days} onClick={() => setDays(p.days)}>
              {p.label}
            </Button>
          ))}
        </div>
      </div>

      {summary === undefined ? (
        <PageLoading label="ratings" />
      ) : (
        <>
          <div className="grid gap-3 md:grid-cols-3">
            {summary.groups.map((g) => {
              const change = changeSincePrevious(g);
              return (
                <article key={g.kind} className="paper p-4">
                  <h3 className="text-sm font-medium">{RATING_KIND_LABEL[g.kind]}</h3>
                  {g.suppressed ? (
                    <>
                      <p className="stat-figure mt-2 text-2xl">{g.count}</p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {g.count === 1 ? "rating" : "ratings"} so far. The average and spread are shown from {summary.minGroup} ratings, so no one person can be identified.
                      </p>
                    </>
                  ) : (
                    <>
                      <p className="stat-figure mt-2 text-3xl">
                        {g.average?.toFixed(1)} <span className="text-base text-muted-foreground">of 5</span>
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {g.count} ratings · {STAR_LABELS[Math.min(4, Math.max(0, Math.round(g.average ?? 1) - 1))]}
                      </p>
                      {change && <p className="mt-1 text-xs">{change}</p>}
                      <Distribution g={g} />
                    </>
                  )}
                </article>
              );
            })}
          </div>

          {summary.comments.length > 0 && (
            <div className="paper p-4">
              <h3 className="text-sm font-medium">Recent comments</h3>
              <p className="text-xs text-muted-foreground">Shown without any name. Plain text from the person.</p>
              <ul className="mt-3 space-y-3">
                {summary.comments.slice(0, 15).map((c, i) => (
                  <li key={`${c.at}-${i}`} className="border-t border-border pt-3 text-sm first:border-0 first:pt-0">
                    <p className="whitespace-pre-wrap break-words">{c.comment}</p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {c.score} of 5 · {RATING_KIND_LABEL[c.kind]} · {fmt(c.at)}
                    </p>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="paper p-4">
            <h3 className="text-sm font-medium">"Was this page helpful?"</h3>
            <p className="text-xs text-muted-foreground">Anonymous votes: indicative only, because they cannot be tied to a person.</p>
            {summary.helpful.length === 0 ? (
              <p className="mt-2 text-sm text-muted-foreground">No votes in this period.</p>
            ) : (
              <table className="mt-2 w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-muted-foreground">
                    <th scope="col" className="py-1 font-normal">Page</th>
                    <th scope="col" className="py-1 text-right font-normal">Yes</th>
                    <th scope="col" className="py-1 text-right font-normal">No</th>
                    <th scope="col" className="py-1 text-right font-normal">Helpful</th>
                  </tr>
                </thead>
                <tbody>
                  {summary.helpful.map((h) => (
                    <tr key={h.page} className="border-t border-border">
                      <th scope="row" className="py-1.5 text-left font-normal">{HELPFUL_PAGE_LABEL[h.page]}</th>
                      <td className="py-1.5 text-right tabular-nums">{h.helpful}</td>
                      <td className="py-1.5 text-right tabular-nums">{h.notHelpful}</td>
                      <td className="py-1.5 text-right tabular-nums">{helpfulShare(h) === null ? "—" : `${helpfulShare(h)}%`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}
    </section>
  );
}
