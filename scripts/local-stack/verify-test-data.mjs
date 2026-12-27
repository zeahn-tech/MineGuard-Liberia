import { readFileSync } from "node:fs";
import * as L from "./lib.mjs";
const { sql, rpc, http } = L;
let pass = 0, fail = 0;
const check = (name, ok, extra = "") => { ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  [" + extra + "]" : ""}`); };
const M = new URL("../../supabase/maintenance/", import.meta.url).pathname;
const past = () => new Date(Date.now() - 200).toISOString();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const triggers = sql("select string_agg(t.tgname || ' on ' || t.tgrelid::regclass::text, '; ' order by 1) from pg_trigger t where t.tgname in ('platform_developers_protect','profiles_protect_developer','mfa_factors_protect_developer','test_data_enrolments_eligible','test_data_enrolments_append_only','test_data_manifests_append_only','test_data_manifest_items_append_only','protect_objects_delete') and t.tgenabled <> 'D'");
check("all eight guard triggers exist and are enabled", triggers.split("; ").length === 8, triggers);

// tick every eligible item of a preview, the way the screen does, and enrol it
async function tickAll(token, id, phrase) {
  const seqs = [];
  for (let o = 0; ; o += 500) {
    const page = (await rpc("mg_test_data_manifest_items", token, { p_manifest: id, p_offset: o, p_limit: 500 })).body;
    seqs.push(...page.filter((i) => i.class === "include").map((i) => i.seq));
    if (page.length < 500) break;
  }
  const res = await rpc("mg_test_data_enrol_selected", token, { p_manifest: id, p_seqs: seqs, p_phrase: phrase ?? `ENROL ${seqs.length} TEST RECORDS` });
  return { ...res, ticked: seqs.length };
}

// ---- accounts, created through the real Auth service
const dev1 = await L.signUp("dev.one@example.test", "Dev One"), dev2 = await L.signUp("dev.two@example.test", "Dev Two");
const ministry = {};
for (const role of ["registrar", "supervisor", "inspector", "admin"]) {
  ministry[role] = await L.signUp(`ministry.${role}@example.test`, `Ministry ${role}`);
  sql(`update public.profiles set role='${role}', scope='national', profile_complete=true where id='${ministry[role].id}'`);
}
const company = await L.signUp("company.admin@example.test", "Company Admin");
for (const d of [dev1, dev2]) sql(`update public.profiles set role='admin', scope='national', profile_complete=true where id='${d.id}'`);
const grant = readFileSync(M + "grant_developer.sql", "utf8").replace("replace-with-email-1@example.org", dev1.email).replace("replace-with-email-2@example.org", dev2.email);
sql(grant);
check("grant_developer.sql grants both developers", sql("select count(*) from public.platform_developers where revoked_at is null") === "2");

// ---- synthetic legacy data
const org = sql("insert into public.organizations (name, kind, status) values ('Synthetic Mining Ltd','operator','approved') returning id");
sql(`insert into public.organization_members (organization_id, user_id, org_role, status) values ('${org}','${company.id}','company_admin','active')`);
sql(`insert into public.emergency_contacts (organization_id, name, phone) values ('${org}','Synthetic One','0770 000 001'), ('${org}','Synthetic Two','0770 000 002')`);
sql(`insert into public.public_content (kind, slug, title, status, content_key) values ('announcement','synthetic-a','Synthetic announcement','draft', gen_random_uuid()), ('announcement','synthetic-b','Synthetic archived','archived', gen_random_uuid())`);
const report = await rpc("submit_community_report", undefined, { p_tracking_code: "SYNTH-TRACK-0001", p_category: "environmental_damage", p_description: "Synthetic community report for the local stack test.", p_county: "Bong", p_district: "Test district", p_community: "Test community" });
check("anonymous community report through the real API", report.status < 300, String(report.status) + " " + JSON.stringify(report.body).slice(0, 90));
const upload = (bucket, path, token) => fetch(`${L.BASE}/storage/v1/object/${bucket}/${path}`, { method: "POST", headers: { apikey: L.ANON, Authorization: `Bearer ${token}`, "Content-Type": "image/jpeg" }, body: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]) });
check("developer avatar uploaded through Storage", (await upload("avatars", `${dev1.id}/avatar.jpg`, dev1.token)).ok);
check("test account avatar uploaded through Storage", (await upload("avatars", `${company.id}/avatar.jpg`, company.token)).ok);
check("evidence file uploaded through Storage", (await upload("evidence", `${ministry.inspector.id}/photo.jpg`, ministry.inspector.token)).ok);
// files and the records that point at them
const insp = ministry.inspector.id;
const put = (name, token = ministry.inspector.token) => upload("evidence", name, token);
const shot = async (user) => {
  const name = `${user.id}/${crypto.randomUUID()}.png`;
  const res = await fetch(`${L.BASE}/storage/v1/object/help-screenshots/${name}`, { method: "POST", headers: { apikey: L.ANON, Authorization: `Bearer ${user.token}`, "Content-Type": "image/png" }, body: Buffer.from([0x89, 0x50, 0x4e, 0x47]) });
  return res.ok ? name : `FAILED ${res.status} ${await res.text()}`;
};
const help = (who, path, at = "now()") => sql(`insert into public.help_requests (reporter_id, description, screenshot_path, created_at) values ('${who}','synthetic problem report','${path}', ${at})`);
const linked = await shot(company), shared = await shot(company), foreign = await shot(ministry.inspector);
check("orphan file uploaded; three help screenshots uploaded", (await put(`${insp}/orphan.jpg`)).ok && ![linked, shared, foreign].some((n) => n.startsWith("FAILED")), [linked, shared, foreign].find((n) => n.startsWith("FAILED")) ?? "");
help(company.id, linked); help(company.id, shared); help(company.id, shared); help(company.id, foreign);
// ambiguous: one file referenced by an enrolled record and by one that stays outside the cutoff
const ambiguous = await shot(company);
help(company.id, ambiguous);
sql(`insert into public.help_requests (description, screenshot_path, created_at) values ('synthetic future report','${ambiguous}', now() + interval '1 day')`);
// ambiguous: a bucket the classification does not know
sql("insert into storage.buckets (id, name, public) values ('zz-unknown','zz-unknown', false) on conflict do nothing");
const stray = await fetch(`${L.BASE}/storage/v1/object/zz-unknown/stray.jpg`, { method: "POST", headers: { apikey: L.SERVICE, Authorization: `Bearer ${L.SERVICE}`, "Content-Type": "image/jpeg" }, body: Buffer.from([0xff, 0xd8]) });
check("file uploaded to a bucket the rules do not know", stray.ok, String(stray.status));

