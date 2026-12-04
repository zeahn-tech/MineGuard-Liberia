import { useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import { CircleMarker, MapContainer, Marker, Polygon, Polyline, useMap, useMapEvents } from "react-leaflet";
import { ConsentTileLayer, MapStyleToggle, MapTilesNotice, type MapStyle } from "@/components/ConsentTileLayer";
import { satelliteTileConfig } from "@/lib/map-tiles";
import { LIBERIA_CENTER } from "@/lib/gis";
import type { OutlinePoint } from "@/lib/outline";

const vertexIcon = (n: number, first: boolean) =>
  L.divIcon({
    className: "",
    iconSize: [22, 22],
    iconAnchor: [11, 11],
    html: `<div style="width:22px;height:22px;border-radius:50%;background:${first ? "#b45309" : "#1d4ed8"};border:2px solid #fff;color:#fff;font:600 10px/18px system-ui;text-align:center;box-shadow:0 0 0 1px rgba(0,0,0,.4)">${n}</div>`,
  });

function Clicks({ onAdd }: { onAdd: (p: OutlinePoint) => void }) {
  useMapEvents({ click: (e) => onAdd([e.latlng.lat, e.latlng.lng]) });
  return null;
}

/** Zoom to the site once, and again when asked. */
function Focus({ pin, points }: { pin: OutlinePoint | null; points: OutlinePoint[] }) {
  const map = useMap();
  const done = useRef(false);
  useEffect(() => {
    if (done.current) return;
    if (points.length >= 3) map.fitBounds(L.latLngBounds(points), { padding: [30, 30], maxZoom: 17 });
    else if (pin) map.setView(pin, 15);
    else return;
    done.current = true;
  }, [map, pin, points]);
  return null;
}

/**
 * Click to add the outline's points; drag a numbered point to move it. The satellite view (when a provider is
 * configured) is what lets a person trace the actual pit and processing area rather than guess.
 */
export default function SiteOutlineMap({
  points,
  onChange,
  pin,
  disabled,
}: {
  points: OutlinePoint[];
  onChange: (next: OutlinePoint[]) => void;
  pin: OutlinePoint | null;
  disabled?: boolean;
}) {
  const [style, setStyle] = useState<MapStyle>(satelliteTileConfig() ? "satellite" : "streets");
  const center = pin ?? LIBERIA_CENTER;
  const icons = useMemo(() => points.map((_, i) => vertexIcon(i + 1, i === 0)), [points]);
  const sat = satelliteTileConfig();
  return (
    <div className="relative h-[55vh] min-h-[320px] overflow-hidden rounded-sm border border-border">
      <MapContainer
        center={center}
        zoom={pin ? 15 : 7}
        maxZoom={style === "satellite" && sat ? sat.maxZoom : 14}
        scrollWheelZoom
        className="absolute inset-0"
        style={{ cursor: disabled ? "default" : "crosshair" }}
      >
        <ConsentTileLayer style={style} />
        <Focus pin={pin} points={points} />
        {!disabled && <Clicks onAdd={(p) => onChange([...points, p])} />}
        {pin && <CircleMarker center={pin} radius={7} pathOptions={{ color: "#fff", weight: 2, fillColor: "#dc2626", fillOpacity: 1 }} />}
        {points.length >= 3 && (
          <Polygon positions={points} pathOptions={{ color: "#1d4ed8", weight: 2, fillColor: "#3b82f6", fillOpacity: 0.2 }} />
        )}
        {points.length === 2 && <Polyline positions={points} pathOptions={{ color: "#1d4ed8", weight: 2, dashArray: "4 4" }} />}
        {points.map((p, i) => (
          <Marker
            key={i}
            position={p}
            icon={icons[i]}
            draggable={!disabled}
            eventHandlers={{
              dragend: (e) => {
                const ll = (e.target as L.Marker).getLatLng();
                onChange(points.map((q, k) => (k === i ? ([ll.lat, ll.lng] as OutlinePoint) : q)));
              },
            }}
          />
        ))}
      </MapContainer>
      <MapStyleToggle value={style} onChange={setStyle} className="absolute right-2 top-2 z-[1000]" />
      <MapTilesNotice />
    </div>
  );
}
