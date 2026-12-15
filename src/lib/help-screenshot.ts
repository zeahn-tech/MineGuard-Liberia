import { HELP_SCREENSHOT_MAX_BYTES, HELP_SCREENSHOT_TYPES } from "@/lib/backend";

/** Why a chosen file cannot be attached to a problem report (undefined = fine). */
export function screenshotProblem(file: { type: string; size: number }): string | undefined {
  if (!HELP_SCREENSHOT_TYPES[file.type]) return "Use a PNG, JPEG or WebP screenshot.";
  if (file.size > HELP_SCREENSHOT_MAX_BYTES) return "The screenshot is larger than 5 MB. Take a smaller one.";
  return undefined;
}