sql(`update public.profiles set avatar_path = id::text || '/avatar.jpg' where id in ('${company.id}','${dev1.id}')`);
await sleep(400);

// ---- refusals
const count = () => Number(sql("select coalesce(sum(attempts),0) from public.test_data_refusals"));
let r = await rpc("mg_test_data_status", dev1.token);
check("developer with no factor: 403 MFA_REQUIRED", r.status === 403 && r.body.refused === "MFA_REQUIRED", `${r.status} ${JSON.stringify(r.body)}`);
check("...and the refusal is committed", count() === 1);
r = await rpc("mg_test_data_create_manifest", company.token, { p_cutoff: past() });
check("company admin: 403 FORBIDDEN", r.status === 403 && r.body.refused === "FORBIDDEN");
r = await rpc("mg_test_data_enrol_selected", ministry.admin.token, { p_manifest: crypto.randomUUID(), p_seqs: [1], p_phrase: "x" });
check("Ministry admin: 403 FORBIDDEN", r.status === 403 && r.body.refused === "FORBIDDEN");
for (let i = 0; i < 5; i++) await rpc("mg_test_data_status", company.token);
check("accounts without a role are pooled: repeats raise one counter", sql(`select count(*)||'/'||sum(attempts) from public.test_data_refusals where actor_id='00000000-0000-0000-0000-000000000000' and function_name='status'`) === "1/5");
check("accounts with a role are logged by id", sql(`select count(*) from public.test_data_refusals where actor_id='${ministry.admin.id}'`) === "1");
check("audit_log has one entry per account+function+hour", sql("select count(*) from public.audit_log where action='test_data.refused'") === "4");
r = await rpc("mg_test_data_status", undefined);
check("signed out: refused by the database grants (401)", r.status === 401, String(r.status));
r = await http("/rest/v1/test_data_refusals?select=*", { token: company.token, method: "GET" });
check("clients cannot read the refusal table", r.status === 403, String(r.status));
r = await http("/rest/v1/rpc/mg_test_data_status", { token: company.token, method: "GET" });
check("GET cannot call the functions", r.status >= 400, String(r.status));

