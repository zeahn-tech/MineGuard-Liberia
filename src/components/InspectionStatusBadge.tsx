import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

/** Border/text colour that tells an inspection's review state at a glance:
 *  approved = green, under review = orange. Every other status keeps the plain
 *  outline. Colour is never the only signal — the label is always shown. */
function inspectionStatusTone(status: string): string {
  switch (status) {
    case "approved":
      return "border-emerald-600 text-emerald-800 dark:border-emerald-500 dark:text-emerald-300";
    case "under_review":
      return "border-orange-500 text-orange-800 dark:border-orange-400 dark:text-orange-300";
    default:
      return "";
  }
}

export default function InspectionStatusBadge({
  status,
  className,
}: {
  status: string;
  className?: string;
}) {
  return (
    <Badge
      variant="outline"
      className={cn("font-mono text-[10px]", inspectionStatusTone(status), className)}
    >
      {status.replace(/_/g, " ")}
    </Badge>
  );
}
