// A count written inside a stacked bar segment, only when the segment is wide enough to hold it.
// The tooltip and the chart's spoken summary still carry every number.
export function segmentLabel({ x, y, width, height, value }: { x?: number | string; y?: number | string; width?: number | string; height?: number | string; value?: number | string }) {
  const w = Number(width) || 0;
  if (!Number(value) || w < String(value).length * 7 + 8) return <g />;
  return (
    <text x={Number(x) + w / 2} y={Number(y) + (Number(height) || 0) / 2} dy="0.35em" textAnchor="middle" fontSize={10} fill="#fff">
      {value}
    </text>
  );
}
