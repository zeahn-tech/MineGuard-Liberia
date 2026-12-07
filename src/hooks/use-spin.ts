import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Drives a refresh icon's spin. `spinning` is true while the action runs AND
 * for at least `minMs` afterwards, so a refresh that finishes instantly (a
 * cache re-read, an offline no-op) still visibly responds to the click
 * instead of looking like a placeholder.
 *
 *   const { spinning, run } = useSpin();
 *   <Button onClick={() => run(refreshAllData)}>
 *     <RefreshCw className={spinning ? "animate-spin" : ""} />
 *   </Button>
 */
export function useSpin(minMs = 700) {
  const [spinning, setSpinning] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const run = useCallback(
    async <T,>(action?: () => T | Promise<T>): Promise<T | undefined> => {
      setSpinning(true);
      const floor = new Promise<void>((r) => setTimeout(r, minMs));
      try {
        return await action?.();
      } finally {
        await floor;
        if (alive.current) setSpinning(false);
      }
    },
    [minMs],
  );

  return { spinning, run };
}
