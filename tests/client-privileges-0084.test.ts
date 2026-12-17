// ---------------------------------------------------------------------------
// Migration 0084 — a hosted database gives new tables ALL client privileges; the posture check must
// pass once 0084 has closed them on the template-version and assignment tables. Every case rolls back.
// ---------------------------------------------------------------------------
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getDb, restoreBaselineFunctions, withRole } from "./helpers/pglite-db";

const root = join(import.meta.dir, "..");
const check = readFileSync(join(root, "supabase", "checks", "security_posture.sql"), "utf8");
const m0084 = readFileSync(join(root, "supabase", "migrations", "0084_revoke_client_privileges_template_assignment_tables.sql"), "utf8")
  .replace(/^begin;$/m, "")
  .replace(/^commit;$/m, "");

describe("0084 client privileges on the template-version and assignment tables", () => {
  test("posture fails with platform-default grants and passes after 0084; the app keeps the access it needs", async () => {
    const db = await getDb();
    await restoreBaselineFunctions(db); // functions leaked by other files' migration replays would fail the posture check
    await withRole("postgres", null, async (run) => {
      // what the hosted platform gives a freshly created table
      for (const t of ["inspection_template_versions", "inspection_assignments"]) {
        await run(`grant all on table public.${t} to anon, authenticated`);
      }
      await db.exec("savepoint chk");
      let msg = "";
      try {
        await db.exec(check);
      } catch (e) {
        msg = String((e as Error).message);
      }
      await db.exec("rollback to savepoint chk");
      expect(msg).toMatch(/excess client privileges/);
      expect(msg).toContain("inspection_template_versions");
      expect(msg).toContain("inspection_assignments");

      await db.exec(m0084);
      await db.exec(check); // passes: raises nothing

      const priv = async (table: string, role: string, p: string) =>
        (await run(`select has_table_privilege('${role}', 'public.${table}', '${p}') as ok`))[0].ok as boolean;
      expect(await priv("inspection_template_versions", "authenticated", "SELECT")).toBe(true);
      expect(await priv("inspection_template_versions", "authenticated", "INSERT")).toBe(false);
      expect(await priv("inspection_assignments", "authenticated", "SELECT")).toBe(true);
      expect(await priv("inspection_assignments", "authenticated", "UPDATE")).toBe(true);
      expect(await priv("inspection_assignments", "authenticated", "TRUNCATE")).toBe(false);
      expect(await priv("inspection_assignments", "anon", "SELECT")).toBe(false);
    });
  });
});
