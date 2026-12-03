import { TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { useCountyCheck } from "@/hooks/use-county-check";
import { describeCountyCheck } from "@/lib/county-position";

export function CountyPositionNotice({
  county,
  latitude,
  longitude,
  source,
  onUseCounty,
  confirmed,
  onConfirmChange,
}: {
  county: string;
  latitude: string;
  longitude: string;
  source?: string;
  /** Offered when the position lies in a different county (or the county is still empty). */
  onUseCounty?: (county: string) => void;
  confirmed?: boolean;
  onConfirmChange?: (v: boolean) => void;
}) {
  const state = useCountyCheck(county, latitude, longitude);
  const { check, holdingCounty } = state;
  if (!check) return null;

  // Pin first: a position but no county yet → suggest the county that holds it.
  if (!county) {
    if (!holdingCounty || !onUseCounty) return null;
    return (
      <p role="status" className="text-[11px] leading-relaxed text-muted-foreground">
        This position is in {holdingCounty} county.{" "}
        <Button type="button" variant="link" size="sm" className="h-auto p-0 text-[11px]" onClick={() => onUseCounty(holdingCounty)}>
          Use {holdingCounty}
        </Button>
      </p>
    );
  }

  const message = describeCountyCheck(county, check, source);
  if (!message) return null;
  const mismatch = check.status === "mismatch";
  return (
    <div
      role={mismatch ? "alert" : "status"}
      className={`rounded-sm border px-3 py-2 text-[11px] leading-relaxed ${
        mismatch ? "border-destructive/50 bg-destructive/5" : "border-border bg-muted/40"
      }`}
    >
      <p className="flex items-start gap-1.5">
        <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
        <span>{message}</span>
      </p>
      <div className="mt-1.5 flex flex-wrap items-center gap-3 pl-5">
        {holdingCounty && holdingCounty !== county && onUseCounty && (
          <Button type="button" variant="outline" size="sm" className="h-7 text-[11px]" onClick={() => onUseCounty(holdingCounty)}>
            Change county to {holdingCounty}
          </Button>
        )}
        {mismatch && onConfirmChange && (
          <label className="flex items-center gap-2">
            <Checkbox checked={!!confirmed} onCheckedChange={(v) => onConfirmChange(v === true)} />
            <span>I confirm this position is correct for {county}.</span>
          </label>
        )}
      </div>
    </div>
  );
}
