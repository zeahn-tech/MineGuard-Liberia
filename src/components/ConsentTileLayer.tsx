import { reopenConsent, useConsent } from "@/lib/consent";
import { satelliteTileConfig, tileAttribution, tileCrossOrigin, tileTemplate } from "@/lib/map-tiles";
import { TileLayer } from "react-leaflet";

export type MapStyle = "streets" | "satellite";

/** The ONLY place a map background is requested from a third party. Renders
 *  nothing until the visitor has opted in to the map background.
 *  `style="satellite"` uses the configured aerial imagery (see map-tiles.ts);
 *  when none is configured it falls back to the street map. */
export function ConsentTileLayer({ style = "streets" }: { style?: MapStyle }) {
  const { mapTiles } = useConsent();
  if (!mapTiles) return null;
  const sat = style === "satellite" ? satelliteTileConfig() : null;
  if (sat) {
    // key: switching style must replace the layer, not reuse the old tiles
    return <TileLayer key="satellite" attribution={sat.attribution} url={sat.url} minZoom={5} maxZoom={sat.maxZoom} />;
  }
  return (
    <TileLayer
      key="streets"
      attribution={tileAttribution()}
      url={tileTemplate()}
      crossOrigin={tileCrossOrigin()}
      minZoom={5}
      maxZoom={14}
    />
  );
}

/** "Map | Satellite" switch. Renders nothing unless a satellite provider is configured. */
export function MapStyleToggle({
  value,
  onChange,
  className = "",
}: {
  value: MapStyle;
  onChange: (next: MapStyle) => void;
  className?: string;
}) {
  if (!satelliteTileConfig()) return null;
  const btn = (v: MapStyle, label: string) => (
    <button
      type="button"
      aria-pressed={value === v}
      onClick={() => onChange(v)}
      className={`min-h-7 px-2.5 text-xs font-medium ${
        value === v ? "bg-primary text-primary-foreground" : "bg-background text-foreground hover:bg-muted"
      }`}
    >
      {label}
    </button>
  );
  return (
    <div
      role="group"
      aria-label="Map style"
      className={`inline-flex overflow-hidden rounded-sm border border-border shadow ${className}`}
    >
      {btn("streets", "Map")}
      {btn("satellite", "Satellite")}
    </div>
  );
}

/** Small prompt shown over a map while the background is off. Place inside the
 *  `relative` wrapper that contains the <MapContainer>. */
export function MapTilesNotice() {
  const { mapTiles } = useConsent();
  if (mapTiles) return null;
  const sat = satelliteTileConfig();
  return (
    <div
      className="absolute bottom-2 left-2 z-[1000] max-w-[16rem] rounded-sm border border-border bg-background/95 p-2 text-xs shadow"
      role="note"
    >
      <p className="text-muted-foreground">
        Map background is off. Turning it on loads images from OpenStreetMap
        {sat ? ` (and, in satellite view, from ${sat.host})` : ""}, which will see your network
        address and the area you view.
      </p>
      <button
        type="button"
        onClick={reopenConsent}
        className="mt-1 min-h-7 font-medium underline underline-offset-4"
      >
        Choose in cookie settings
      </button>
    </div>
  );
}
