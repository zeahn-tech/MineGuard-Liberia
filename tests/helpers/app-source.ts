import { readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = join(import.meta.dir, "..", "..", "src");

/**
 * The app's routing source: main.tsx plus the route modules it composes
 * (src/routes/*). Several UI-contract tests assert on route wiring as text;
 * the wiring now lives across these files, so they read it through here.
 */
export function appSource(): string {
  return ["main.tsx", "routes/operatorRoutes.tsx", "routes/staffRoutes.tsx", "routes/pages.ts"]
    .map((f) => readFileSync(join(SRC, f), "utf8").replaceAll('"@/pages/', '"./pages/'))
    .join("\n");
}
