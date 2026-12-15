// ---------------------------------------------------------------------------
// Incident status dropdown (company portal): the new value shows at once, a failed save puts the old value back,
// and a later choice is never undone by an earlier, slower request. Real React over happy-dom; the save is a fake
// passed through the data-layer object (no module mocking).
// ---------------------------------------------------------------------------
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";

type Status = "reported" | "investigating" | "closed";
type Save = (a: { incidentId: string; status: Status }) => Promise<void>;

let createRoot: typeof import("react-dom/client").createRoot;
let Harness: (p: { stored: Status }) => ReturnType<typeof createElement>;
let apiRef: { records: { setIncidentStatus: Save } };
let realSave: Save;

beforeAll(async () => {
  GlobalRegistrator.register();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  createRoot = (await import("react-dom/client")).createRoot;
  const { api } = await import("../src/lib/backend");
  apiRef = api as unknown as typeof apiRef;
  realSave = apiRef.records.setIncidentStatus; // the real data layer is shared with other test files: put it back afterwards
  const { IncidentStatusSelect } = await import("../src/components/IncidentStatusSelect");
  const { useIncidentStatusChange } = await import("../src/hooks/use-incident-status");
  Harness = ({ stored }) => {
    const s = useIncidentStatusChange();
    const shown = s.statusOf("inc-1", stored);
    return createElement(IncidentStatusSelect, {
      value: shown,
      pending: s.isPending("inc-1"),
      label: "Status",
      onChange: (next: Status) => void s.change("inc-1", shown, next),
    });
  };
});
afterAll(async () => {
  apiRef.records.setIncidentStatus = realSave;
  await GlobalRegistrator.unregister();
});

async function mount(stored: Status) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root: Root = createRoot(host);
  await act(async () => root.render(createElement(Harness, { stored })));
  const select = host.querySelector("select") as HTMLSelectElement;
  return { host, root, select };
}
async function choose(select: HTMLSelectElement, value: Status) {
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

describe("incident status dropdown", () => {
  test("offers exactly the three statuses", async () => {
    const { select, root } = await mount("reported");
    expect(Array.from(select.options).map((o) => o.value)).toEqual(["reported", "investigating", "closed"]);
    await act(async () => root.unmount());
  });

  test("the new value shows immediately, before the save has finished", async () => {
    let release!: () => void;
    const calls: string[] = [];
    apiRef.records.setIncidentStatus = (a) => {
      calls.push(a.status);
      return new Promise<void>((r) => (release = r));
    };
    const { select, root } = await mount("reported");
    await choose(select, "investigating");
    expect(select.value).toBe("investigating"); // not waiting for the network
    expect(select.getAttribute("aria-busy")).toBe("true");
    expect(calls).toEqual(["investigating"]);
    await act(async () => release());
    await flush();
    expect(select.value).toBe("investigating");
    expect(select.getAttribute("aria-busy")).toBeNull();
    await act(async () => root.unmount());
  });

  test("a failed save puts the previous value back", async () => {
    apiRef.records.setIncidentStatus = () => Promise.reject(new Error("FORBIDDEN: nope"));
    const { select, root } = await mount("reported");
    await choose(select, "closed");
    await flush();
    expect(select.value).toBe("reported");
    expect(select.getAttribute("aria-busy")).toBeNull();
    await act(async () => root.unmount());
  });

  test("an older, slower failure cannot undo a newer choice", async () => {
    const fails: ((e: Error) => void)[] = [];
    const done: (() => void)[] = [];
    let n = 0;
    apiRef.records.setIncidentStatus = () =>
      new Promise<void>((res, rej) => {
        if (n++ === 0) fails.push(rej);
        else done.push(res);
      });
    const { select, root } = await mount("reported");
    await choose(select, "investigating"); // first request, still in flight
    await choose(select, "closed"); // second request supersedes it
    await act(async () => fails[0](new Error("slow failure")));
    await flush();
    expect(select.value).toBe("closed");
    await act(async () => done[0]());
    await flush();
    expect(select.value).toBe("closed");
    await act(async () => root.unmount());
  });
});
