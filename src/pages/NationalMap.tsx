import { CollapsibleNote } from "@/components/CollapsibleNote";
import { RefreshCw } from "lucide-react";
import { useSpin } from "@/hooks/use-spin";
import { toast } from "sonner";
import { memo, useCallback, useEffect, useMemo, useState } from "react";
import {
  MapContainer,
  Marker,
  Popup,
  GeoJSON,
  LayerGroup,
  useMap,
  useMapEvents,
} from "react-leaflet";
import L from "leaflet";
import "leaflet/dist/leaflet.css";

import { Link } from "react-router";
import { useQuery } from "@/lib/backend-react";
import {
  STATUS_META,
  STATUS_ORDER,
  ageText,
  computeSiteStatuses,
  type SiteStatusKey,
  type SiteStatusRow,
} from "@/lib/site-status";
import { api, refreshMapFeatures } from "@/lib/backend";
import { Button } from "@/components/ui/button";
import type { AdminBoundary, GeoLayer, GeoVerificationLevel, MapFeature, SiteBoundary } from "@/lib/types";
import {
  LIBERIA_CENTER,
  NO_FILTERS,
  VERIFICATION_LABEL,
  applyFilters,
  boundaryStyle,
  adminShownForCounties,
  buildLegend,
  clusterPoints,
  countiesIn,
  countyOfBoundary,
  countyShapesOf,
  withPositionChecks,
  parseBoundaryGeometry,
  provenanceLine,
  styleFor,
  symbolSvg,
  type ClusterOrPoint,
  type MapFilters,
} from "@/lib/gis";
import { satelliteTileConfig } from "@/lib/map-tiles";
import { ConsentTileLayer, MapStyleToggle, MapTilesNotice, type MapStyle } from "@/components/ConsentTileLayer";
import { NoResults } from "@/components/NoResults";
import { suggestQuery, vocabularyOf } from "@/lib/did-you-mean";

const LEVELS: GeoVerificationLevel[] = ["verified", "unverified", "reported"];

// Records of a site are drawn AT the site's position, so markers share a point. They are nested instead of
// hidden behind each other: the site is the largest symbol and sits at the bottom, records on it are smaller,
// and the risk indicator is the smallest, in the centre (z-index offsets below keep that order).
const LAYER_MARKER_SIZE: Record<GeoLayer, number> = {
  sites: 30,
  site_boundaries: 24,
  admin_boundaries: 24,
  incidents: 24,
  inspections: 24,
  observations: 24,
  community_reports: 24,
  risk_indicators: 18,
};
const LAYER_Z_OFFSET: Partial<Record<GeoLayer, number>> = { sites: 0, risk_indicators: 2000 };
const zOffsetFor = (layer: GeoLayer) => LAYER_Z_OFFSET[layer] ?? 1000;

/** A site's registry status when it is not simply "active": a letter on its marker. */
const REGISTRY_TAG: Record<string, string> = { suspended: "S", pending_verification: "P", closed: "C" };

function markerIcon(item: ClusterOrPoint, halo = false): L.DivIcon {
  const f = item.feature;
  const style = styleFor(f.layer, item.level);
  const size = item.cluster ? 34 : LAYER_MARKER_SIZE[f.layer];
  const tag =
    !item.cluster && f.layer === "sites"
      ? f.positionCheck === "mismatch"
        ? "!"
        : f.status
          ? REGISTRY_TAG[f.status]
          : undefined
      : undefined;
  return L.divIcon({
    className: "mg-gis-marker",
    html: symbolSvg(style, size, item.cluster ? item.count : undefined, halo, tag),
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
  });
}

// ---------------------------------------------------------------------------
// BOUNDARY LAYERS — drawn without stalling the phone.
//
// The national map carries ~150 administrative outlines. Three things made opening it slow on a low-end
// phone (a ~220 ms task right after the page appeared):
//  1. every outline was parsed AND validated again on every render of the page (zoom, toggle, search...);
//  2. all of them were created in one go;
//  3. each became its own SVG element tree.
// Now each stored outline is parsed once, they are added a few at a time so the map and its markers show
// first, and the map draws vector shapes on a canvas (see preferCanvas on the MapContainer).
// ---------------------------------------------------------------------------
type BoundaryGeometry = ReturnType<typeof parseBoundaryGeometry>;
const PARSED_BOUNDARIES = new Map<string, BoundaryGeometry>();
function parsedBoundary(stored: string): BoundaryGeometry {
  let g = PARSED_BOUNDARIES.get(stored);
  if (g === undefined) {
    g = parseBoundaryGeometry(stored);
    PARSED_BOUNDARIES.set(stored, g);
  }
  return g;
}

