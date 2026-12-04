// ---------------------------------------------------------------------------
// Migration 0070 — a site's position must agree with its county.
// (Audit of the National map, 2026-12-03: a Monrovia device position was accepted for a "Nimba" site.)
// Uses the real geoBoundaries county polygons the platform ships (data/boundaries/geoboundaries-lbr).
// ---------------------------------------------------------------------------
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getDb, getFixture, withRole, type Runner } from "./helpers/pglite-db";

const ROOT = join(import.meta.dir, "..");
let f: Awaited<ReturnType<typeof getFixture>>;
const XA = "aaaaaaaa-0000-4000-8000-0000000000a1";
const REG = "aaaaaaaa-0000-4000-8000-000000000091";
const USED = ["Nimba", "Montserrado", "Margibi"];
const ID_PREFIX = "70707070-0000-4000-8000-0000000000"; // fixed ids so cleanup is exact
let nimbaEastLat = 0;
let nimbaEastLng = 0;

type Feature = { properties: { shapeName: string }; geometry: { type: string; coordinates: number[][][] | number[][][][] } };

beforeAll(async () => {
  f = await getFixture();
  const db = await getDb();
  for (const m of ["0068_atomic_site_approval.sql", "0069_request_note_not_on_site.sql", "0070_county_position_check.sql"]) {
    await db.exec(readFileSync(join(ROOT, "supabase", "migrations", m), "utf8")); // restore final state (other files re-apply old ones)
  }
  const fc = JSON.parse(readFileSync(join(ROOT, "data/boundaries/geoboundaries-lbr/liberia-counties.geojson"), "utf8")) as { features: Feature[] };
  let n = 10;
  for (const name of USED) {
    const feat = fc.features.find((x) => x.properties.shapeName === name)!;
    await db.query(
      `insert into public.admin_boundaries (id, name, level, geometry_geojson, source, geo_verified) values ($1, $2, 'county', $3::jsonb, 'geoBoundaries (test)', true)`,
      [`${ID_PREFIX}${n++}`, name, JSON.stringify(feat.geometry)],
    );
    if (name === "Nimba") {
      const rings = feat.geometry.type === "Polygon" ? [feat.geometry.coordinates as number[][][]] : (feat.geometry.coordinates as number[][][][]);
      for (const poly of rings) for (const [lng, lat] of poly[0]) if (lng > nimbaEastLng || nimbaEastLng === 0) { nimbaEastLng = lng; nimbaEastLat = lat; }
    }
  }
});

afterAll(async () => {
  const db = await getDb();
  await db.exec(`delete from public.admin_boundaries where id::text like '${ID_PREFIX}%'`);
});

const as = (run: Runner, uid: string) => run(`select set_config('request.jwt.claims', '{"sub":"${uid}","role":"authenticated"}', true)`);
const check = async (county: string, lat: number | null, lng: number | null) =>
  withRole("postgres", null, async (run) => (await run(`select public.mg_county_position_check('${county}', ${lat}, ${lng}) as r`))[0].r as { status: string; actual_county: string | null; distance_km: number | null });

describe("mg_county_position_check", () => {
  test("a position inside the chosen county matches (Yekepa, Nimba)", async () => {
    expect(await check("Nimba", 7.5989, -8.6333)).toMatchObject({ status: "match", actual_county: "Nimba" });
  });

  test("the Monrovia-for-Nimba case is a mismatch and names the county that really holds the point", async () => {
    expect(await check("Nimba", 6.3, -10.8)).toMatchObject({ status: "mismatch", actual_county: "Montserrado" });
  });

  test("county spelling is forgiven (case, spaces)", async () => {
    expect((await check("  nimba ", 7.5989, -8.6333)).status).toBe("match");
  });

  test("just outside the border is 'near' (tolerance 5 km), well outside is a mismatch", async () => {
    const near = await check("Nimba", nimbaEastLat, nimbaEastLng + 0.02); // ~2 km east of Nimba's eastern-most vertex
    expect(near.status).toBe("near");
    expect(near.distance_km!).toBeGreaterThan(0);
    expect(near.distance_km!).toBeLessThanOrEqual(5);
    expect((await check("Nimba", nimbaEastLat, nimbaEastLng + 0.5)).status).toBe("mismatch");
  });

  test("a longitude typed without its minus sign is a mismatch with no county", async () => {
    expect(await check("Nimba", 6.4, 9.4)).toMatchObject({ status: "mismatch", actual_county: null });
  });

  test("unknown (never blocks) when there is no position or no boundary for that county", async () => {
    expect((await check("Nimba", null, null)).status).toBe("unknown");
    expect((await check("Lofa", 7.6, -9.4)).status).toBe("unknown"); // Lofa boundary not loaded in this test
  });
});

