// ---------------------------------------------------------------------------
// APP SHELL PARITY — the staff portal, company registry and operator portal are
// separate routed subtrees (deliberately: different gates, different nav), but
// they must present the same chrome: a header that stays in view while the
// page scrolls, and a slide-in navigation drawer with Sign out on phones.
//
// Source contracts, like the rest of this suite: they fail loudly if one shell
// drifts (e.g. a header that scrolls away, or a drawer reverting to an inline
// dropdown that pushes page content down).
// ---------------------------------------------------------------------------

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { appSource } from "./helpers/app-source";

const ROOT = join(import.meta.dir, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

const SHELLS = [
  { name: "staff portal", file: "src/pages/PortalLayout.tsx" },
  { name: "company registry", file: "src/pages/RegistryLayout.tsx" },
  { name: "operator portal", file: "src/pages/operate/OperatorLayout.tsx" },
] as const;

describe.each(SHELLS)("app shell parity — $name", ({ file }) => {
  const src = read(file);

  test("the top bar is a single sticky header (stays in view on scroll, hidden in print)", () => {
    expect((src.match(/<header\b/g) ?? []).length).toBe(1);
    expect(src).toMatch(/<header className="sticky top-0 z-20 [^"]*print:hidden"/);
  });

  test("navigation on phones is a slide-in drawer opened by a labelled menu button", () => {
    expect(src).toContain('aria-label="Open navigation menu"');
    expect(src).toContain("<Sheet open={mobileNavOpen}");
    expect(src).toMatch(/<SheetContent\s+side="left"/);
    // the old inline dropdown toggle must not come back
    expect(src).not.toContain("Toggle navigation");
    expect(src).not.toMatch(/\{mobileNavOpen && \(/);
  });

  test("the menu button uses the shared bordered rounded style", () => {
    expect(src).toContain(
      "rounded border border-border p-2 text-foreground transition-colors hover:bg-accent md:hidden",
    );
  });

  test("Sign out is available in the sidebar and in the drawer, and returns to the landing page", () => {
    expect((src.match(/<LogOut /g) ?? []).length).toBe(2);
    expect(src).toContain("if (!(await signOut())) return;"); // a cancelled push prompt keeps the person signed in
    expect(src).toContain('navigate("/")');
  });

  test("the notification bell is reachable on phones (header) and on desktop (sidebar)", () => {
    expect((src.match(/<NotificationBell/g) ?? []).length).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// PAGE GUTTERS — the operator shell's <main> deliberately has no padding (each
// page owns its gutter), so a page that forgets it renders flush against the
// screen edges on phones. Every operator page must carry the standard
// `p-4 md:p-6` gutter on its root and on its loading / access-denied states.
// ---------------------------------------------------------------------------

import { readdirSync } from "node:fs";

describe("operator pages keep the standard page gutter", () => {
  const pages = readdirSync(join(ROOT, "src/pages/operate")).filter(
    (f) => /^Operator.*\.tsx$/.test(f) && f !== "OperatorLayout.tsx",
  );

  test("the page list is not empty (guards against a moved directory)", () => {
    expect(pages.length).toBeGreaterThanOrEqual(8);
  });

  // OperatorSecurity.tsx is a re-export of the one shared Security page, so the gutter lives there.
  const sourceOf = (file: string) =>
    file === "OperatorSecurity.tsx" ? "src/pages/Security.tsx" : `src/pages/operate/${file}`;

  test.each(pages)("%s carries the p-4 md:p-6 gutter", (file) => {
    expect(read(sourceOf(file))).toContain("p-4 md:p-6");
  });

  test.each(["OperatorTeam.tsx", "OperatorImport.tsx", "OperatorCompany.tsx", "OperatorSiteRequests.tsx"])(
    "%s: no unpadded root and no unpadded early-return states",
    (file) => {
      const src = read(`src/pages/operate/${file}`);
      // root container
      expect(src).not.toMatch(/className="min-w-0 space-y-\d+"/);
      // loading state
      expect(src).not.toContain('<p className="text-sm text-muted-foreground" role="status">Loading…</p>');
      // access-denied / not-approved cards must sit inside a padded wrapper
      expect(src).not.toMatch(/return \(\s*<div className="paper/);
      expect(src).not.toMatch(/return <div className="paper/);
    },
  );
});

// ---------------------------------------------------------------------------
// LANDING — the public masthead is sticky too, and its in-page anchors leave
// room for it so a jump never hides a section title under the header.
// ---------------------------------------------------------------------------

describe("landing page masthead", () => {
  const src = read("src/pages/Landing.tsx");

  test("the masthead is a single sticky header with its own background", () => {
    expect((src.match(/<header\b/g) ?? []).length).toBe(1);
    expect(src).toMatch(/<header className="sticky top-0 z-20 [^"]*bg-background\/95[^"]*"/);
  });

  test("anchored sections keep clear of the sticky masthead", () => {
    expect(src).toMatch(/<section id="capabilities" className="[^"]*scroll-mt-14/);
    expect(src).toMatch(/<section id="principles" className="[^"]*scroll-mt-14/);
  });
});

// ---------------------------------------------------------------------------
// PUBLIC PAGES — one shared sticky banner (PublicHeader) for the legal pages,
// the community report form and tracker, and the invitation / join pages, so
// none of them reintroduces a banner that scrolls away.
// ---------------------------------------------------------------------------

describe("public pages share one sticky banner", () => {
  test("PublicHeader is a single sticky, translucent header linking home", () => {
    const src = read("src/components/PublicHeader.tsx");
    expect((src.match(/<header\b/g) ?? []).length).toBe(1);
    expect(src).toContain('<header className="sticky top-0 z-20 border-b border-border bg-background/95 backdrop-blur">');
    expect(src).toContain('<Link to="/"');
  });

  test.each([
    "src/components/LegalLayout.tsx",
    "src/pages/CommunitySubmit.tsx",
    "src/pages/CommunityTrack.tsx",
    "src/pages/Invitation.tsx",
    "src/pages/Join.tsx",
  ])("%s uses PublicHeader and has no ad-hoc scrolling banner", (file) => {
    const src = read(file);
    expect(src).toContain("<PublicHeader");
    expect(src).not.toContain('<header className="border-b border-border">');
  });
});

// ---------------------------------------------------------------------------
// SHARED PAGES — a page used by more than one shell must look the same in each.
// The operator shell gives pages no padding of their own (each page owns its
// gutter); the profile page is shared and has none, so its operator route must
// supply exactly what the admin shell's <main> supplies.
// ---------------------------------------------------------------------------

describe("the shared profile page looks the same in the operator shell as in the admin shell", () => {
  const main = appSource();
  const adminPad = /<main id="main-content"[^>]*className="[^"]*(px-4 py-6 md:px-8 md:py-8)[^"]*"/.exec(
    read("src/pages/PortalLayout.tsx"),
  )?.[1];

  test("the admin shell pads its main area (the reference)", () => {
    expect(adminPad).toBe("px-4 py-6 md:px-8 md:py-8");
  });

  test("the operator profile route wraps the page in that same padding", () => {
    const operate = main.slice(main.indexOf('path="/operate"'));
    const route = operate.slice(operate.indexOf('path="profile"'), operate.indexOf("/>", operate.indexOf("</div>")) + 2);
    expect(route).toContain(`className="${adminPad}"`);
    expect(route).toContain("<ProfileSettings />");
  });

  test("the registry shell pads its main area too, so its profile route needs no wrapper", () => {
    expect(read("src/pages/RegistryLayout.tsx")).toContain("px-4 py-6 md:px-8 md:py-8");
  });
});

// A tapped drawer tab is followed by a lazily rendered page. A drawer that plays
// its exit animation while that render runs can flash its overlay back on a slow
// phone, so every navigation drawer must unmount instantly on close.
describe.each(SHELLS)("navigation drawer closes without an exit animation — $name", ({ file }) => {
  test("SheetContent is rendered with instantClose", () => {
    expect(read(file)).toMatch(/<SheetContent\s+side="left"\s+instantClose\b/);
  });
});

describe("Sheet instantClose", () => {
  const sheet = read("src/components/ui/sheet.tsx");
  test("removes the exit animation from both the content and the overlay", () => {
    expect(sheet).toContain("instantClose = false");
    expect(sheet.match(/data-\[state=closed\]:animate-none!/g)?.length).toBe(2);
  });
});