const BOUNDARY_BATCH = 20;

const BoundaryLayers = memo(function BoundaryLayers({
  admin,
  site,
}: {
  admin: AdminBoundary[];
  site: SiteBoundary[];
}) {
  const total = admin.length + site.length;
  const [drawn, setDrawn] = useState(BOUNDARY_BATCH);
  useEffect(() => {
    if (drawn >= total) return;
    const t = window.setTimeout(() => setDrawn((n) => Math.min(n + BOUNDARY_BATCH, total)), 16);
    return () => window.clearTimeout(t);
  }, [drawn, total]);

  // Administrative areas first, then site outlines: later layers sit on top, so site outlines stay above the
  // county shapes and keep receiving clicks (one canvas serves every outline).
  const adminNow = admin.slice(0, drawn);
  const siteNow = site.slice(0, Math.max(0, drawn - admin.length));
  return (
    <>
      {adminNow.map((b) => {
        const geom = parsedBoundary(b.geometryGeoJson);
        if (!geom) return null;
        return (
          <GeoJSON
            key={`${b._id}:${b.geoVerified}`}
            data={geom}
            style={boundaryStyle("admin_boundaries", b.geoVerified, b.level === "national")}
          >
            <Popup>
              <strong>{b.name}</strong> ({b.level})
              <br />
              {b.geoVerified ? "Verified boundary" : "Unverified boundary"} · source: {b.source}
            </Popup>
          </GeoJSON>
        );
      })}
      {siteNow.map((b) => {
        const geom = parsedBoundary(b.geometryGeoJson);
        if (!geom) return null;
        return (
          <GeoJSON
            key={`${b._id}:${b.geoVerified}`}
            data={geom}
            style={boundaryStyle("site_boundaries", b.geoVerified)}
          >
            <Popup>
              Site outline — {b.geoVerified ? "verified" : "unverified"} · source: {b.source}
            </Popup>
          </GeoJSON>
        );
      })}
    </>
  );
});

/** Child of MapContainer: reports the zoom to the parent (clustering is
 *  zoom-aware) and flies to a feature chosen from the side index. */
function MapBridge({
  onZoom,
  target,
}: {
  onZoom: (z: number) => void;
  target: { lat: number; lng: number } | null;
}) {
  const map = useMap();
  useMapEvents({ zoomend: () => onZoom(map.getZoom()) });
  useEffect(() => {
    if (target) map.flyTo([target.lat, target.lng], Math.max(map.getZoom(), 11), { duration: 0.8 });
  }, [target, map]);
  return null;
}