// ---- second factor, through GoTrue
const f1 = await L.addFactor(dev1.token, "phone");
check("developer 1 enrols TOTP and reaches aal2", !!f1.token);
r = await L.removeFactor(f1.token, f1.factorId);
check("developer cannot remove the only factor", r.status >= 400, `${r.status} ${JSON.stringify(r.body).slice(0, 80)}`);
check("...factor still verified", sql(`select status from auth.mfa_factors where id='${f1.factorId}'`) === "verified");
const aal1 = await L.signIn(dev1.email);
const sneaky = await L.addFactor(aal1, "attacker");
check("password-only session cannot add a factor once one exists", !!sneaky.error, `${sneaky.error?.status}`);
r = await rpc("mg_test_data_status", aal1);
check("password-only session of an enrolled developer is refused (0116 pre-request, not logged by us)", r.status >= 400, `${r.status}`);
const spare = await L.addFactor(f1.token, "spare");
check("a spare factor can be added from an aal2 session", !!spare.token);
r = await L.removeFactor(spare.token, f1.factorId);
check("with a spare verified, the old factor can be removed", r.status === 200, String(r.status));
r = await L.removeFactor(spare.token, spare.factorId);
check("the last remaining factor cannot", r.status >= 400, String(r.status));
const D = spare.token;
const f2 = await L.addFactor(dev2.token, "phone");
const userF = await L.addFactor(company.token, "phone");
r = await L.removeFactor(userF.token, userF.factorId);
check("non-developers can still remove their factor", r.status === 200, String(r.status));
r = await fetch(`${L.BASE}/auth/v1/admin/users/${dev2.id}`, { method: "DELETE", headers: { apikey: L.SERVICE, Authorization: `Bearer ${L.SERVICE}` } });
check("Auth admin API cannot delete a developer", r.status >= 400 && sql(`select count(*) from auth.users where id='${dev2.id}'`) === "1", String(r.status));
r = await fetch(`${L.BASE}/auth/v1/admin/users/${dev2.id}/factors/${f2.factorId}`, { method: "DELETE", headers: { apikey: L.SERVICE, Authorization: `Bearer ${L.SERVICE}` } });
check("Auth admin API cannot strip a developer's factor", r.status >= 400, String(r.status));

// ---- preview, reconciled against an independent count
await sleep(300);
r = await rpc("mg_test_data_create_manifest", D, { p_cutoff: past() });
check("developer creates the preview", r.status === 200 && r.body.item_count > 0, `items=${r.body.item_count}`);
const m = r.body;
console.log("      blockers:", JSON.stringify(m.summary.blockers));
const PROTECTED = "admin_areas,admin_boundaries,county_codes,inspection_templates,inspection_template_versions,risk_config_versions,permissions,platform_developers,platform_settings,voice_retention_policy,meta,rate_limits,site_code_counters,audit_log,account_restriction_events,voice_disposal_log,evidence_url_audit,report_attachment_url_audit,ai_request_log,test_data_manifests,test_data_manifest_items,test_data_enrolments,test_data_state,test_data_refusals".split(",");
const tables = sql("select string_agg(relname, ',' order by relname) from pg_class c join pg_namespace n on n.oid=c.relnamespace where nspname='public' and relkind in ('r','p')").split(",");
const sum = (kind, t) => m.summary.counts.filter((c) => c.kind === kind && c.item_table === t).reduce((a, c) => a + c.n, 0);
let mismatches = [], nonEmpty = [];
for (const t of tables.filter((t) => !PROTECTED.includes(t))) {
  const want = Number(sql(`select count(*) from public.${t}`)), got = sum(t === "profiles" ? "account" : "row", t);
  if (want !== got) mismatches.push(`${t} ${got}/${want}`);
  if (want) nonEmpty.push(`${t}=${want}`);
}
check("every row of every non-protected table is in the preview", mismatches.length === 0, mismatches.join("; ") || nonEmpty.join(" "));
check("no protected table is in the preview", !m.summary.counts.some((c) => PROTECTED.includes(c.item_table)));
const files = m.summary.counts.filter((c) => c.kind === "file");
check("every Storage object is in the preview", files.reduce((a, c) => a + c.n, 0) === Number(sql("select count(*) from storage.objects")), files.map((c) => `${c.item_table}:${c.class}:${c.n}`).join(" "));
let items = [], page;
do { page = (await rpc("mg_test_data_manifest_items", D, { p_manifest: m.id, p_offset: items.length, p_limit: 500 })).body; items.push(...page); } while (page.length === 500);
const fileClass = (name) => { const i = items.find((x) => x.kind === "file" && x.record_key.name === name); return i ? `${i.class}:${i.reason}` : "missing"; };
check("file referenced by an enrolled record: include", fileClass(linked) === "include:referenced_by_enrolled", fileClass(linked));
check("record points at a file in another account's folder: needs_review", fileClass(foreign) === "needs_review:owner_mismatch", fileClass(foreign));
check("file referenced by nothing: needs_review", fileClass(`${insp}/orphan.jpg`) === "needs_review:orphaned", fileClass(`${insp}/orphan.jpg`));
check("developer's referenced avatar: protected", fileClass(`${dev1.id}/avatar.jpg`) === "developer_protected:referenced_by_developer", fileClass(`${dev1.id}/avatar.jpg`));
const cls = (id) => items.find((i) => i.kind === "account" && i.record_key.id === id)?.class;
check("all four Ministry accounts would be enrolled", Object.values(ministry).every((u) => cls(u.id) === "include"));
check("both developers are excluded", [dev1, dev2].every((u) => cls(u.id) === "developer_protected"));
const inc = (t) => items.filter((i) => i.item_table === t && i.class === "include").length;
check("public content and emergency contacts included", inc("public_content") === 2 && inc("emergency_contacts") === 2, `${inc("public_content")}, ${inc("emergency_contacts")}`);
check("developer avatar protected, test avatar included", items.some((i) => i.kind === "file" && i.record_key.name.startsWith(dev1.id) && i.class === "developer_protected") && items.some((i) => i.kind === "file" && i.record_key.name.startsWith(company.id) && i.class === "include"));

