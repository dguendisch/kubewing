import { describe, expect, it } from "vitest";
import type { ClusterEntry, ClusterList } from "../transport/types";
import { entryDetail, entryLabel, isPath, items, keepIndex, onPlane, since } from "./clusterList";

const now = new Date("2026-11-02T12:00:00Z");
const rule = { context: "", confirm: [] };
const e = (x: Partial<ClusterEntry>): ClusterEntry => ({ used: "0001-01-01T00:00:00Z", from: "recent", rule, ...x });

const shoot = e({ garden: "live", project: "foo", namespace: "garden-foo", shoot: "bar", used: "2026-11-02T10:00:00Z", name: "live/shoot--foo--bar" });
const cp = e({ garden: "live", namespace: "garden-foo", shoot: "bar", controlPlane: true, used: "2026-11-02T11:59:30Z", from: "gardenctl" });
const kc = e({ kubeconfig: ["/Users/jd/.kube/config"], context: "kind-dev", used: "2026-10-30T12:00:00Z" });
const project = e({ garden: "live", namespace: "garden", used: "2026-11-01T11:00:00Z" });
const garden = e({ garden: "live", from: "garden" });
// as Go pairs them: the control plane (used last) carries the shoot as its alt
const paired = { ...cp, alt: shoot };
const list: ClusterList = { recent: [paired, project, kc], gardens: [garden] };

describe("cluster list", () => {
  it("labels and details", () => {
    expect([shoot, cp, kc, project, garden].map(entryLabel)).toEqual(["bar", "bar · control plane", "kind-dev", "project garden", "live"]);
    expect(entryDetail(shoot, now)).toBe("foo · live · 2h ago");
    expect(entryDetail(cp, now)).toBe("foo · live · gardenctl · just now");
    expect(entryDetail(kc, now)).toBe("~/.kube/config · 3d ago");
    expect(entryDetail(garden, now)).toBe("garden");
    const seed = e({ garden: "live", seed: "soil", name: "live/seed--soil" });
    expect([entryLabel(seed), entryDetail(seed, now)]).toEqual(["seed soil", "live"]);
    // found by its context name's part too
    expect(items({ recent: [seed], gardens: [] }, [], "seed--soil", now).map((i) => i.entry)).toEqual([seed]);
    expect(since("0001-01-01T00:00:00Z", now)).toBe("");
    expect(since("2026-11-02T11:55:00Z", now)).toBe("5m ago");
  });

  it("empty text: every recent one in order, then the gardens; a shoot once, on the toggled plane", () => {
    expect(items(list, [], "", now).map((i) => i.entry)).toEqual([shoot, project, kc, garden]);
    expect(items(list, [], "", now, "controlPlane").map((i) => i.entry)).toEqual([paired, project, kc, garden]);
    // the line's details: the latest use of either plane, gardenctl if either is a session's
    expect(items(list, [], "", now)[0]!.detail).toBe("foo · live · gardenctl · just now");
    expect(items(list, [], "", now)[0]!.row).toBe(paired);
  });

  it("a shoot without its other plane in the list: made up, without a rule", () => {
    expect(onPlane(shoot, "controlPlane")).toMatchObject({ shoot: "bar", controlPlane: true, name: undefined, rule: { context: "", confirm: [] } });
    expect(onPlane(kc, "controlPlane")).toBe(kc);
    expect(onPlane(paired, "shoot")).toBe(shoot);
  });

  it("typing filters by shoot, project, context, technical id", () => {
    expect(items(list, [], "kind", now)[0]!.entry).toBe(kc);
    expect(items(list, [], "shoot--foo--bar", now)[0]!.entry).toBe(shoot);
    expect(items(list, [], "foo", now, "controlPlane")[0]!.label).toBe("bar · control plane");
  });

  it.each(["shoot", "controlPlane"] as const)("search keeps last-used order on the %s plane", (plane) => {
    const staging = "sap-landscape-staging";
    const seed = e({ garden: staging, seed: "gcp-ha", used: "2026-11-02T11:57:00Z", from: "gardenctl" });
    const target = e({ garden: staging, project: "it", shoot: "tmzxw-6bs-mgr", used: "2026-10-30T12:00:00Z" });
    const pair = e({ ...target, controlPlane: true, used: "2026-11-02T11:56:00Z", alt: target });
    const usedGarden = e({ garden: staging, used: "2026-11-02T09:00:00Z" });
    const olderContext = e({ context: "staging-runtime-garden", used: "2026-11-01T12:00:00Z" });
    const olderProject = e({ garden: "sap-landscape-live", project: "kyma-stage", shoot: "c-64fe9fe", used: "2026-10-31T12:00:00Z" });
    const unusedGarden = e({ garden: "stag", from: "garden" });
    const recent = [seed, pair, usedGarden, olderContext, olderProject];
    const clusters = { recent: [e({ context: "prod", used: now.toISOString() }), ...recent], gardens: [unusedGarden] };

    // Prefix, shorter-alias and exact matches must not overtake more recently used clusters.
    const found = items(clusters, [], " STAG ", now, plane);
    expect(found.map((i) => i.row)).toEqual([...recent, unusedGarden]);
    expect(found[1]!.entry).toBe(plane === "shoot" ? target : pair);
    expect(found[1]!.detail).toContain("4m ago");
    expect(found.find((i) => i.row === olderContext)!.hits).toEqual([0, 1, 2, 3]);
  });

  it("shows all backend-limited recent entries, even above 100, plus matches and gardens", () => {
    const recent = Array.from({ length: 250 }, (_, i) => e({ context: `cluster-${i}` }));
    const match = e({ context: "cluster-match", from: "match" });
    const clusters = { recent, gardens: [garden] };
    expect(items(clusters, [], "", now).map((i) => i.row)).toEqual([...recent, garden]);
    expect(items(clusters, [match], "cluster", now).map((i) => i.row)).toEqual([match, ...recent]);
    expect(items(clusters, [], "cluster-249", now).some((i) => i.row === recent[249])).toBe(true);
  });

  it("a pasted URL: its targets only", () => {
    const m = [e({ ...shoot, from: "match", used: "", alt: e({ ...cp, from: "match", used: "" }) })];
    const got = items(list, m, "https://dashboard.example/namespace/garden-foo/shoots/bar", now);
    expect(got.map((i) => i.row)).toEqual(m);
    expect(items(list, m, "https://dashboard.example/namespace/garden-foo/shoots/bar", now, "controlPlane")[0]!.entry).toBe(m[0]!.alt);
    // a plain word that matched a pattern still filters the recent ones below
    expect(items(list, m.slice(0, 1), "bar", now).length).toBeGreaterThan(1);
  });

  it("a path: that kubeconfig", () => {
    expect(isPath("~/kc")).toBe(true);
    expect(isPath("kind")).toBe(false);
    const got = items(list, [], "~/.kube/other", now);
    expect(got).toHaveLength(1);
    expect(got[0]!.entry.kubeconfig).toEqual(["~/.kube/other"]);
  });

  it("highlight follows its entry (on either plane), else the first pickable", () => {
    const a = items(list, [], "", now);
    const b = items({ ...list, recent: list.recent.slice(1) }, [], "", now);
    expect(keepIndex(a[1], b)).toBe(0);
    expect(keepIndex(a[0], items(list, [], "", now, "controlPlane"))).toBe(0);
    const disabled = items({ recent: [e({ ...kc, disabled: "gone" }), shoot], gardens: [] }, [], "", now);
    expect(keepIndex(undefined, disabled)).toBe(1);
  });
});