export default function NationalMap() {
  const data = useQuery(api.mapFeatures);
  const satellite = useMemo(() => satelliteTileConfig(), []);
  const [mapStyle, setMapStyle] = useState<MapStyle>("streets");
  const loading = data === undefined;
  const [mapSpin, spinMap] = useSpin();
  const layers = useMemo(() => data?.layers ?? [], [data]);
  const excluded = useMemo(() => data?.excluded ?? {}, [data]);
  const failedLayers = useMemo(() => data?.failedLayers ?? [], [data]);
  const adminBoundaries = useMemo(() => data?.adminBoundaries ?? [], [data]);
  // Sites whose stored county check is missing are checked here against the loaded county outlines.
  const countyShapes = useMemo(() => countyShapesOf(adminBoundaries), [adminBoundaries]);
  const features = useMemo(() => withPositionChecks(data?.features ?? [], countyShapes), [data, countyShapes]);
  const siteBoundaries = useMemo(() => data?.siteBoundaries ?? [], [data]);
  const siteRegistry = useMemo(() => data?.siteRegistry ?? {}, [data]);

  // Toggles are OVERRIDES on top of each layer's default, so layers that
  // arrive after first render get their defaults (no empty initial state).
  const [overrides, setOverrides] = useState<Partial<Record<GeoLayer, boolean>>>({});
  const visibleLayers = useMemo(
    () =>
      Object.fromEntries(layers.map((l) => [l.id, overrides[l.id] ?? l.defaultVisible])) as Record<
        GeoLayer,
        boolean
      >,
    [layers, overrides],
  );
  const toggleLayer = useCallback(
    (id: GeoLayer, current: boolean) => setOverrides((p) => ({ ...p, [id]: !current })),
    [],
  );

  // Per-site status (Phase 1). Same RLS-scoped feed and documented rules as
  // the dashboard's site status board; never a "safe" state.
  const statusFeed = useQuery(api.stats.siteStatusFeed);
  const statusBySite = useMemo(() => {
    const m = new Map<string, SiteStatusRow>();
    if (statusFeed)
      for (const r of computeSiteStatuses(statusFeed, {
        now: statusFeed.loadedAt,
        periodMs: null,
      }))
        m.set(r.site.id, r);
    return m;
  }, [statusFeed]);
  const [statusFilter, setStatusFilter] = useState<SiteStatusKey[]>([]);
  // Registry status of the SITE itself (not freshness): closed sites are off by default; pending ones can be hidden.
  const [registryShown, setRegistryShown] = useState<string[]>(["active", "pending_verification", "suspended"]);
  const toggleRegistry = (k: string) =>
    setRegistryShown((cur) => (cur.includes(k) ? cur.filter((x) => x !== k) : [...cur, k]));
  const toggleStatus = (k: SiteStatusKey) =>
    setStatusFilter((cur) => (cur.includes(k) ? cur.filter((x) => x !== k) : [...cur, k]));

  const [filters, setFilters] = useState<MapFilters>(NO_FILTERS);
  const [zoom, setZoom] = useState(7);
  const [focus, setFocus] = useState<{ id: string; lat: number; lng: number } | null>(null);

  const counties = useMemo(() => countiesIn(features), [features]);

  // "Sites shown" governs a site AND everything drawn at it (incidents, inspections, observations, risk
  // indicators) and its outline: hiding suspended sites must not leave their records floating on the map.
  const siteShown = useCallback(
    (siteId?: string) => {
      if (!siteId) return true;
      const st = siteRegistry[siteId]?.status;
      return !st || registryShown.includes(st);
    },
    [siteRegistry, registryShown],
  );

  const visibleFeatures = useMemo(
    () =>
      applyFilters(
        features.filter((f) => visibleLayers[f.layer] && siteShown(f.siteId)),
        filters,
      ).filter(
        (f) => {
          if (statusFilter.length === 0) return true;
          // An active status filter shows site-linked records only.
          const st = f.siteId ? statusBySite.get(f.siteId)?.status : undefined;
          return st !== undefined && statusFilter.includes(st);
        },
      ),
    [features, visibleLayers, filters, statusFilter, statusBySite, siteShown],
  );

  const items = useMemo(() => {
    const byLayer = new Map<GeoLayer, MapFeature[]>();
    for (const f of visibleFeatures) {
      const list = byLayer.get(f.layer);
      if (list) list.push(f);
      else byLayer.set(f.layer, [f]);
    }
    const out: { layer: GeoLayer; items: ClusterOrPoint[] }[] = [];
    for (const [layer, list] of byLayer) {
      const cfg = layers.find((l) => l.id === layer);
      out.push({ layer, items: clusterPoints(list, zoom, !!cfg?.supportsClustering) });
    }
    return out;
  }, [visibleFeatures, layers, zoom]);

  const levelAllowed = useCallback(
    (verified: boolean) =>
      !filters.levels.length || filters.levels.includes(verified ? "verified" : "unverified"),
    [filters.levels],
  );
  const shownSiteBoundaries = useMemo(
    () =>
      visibleLayers.site_boundaries
        ? siteBoundaries.filter(
            (b) =>
              levelAllowed(b.geoVerified) &&
              siteShown(b.siteId) &&
              (!filters.counties.length || filters.counties.includes(siteRegistry[b.siteId]?.county ?? "")),
          )
        : [],
    [siteBoundaries, visibleLayers, filters.counties, siteRegistry, siteShown, levelAllowed],
  );
  // Which county a district lies in is worked out once, and only while a county filter is on.
  const countyFilterOn = filters.counties.length > 0;
  const districtCounty = useMemo(() => {
    const m = new Map<string, string | null>();
    if (!countyFilterOn) return m;
    for (const b of adminBoundaries)
      if (b.level === "district" || b.level === "community") m.set(b._id, countyOfBoundary(b, adminBoundaries, countyShapes));
    return m;
  }, [countyFilterOn, adminBoundaries, countyShapes]);
  const countyOf = useCallback((b: AdminBoundary) => districtCounty.get(b._id) ?? null, [districtCounty]);
  const shownAdminBoundaries = useMemo(
    () =>
      visibleLayers.admin_boundaries
        ? adminBoundaries.filter(
            (b) => levelAllowed(b.geoVerified) && adminShownForCounties(b, filters.counties, countyOf),
          )
        : [],
    [adminBoundaries, visibleLayers, filters.counties, levelAllowed, countyOf],
  );

  const legend = useMemo(
    () =>
      buildLegend(
        layers,
        visibleFeatures,
        { admin: shownAdminBoundaries, site: shownSiteBoundaries },
        visibleLayers,
      ),
    [layers, visibleFeatures, shownAdminBoundaries, shownSiteBoundaries, visibleLayers],
  );

  // Credit for the boundary data actually on screen (CC BY and similar licences
  // require it): the distinct `source` of every boundary currently drawn.
  const boundarySources = useMemo(
    () =>
      [...new Set([...shownAdminBoundaries, ...shownSiteBoundaries].map((b) => b.source.trim()))]
        .filter(Boolean)
        .sort(),
    [shownAdminBoundaries, shownSiteBoundaries],
  );

  // Records loaded per layer (before toggles/filters) — shown on each toggle
  // so an empty layer is visibly empty rather than a button that "does nothing".
  const layerCounts = useMemo(() => {
    const counts: Partial<Record<GeoLayer, number>> = {
      admin_boundaries: adminBoundaries.length,
      site_boundaries: siteBoundaries.length,
    };
    for (const f of features) counts[f.layer] = (counts[f.layer] ?? 0) + 1;
    return counts;
  }, [features, adminBoundaries, siteBoundaries]);
  // Public reports without GPS are normal (location is optional for the public), so they are not counted as a
  // problem: the banner lists only what staff can fix; reports get one neutral line of their own.
  const publicNoLocation = excluded.community_reports ?? 0;
  const excludedTotal = Object.entries(excluded).reduce(
    (a, [layer, n]) => (layer === "community_reports" ? a : a + (n ?? 0)),
    0,
  );
  // Sites the caller may see but that have no usable position, by registry status (so a "(0)" chip is not
  // mistaken for "no such sites").
  const unplacedByStatus = useMemo(() => {
    const placed = new Set(features.filter((f) => f.layer === "sites").map((f) => f.id));
    const m: Record<string, number> = {};
    for (const [id, s] of Object.entries(siteRegistry))
      if (!placed.has(id)) m[s.status] = (m[s.status] ?? 0) + 1;
    return m;
  }, [features, siteRegistry]);
  const hasTaggedSites = visibleFeatures.some(
    (f) => f.layer === "sites" && !!f.status && REGISTRY_TAG[f.status] !== undefined,
  );
  const hasNestedLayers = visibleFeatures.some((f) => f.layer !== "sites");
  const hasMismatch = visibleFeatures.some((f) => f.layer === "sites" && f.positionCheck === "mismatch");

  const mismatchCount = visibleFeatures.filter((f) => f.layer === "sites" && f.positionCheck === "mismatch").length;
  const unverifiedCount = visibleFeatures.filter((f) => f.verification !== "verified").length;
  const hasBoundaryData = adminBoundaries.length > 0 || siteBoundaries.length > 0;

  const searchResults = useMemo(() => {
    const rank = (f: MapFeature) => (f.verification === "verified" ? 1 : 0);
    return [...visibleFeatures].sort((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label));
  }, [visibleFeatures]);

  // "Did you mean": words from every loaded feature label, and a corrected search
  // only when it would really return something under the current layers/filters.
  const searchVocabulary = useMemo(() => vocabularyOf(features.map((f) => f.label)), [features]);
  const textSuggestion = useMemo(() => {
    if (!filters.text.trim() || searchResults.length > 0) return null;
    const fixed = suggestQuery(filters.text, searchVocabulary);
    if (!fixed) return null;
    const hits = applyFilters(
      features.filter((f) => visibleLayers[f.layer]),
      { ...filters, text: fixed },
    );
    return hits.length > 0 ? fixed : null;
  }, [filters, searchResults.length, searchVocabulary, features, visibleLayers]);

  const toggleCounty = (c: string) =>
    setFilters((p) => ({
      ...p,
      counties: p.counties.includes(c) ? p.counties.filter((x) => x !== c) : [...p.counties, c],
    }));
  const toggleLevel = (l: GeoVerificationLevel) =>
    setFilters((p) => ({
      ...p,
      levels: p.levels.includes(l) ? p.levels.filter((x) => x !== l) : [...p.levels, l],
    }));

  return (
    <div className="space-y-4">
      <header>
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="kicker">GIS</p>
            <h1 className="display text-3xl">National map</h1>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              spinMap();
              if (typeof navigator !== "undefined" && navigator.onLine === false) {
                toast.info("You're offline — showing the last loaded map data");
                return;
              }
              refreshMapFeatures();
              toast.success("Refreshing map data…");
            }}
            title="Re-read sites, boundaries and records now"
          >
            <RefreshCw className={`size-4 ${mapSpin ? "animate-spin" : ""}`} /> Refresh
          </Button>
        </div>
        <CollapsibleNote summary="How to read this map">
          <p>
            Only records you are authorized to see are shown. Verified positions are drawn solid;
            unverified positions are dashed and pale; unvetted public reports are dotted and hollow.
            {!hasBoundaryData &&
              " No authoritative boundary dataset has been loaded yet, so the map shows point records only."}
          </p>
        </CollapsibleNote>
      </header>

      {failedLayers.length > 0 && (
        <p role="alert" className="rounded-sm border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs leading-relaxed">
          <strong>Could not load:</strong>{" "}
          {failedLayers.map((l) => layers.find((x) => x.id === l)?.label ?? l).join(", ")}. A zero on those layers
          means unknown, not none. Press Refresh to try again.
        </p>
      )}

      {excludedTotal > 0 && (
        <div role="status" className="rounded-sm border border-border bg-muted/40 px-3 py-2 text-xs leading-relaxed">
          <p>
            <strong>{excludedTotal}</strong> record{excludedTotal === 1 ? "" : "s"} you can see{" "}
            {excludedTotal === 1 ? "is" : "are"} not on the map:
          </p>
          <ul className="mt-1 list-disc space-y-0.5 pl-4">
            {Object.entries(excluded)
              .filter(([layer, n]) => layer !== "community_reports" && (n ?? 0) > 0)
              .map(([layer, n]) => (
                <li key={layer}>
                  <strong>{layers.find((l) => l.id === layer)?.label ?? layer}: {n}</strong> — {EXCLUDED_REASON[layer] ?? "no usable position."}
                </li>
              ))}
          </ul>
          {(excluded.sites ?? 0) > 0 && (
            <p className="mt-1">
              Liberia is west of the prime meridian, so longitudes are negative (for example −9.43, not 9.43).
              Correct a site&apos;s coordinates on the Sites page.
            </p>
          )}
        </div>
      )}

      {publicNoLocation > 0 && (
        <p role="status" className="text-xs leading-relaxed text-muted-foreground">
          {publicNoLocation} public report{publicNoLocation === 1 ? " has" : "s have"} no location and{" "}
          {publicNoLocation === 1 ? "is" : "are"} not shown here. See{" "}
          <Link to="/portal/community" className="underline">
            Community Reports
          </Link>
          .
        </p>
      )}

      <div className="space-y-2 border-b border-border pb-3">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Map layers">
          {layers.map((cfg) => {
            const on = visibleLayers[cfg.id];
            const count = layerCounts[cfg.id] ?? 0;
            const unplaced = excluded[cfg.id] ?? 0;
            const failed = failedLayers.includes(cfg.id);
            return (
              <button
                key={cfg.id}
                type="button"
                aria-pressed={on}
                className={`layer-toggle rounded uppercase tracking-wide border px-3 py-1 text-xs transition ${
                  on ? "bg-background border-border shadow-sm" : "border-dashed border-border bg-transparent text-muted-foreground hover:bg-accent"
                }`}
                onClick={() => toggleLayer(cfg.id, on)}
                title={
                  failed
                    ? "This layer could not be loaded. Press Refresh to try again."
                    : unplaced > 0
                    ? cfg.id === "community_reports"
                      ? `${count} shown on the map; ${unplaced} public report${unplaced === 1 ? " has" : "s have"} no location.`
                      : `${count} shown on the map; ${unplaced} more cannot be placed (see the note above the map).`
                    : count === 0 && !loading
                      ? "No records loaded for this layer yet"
                      : undefined
                }
              >
                {cfg.label}
                {!loading && (
                  <span className="ml-1.5 text-muted-foreground">
                    ({failed ? "not loaded" : unplaced > 0 ? `${count} of ${count + unplaced}` : count})
                  </span>
                )}
              </button>
            );
          })}
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs" role="group" aria-label="Position verification filter">
          <span className="text-muted-foreground">Position:</span>
          {/* The "unvetted public report" level can only match community reports, so it is offered only once at least one has a
              position on the map (or while it is still selected, so it can always be switched off). */}
          {LEVELS.filter((l) => l !== "reported" || (layerCounts.community_reports ?? 0) > 0 || filters.levels.includes("reported")).map((l) => (
            <button
              key={l}
              type="button"
              aria-pressed={filters.levels.includes(l)}
              onClick={() => toggleLevel(l)}
              className={`rounded uppercase tracking-wide border px-2.5 py-0.5 ${
                filters.levels.includes(l) ? "bg-accent border-ring" : "border-border opacity-70 hover:opacity-100"
              }`}
            >
              {VERIFICATION_LABEL[l]}
            </button>
          ))}
          {counties.length > 0 && <span className="ml-2 text-muted-foreground">County:</span>}
          {counties.map((c) => (
            <button
              key={c}
              type="button"
              aria-pressed={filters.counties.includes(c)}
              onClick={() => toggleCounty(c)}
              className={`rounded uppercase tracking-wide border px-2.5 py-0.5 ${
                filters.counties.includes(c) ? "bg-accent border-ring" : "border-border opacity-70 hover:opacity-100"
              }`}
            >
              {c}
            </button>
          ))}
          {(filters.counties.length > 0 || filters.levels.length > 0 || statusFilter.length > 0) && (
            <button
              type="button"
              className="underline"
              onClick={() => {
                setFilters(NO_FILTERS);
                setStatusFilter([]);
              }}
            >
              Clear filters
            </button>
          )}
        </div>
        {(features.some((f) => f.layer === "sites") || Object.keys(siteRegistry).length > 0) && (
          <div className="flex flex-wrap items-center gap-2 text-xs" role="group" aria-label="Site registration filter">
            <span className="text-muted-foreground">Sites shown:</span>
            {REGISTRY_STATUSES.map(([k, label]) => {
              const n = features.filter((f) => f.layer === "sites" && f.status === k).length;
              const unplaced = unplacedByStatus[k] ?? 0;
              return (
                <button
                  key={k}
                  type="button"
                  aria-pressed={registryShown.includes(k)}
                  onClick={() => toggleRegistry(k)}
                  className={`rounded uppercase tracking-wide border px-2.5 py-0.5 ${
                    registryShown.includes(k) ? "bg-accent border-ring" : "border-border opacity-70 hover:opacity-100"
                  }`}
                >
                  {label} ({n}
                  {unplaced > 0 ? ` +${unplaced} not placed` : ""})
                </button>
              );
            })}
            {mismatchCount > 0 && (
              <span className="text-destructive" role="status">
                {mismatchCount} shown site{mismatchCount === 1 ? "" : "s"} where the position is outside the registered county.
              </span>
            )}
          </div>
        )}
        {statusBySite.size > 0 && (
          <div className="flex flex-wrap items-center gap-2 text-xs" role="group" aria-label="Site status filter">
            <span className="text-muted-foreground">Site status:</span>
            {STATUS_ORDER.map((k) => (
              <button
                key={k}
                type="button"
                aria-pressed={statusFilter.includes(k)}
                onClick={() => toggleStatus(k)}
                className={`rounded uppercase tracking-wide border px-2.5 py-0.5 ${
                  statusFilter.includes(k) ? "bg-accent border-ring" : "border-border opacity-70 hover:opacity-100"
                }`}
                title={STATUS_META[k].description}
              >
                {STATUS_META[k].glyph} {STATUS_META[k].label}
              </button>
            ))}
            {statusFilter.length > 0 ? (
              <span className="text-muted-foreground">Showing site-linked records only.</span>
            ) : (
              <span className="text-muted-foreground">Filter only — tap a site to see its status.</span>
            )}
          </div>
        )}
      </div>

      <div className="flex flex-col gap-4 lg:flex-row">
        {/* The map must never depend on a PERCENTAGE height resolving: in the
            stacked (phone) layout this wrapper is a flex item of an auto-height
            column, where `flex-1` replaces its height and `height: 100%` on a
            child resolves to 0 — Leaflet then renders a 0px-tall (blank) map.
            So: a fixed height, no flex growth in the column, and the map is
            positioned to fill the wrapper (it needs no resolved % height). */}
        <div className="relative h-[60vh] min-h-[420px] flex-none overflow-hidden rounded-sm border border-border lg:flex-1">
          <MapContainer preferCanvas center={LIBERIA_CENTER} zoom={7} maxZoom={mapStyle === "satellite" && satellite ? satellite.maxZoom : 14} scrollWheelZoom className="absolute inset-0">
            {/* Offline tiles: see src/lib/map-tiles.ts + public/sw.js — viewed
             *  tiles inside Liberia are cached (bounded, no prefetch) per the
             *  provider's tile usage policy; VITE_TILE_URL swaps in a licensed
             *  offline bundle. */}
            <ConsentTileLayer style={mapStyle} />
            <MapBridge onZoom={setZoom} target={focus} />

            <BoundaryLayers admin={shownAdminBoundaries} site={shownSiteBoundaries} />

            {items.map(({ layer, items: chunk }) => (
              <LayerGroup key={layer}>
                {chunk.map((it) => (
                  <Marker
                    key={it.feature.id}
                    position={[it.feature.lat, it.feature.lng]}
                    icon={markerIcon(it, mapStyle === "satellite")}
                    zIndexOffset={zOffsetFor(it.feature.layer)}
                    title={it.cluster ? `${it.count} records — ${it.feature.label}` : it.feature.label}
                  >
                    <Popup>
                      <strong>{it.feature.label}</strong>
                      <br />
                      {it.cluster ? (
                        <span className="text-[11px]">
                          {it.byLevel.verified} verified · {it.byLevel.unverified} unverified ·{" "}
                          {it.byLevel.reported} reported — zoom in for individual records.
                        </span>
                      ) : (
                        <span className="text-[11px]">{provenanceLine(it.feature)}</span>
                      )}
                      {!it.cluster && it.feature.layer === "sites" && it.feature.positionCheck === "mismatch" && (
                        <>
                          <br />
                          <span className="text-[11px] font-medium text-destructive">
                            Check position: it lies {it.feature.positionCounty ? `in ${it.feature.positionCounty}` : "outside every county"}, not in the registered {it.feature.county} county.
                          </span>
                        </>
                      )}
                      {!it.cluster && it.feature.layer === "sites" && it.feature.status && (
                        <>
                          <br />
                          <span className="text-[11px]">
                            Registration: {REGISTRY_STATUSES.find(([k]) => k === it.feature.status)?.[1] ?? it.feature.status}
                          </span>
                        </>
                      )}
                      {!it.cluster && it.feature.layer === "sites" && it.feature.siteId && (
                        <SiteStatusPopup row={statusBySite.get(it.feature.siteId)} siteId={it.feature.siteId} now={statusFeed?.loadedAt ?? 0} />
                      )}
                      {!it.cluster && it.feature.layer === "community_reports" && (
                        <>
                          <br />
                          <span className="text-[11px]">
                            Reported by the public; location unverified. Not an accusation.
                          </span>
                        </>
                      )}
                    </Popup>
                  </Marker>
                ))}
              </LayerGroup>
            ))}
          </MapContainer>
          <MapStyleToggle value={mapStyle} onChange={setMapStyle} className="absolute right-2 top-2 z-[1000]" />
          <MapTilesNotice />
        </div>

        <aside className="w-full shrink-0 overflow-hidden rounded-sm border border-border bg-card lg:w-80">
          <div className="flex items-center justify-between border-b border-border px-3 py-2">
            <span className="kicker">Feature index</span>
            <span className="text-xs text-muted-foreground">
              {searchResults.length} shown · {unverifiedCount} not verified
            </span>
          </div>
          <div className="border-b border-border p-2">
            <input
              value={filters.text}
              onChange={(e) => setFilters((p) => ({ ...p, text: e.target.value }))}
              placeholder="Search visible features…"
              aria-label="Search map features"
              className="w-full rounded-sm border border-border bg-background px-2 py-1.5 text-xs outline-none focus:border-ring"
            />
          </div>
          <ul className="max-h-[45vh] divide-y divide-border overflow-y-auto">
            {searchResults.length === 0 && filters.text.trim() !== "" && !loading && (
              <li className="p-2">
                <NoResults
                  query={filters.text.trim()}
                  suggestion={textSuggestion}
                  onUseSuggestion={(t) => setFilters((p) => ({ ...p, text: t }))}
                  onClear={() => setFilters((p) => ({ ...p, text: "" }))}
                  hint="No feature name contains those words. Check the spelling, or clear the search — your layers and filters may also be hiding it."
                />
              </li>
            )}
            {searchResults.length === 0 && (filters.text.trim() === "" || loading) && (
              <li className="px-3 py-6 text-center text-xs text-muted-foreground" role="status">
                {loading
                  ? "Loading map features…"
                  : "No visible features match the current layers and filters."}
              </li>
            )}
            {searchResults.slice(0, 120).map((f) => (
              <li key={f.id}>
                <button
                  type="button"
                  onClick={() => setFocus({ id: f.id, lat: f.lat, lng: f.lng })}
                  className={`w-full px-3 py-2 text-left text-xs transition hover:bg-accent ${
                    focus?.id === f.id ? "bg-accent" : ""
                  }`}
                >
                  <span className="block truncate font-medium">{f.label}</span>
                  <span className="block truncate text-[10px] text-muted-foreground">
                    {layers.find((l) => l.id === f.layer)?.label ?? f.layer} · {VERIFICATION_LABEL[f.verification]}
                  </span>
                </button>
              </li>
            ))}
            {searchResults.length > 120 && (
              <li className="px-3 py-2 text-center text-[10px] text-muted-foreground">
                {searchResults.length - 120} more — refine the filters to narrow this list.
              </li>
            )}
          </ul>
        </aside>
      </div>

      <div
        className="legend flex flex-wrap gap-x-5 gap-y-1.5 border-t border-border pt-3 text-xs text-muted-foreground"
        aria-label="Map legend"
      >
        {legend.length === 0 && (
          <span role="status">{loading ? "Loading map data…" : "No features in the current view."}</span>
        )}
        {legend.map((e) => (
          <span key={`${e.layer}:${e.level}`} className="legend-item inline-flex items-center gap-1.5">
            <span
              className="legend-swatch"
              // Same renderer as the map markers (gis.symbolSvg).
              dangerouslySetInnerHTML={{ __html: symbolSvg(e.style, 18) }}
            />
            <span className="legend-text">
              {e.label} — {e.note}
              <span className="legend-count"> · {e.count}</span>
            </span>
          </span>
        ))}
      </div>

      <CollapsibleNote summary="Map notes and data sources">
        {(hasTaggedSites || hasNestedLayers || hasMismatch) && (
          <p>
            {hasNestedLayers &&
              "Records of a site are drawn on the site itself: the site is the large diamond, its incidents, inspections and observations are circles or squares on it, and its risk indicator is the small diamond in the centre. "}
            {hasTaggedSites && "A letter on a site marker is its registration status: S suspended · P pending verification · C closed. "}
            {hasMismatch && "! marks a site whose position is outside its registered county — check the position."}
          </p>
        )}
        {boundarySources.length > 0 && <p>Boundary data: {boundarySources.join(" · ")}</p>}
        <p>
          Community report locations are as reported by the public and have not been verified; they
          never constitute an accusation against any party. A position is "verified" only when an
          authorized administrator has recorded an authoritative source for it. Incidents, risk
          indicators and inspections without their own GPS fix are drawn at the site's registry
          position and are never shown as more certain than that position.
        </p>
      </CollapsibleNote>
    </div>
  );
}