describe("recording the result on sites and requests", () => {
  test("a site row is stamped on insert and re-stamped when the county or position changes", async () => {
    await withRole("postgres", null, async (run) => {
      await run(`insert into public.sites (name, operator_name, county, latitude, longitude, geo_source, status, created_by)
                 values ('Stamp Test A', 'Op', 'Nimba', 6.3, -10.8, 'device_gps', 'pending_verification', '${f.admin}')`);
      const row = async () => (await run(`select position_check, position_county from public.sites where name = 'Stamp Test A'`))[0];
      expect(await row()).toEqual({ position_check: "mismatch", position_county: "Montserrado" });
      await run(`update public.sites set county = 'Montserrado' where name = 'Stamp Test A'`);
      expect(await row()).toEqual({ position_check: "match", position_county: "Montserrado" });
      await run(`update public.sites set latitude = null, longitude = null where name = 'Stamp Test A'`);
      expect(await row()).toEqual({ position_check: null, position_county: null });
    });
  });

  test("mg_recheck_site_positions re-runs existing rows, for geo.write holders only", async () => {
    await withRole("postgres", null, async (run) => {
      await run(`insert into public.sites (name, operator_name, county, latitude, longitude, geo_source, status, created_by)
                 values ('Stamp Test B', 'Op', 'Nimba', 7.5989, -8.6333, 'map_pick', 'pending_verification', '${f.admin}')`);
      await run(`alter table public.sites disable trigger sites_position_check`);
      await run(`update public.sites set position_check = null, position_county = null where name = 'Stamp Test B'`);
      await run(`alter table public.sites enable trigger sites_position_check`);
      await run("set local role authenticated");
      await as(run, f.admin);
      const changed = Number((await run(`select public.mg_recheck_site_positions() as n`))[0].n);
      expect(changed).toBeGreaterThanOrEqual(1);
      await run("reset role");
      expect((await run(`select position_check from public.sites where name = 'Stamp Test B'`))[0].position_check).toBe("match");
      await run("set local role authenticated");
      await as(run, XA);
      let msg = "";
      try { await run(`select public.mg_recheck_site_positions()`); } catch (e) { msg = String((e as Error).message); }
      expect(msg).toContain("FORBIDDEN");
    });
  });
});

describe("approval refuses a county/position mismatch unless the Ministry confirms it", () => {
  async function world<T>(fn: (run: Runner, org: string) => Promise<T>) {
    return withRole("postgres", null, async (run) => {
      await run(`insert into auth.users (id, email) values ('${XA}','xa@agrilib.test'), ('${REG}','reg@ministry.test') on conflict do nothing`);
      const org = (await run("select id from public.organizations where name = 'AgriLib Mining'"))[0].id as string;
      await run("set local role authenticated");
      await as(run, f.admin);
      const inv = (await run(`select public.mg_create_company_admin_invitation('${org}', 'xa@agrilib.test') as id`))[0].id;
      await as(run, XA);
      await run(`select public.mg_accept_invitation('${inv}')`);
      return fn(run, org);
    });
  }
  const fails = async (p: Promise<unknown>) => { try { await p; } catch (e) { return String((e as Error).message); } return ""; };

  test("company requests a 'Nimba' site at a Monrovia position: the request is flagged; approval is refused; accepting records it", async () => {
    await world(async (run, org) => {
      const id = String((await run(`select public.mg_request_site('${org}', 'Gbi Hills Pit', 'Nimba', 'Gbi', 'Gbi', 'Gold', 6.3, -10.8, null) as id`))[0].id);
      const q = (await run(`select position_check, position_county from public.site_registration_requests where id = '${id}'`))[0];
      expect(q).toEqual({ position_check: "mismatch", position_county: "Montserrado" });

      await as(run, f.admin);
      const msg = await fails(run(`select public.mg_approve_site_request('${id}')`));
      expect(msg).toContain("COUNTY_POSITION_MISMATCH");
      expect(msg).toContain("Montserrado");
      expect((await run(`select status from public.site_registration_requests where id = '${id}'`))[0].status).toBe("pending"); // nothing changed

      // correcting the position (a point in Nimba) approves without a flag
      const ok = String((await run(`select public.mg_approve_site_request('${id}', '{"latitude":"7.5989","longitude":"-8.6333","geo_source":"map_pick"}'::jsonb) as s`))[0].s);
      expect((await run(`select position_check from public.sites where id = '${ok}'`))[0].position_check).toBe("match");
    });
  });

  test("the Ministry can confirm a mismatch explicitly; the site then carries the 'mismatch' flag for the map", async () => {
    await world(async (run, org) => {
      const id = String((await run(`select public.mg_request_site('${org}', 'Border Pit', 'Nimba', null, null, 'Gold', 6.3, -10.8, null) as id`))[0].id);
      await as(run, f.admin);
      const s = String((await run(`select public.mg_approve_site_request('${id}', '{"accept_county_mismatch":"true"}'::jsonb) as s`))[0].s);
      expect((await run(`select position_check, position_county from public.sites where id = '${s}'`))[0]).toEqual({ position_check: "mismatch", position_county: "Montserrado" });
    });
  });

  test("a request without a position, or for a county with no boundary loaded, is never blocked", async () => {
    await world(async (run, org) => {
      const a = String((await run(`select public.mg_request_site('${org}', 'No Position Pit', 'Nimba', null, null, 'Gold', null, null, null) as id`))[0].id);
      const b = String((await run(`select public.mg_request_site('${org}', 'Lofa Pit', 'Lofa', null, null, 'Gold', 7.6, -9.4, null) as id`))[0].id);
      await as(run, f.admin);
      await run(`select public.mg_approve_site_request('${a}')`);
      await run(`select public.mg_approve_site_request('${b}')`);
    });
  });
});
