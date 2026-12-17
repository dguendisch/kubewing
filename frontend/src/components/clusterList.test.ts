import { describe, expect, it } from "vitest";
import type { ClusterEntry, ClusterList } from "../transport/types";
import { cyclePlane, entryCard, entryDetail, entryLabel, entryWhere, isHeader, isPath, items, keepIndex, lines, onPlane, sameLine, shortSince, since, startOf } from "./clusterList";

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

  it("a shoot's Shoot object in the garden: Go's inGarden, named and detailed as the shoot, landing on it", () => {
    const land = { resource: "shoots", filter: 'o.metadata.name == "bar"' };
    const inGarden = e({ garden: "live", namespace: "garden-foo", name: "live", land });
    const it0 = items({ recent: [{ ...paired, inGarden }], gardens: [] }, [], "", now, "garden")[0]!;
    expect(it0.entry).toBe(inGarden);
    expect([it0.label, it0.detail]).toEqual(["bar · in the garden", "foo · live · gardenctl · just now"]);
    // made up without Go's: the garden in the shoot's project, no rule
    expect(onPlane(shoot, "garden")).toMatchObject({ garden: "live", project: "foo", namespace: "garden-foo", land, rule: { context: "", confirm: [] } });
    expect(onPlane(shoot, "garden").shoot).toBeUndefined();
    expect(onPlane(kc, "garden")).toBe(kc);
    expect(onPlane(project, "garden")).toBe(project);
    // it opens where Go says (the project's namespace), on the shoots narrowed to it, a favorite's start aside
    expect(startOf({ ...inGarden, start: { namespace: "*", resource: "pods" } }, { cluster: "c", namespace: "garden-foo" })).toEqual({ namespace: "garden-foo", resource: land });
    expect([cyclePlane("shoot", 1), cyclePlane("controlPlane", 1), cyclePlane("garden", 1), cyclePlane("shoot", -1)]).toEqual(["controlPlane", "garden", "shoot", "garden"]);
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

    // Prefix and shorter-alias matches must not overtake more recently used clusters; a name that's the text exactly comes first.
    const found = items(clusters, [], " STAG ", now, plane);
    expect(found.map((i) => i.row)).toEqual([unusedGarden, ...recent]);
    expect(found[2]!.entry).toBe(plane === "shoot" ? target : pair);
    expect(found[2]!.detail).toContain("4m ago");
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

  it("columns: where it lives (no kind words), when, gardenctl", () => {
    const seed = e({ garden: "live", seed: "soil" });
    expect([shoot, cp, kc, project, garden, seed].map(entryWhere)).toEqual(["foo @ live", "foo @ live", "~/.kube/config", "live", "gardenctl", "live"]);
    expect(entryWhere(e({}))).toBe("kubeconfig");
    expect(["2026-11-02T11:59:30Z", "2026-11-02T11:55:00Z", "2026-11-02T09:00:00Z", "2026-10-30T12:00:00Z", "0001-01-01T00:00:00Z"].map((t) => shortSince(t, now))).toEqual(["now", "5m", "3h", "3d", ""]);
    // a shoot line: the latest use of either plane, gardenctl if either is a session's
    expect(items(list, [], "", now)[0]).toMatchObject({ where: "foo @ live", used: "now", gardenctl: true });
    expect(items(list, [], "", now)[2]).toMatchObject({ where: "~/.kube/config", used: "3d", gardenctl: false });
  });

  it("a line's card: every property, one key: value per line, the values lined up", () => {
    const labelled = { ...paired, alt: { ...shoot, rule: { context: "live/shoot--foo--bar", label: "LIVE", readOnly: true, confirm: [] } } };
    const its = items({ recent: [{ ...labelled, alt: { ...labelled.alt, nickname: "fb" } }, kc], gardens: [{ ...garden, disabled: "kubeconfig gone" }] }, [], "", now);
    expect(entryCard(its[0]!, now).split("\n")).toEqual([
      "label:    LIVE · read-only",
      "type:     shoot",
      "context:  live/shoot--foo--bar",
      "garden:   live",
      "project:  foo",
      "shoot:    bar",
      "source:   gardenctl, session (a terminal's gardenctl target)",
      "nickname: —",
      "opened:   just now",
    ]);
    expect(entryCard(its[1]!, now)).toBe(["label:    —", "type:     kubeconfig context", "context:  kind-dev", "source:   ~/.kube/config", "nickname: —", "opened:   3d ago"].join("\n"));
    expect(entryCard(its[2]!, now).split("\n")).toEqual(["label:       —", "type:        garden", "context:     (current context)", "garden:      live", "source:      gardenctl", "nickname:    —", "opened:      never", "unavailable: kubeconfig gone"]);
    const seed = e({ garden: "live", seed: "soil", name: "live/seed--soil" });
    expect(entryCard(items({ recent: [seed], gardens: [] }, [], "", now)[0]!, now)).toMatch(/type: +seed\ncontext: +live\/seed--soil\ngarden: +live\nseed: +soil\n/);
    // a shoot's control plane and its Shoot resource in the garden: their own type, the line's last use
    expect(entryCard(items(list, [], "", now, "controlPlane")[0]!, now)).toContain("type:     control plane");
    expect(entryCard(items({ recent: [paired], gardens: [] }, [], "", now, "garden")[0]!, now)).toMatch(/type: +shoot resource in the garden[^]*opened: +just now/);
  });

  it("typing: an exact name first, then the latest; a line matched by a hidden name says by which", () => {
    // bar's control plane was opened on the seed soil (its context name is the seed's); soil is also a shoot (a managed seed)
    const barCp = e({ garden: "live", project: "foo", namespace: "garden-foo", shoot: "bar", controlPlane: true, used: "2026-11-02T11:00:00Z", name: "live/seed--soil" });
    const soil = e({ garden: "live", project: "garden", namespace: "garden", shoot: "soil", used: "2026-11-01T12:00:00Z", name: "live/shoot--garden--soil" });
    const l: ClusterList = { recent: [{ ...barCp, alt: shoot }, soil], gardens: [] };
    const got = items(l, [], "soil", now);
    expect(got.map((i) => i.label)).toEqual(["soil", "bar"]);
    expect(got[0]!.via).toBeUndefined();
    expect(got[1]!.via).toEqual({ text: "seed soil", hits: [5, 6, 7, 8] });
    expect(entryCard(got[1]!, now)).toMatch(/shoot: +bar\nseed: +soil\n/);
    // found by the other plane's name too, whichever was opened last
    expect(items({ recent: [{ ...shoot, used: "2026-11-02T11:30:00Z", alt: barCp }], gardens: [] }, [], "soil", now)[0]!.via).toEqual({ text: "seed soil", hits: [5, 6, 7, 8] });
    // where shows the match already (its project): no reason added
    expect(items(l, [], "foo", now)[0]!.via).toBeUndefined();
    // empty: latest first, as ever
    expect(items(l, [], "", now).map((i) => i.label)).toEqual(["bar", "soil"]);
  });

  it("the empty field's groups: a header above each one with entries, collapsed ones' entries left out", () => {
    const withFav: ClusterList = { ...list, favorites: [{ ...shoot, shoot: "baz", favorite: true }] };
    const its = items(withFav, [], "", now);
    expect(its.map((i) => i.section)).toEqual(["recent", "recent", "recent", "favorites", "gardens"]);
    const all = lines(its, true, new Set());
    expect(all.map((l) => (isHeader(l) ? `[${l.header} ${l.count}]` : l.label))).toEqual(["[recent 3]", "bar", "project garden", "kind-dev", "[favorites 1]", "baz", "[gardens 1]", "live"]);
    const shut = lines(its, true, new Set(["recent", "gardens"] as const));
    expect(shut.map((l) => (isHeader(l) ? `[${l.header}${l.collapsed ? " +" : ""}]` : l.label))).toEqual(["[recent +]", "[favorites]", "baz", "[gardens +]"]);
    // no group without entries; typing ranks one list, without headers
    expect(lines(items(list, [], "", now), true, new Set()).filter(isHeader).map((h) => h.header)).toEqual(["recent", "gardens"]);
    expect(lines(its, false, new Set(["recent"])).some(isHeader)).toBe(false);
    // a line without a group (a pane's cluster) stays on top
    expect(lines([{ ...its[0]!, section: undefined }, ...its.slice(1)], true, new Set())[0]).toMatchObject({ label: "bar" });
    // the highlight: a header stays on its header, a line of a group collapsed goes to its header, else the first pickable line
    expect(keepIndex({ header: "favorites" }, shut)).toBe(1);
    expect(keepIndex(its[1], shut)).toBe(0);
    expect(keepIndex(undefined, shut)).toBe(2);
    expect(keepIndex(undefined, lines(its, true, new Set(["recent", "favorites", "gardens"] as const)))).toBe(0);
  });

  it("highlight follows its entry (on either plane), else the first pickable", () => {
    const a = items(list, [], "", now);
    const b = items({ ...list, recent: list.recent.slice(1) }, [], "", now);
    expect(keepIndex(a[1], b)).toBe(0);
    expect(keepIndex(a[0], items(list, [], "", now, "controlPlane"))).toBe(0);
    const disabled = items({ recent: [e({ ...kc, disabled: "gone" }), shoot], gardens: [] }, [], "", now);
    expect(keepIndex(undefined, disabled)).toBe(1);
  });

  describe("favorites", () => {
    const fav = (x: ClusterEntry, nickname?: string): ClusterEntry => ({ ...x, favorite: true, nickname });
    const dev = fav(e({ context: "kind-dev", kubeconfig: ["/Users/jd/kc"], used: "2026-10-01T12:00:00Z" }), "dv");
    // starred, neither recent nor a garden: listed after the recent ones, before the gardens
    const away = fav(e({ garden: "live", project: "ops", shoot: "devops", from: "favorite" }), "d");
    const starred: ClusterList = { recent: [paired, kc, dev], favorites: [away], gardens: [garden] };

    it("keep the list's order while browsing", () => {
      expect(items(starred, [], "", now).map((i) => i.row)).toEqual([paired, kc, dev, away, garden]);
    });

    it("a nickname match comes first: exact, then prefix, then fuzzy, above other words and pattern matches", () => {
      // "d" is away's nickname exactly, a prefix of dev's ("dv"); both above kind-dev and bar matching "d" otherwise
      const got = items(starred, [], "d", now);
      expect(got.slice(0, 2).map((i) => i.row)).toEqual([away, dev]);
      expect(got[0]!.nickHits).toEqual([0]);
      expect(got.slice(2).map((i) => i.row)).not.toContain(dev);
      // "dv" matches dev's nickname exactly, though "devops" has the letters too
      expect(items(starred, [], "dv", now)[0]!.row).toBe(dev);
      // a gardenctl pattern's match of the same line comes once, as the nickname's
      const m = e({ ...away, from: "match", favorite: true, nickname: "d", alt: e({ ...away, controlPlane: true, from: "match" }) });
      const withMatch = items(starred, [m], "d", now);
      expect(withMatch[0]!.row).toBe(away);
      expect(withMatch.filter((i) => i.row.shoot === "devops")).toHaveLength(1);
    });

    it("a favorite opens at its start; a control plane in its shoot's namespace", () => {
      const start = { namespace: "kube-system", resource: "pods" };
      expect(startOf({ ...shoot, start }, { cluster: "c", namespace: "" })).toEqual(start);
      expect(startOf({ ...cp, start }, { cluster: "c", namespace: "shoot--foo--bar" })).toEqual({ namespace: "shoot--foo--bar", resource: "pods" });
      expect(startOf({ ...kc, start: { namespace: "*" } }, { cluster: "c", namespace: "default" })).toEqual({ namespace: "", resource: "" });
      expect(startOf(kc, { cluster: "c", namespace: "default" })).toEqual({ namespace: "default", resource: "" });
    });

    it("a typed path starred as typed shows its star", () => {
      const typed = fav(e({ kubeconfig: ["/Users/jd/kc"], from: "favorite" }), "k");
      expect(items({ recent: [], favorites: [typed], gardens: [] }, [], "~/kc", now)[0]!.row).toMatchObject({ favorite: true, nickname: "k" });
    });

    it("a line is the same on either plane, whatever its context name", () => {
      expect(sameLine(shoot, { ...shoot, controlPlane: true, from: "favorite" })).toBe(true);
      // a recent target has the context name it resolved to, a pane's favorite doesn't
      expect(sameLine({ ...shoot, context: "live/shoot--foo--bar" }, { ...shoot, name: undefined, from: "favorite" })).toBe(true);
      expect(sameLine(shoot, { ...shoot, project: undefined })).toBe(true);
      expect(sameLine(shoot, { ...shoot, shoot: "baz" })).toBe(false);
      expect(sameLine(shoot, kc)).toBe(false);
    });
  });
});
