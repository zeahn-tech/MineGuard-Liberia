// ---------------------------------------------------------------------------
// Migration 0033 — a company must be REGISTERED, never typed into existence.
// ---------------------------------------------------------------------------
import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { asUser, getDb, getFixture, withRole, type Runner } from "./helpers/pglite-db";
import { appSource } from "./helpers/app-source";

let f: Awaited<ReturnType<typeof getFixture>>;
beforeAll(async () => {
  f = await getFixture();
  const db = await getDb();
  for (const m of ["0033_companies_are_registered_not_typed.sql", "0034_company_notifications.sql", "0035_profile_settings_photo_deletion.sql", "0036_site_scoped_update_policies.sql", "0037_company_profile_and_site_requests.sql", "0038_company_activity_history.sql", "0039_oversight_and_admin_user_removal.sql", "0065_site_code_hardening.sql", "0066_county_reject_digits.sql"]) {
    await db.exec(readFileSync(join(import.meta.dir, "..", "supabase", "migrations", m), "utf8"));
  }
});

async function fails(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return String((e as Error).message);
  }
  return "";
}
const insertSite = (run: Runner, code: string, operator: string) =>
  run(
    `insert into public.sites (code, name, operator_name, mineral_type, county, district, community, status, latitude, longitude, created_by)
     values ('${code}', 'Probe ${code}', '${operator}', 'Gold', 'Bomi', 'Senjeh', 'Probe Hills', 'active', 6.9, -10.9, '${f.admin}') returning id`,
  );
const orgCount = async (run: Runner) => Number((await run("select count(*)::int as n from public.organizations"))[0].n);

describe("registering a site", () => {
  test("a name that matches no registered company is refused and creates NOTHING", async () => {
    await asUser(f.admin, async (run) => {
      expect(await fails(insertSite(run, "T-001", "Arcelor Mittal Liberia"))).toMatch(/UNKNOWN_COMPANY/);
    });
    await asUser(f.admin, async (run) => {
      const before = await orgCount(run);
      await fails(insertSite(run, "T-002", "AgriLib Minning")); // a typo of a real company
      expect(await orgCount(run)).toBe(before);
    });
  });

  test("a registered company matches regardless of capitals and stray spaces, and the site is linked to it", async () => {
    await asUser(f.admin, async (run) => {
      const id = (await insertSite(run, "T-003", "  agrilib MINING "))[0].id;
      const row = (await run(`select s.operator_name, o.name from public.sites s join public.organizations o on o.id = s.organization_id where s.id = '${id}'`))[0];
      expect(row).toEqual({ operator_name: "AgriLib Mining", name: "AgriLib Mining" });
    });
  });

  test("a company that is not approved cannot receive a NEW site; its existing sites stay editable", async () => {
    await asUser(f.admin, async (run) => {
      const org = (await run("select public.mg_register_company('Pending Co', 'TST1003/20') as id"))[0].id as string;
      await run(`select public.mg_set_company_status('${org}', 'pending_review')`);
      expect(await fails(insertSite(run, "T-004", "Pending Co"))).toMatch(/COMPANY_NOT_APPROVED/);
      await run(`select public.mg_set_company_status('${org}', 'approved')`);
      const id = (await insertSite(run, "T-005", "Pending Co"))[0].id;
      await run(`select public.mg_set_company_status('${org}', 'suspended', 'licence under review')`);
      // changing something other than the company link is not blocked by the company's status
      expect((await run(`update public.sites set community = 'Renamed Hills' where id = '${id}' returning id`)).length).toBe(1);
    });
  });
});

describe("assigning an operator role", () => {
  test("the admin dialog cannot mint a company by typing a name either", async () => {
    await withRole("postgres", null, async (run) => {
      await run("set local role authenticated");
      await run(`select set_config('request.jwt.claims', '{"sub":"${f.admin}","role":"authenticated"}', true)`);
      const before = await orgCount(run);
      expect(await fails(run("select public.provision_user_by_email('frank@guest.test','operator','operator',null,'Typed Into Existence Ltd')"))).toMatch(/UNKNOWN_COMPANY/);
      expect(await orgCount(run)).toBe(before);
      await run("select public.provision_user_by_email('frank@guest.test','operator','operator',null,'OreCo Liberia')"); // a registered one works
    });
  });
});

describe("owner-run maintenance (0065: never auto-approves)", () => {
  test("SQL-editor / seed contexts (no signed-in user) can still create a company from a name — PENDING REVIEW, not approved", async () => {
    await withRole("postgres", null, async (run) => {
      const id = (await run("select public.mg_resolve_organization('Seeded By Owner Ltd') as id"))[0].id;
      expect(id).toBeTruthy();
      expect((await run(`select status from public.organizations where id = '${id}'`))[0].status).toBe("pending_review");
    });
  });
  test("the explicit seed path (mg.seed_mode = on) creates an approved demonstration company", async () => {
    await withRole("postgres", null, async (run) => {
      await run("select set_config('mg.seed_mode', 'on', true)");
      const id = (await run("select public.mg_resolve_organization('Seeded Demo Ltd') as id"))[0].id;
      expect((await run(`select status from public.organizations where id = '${id}'`))[0].status).toBe("approved");
    });
  });
});

describe("screens: Mining sites ↔ Companies (UI contracts; the database is the boundary)", () => {
  const read = (p: string) => readFileSync(join(import.meta.dir, "..", p), "utf8");
  test("Register site chooses from registered companies — there is no free-text company box", () => {
    const s = read("src/pages/Sites.tsx");
    expect(s).toContain("api.companies.approvedOptions");
    expect(s).not.toContain('placeholder="Exact operator name"');
    expect(s).toMatch(/Register it first/);
  });
  test("Mining sites filters by company and links the company name to its detail page (admins)", () => {
    const s = read("src/pages/Sites.tsx");
    expect(s).toContain('params.get("company")');
    expect(s).toContain("/portal/companies/${s.organizationId}");
    expect(s).toMatch(/>Company<\/th>/);
  });
  test("the company detail page is admin-only, reuses the company card, and lists the company's sites", () => {
    const d = read("src/pages/CompanyDetail.tsx");
    expect(d).toContain('user.role !== "admin"');
    // nominate / suspend / deactivate live on the Companies list only
    expect(d).toContain("<CompanyCard company={company} showActions={false} />");
    expect(d).toContain("s.organizationId === company.id");
    const m = appSource();
    expect(m).toContain('path="companies/:companyId"');
  });
  test("the registry (registrar) cards link nowhere: they have no site access", () => {
    expect(read("src/pages/Companies.tsx")).toContain('user.role === "admin" ? `/portal/companies/${c.id}` : undefined');
  });
});

describe("the Assign platform role dialog assigns GOVERNMENT roles only", () => {
  const dialog = readFileSync(join(import.meta.dir, "..", "src/pages/PortalLayout.tsx"), "utf8");
  test("no Operator role and no free-text operator organization field", () => {
    expect(dialog).not.toContain('<SelectItem value="operator">Operator</SelectItem>');
    expect(dialog).not.toContain("prov-operator");
    expect(dialog).not.toContain("Must match site operatorName exactly");
    expect(dialog).toContain('<SelectItem value="registrar">Company registrar</SelectItem>');
  });
  test("the company page hides exactly the nominate + status blocks", () => {
    const c = readFileSync(join(import.meta.dir, "..", "src/pages/Companies.tsx"), "utf8");
    expect(c).toMatch(/\{showActions && \(\s*<>\s*<section aria-label="Nominate an administrator"/);
    expect(c).toContain('aria-label="Company status"');
  });
});
