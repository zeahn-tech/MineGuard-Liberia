import { useCallback, useEffect, useRef, useState } from "react";

/** Long enough that a quick refresh still visibly spins (a refresh that finishes in 50 ms looks dead). */
export const MIN_SPIN_MS = 900;

/** Manual spinner: call `spin()` on click; `spinning` stays true for at least `minMs`. */
export function useSpin(minMs: number = MIN_SPIN_MS): [boolean, () => void] {
  const [spinning, setSpinning] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const spin = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    setSpinning(true);
    timer.current = setTimeout(() => setSpinning(false), minMs);
  }, [minMs]);
  return [spinning, spin];
}
