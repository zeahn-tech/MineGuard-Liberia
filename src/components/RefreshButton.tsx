import * as React from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useSpin } from "@/hooks/use-spin";

/** A Button with a refresh icon that visibly spins each time it is clicked. */
export function RefreshButton({ onClick, children, ...props }: React.ComponentProps<typeof Button>) {
  const [spinning, spin] = useSpin();
  return (
    <Button
      {...props}
      onClick={(e) => {
        spin();
        onClick?.(e);
      }}
    >
      <RefreshCw className={`size-3.5 ${spinning ? "animate-spin" : ""}`} aria-hidden /> {children}
    </Button>
  );
}
