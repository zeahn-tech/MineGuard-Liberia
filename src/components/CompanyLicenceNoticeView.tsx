// ---------------------------------------------------------------------------
// COMPANY LICENCE NOTICE (migration 0067) — read-only, for the company administrator. Tells the company whether the Ministry has
// its licence number on record and, if not, how long it may still request new sites. No controls: only the Ministry's registrar
// records a licence number and only the Ministry sets the grace date.
// ---------------------------------------------------------------------------
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { CompanyLicenceStatus } from "@/lib/backend";
import { companyLicenceNotice } from "@/lib/licence-grace";
import { AlertTriangle, CheckCircle2, Info } from "lucide-react";

const TONE: Record<string, string> = {
  ok: "border-border bg-muted/40",
  info: "border-sky-500/40 bg-sky-500/10",
  warning: "border-amber-500/50 bg-amber-500/10",
  blocked: "border-destructive/40 bg-destructive/10",
};

export function CompanyLicenceNoticeView({
  status,
  variant,
}: {
  /** undefined = loading, null = not a company administrator (nothing shown) */
  status: CompanyLicenceStatus | null | undefined;
  /** banner: only when action is needed (shown on every operator page); card: always (company page) */
  variant: "banner" | "card";
}) {
  if (!status) return null;
  const n = companyLicenceNotice(status);
  if (variant === "banner" && n.tone === "ok") return null;
  const Icon = n.tone === "ok" ? CheckCircle2 : n.tone === "info" ? Info : AlertTriangle;
  if (variant === "card") {
    return (
      <Card data-testid="company-licence-card">
        <CardHeader><CardTitle className="text-base">Licence number</CardTitle></CardHeader>
        <CardContent className="space-y-2 text-sm">
          <p className="font-medium">{n.title}</p>
          <p className="text-muted-foreground">{n.message}</p>
        </CardContent>
      </Card>
    );
  }
  return (
    <div role={n.tone === "blocked" || n.tone === "warning" ? "alert" : "status"} data-testid="company-licence-banner"
      className={`mb-4 flex min-w-0 gap-3 rounded-md border p-3 text-sm ${TONE[n.tone]}`}>
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <div className="min-w-0">
        <p className="font-medium">{n.title}</p>
        <p className="mt-0.5 break-words text-muted-foreground">{n.message}</p>
      </div>
    </div>
  );
}
