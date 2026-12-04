import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { useMutation, useQuery } from "@/lib/backend-react";
import { api } from "@/lib/backend";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FieldError } from "@/components/ui/field";
import { toastError, toastSuccess } from "@/lib/feedback";
import { loadCountyShapes } from "@/lib/county-boundaries";
import type { CountyShape } from "@/lib/county-position";
import { pointsToPolygonGeoJson, polygonToPoints, validateOutline, type OutlinePoint } from "@/lib/outline";

const SiteOutlineMap = lazy(() => import("./SiteOutlineMap"));

/** Draw, adjust and save a site's outline (the approved mining area). Ministry administrators only (geo.write). */
export function SiteOutlineDialog(props: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  siteId: string;
  siteName: string;
  county: string;
  pin: OutlinePoint | null;
}) {
  const features = useQuery(api.mapFeatures);
  const existing = useMemo(() => {
    const b = features?.siteBoundaries?.find((x) => x.siteId === props.siteId);
    return b ? { points: polygonToPoints(b.geometryGeoJson), verified: b.geoVerified === true, source: b.source } : null;
  }, [features, props.siteId]);
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      {/* the body mounts only once the stored outline is known, so it can never open empty over an existing one */}
      {props.open &&
        (features === undefined ? (
          <DialogContent className="sm:max-w-2xl">
            <DialogHeader>
              <DialogTitle>Site outline</DialogTitle>
              <DialogDescription>Loading the stored outline…</DialogDescription>
            </DialogHeader>
            <Skeleton className="h-[40vh] w-full" />
          </DialogContent>
        ) : (
          <OutlineBody {...props} existing={existing} />
        ))}
    </Dialog>
  );
}

type Existing = { points: OutlinePoint[] | null; verified: boolean; source: string } | null;

function OutlineBody({
  existing,
  onOpenChange,
  siteId,
  siteName,
  county,
  pin,
}: {
  onOpenChange: (v: boolean) => void;
  siteId: string;
  siteName: string;
  county: string;
  pin: OutlinePoint | null;
  existing: Existing;
}) {
  const saveBoundary = useMutation(api.gis.saveSiteBoundary);

  const [points, setPoints] = useState<OutlinePoint[]>(() => existing?.points ?? []);
  const [verifyOn, setVerifyOn] = useState(false);
  const [source, setSource] = useState("");
  const [sourceError, setSourceError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [counties, setCounties] = useState<readonly CountyShape[]>([]);

  useEffect(() => {
    let alive = true;
    void loadCountyShapes().then((c) => alive && setCounties(c));
    return () => {
      alive = false;
    };
  }, []);

  const report = useMemo(() => validateOutline(points, { pin, county, counties }), [points, pin, county, counties]);
  const notEditable = existing && !existing.points; // stored as a MultiPolygon: not editable by clicking

  const save = async () => {
    if (report.errors.length > 0) return;
    if (verifyOn && !source.trim()) {
      setSourceError("Say what the outline was checked against, for example: traced on satellite imagery and confirmed with the operator.");
      return;
    }
    setSourceError(undefined);
    setSaving(true);
    try {
      await saveBoundary({
        siteId,
        geometryGeoJson: pointsToPolygonGeoJson(points),
        source: verifyOn ? source.trim() : "Drawn on the map by the Ministry",
        geoVerified: verifyOn,
      });
      toastSuccess({
        title: verifyOn ? "Outline saved and verified." : "Outline saved.",
        reassure: verifyOn
          ? "It is on the National map as a verified site outline."
          : "It is on the National map, shown as unverified until someone checks it.",
      });
      onOpenChange(false);
    } catch (e) {
      toastError(e, { action: "save the outline" });
    } finally {
      setSaving(false);
    }
  };

  return (
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{existing?.points ? "Edit site outline" : "Draw site outline"}</DialogTitle>
          <DialogDescription>
            {siteName}: click around the edge of the mining area to add points, in order. Drag a numbered point to move
            it. {pin ? "The red dot is the site's pin." : "This site has no pin yet; set its location first for a better start."}
          </DialogDescription>
        </DialogHeader>

        {notEditable ? (
          <p className="text-sm text-muted-foreground" role="note">
            This site's outline has several separate parts and cannot be edited by clicking. Load a replacement from the
            Boundaries page.
          </p>
        ) : (
          <>
            <Suspense fallback={<Skeleton className="h-[55vh] min-h-[320px] w-full" />}>
              <SiteOutlineMap points={points} onChange={setPoints} pin={pin} disabled={saving} />
            </Suspense>

            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="outline" size="sm" disabled={points.length === 0 || saving} onClick={() => setPoints(points.slice(0, -1))}>
                Undo last point
              </Button>
              <Button type="button" variant="outline" size="sm" disabled={points.length === 0 || saving} onClick={() => setPoints([])}>
                Clear
              </Button>
              <span className="text-xs text-muted-foreground" role="status">
                {points.length} point{points.length === 1 ? "" : "s"}
                {points.length >= 3 ? `, about ${report.areaKm2 < 1 ? report.areaKm2.toFixed(3) : report.areaKm2.toFixed(1)} km²` : ""}
              </span>
            </div>

            {points.length > 0 && report.errors.length > 0 && (
              <ul className="space-y-1 text-xs text-destructive" role="alert">
                {report.errors.map((m) => (
                  <li key={m}>{m}</li>
                ))}
              </ul>
            )}
            {report.warnings.length > 0 && report.errors.length === 0 && (
              <ul className="space-y-1 rounded-sm border border-border bg-muted/40 p-2 text-xs" role="status">
                {report.warnings.map((m) => (
                  <li key={m}>{m}</li>
                ))}
              </ul>
            )}

            <div className="space-y-2 border-t border-border pt-3">
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={verifyOn} onCheckedChange={(v) => setVerifyOn(v === true)} />
                <span>Mark this outline as verified</span>
              </label>
              {verifyOn && (
                <div className="space-y-1">
                  <Label htmlFor="outline-source">Verified against</Label>
                  <Input
                    id="outline-source"
                    value={source}
                    onChange={(e) => setSource(e.target.value)}
                    maxLength={200}
                    aria-invalid={!!sourceError}
                    placeholder="e.g. traced on satellite imagery and confirmed with the operator"
                  />
                  <FieldError>{sourceError}</FieldError>
                </div>
              )}
              {existing?.verified && (
                <p className="text-xs text-muted-foreground">
                  The stored outline is verified. Saving replaces it
                  {verifyOn ? "." : " and it becomes unverified until it is verified again."}
                </p>
              )}
            </div>
          </>
        )}

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            Cancel
          </Button>
          {!notEditable && (
            <Button type="button" onClick={() => void save()} disabled={saving || points.length < 3 || report.errors.length > 0}>
              {saving ? "Saving…" : "Save outline"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
  );
}