// ---- cutoff
const cut = past(); await sleep(400);
sql(`insert into public.organizations (name, kind, status) values ('Registered After Cutoff','operator','approved')`);
r = (await rpc("mg_test_data_create_manifest", D, { p_cutoff: cut })).body;
check("a later company is classed after_cutoff", r.summary.counts.some((c) => c.item_table === "organizations" && c.class === "after_cutoff" && c.n === 1));
sql(`insert into public.notifications (user_id, kind, title, body, source_key, severity, link_to, event_at) values ('${dev1.id}','ca_deadline','t','b','local-test-1','info','/portal', now())`);
r = (await rpc("mg_test_data_create_manifest", D, { p_cutoff: cut })).body;
check("a developer's newer activity is not a false blocker", r.summary.blockers.length === 0, JSON.stringify(r.summary.blockers));
sql(`insert into public.emergency_contacts (organization_id, name, phone) values ('${org}','Later','0770 000 003')`);
r = (await rpc("mg_test_data_create_manifest", D, { p_cutoff: cut })).body;
check("a newer record under an older company blocks", r.summary.blockers.some((b) => b.table === "emergency_contacts"), JSON.stringify(r.summary.blockers));
let e = await tickAll(D, r.id);
check("...and enrolment is refused because the newer attached record cannot be ticked", e.status === 400 && /INCOMPLETE/.test(e.body.message), `${e.status} ${e.body.message}`);

const classOf = (mf, name) => sql(`select class||':'||reason from public.test_data_manifest_items where manifest_id='${mf}' and kind='file' and record_key->>'name'='${name}'`);
const probe = (await rpc("mg_test_data_create_manifest", D, { p_cutoff: past() })).body;
for (const [label, name, want] of [["shared by two enrolled records", shared, "needs_review:shared"], ["ambiguous (one reference outside the cutoff)", ambiguous, "needs_review:mixed_references"],
  ["ambiguous (unknown bucket)", "stray.jpg", "needs_review:unknown_bucket"], ["owner mismatch", foreign, "needs_review:owner_mismatch"], ["orphaned", `${insp}/orphan.jpg`, "needs_review:orphaned"]])
  check(`${label}: ${want}`, classOf(probe.id, name) === want, classOf(probe.id, name));

// ---- a table nobody classified stops enrolment
sql("create table public.zz_unclassified (id int primary key)");
const un = (await rpc("mg_test_data_create_manifest", D, { p_cutoff: past() })).body;
check("unclassified table is reported by the preview", un.summary.blockers.some((x) => x.reason === "unclassified table" && x.table === "zz_unclassified"), JSON.stringify(un.summary.blockers.filter((x) => x.reason === "unclassified table")));
let z = await tickAll(D, un.id);
check("...and enrolment fails", z.status === 400 && /BLOCKED/.test(z.body.message), `${z.status} ${z.body.message}`);
z = await tickAll(D, probe.id);
check("...also for a preview made before the table existed", z.status === 400 && /BLOCKED/.test(z.body.message), `${z.status} ${z.body.message}`);
check("...and nothing was enrolled", sql("select count(*) from public.test_data_enrolments") === "0");
sql("drop table public.zz_unclassified");

