import { useEffect, useRef, useState, type ReactNode } from "react";
import { Skeleton } from "@/components/ui/skeleton";

/**
 * Mounts heavy, below-the-fold content only when it is about to be scrolled into view.
 *
 * Why: a page full of charts renders them all in one long task when it opens. On a low-end phone that
 * is a 400+ ms stall (measured on a Tecno Spark 40) right after the new page appears — a visible hitch.
 * Content that is far off-screen does not need to exist yet, so it is rendered when the reader nears it
 * (or when the page is printed). Until then a placeholder of about the right height holds the place.
 *
 * Without IntersectionObserver (very old browsers, some test environments) it mounts at once, so
 * nothing is ever lost.
 */
export function DeferredMount({
  children,
  minHeight = 320,
  rootMargin = "600px",
  label = "section",
}: {
  children: ReactNode;
  /** Height reserved for the placeholder, in px. */
  minHeight?: number;
  /** How far before it enters the screen the content is mounted. */
  rootMargin?: string;
  label?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [show, setShow] = useState(() => typeof IntersectionObserver === "undefined");

  useEffect(() => {
    if (show) return;
    const el = ref.current;
    if (!el) return;
    const reveal = () => setShow(true);
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) reveal();
      },
      { rootMargin },
    );
    io.observe(el);
    // Printing must include everything.
    window.addEventListener("beforeprint", reveal);
    return () => {
      io.disconnect();
      window.removeEventListener("beforeprint", reveal);
    };
  }, [show, rootMargin]);

  if (show) return <>{children}</>;
  return (
    <div ref={ref} style={{ minHeight }} aria-hidden="true" data-deferred={label}>
      <Skeleton className="h-full min-h-[inherit] w-full motion-reduce:animate-none" />
    </div>
  );
}
