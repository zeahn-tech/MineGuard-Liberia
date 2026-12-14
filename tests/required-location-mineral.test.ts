// Migration 0102 — the database enforces what the forms require: district + community on a new community
// report, and a mineral type on a site. Only calls that arrive with an anon/authenticated token are checked;
// maintenance and the service role are not, and existing rows are never re-validated.
import { describe, expect, test } from "bun:test";
import { getFixture, withRole, asUser, IDS } from "./helpers/pglite-db";

async function fails(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return String((e as Error).message);
  }
  return "";
}

const report = (district: string, community: string) =>
  `select public.submit_community_report(null, 'pollution', 'Brown water below the plant', 'Bomi', ${district}, ${community}) as r`;

describe("0102 — community report needs district and community", () => {
  test("anonymous API call without a district is refused", async () => {
    await getFixture();
    await withRole("anon", { role: "anon" }, async (run) => {
      expect(await fails(run(report("null", "'Gbarnga'")))).toMatch(/INVALID_INPUT: district is required/);
      expect(await fails(run(report("'   '", "'Gbarnga'")))).toMatch(/district is required/);
    });
  });
  test("anonymous API call without a community is refused", async () => {
    await getFixture();
    await withRole("anon", { role: "anon" }, async (run) => {
      expect(await fails(run(report("'Zorzor'", "null")))).toMatch(/INVALID_INPUT: community is required/);
    });
  });
  test("with both given, the report is accepted", async () => {
    await getFixture();
    await withRole("anon", { role: "anon" }, async (run) => {
      const r = await run(report("'Zorzor'", "'Gbarnga'"));
      expect((r[0] as { r: { trackingCode: string } }).r.trackingCode).toBeTruthy();
    });
  });
  test("maintenance (no API token) can still insert a report without them", async () => {
    await getFixture();
    await withRole("postgres", null, async (run) => {
      await run(`insert into public.community_reports (tracking_code, category, description, county, status)
                 values ('CR-LEGACY0002', 'pollution', 'Old report without location', 'Bomi', 'submitted')`);
    });
  });
});

describe("0102 — site needs a mineral type", () => {
  const insert = (mineral: string) =>
    `insert into public.sites (name, operator_name, mineral_type, county, status, created_by)
     values ('Mineral Test Site', 'AgriLib Mining', ${mineral}, 'Bomi', 'pending_verification', '${IDS.admin}')`;

  test("an admin session cannot register a site without a mineral type", async () => {
    await getFixture();
    await asUser(IDS.admin, async (run) => {
      expect(await fails(run(insert("null")))).toMatch(/INVALID_TEXT: mineral type is required/);
      expect(await fails(run(insert("'  '")))).toMatch(/mineral type is required/);
    });
  });
  test("an admin session can register a site with one", async () => {
    await getFixture();
    await asUser(IDS.admin, async (run) => {
      await run(insert("'Gold'"));
    });
  });
  test("a filled-in mineral type cannot be edited to blank, but can be changed", async () => {
    await getFixture();
    await asUser(IDS.admin, async (run) => {
      expect(await fails(run(`update public.sites set mineral_type = '' where id = '${IDS.siteA}'`))).toMatch(/mineral type is required/);
      await run(`update public.sites set mineral_type = 'Diamonds' where id = '${IDS.siteA}'`);
    });
  });
  test("a site that is already blank can still be edited for other reasons; maintenance is not blocked", async () => {
    await getFixture();
    await withRole("postgres", null, async (run) => {
      await run(`update public.sites set mineral_type = null where id = '${IDS.siteA}'`);
      await run(`update public.sites set notes = 'edited' where id = '${IDS.siteA}'`);
      await run(`insert into public.sites (name, operator_name, county, created_by) values ('Legacy', 'AgriLib Mining', 'Bomi', '${IDS.admin}')`);
    });
  });
});
