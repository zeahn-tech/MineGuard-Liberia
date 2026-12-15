import { describe, expect, test } from "bun:test";
import { helpTicketProblems, helpCategoryLabel } from "../src/lib/help-ticket";

const ok = {
  name: "Pat Public",
  email: "pat@example.com",
  summary: "My incident list is not showing",
  description: "I open Incidents on my phone and the list is empty; I expect my incidents.",
  category: "incidents_emergency",
};

describe("helpTicketProblems", () => {
  test("a complete form has no problems", () => {
    expect(helpTicketProblems(ok)).toEqual({});
  });
  test("every required field is checked", () => {
    const p = helpTicketProblems({ name: " ", email: "", summary: "abc", description: "short", category: "" });
    expect(Object.keys(p).sort()).toEqual(["category", "description", "email", "name", "summary"]);
  });
  test("rejects a malformed email and an unknown category", () => {
    expect(helpTicketProblems({ ...ok, email: "pat@example" }).email).toMatch(/valid email/);
    expect(helpTicketProblems({ ...ok, category: "bogus" }).category).toMatch(/Choose a category/);
  });
  test("enforces the same length limits as the database", () => {
    expect(helpTicketProblems({ ...ok, summary: "x".repeat(121) }).summary).toMatch(/at most 120/);
    expect(helpTicketProblems({ ...ok, description: "x".repeat(2001) }).description).toMatch(/at most 2000/);
  });
  test("labels a category", () => {
    expect(helpCategoryLabel("map_sites")).toBe("Map or mining sites");
  });
});
