import { useCallback, useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { MAX_SIGNATURE_POINTS, type SignatureAnswer } from "@/lib/template-schema";

const W = 600;
const H = 180;
const MAX_POINTS = MAX_SIGNATURE_POINTS; // worst case ~14 KB; the database caps a signature at 20 KB

/** Keep the shape of each stroke but cap the total point count. */
function thin(strokes: number[][][]): number[][][] {
  const total = strokes.reduce((n, s) => n + s.length, 0);
  if (total <= MAX_POINTS) return strokes;
  const step = Math.ceil(total / MAX_POINTS);
  return strokes.map((s) => s.filter((_, i) => i % step === 0 || i === s.length - 1));
}

function paint(ctx: CanvasRenderingContext2D, strokes: number[][][]) {
  ctx.clearRect(0, 0, W, H);
  ctx.lineWidth = 2.5;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = getComputedStyle(ctx.canvas).color || "#111";
  for (const s of strokes) {
    if (s.length === 0) continue;
    ctx.beginPath();
    ctx.moveTo(s[0][0], s[0][1]);
    if (s.length === 1) ctx.lineTo(s[0][0] + 0.1, s[0][1] + 0.1);
    for (let i = 1; i < s.length; i++) ctx.lineTo(s[i][0], s[i][1]);
    ctx.stroke();
  }
}

/** Draw-your-signature pad. Works with finger, stylus and mouse; the answer is
 *  the strokes themselves (vector, a few KB), never an image. */
export function SignaturePad({
  value,
  onChange,
  disabled,
  id,
}: {
  value: unknown;
  onChange: (next: SignatureAnswer | undefined) => void;
  disabled?: boolean;
  id?: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const strokes = useRef<number[][][]>([]);
  const drawing = useRef(false);

  // Repaint from the saved answer (first render, or when it changes elsewhere).
  const saved = (value as SignatureAnswer | undefined)?.strokes;
  useEffect(() => {
    strokes.current = Array.isArray(saved) ? saved : [];
    const ctx = ref.current?.getContext("2d");
    if (ctx) paint(ctx, strokes.current);
  }, [saved]);

  const point = useCallback((e: React.PointerEvent<HTMLCanvasElement>): number[] => {
    const r = e.currentTarget.getBoundingClientRect();
    return [
      Math.round(((e.clientX - r.left) / r.width) * W),
      Math.round(((e.clientY - r.top) / r.height) * H),
    ];
  }, []);

  const commit = () => {
    const cleaned = thin(strokes.current.filter((s) => s.length > 0));
    onChange(cleaned.length > 0 ? { w: W, h: H, strokes: cleaned } : undefined);
  };

  return (
    <div className="space-y-2">
      <canvas
        id={id}
        ref={ref}
        width={W}
        height={H}
        aria-label="Signature pad: draw your signature"
        className="w-full max-w-md touch-none rounded-sm border border-input bg-card text-foreground"
        style={{ aspectRatio: `${W} / ${H}` }}
        onPointerDown={(e) => {
          if (disabled) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drawing.current = true;
          strokes.current = [...strokes.current, [point(e)]];
          const ctx = e.currentTarget.getContext("2d");
          if (ctx) paint(ctx, strokes.current);
        }}
        onPointerMove={(e) => {
          if (!drawing.current || disabled) return;
          const cur = strokes.current[strokes.current.length - 1];
          cur.push(point(e));
          const ctx = e.currentTarget.getContext("2d");
          if (ctx) paint(ctx, strokes.current);
        }}
        onPointerUp={() => {
          if (!drawing.current) return;
          drawing.current = false;
          commit();
        }}
        onPointerCancel={() => {
          drawing.current = false;
        }}
      />
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={disabled}
        onClick={() => {
          strokes.current = [];
          const ctx = ref.current?.getContext("2d");
          if (ctx) paint(ctx, []);
          onChange(undefined);
        }}
      >
        Clear signature
      </Button>
    </div>
  );
}

/** Read-only vector rendering of a saved signature. */
export function SignatureView({ value }: { value: unknown }) {
  const v = value as Partial<SignatureAnswer> | undefined;
  if (!v || !Array.isArray(v.strokes)) return null;
  const w = typeof v.w === "number" ? v.w : W;
  const h = typeof v.h === "number" ? v.h : H;
  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      role="img"
      aria-label="Recorded signature"
      className="h-24 w-full max-w-xs rounded-sm border border-border bg-card text-foreground"
    >
      {v.strokes.map((s, i) => (
        <polyline
          key={i}
          fill="none"
          stroke="currentColor"
          strokeWidth={2.5}
          strokeLinecap="round"
          strokeLinejoin="round"
          points={(s.length === 1 ? [s[0], [s[0][0] + 0.1, s[0][1] + 0.1]] : s).map((p) => p.join(",")).join(" ")}
        />
      ))}
    </svg>
  );
}
