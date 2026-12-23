import { describe, expect, it } from "vitest";
import type { Catalog, ConnectProgress } from "../transport/types";
import { loadLine, loadSteps } from "./progress";

const loading = (progress?: ConnectProgress, more: Partial<Catalog> = {}): Catalog => ({
  context: "dev", resources: [], namespaces: [], loading: true, pending: ["resources", "namespaces"], gen: 1, progress, ...more,
});
const show = (c: Catalog) => loadSteps(c).map((s) => `${s.state} ${s.text}${s.detail ? ` · ${s.detail}` : ""}`);

describe("loadSteps", () => {
  it("logging in: the plugin and for how long; a long one may wait for the user", () => {
    const p: ConnectProgress = { step: "login", plugin: "kubectl-gardenlogin", host: "api.dev", loginMs: 2300 };
    expect(show(loading(p))).toEqual(["active logging in with kubectl-gardenlogin · 2s", "waiting connect to api.dev", "waiting fetch resource types", "waiting fetch namespaces"]);
    expect(loadSteps(loading(p))[0]!.note).toBeUndefined();
    expect(loadSteps(loading({ ...p, loginMs: 6000 }))[0]!.note).toContain("browser");
  });

  it("no login step without a plugin", () => {
    expect(show(loading({ step: "connect", host: "api.dev", connectMs: 3000 }))[0]).toBe("active connecting to api.dev · 3s");
  });

  it("counts API groups with a percentage, else what was received", () => {
    const counted = loadSteps(loading({ step: "load", groups: 12, groupsTotal: 48, receivedBytes: 9000 })).find((s) => s.key === "resources")!;
    expect(counted).toMatchObject({ state: "active", percent: 25, detail: "25% (12/48) API groups" });
    const whole = loadSteps(loading({ step: "load", receivedBytes: 2048 })).find((s) => s.key === "resources")!;
    expect(whole).toMatchObject({ state: "active", detail: "2.0 KiB received" });
    expect(whole.percent).toBeUndefined();
  });

  it("a list that's in is done while the other is still to come; a failed one says so", () => {
    const res = { name: "pods", group: "", version: "v1", kind: "Pod", namespaced: true };
    expect(show(loading({ step: "load" }, { resources: [res], pending: ["namespaces"] })).slice(-2)).toEqual(["done 1 resource type", "active fetching namespaces"]);
    expect(show(loading({ step: "load" }, { pending: ["resources"], errors: { namespaces: "forbidden" } })).at(-1)).toBe("failed namespaces unavailable");
  });

  it("without progress (nothing known yet) it's connecting", () => {
    expect(show(loading())[0]).toBe("active connecting");
    expect(loadLine(loading())).toBe("connecting…");
  });
});

it("loadLine is the active step", () => {
  expect(loadLine(loading({ step: "login", plugin: "gke-gcloud-auth-plugin", loginMs: 5000 }))).toBe("logging in with gke-gcloud-auth-plugin… 5s");
  expect(loadLine(loading({ step: "load", groups: 1, groupsTotal: 2 }))).toBe("fetching resource types… 50% (1/2) API groups");
});