// ---- enrol, seal, close
const snap = () => sql("select (select count(*) from public.profiles)||','||(select count(*) from public.organizations)||','||(select count(*) from storage.objects)||','||(select count(*) from auth.users)");
await sleep(400);
const final = (await rpc("mg_test_data_create_manifest", D, { p_cutoff: past() })).body, before = snap();
e = await tickAll(D, final.id, "ENROL");
check("wrong phrase refused", e.status === 400 && /CONFIRM/.test(e.body.message));
e = await tickAll(D, final.id);
check("enrolling the ticked items succeeds", e.status === 200 && e.body.enrolled === e.ticked, `${e.status} ${JSON.stringify(e.body).slice(0, 120)}`);
check("registry matches what was ticked; application data unchanged", Number(sql("select count(*) from public.test_data_enrolments")) === e.ticked && snap() === before, `${e.ticked}`);
// ---- choose one company: what is attached is listed; a second batch and removal work
const next = (await rpc("mg_test_data_prepare", D)).body;
const group = async (table, enrolled) => (await rpc("mg_test_data_list", D, { p_manifest: next.id, p_table: table, p_enrolled: enrolled })).body;
const listedOrg = (await group("organizations", true)).items[0];
check("listed company is shown by name", listedOrg?.label === "Synthetic Mining Ltd", listedOrg?.label);
const out = (await rpc("mg_test_data_plan", D, { p_manifest: next.id, p_seqs: [listedOrg.seq], p_remove: true })).body;
let u = await rpc("mg_test_data_unenrol", D, { p_manifest: next.id, p_seqs: [listedOrg.seq], p_phrase: `REMOVE ${out.count} TEST RECORDS` });
check("company and what travels with it can be taken off the list", u.status === 200 && u.body.removed === out.count && snap() === before, `${u.status} ${JSON.stringify(u.body)}`);
// taking an attached record off takes the company off too, because the company cannot go without it
const contact = (await group("emergency_contacts", true)).items[0];
let u2 = await rpc("mg_test_data_enrol_selected", D, { p_manifest: next.id, p_seqs: [(await group("organizations", false)).items[0].seq], p_phrase: "ENROL 1 TEST RECORDS" });
check("a company can be ticked again while everything attached is still listed", u2.status === 200, `${u2.status}`);
const pair = (await rpc("mg_test_data_plan", D, { p_manifest: next.id, p_seqs: [contact.seq], p_remove: true })).body;
u2 = await rpc("mg_test_data_unenrol", D, { p_manifest: next.id, p_seqs: [contact.seq], p_phrase: `REMOVE ${pair.count} TEST RECORDS` });
check("removing an attached record removes its company too", u2.status === 200 && pair.count === 2, JSON.stringify(pair.extra?.map((i) => i.label)));
const free = (await group("organizations", false)).items.find((i) => i.label === "Synthetic Mining Ltd");
const plan = (await rpc("mg_test_data_plan", D, { p_manifest: next.id, p_seqs: [free.seq], p_remove: false })).body;
u = await rpc("mg_test_data_enrol_selected", D, { p_manifest: next.id, p_seqs: [free.seq], p_phrase: "ENROL 1 TEST RECORDS" });
check("ticking a company alone is refused while a record is attached and not ticked", u.status === 400 && /INCOMPLETE/.test(u.body.message), `${plan.extra.length} attached`);
u = await rpc("mg_test_data_enrol_selected", D, { p_manifest: next.id, p_seqs: plan.all, p_phrase: `ENROL ${plan.count} TEST RECORDS` });
check("...and accepted with it, as a later batch", u.status === 200 && u.body.enrolled === plan.count, `${u.status} ${JSON.stringify(u.body)}`);
e = await rpc("mg_test_data_close_enrolment", D, { p_phrase: "CLOSE TEST DATA ENROLMENT" });
check("close switch works with safeupdate loaded", e.status === 200, `${e.status}`);
e = await rpc("mg_test_data_status", D);
check("status lists developers and refused attempts", e.body.developers.length === 2 && e.body.refusals.length >= 4);

