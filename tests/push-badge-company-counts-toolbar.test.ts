// Status-bar push icon, collapsed push text on the Emergency screens, in-app notification counts on the company menu,
// and the Safety analytics toolbar layout.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  EMPTY_OPERATOR_ATTENTION,
  notificationCountsByRoute,
  operatorRowCounts,
} from "@/lib/nav-attention";

const ROOT = join(import.meta.dir, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

describe("push notification small icon", () => {
  const sw = read("public/sw.js");
  test("every notification uses the monochrome badge, never the full-colour app icon, as its small icon", () => {
    expect(existsSync(join(ROOT, "public/icons/badge-96.v2.png"))).toBe(true);
    expect(sw).not.toMatch(/badge:\s*"\.\/icons\/pwa-/);
    expect((sw.match(/badge:\s*"\.\/icons\/badge-96\.v2\.png"/g) ?? []).length).toBe(3);
  });
  test("the badge is precached so it shows offline, and the large icon is unchanged", () => {
    expect(sw).toContain('"./icons/badge-96.v2.png",');
    expect((sw.match(/icon:\s*"\.\/icons\/pwa-192\.v2\.png"/g) ?? []).length).toBe(3);
  });
  test("the badge is a real PNG with transparency (alpha channel), 96 x 96", () => {
    const b = readFileSync(join(ROOT, "public/icons/badge-96.v2.png"));
    expect(b.subarray(1, 4).toString()).toBe("PNG");
    expect(b.readUInt32BE(16)).toBe(96);
    expect(b.readUInt32BE(20)).toBe(96);
    expect(b[25]).toBe(6); // colour type 6 = RGBA
  });
});

describe("Emergency screens fold away the push explanation", () => {
  test.each(["src/pages/emergency/EmergencyConsole.tsx", "src/pages/emergency/EmergencyAlertPage.tsx"])("%s", (f) => {
    expect(read(f)).toContain("<PushSetupCard compact />");
    expect(read(f)).not.toContain("<PushSetupCard />");
  });
});

describe("company menu: in-app notification counts", () => {
  const routes = ["/operate", "/operate/findings", "/operate/notices", "/operate/team", "/operate/company", "/operate/sites"];
  test("unread notifications are counted on the page they link to; read ones and the overview are not", () => {
    const c = notificationCountsByRoute(
      [
        { linkTo: "/operate/notices", read: false },
        { linkTo: "/operate/notices/abc?x=1#top", read: false },
        { linkTo: "/operate/notices", read: true },
        { linkTo: "/operate", read: false },
        { linkTo: "/portal/notices", read: false },
      ],
      routes,
    );
    expect(c).toEqual({ "/operate/notices": 2 });
  });
  test("rows with a server count keep it and are not double counted with the bell", () => {
    const server = { ...EMPTY_OPERATOR_ATTENTION, team: 2 };
    const c = operatorRowCounts(
      server,
      [{ linkTo: "/operate/team", read: false }, { linkTo: "/operate/notices", read: false }, { linkTo: "/operate/company", read: false }],
      routes,
    );
    expect(c).toEqual({ "/operate/team": 2, "/operate/notices": 1, "/operate/company": 1 });
  });
  test("nothing loaded yet is nothing shown", () => {
    expect(operatorRowCounts(undefined, undefined, routes)).toEqual({});
  });
  test("the company layout renders those counts on the drawer rows and the menu dot", () => {
    const src = read("src/pages/operate/OperatorLayout.tsx");
    expect(src).toContain("operatorRowCounts(");
    expect(src).toContain("counts={rowCounts}");
  });
});

describe("Safety analytics toolbar", () => {
  const src = read("src/pages/operate/OperatorAnalytics.tsx");
  test("periods and export/print sit in aligned grids like the Summary report buttons", () => {
    expect(src).toContain('grid grid-cols-2 gap-3 sm:grid-cols-4');
    expect(src).toContain("Export CSV");
    expect(src).toContain("Print / Save as PDF");
    expect(src).toContain("Export incidents (CSV)");
  });
});

describe("Report a problem row: new reports for developers", () => {
  const routes = ["/portal", "/help/report", "/portal/incidents"];
  const notifs = [
    { kind: "help_ticket", read: false },
    { kind: "help_ticket", read: false },
    { kind: "help_ticket", read: true },
    { kind: "ministry_notice", read: false },
  ];
  test("counts unread new-report notifications only", async () => {
    const { problemReportCount } = await import("@/lib/nav-attention");
    expect(problemReportCount(notifs)).toBe(2);
    expect(problemReportCount(undefined)).toBe(0);
    expect(problemReportCount([])).toBe(0);
  });
  test("the Ministry (staff) drawer shows it on the row, next to its server counts", async () => {
    const { staffRowCounts, parseNavAttention } = await import("@/lib/nav-attention");
    const server = parseNavAttention({ incidents: 3 });
    expect(staffRowCounts(server, notifs, routes)).toEqual({ "/help/report": 2, "/portal/incidents": 3 });
    expect(staffRowCounts(server, [], routes)).toEqual({ "/portal/incidents": 3 });
  });
  test("the company drawer shows it too", () => {
    expect(operatorRowCounts(undefined, notifs, ["/operate", "/help/report"])).toEqual({ "/help/report": 2 });
  });
  test("both layouts pass the counts to their rows and the inbox clears them when opened", () => {
    expect(read("src/pages/PortalLayout.tsx")).toContain("staffRowCounts(");
    expect(read("src/pages/PortalLayout.tsx")).toContain("counts={rowCounts}");
    const inbox = read("src/pages/DeveloperHelpInbox.tsx");
    expect(inbox).toContain("api.records.markNotificationRead");
    expect(inbox).toContain('n.kind === "help_ticket"');
  });
});