/** Popup summary for a site marker. Status is decision support with the
 *  documented rules (src/lib/site-status.ts) — never a safety verdict. */
const EXCLUDED_REASON: Record<string, string> = {
  sites: "no coordinates, or coordinates outside Liberia.",
  incidents: "their site has no usable position.",
  inspections: "no usable position of their own or of their site.",
  observations: "no usable position of their own or of their site.",
};

const REGISTRY_STATUSES: [string, string][] = [
  ["active", "Active"],
  ["pending_verification", "Pending verification"],
  ["suspended", "Suspended"],
  ["closed", "Closed"],
];

function SiteStatusPopup({
  row,
  siteId,
  now,
}: {
  row: SiteStatusRow | undefined;
  siteId: string;
  now: number;
}) {
  if (!row) {
    return (
      <>
        <br />
        <span className="text-[11px]">Status unavailable (still loading or not permitted).</span>
      </>
    );
  }
  const meta = STATUS_META[row.status];
  return (
    <>
      <br />
      <span className="text-[11px]">
        <strong>
          {meta.glyph} {meta.label}
        </strong>
        {row.openCriticalFindings > 0 && ` · ${row.openCriticalFindings} open critical finding(s)`}
        {row.overdueActions > 0 && ` · ${row.overdueActions} overdue action(s)`}
        <br />
        Verified: last approved inspection{" "}
        {row.lastApprovedInspectionAt === null ? "none on record" : ageText(row.lastApprovedInspectionAt, now)}
        <br />
        Not a safety verdict.{" "}
        <Link to={`/portal/sites/${siteId}`} className="underline">
          Open site summary
        </Link>
      </span>
    </>
  );
}