for (const [label, bucket, name] of [["orphaned", "evidence", `${insp}/orphan.jpg`], ["shared", "help-screenshots", shared], ["ambiguous (mixed)", "help-screenshots", ambiguous],
  ["ambiguous (unknown bucket)", "zz-unknown", "stray.jpg"], ["owner-mismatched", "help-screenshots", foreign]]) {
  check(`${label} file is not in the registry after enrolment`, sql(`select count(*) from public.test_data_enrolments where record_key->>'name' = '${name}'`) === "0");
  let denied = "";
  try { sql(`insert into public.test_data_enrolments (kind,item_table,record_key,manifest_id,enrolled_by) values ('file','${bucket}',jsonb_build_object('name','${name}'),'${final.id}','${dev1.id}')`); } catch (x) { denied = String(x.stderr); }
  check(`${label} file is refused by the database, even for the owner`, /NOT_ELIGIBLE/.test(denied));
}
check("every file in the registry has exactly the eligible classification", sql(`select count(*) from public.test_data_enrolments e where e.kind='file' and not exists (select 1 from public.test_data_manifest_items i where i.manifest_id=e.manifest_id and i.item_table=e.item_table and i.record_key=e.record_key and i.class='include' and i.reason='referenced_by_enrolled')`) === "0");

// ---- flood: many refused calls at once
const flooders = [];
for (let i = 0; i < 4; i++) flooders.push(await L.signUp(`flood.${i}@example.test`, `Flood ${i}`));
const rows = () => Number(sql("select count(*) from public.test_data_refusals")), audits = () => Number(sql("select count(*) from public.audit_log where action='test_data.refused'"));
const fns = ["mg_test_data_status"], r0 = rows(), a0 = audits(), t0 = Date.now(), codes = {};
for (let done = 0; done < 2000; done += 40) {
  const batch = await Promise.all(Array.from({ length: 40 }, (_, i) => rpc(fns[0], flooders[(done + i) % 4].token).catch(() => ({ status: "error" }))));
  for (const b of batch) codes[b.status] = (codes[b.status] ?? 0) + 1;
}
const secs = ((Date.now() - t0) / 1000).toFixed(1);
check("2,000 concurrent refused calls are all answered 403", codes[403] === 2000, JSON.stringify(codes) + ` in ${secs}s`);
check("...adding at most one refusal row and one audit row", rows() - r0 <= 1 && audits() - a0 <= 1, `rows +${rows() - r0}, audit +${audits() - a0}`);
check("...and the pooled counter stops at 1000", Number(sql("select max(attempts) from public.test_data_refusals")) <= 1040, sql("select max(attempts) from public.test_data_refusals"));

// ---- owner scripts
sql(readFileSync(M + "revoke_developer.sql", "utf8").replace("replace-with-email@example.org", dev2.email));
check("revoke_developer.sql revokes", sql(`select revoked_at is not null from public.platform_developers where user_id='${dev2.id}'`) === "t");
r = await rpc("mg_test_data_status", f2.token);
check("revoked developer: 403 FORBIDDEN", r.status === 403 && r.body.refused === "FORBIDDEN");
// ---- recovery: the developer has lost the authenticator
const before1 = sql(`select count(*) from auth.mfa_factors where user_id='${dev1.id}' and status='verified'`);
sql(readFileSync(M + "recover_developer_factor.sql", "utf8").replace("replace-with-email@example.org", dev1.email));
check("recovery script removes the lost factor", before1 === "1" && sql(`select count(*) from auth.mfa_factors where user_id='${dev1.id}'`) === "0");
check("...and is audited", sql("select count(*) from public.audit_log where action='developer.factor_recovery'") === "1");
const pw = await L.signIn(dev1.email);
r = await rpc("mg_test_data_status", pw);
check("until a new factor exists the developer is refused", r.status === 403 && r.body.refused === "MFA_REQUIRED", String(r.status));
const again = await L.addFactor(pw, "new phone");
r = await rpc("mg_test_data_status", again.token);
check("after enrolling again with the password session, access returns", !!again.token && r.status === 200, String(r.status));
r = await L.removeFactor(again.token, again.factorId);
check("...and the new factor is protected", r.status >= 400, String(r.status));
// two removals at the same instant must not leave zero factors
const extra = await L.addFactor(again.token, "tablet");
const both = await Promise.all([L.removeFactor(extra.token, again.factorId), L.removeFactor(extra.token, extra.factorId)]);
check("concurrent removal of both factors leaves at least one", Number(sql(`select count(*) from auth.mfa_factors where user_id='${dev1.id}' and status='verified'`)) >= 1, both.map((x) => x.status).join(","));
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
