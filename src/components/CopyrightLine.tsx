import { BrandMark } from "@/components/BrandMark";
import { LEGAL_PRODUCT } from "@/lib/legal";
import { cn } from "@/lib/utils";

/** Footer copyright row: brand mark + "© <year> MineGuard Liberia. All rights reserved."
 *  The year follows the current date so it never goes stale. */
export function CopyrightLine({ className }: { className?: string }) {
  return (
    <p className={cn("flex items-center justify-center gap-2.5 text-xs text-muted-foreground", className)}>
      <BrandMark className="size-6" />
      <span>
        &copy; {new Date().getFullYear()} {LEGAL_PRODUCT}. All rights reserved.
      </span>
    </p>
  );
}
