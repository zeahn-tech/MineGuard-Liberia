// Migration 0110: each headline figure equals what the records say, including at volume.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { adminSql, edgeIdentity, EDGE_IDS as f, getEdgeDb, createEdgeClient } from "./helpers/backend-edge";
import { recordBars } from "../src/lib/admin-charts";
import { companyIncidentRows } from "../src/lib/report-charts";
import { deathsOf, isFatalIncident } from "../src/lib/incident-rules";

const REF = "acc0110-";
const N = 20_000;
const one = async (sql: string) => Object.values((await adminSql(sql))[0])[0];
const rpc = async (name: string, args: Record<string, unknown> = {}) => {
  const { data, error } = await createEdgeClient().rpc(name, args);
  if (error) throw error;
  return data as Record<string, never>;
};

beforeAll(async () => {
  await getEdgeDb();
  edgeIdentity.set(f.admin);
  // Every third row is an injury in which one person died; none is typed "fatality".
  await adminSql(`insert into public.incidents (site_id, type, severity, description, occurred_at, fatalities, client_ref, reported_by_id)
    select '${f.siteA}', 'injury', 'medium', 'volume fixture', now() - (g % 300) * interval '1 day', case when g % 3 = 0 then 1 else 0 end, '${REF}' || g, '${f.admin}'
    from generate_series(1, ${N}) g`);
});
afterAll(async () => {
  await adminSql(`delete from public.incidents where client_ref like '${REF}%'`);
});

describe("dashboard figures match the database", () => {
  test("deaths are counted on every incident type", async () => {
    const stats = await rpc("mg_command_center_stats");
    const truth = Number(await one(`select sum(coalesce(fatalities, case when type = 'fatality' then 1 else 0 end)) from public.incidents`));
    expect(truth).toBeGreaterThan(6000);
    expect(Number(stats.fatalities)).toBe(truth);
    expect(Number(stats.incidentsTotal)).toBe(Number(await one(`select count(*) from public.incidents`)));
  });
  test("open findings exclude resolved and verified", async () => {
    const stats = await rpc("mg_command_center_stats");
    expect(Number(stats.findingsOpen)).toBe(Number(await one(`select count(*) from public.findings where status in ('open','acknowledged')`)));
  });
  test("an answer awaiting review is not overdue", async () => {
    const stats = await rpc("mg_command_center_stats");
    expect(Number(stats.correctiveActionsOverdue)).toBe(Number(await one(`select count(*) from public.corrective_actions where status not in ('closed','verified','submitted') and due_at < now()`)));
    expect(Number(stats.correctiveActionsAwaitingReview)).toBe(Number(await one(`select count(*) from public.corrective_actions where status = 'submitted'`)));
  });
  test("default trends start on a whole week or month and total what is in range", async () => {
    for (const [bucket, unit, back] of [["month", "month", 11], ["week", "week", 11]] as const) {
      const series = await rpc("mg_trend_series", { p_metric: "incidents", p_bucket: bucket });
      const truth = await one(`select count(*) from public.incidents where occurred_at >= (date_trunc('${unit}', now() at time zone 'UTC') - interval '${back} ${unit}s') at time zone 'UTC'
        and occurred_at < (((now() at time zone 'UTC')::date + 1)::timestamp at time zone 'UTC')`);
      expect(Number(series.total)).toBe(Number(truth));
      expect((series.points as unknown[]).length).toBe(12);
    }
  });
  test("audit activity counts every entry in the window, past 200", async () => {
    await adminSql(`insert into public.audit_log (actor_id, action, summary) select '${f.admin}', 'acc.probe', '${REF}' from generate_series(1, 450)`).catch(() => null);
    const activity = await rpc("mg_audit_activity", { p_days: 14 });
    const truth = Number(await one(`select count(*) from public.audit_log where created_at >= ((now() at time zone 'UTC')::date - 13)::timestamp at time zone 'UTC' and created_at <= now()`));
    expect(Number(activity.total)).toBe(truth);
    expect((activity.days as unknown as { entries: number }[]).reduce((n, d) => n + d.entries, 0)).toBe(truth);
  });
});

describe("chart rules", () => {
  test("a cut-off list keeps the true total", () => {
    const rows = recordBars(Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`county ${i}`, i + 1])));
    expect(rows.length).toBe(8);
    expect(rows.reduce((n, r) => n + r.value, 0)).toBe(120);
  });
  test("a company with incidents but nothing overdue is still ranked", () => {
    const rows = [...Array.from({ length: 12 }, (_, i) => ({ name: `c${i}`, incidents30d: 1 })), { name: "busy", incidents30d: 50 }];
    expect(companyIncidentRows(rows)[0].name).toBe("busy");
  });
  test("death rule", () => {
    expect(deathsOf({ type: "fatality" })).toBe(1);
    expect(deathsOf({ type: "injury", fatalities: 2 })).toBe(2);
    expect(isFatalIncident({ type: "vehicle_accident", fatalities: 1 })).toBe(true);
    expect(isFatalIncident({ type: "injury", fatalities: 0 })).toBe(false);
  });
});
