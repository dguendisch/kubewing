import { describe, expect, it } from "vitest";
import type { ClusterEntry, Relations } from "../transport/types";
import { firstJumpable, jumpItems as allJumpItems } from "./jump";
const jumpItems: typeof allJumpItems = (...args) => allJumpItems(...args).filter((i) => !i.relationships);


const pod: Relations = {
  kind: "Pod",
  name: "web-7d9f-a",
  namespace: "shop",
  scan: true,
  items: [
    { id: "ns:here", section: "namespace", label: "pods in shop", name: "shop", target: { resource: "pods", namespace: "shop" } },
    { id: "ns:object", section: "namespace", label: "namespace object shop", target: { resource: "namespaces", filter: 'o.metadata.name == "shop"' } },
    { id: "owner:rs", section: "owner", label: "replicaset web-7d9f", depth: 1, controller: true, target: { resource: "replicasets.apps", namespace: "shop" } },
    { id: "owner:d", section: "owner", label: "deployment web", depth: 2, controller: true, target: { resource: "deployments.apps", namespace: "shop" } },
    { id: "owner:old", section: "owner", label: "replicaset old", depth: 1, gone: "deleted" },
  ],
};

const view = (items: ReturnType<typeof jumpItems>) => items.map((i) => [i.label, i.detail ?? "", i.disabled ?? "", i.indent ?? 0].join(" | "));

describe("jump menu items", () => {
  it("offers manager searches explicitly and preserves candidate evidence without owner placeholders", () => {
    const items = jumpItems(pod, { managers: ["kube-controller-manager", "helm"] });
    expect(items[0]!.managers).toEqual(["kube-controller-manager"]);
    expect(items[1]!.managers).toEqual(["helm"]);
    expect(firstJumpable(items)).toBe(0);
    const candidates = jumpItems({ kind: "manager", name: "kube-controller-manager", candidates: true, items: [
      { id: "pod:p", section: "candidate", label: "pod kube-system/controller-1", target: { resource: "pods", namespace: "kube-system" }, note: "label component=kube-controller-manager" },
      { id: "error", section: "candidate", label: "Deployment lookup incomplete", gone: "forbidden" },
    ] });
    expect(candidates).toHaveLength(2);
    expect(candidates[0]!.note).toBe("label component=kube-controller-manager");
    expect(candidates[1]!.disabled).toBe("forbidden");
  });

  it("owners indent up the chain; gone ones are disabled with why; the scan is offered", () => {
    expect(view(jumpItems(pod))).toEqual([
      "pods in shop |  |  | 0",
      "namespace object shop |  |  | 0",
      "replicaset web-7d9f | controller |  | 0",
      "deployment web | controller |  | 1",
      "replicaset old |  | deleted | 0",
      "scan for owned… | in shop |  | 0",
    ]);
    // the highlight starts on the first owner, not on the namespace
    expect(firstJumpable(jumpItems(pod))).toBe(2);
  });

  it("direct owners say they're being checked until the checked chain takes their place", () => {
    const direct: Relations = { ...pod, ownersPending: true, items: [...pod.items.slice(0, 3), { id: "events", section: "events", label: "events", count: 0, target: { resource: "events" } }] };
    const checking = jumpItems(direct);
    expect(checking.find((i) => i.id === "owner:rs")).toMatchObject({ note: "checking…" });
    expect(checking.find((i) => i.id === "owner:rs")?.disabled).toBeUndefined();
    expect(firstJumpable(checking)).toBe(2);
    const checked = jumpItems(direct, { owners: pod.items.slice(2) });
    expect(checked.map((i) => i.id)).toEqual(["ns:here", "ns:object", "owner:rs", "owner:d", "owner:old", "scan", "events"]);
    expect(checked.find((i) => i.id === "owner:rs")?.note).toBeUndefined();
    expect(jumpItems(direct, { ownersError: "timeout" }).find((i) => i.id === "owner:rs")?.note).toBe("not checked: timeout");
  });

  it("keeps each entry's resource type (set apart from the name in the menu)", () => {
    const typed: Relations = { ...pod, items: [{ ...pod.items[2]!, type: "replicaset" }] };
    const clusters: Relations = { ...pod, items: [], clusters: [{ id: "cluster:seed", label: "seed loam", type: "seed", entry: { name: "g/seed--loam" } as ClusterEntry }] };
    expect(jumpItems(typed).find((i) => i.id === "owner:rs")?.type).toBe("replicaset");
    expect(jumpItems(clusters).find((i) => i.id === "cluster:seed")?.type).toBe("seed");
    expect(jumpItems(typed).find((i) => i.id === "scan")?.type).toBeUndefined();
  });

  it("events come last, after the scan's entries; zero events can still be watched", () => {
    const ev = (count: number) => ({ id: "events", section: "events" as const, label: "events", count, target: { resource: "events", namespace: "shop", fieldSelector: "involvedObject.kind=Pod,involvedObject.name=web-7d9f-a" } });
    const rel = { ...pod, items: [ev(0), ...pod.items] };
    const scanned = { scanned: { items: [{ id: "scan:cm", section: "owned" as const, label: "configmaps", count: 1, target: { resource: "configmaps" } }], scanned: 3 } };
    const items = jumpItems(rel, scanned);
    expect(items.map((i) => i.section).slice(-3)).toEqual(["owned", "owned", "events"]);
    expect(view(items).at(-1)).toBe("events | 0 |  | 0");
    expect(view(jumpItems({ ...pod, items: [...pod.items, ev(3)] })).at(-1)).toBe("events | 3 |  | 0");
  });

  it("owned counts: zero is disabled, uncounted keeps its note", () => {
    const deploy: Relations = {
      kind: "Deployment", name: "web", namespace: "shop", scan: true,
      items: [
        { id: "owned:rs", section: "owned", label: "replicasets", count: 1, target: { resource: "replicasets.apps", namespace: "shop" } },
        { id: "owned:pods", section: "owned", label: "pods", count: 0, target: { resource: "pods", namespace: "shop" } },
        { id: "owned:jobs", section: "owned", label: "jobs", note: "not counted: forbidden", target: { resource: "jobs.batch" } },
      ],
    };
    const items = jumpItems(deploy);
    expect(view(items)).toEqual([
      "no owner |  | no ownerReferences | 0",
      "replicasets | 1 |  | 0",
      "pods | 0 | none | 0",
      "jobs |  |  | 0",
      "scan for owned… | in shop |  | 0",
    ]);
    expect(items[3]!.note).toBe("not counted: forbidden");
    expect(firstJumpable(items)).toBe(1);
  });

  it("scan results replace the entry; kinds already listed aren't repeated", () => {
    const widget: Relations = {
      kind: "Widget", name: "gizmo", namespace: "shop", scan: true,
      items: [{ id: "owned:pods", section: "owned", label: "pods", kind: "Pod", count: 1, target: { resource: "pods", namespace: "shop", labelSelector: "widget=gizmo" } }],
    };
    expect(view(jumpItems(widget, { scanning: true })).at(-1)).toBe("scanning all types… |  | scanning | 0");
    const done = jumpItems(widget, {
      scanned: {
        scanned: 40, skipped: 2, skipReason: "forbidden",
        items: [
          { id: "scan:configmaps", section: "owned", label: "configmaps", kind: "ConfigMap", count: 2, target: { resource: "configmaps", namespace: "shop" } },
          // the same kind as the known entry, under another resource name (pods vs pods.v1): by kind, not repeated
          { id: "scan:pods", section: "owned", label: "pods", kind: "Pod", count: 1, target: { resource: "pods.v1", namespace: "shop" } },
        ],
      },
    });
    expect(view(done).slice(-3)).toEqual(["pods | 1 |  | 0", "configmaps | 2 |  | 0", "scan done |  | scanned 40 types, 2 skipped (forbidden) | 0"]);
    const nothing = jumpItems(widget, { scanned: { scanned: 1, items: [] } });
    expect(view(nothing).at(-1)).toBe("nothing else owned |  | scanned 1 type | 0");
  });

  it("references follow the owned section (scan results included), before events; gone or none are disabled", () => {
    const pvc: Relations = {
      kind: "PersistentVolumeClaim", name: "data", namespace: "shop", scan: true,
      items: [
        { id: "events", section: "events", label: "events", count: 0, target: { resource: "events" } },
        { id: "ref:v1/PersistentVolume//pv-1", section: "reference", label: "persistentvolume pv-1", name: "pv-1", target: { resource: "persistentvolumes", filter: 'o.metadata.name == "pv-1"' } },
        { id: "ref:storage.k8s.io/v1/VolumeAttachment", section: "reference", label: "volumeattachments", count: 1, target: { resource: "volumeattachments.storage.k8s.io" } },
      ],
    };
    const scanned = { scanned: { items: [{ id: "scan:cm", section: "owned" as const, label: "configmaps", count: 1, target: { resource: "configmaps" } }], scanned: 3 } };
    expect(jumpItems(pvc, scanned).map((i) => i.section)).toEqual(["owner", "owned", "owned", "reference", "reference", "events"]);
    expect(view(jumpItems(pvc)).slice(2, 4)).toEqual(["persistentvolume pv-1 |  |  | 0", "volumeattachments | 1 |  | 0"]);
    const gone = jumpItems({
      ...pvc,
      items: [
        { id: "ref:pv", section: "reference", label: "persistentvolume pv-9", name: "pv-9", gone: "deleted" },
        { id: "ref:va", section: "reference", label: "volumeattachments", count: 0, target: { resource: "volumeattachments.storage.k8s.io" } },
      ],
    });
    expect(view(gone).slice(-2)).toEqual(["persistentvolume pv-9 |  | deleted | 0", "volumeattachments | 0 | none | 0"]);
  });

  it("a cluster-scoped owner's scan asks first", () => {
    const node: Relations = { kind: "Node", name: "n1", scan: true, scanAll: true, items: [] };
    const ask = jumpItems(node).at(-1)!;
    expect([ask.label, ask.detail, ask.note, ask.scan]).toEqual(["scan for owned…", "all namespaces", "lists every type in every namespace", true]);
    expect(jumpItems(node, { scanAsked: true }).at(-1)!.label).toBe("scan all namespaces and cluster types — ⏎ again");
    expect(jumpItems(node, { scanError: "not loaded" }).at(-1)!.note).toBe("not loaded");
  });

  it("without a uid there is nothing to scan for", () => {
    expect(view(jumpItems({ kind: "X", name: "x", items: [] }))).toEqual(["no owner |  | no ownerReferences | 0", "nothing known |  | no uid to look for | 0"]);
  });
});

describe("jump menu field section", () => {
  it("from an object's YAML: the references at the cursor come first, the highlight on the first that can go; missing ones are disabled", () => {
    const field = [
      { id: "field:v1/Secret/shop/gizmo-token", section: "field" as const, label: "secret gizmo-token", gone: "missing" },
      { id: "field:v1/Secret/shop/db", section: "field" as const, label: "secret db", places: 2, target: { resource: "secrets", namespace: "shop", filter: 'o.metadata.name == "db"' } },
      { id: "field:v1/Node//n", section: "field" as const, label: "node n", note: "not checked: forbidden", target: { resource: "nodes" } },
    ];
    const items = jumpItems(pod, { field });
    expect(view(items).slice(0, 4)).toEqual(["secret gizmo-token |  | missing | 0", "secret db | 2× |  | 0", "node n |  |  | 0", "pods in shop |  |  | 0"]);
    expect(items[2]!.note).toBe("not checked: forbidden");
    expect(firstJumpable(items)).toBe(1);
    // nothing at the cursor: as from the table
    expect(firstJumpable(jumpItems(pod, { field: [] }))).toBe(2);
  });
});

describe("jump menu clusters", () => {
  const entry = (x: Partial<ClusterEntry>): ClusterEntry => ({ used: "", from: "jump", rule: { context: "", confirm: [] }, garden: "live", ...x });
  const shoot: Relations = {
    kind: "Shoot", name: "bar", namespace: "garden-foo", scan: true,
    items: [{ id: "ns:object", section: "namespace", label: "namespace object garden-foo", target: { resource: "namespaces" } }],
    clusters: [
      { id: "cluster:shoot", label: "shoot bar", entry: entry({ namespace: "garden-foo", shoot: "bar", name: "live/shoot--foo--bar" }) },
      { id: "cluster:controlPlane", label: "control plane of bar", entry: entry({ namespace: "garden-foo", shoot: "bar", controlPlane: true, disabled: "garden live: kubeconfig gone" }) },
    ],
  };

  it("come first, after the field's references; the highlight starts on them; disabled ones say why", () => {
    const items = jumpItems(shoot);
    expect(items.map((i) => i.section).slice(0, 3)).toEqual(["clusters", "clusters", "namespace"]);
    expect(view(items).slice(0, 2)).toEqual(["shoot bar |  |  | 0", "control plane of bar |  | garden live: kubeconfig gone | 0"]);
    expect(items[0]!.cluster?.shoot).toBe("bar");
    expect(items[0]!.target).toBeUndefined();
    expect(firstJumpable(items)).toBe(0);
    const field = [{ id: "f", section: "field" as const, label: "seed soil", target: { resource: "seeds" } }];
    expect(jumpItems(shoot, { field }).map((i) => i.section).slice(0, 2)).toEqual(["field", "clusters"]);
  });

  it("a row of a shoot's control plane namespace: its Shoot in the garden, where it lands kept apart from pipeline targets", () => {
    const land = { resource: "shoots", filter: 'o.metadata.name == "bar"' };
    const mr: Relations = { kind: "ManagedResource", name: "kube-proxy", namespace: "shoot--foo--bar", items: [], clusters: [
      { id: "cluster:gardenShoot", label: "shoot foo/bar in the garden", type: "shoot", entry: entry({ project: "foo" }), target: land },
    ] };
    const [it] = jumpItems(mr);
    expect(it).toMatchObject({ section: "clusters", label: "shoot foo/bar in the garden", type: "shoot", land });
    expect(it!.cluster?.project).toBe("foo");
    expect(it!.target).toBeUndefined();
  });
});

describe("jump menu observability links", () => {
  const shoot: Relations = {
    kind: "Shoot", name: "bar", namespace: "garden-foo", observability: true,
    items: [
      { id: "ns:object", section: "namespace", label: "namespace object garden-foo", target: { resource: "namespaces" } },
      { id: "events", section: "events", label: "events", count: 0, target: { resource: "events" } },
    ],
    clusters: [{ id: "cluster:shoot", label: "shoot bar", entry: { used: "", from: "jump", rule: { context: "", confirm: [] }, garden: "live", shoot: "bar" } }],
  };
  const pod: Relations = { kind: "Pod", name: "p", namespace: "shop", observability: true, items: [
    { id: "ns:object", section: "namespace", label: "namespace object shop", target: { resource: "namespaces" } },
    { id: "owner:rs", section: "owner", label: "replicaset r", depth: 1, target: { resource: "replicasets" } },
  ] };
  const links = { groups: [
    { label: "Namespaced Shoot links", of: "shoot foo/gone", links: [], note: "shoot foo/gone: not found" },
    { label: "Shoot links", of: "shoot foo/bar", links: [{ label: "Prometheus", url: "https://prometheus-foo--bar.ingress.example/graph" }] },
    { label: "Seed links", of: "seed loam", links: [{ label: "Plutono", url: "https://plutono.seed.example" }] },
  ] };

  it("one entry at the bottom, after the events, before the relationship tree; open, a subsection per cluster: its header, then its links indented", () => {
    const sections = allJumpItems(shoot).map((i) => i.section);
    expect(sections.slice(-3)).toEqual(["events", "links", "relationships"]);
    const closed = jumpItems(shoot);
    const at = closed.findIndex((i) => i.toggle);
    expect(view(closed)[at]).toBe("Observability Links | ▸ |  | 0");
    expect(view(jumpItems(shoot, { linksLoading: true }))[at]).toBe("Observability Links | looking up… |  | 0");
    const open = jumpItems(shoot, { linksOpen: true, links });
    expect(view(open).slice(at, at + 6)).toEqual([
      "Observability Links | ▾ |  | 0",
      "Namespaced Shoot links |  | shoot foo/gone: not found | 1",
      "Shoot links |  | shoot foo/bar | 1",
      "Prometheus https://prometheus-foo--bar.ingress.example/graph |  |  | 2",
      "Seed links |  | seed loam | 1",
      "Plutono https://plutono.seed.example |  |  | 2",
    ]);
    expect(open.slice(at + 1, at + 6).map((i) => !!i.header)).toEqual([true, true, false, true, false]);
    expect(open[at + 3]!.type).toBe("Prometheus");
    expect(open[at + 3]!.url).toBe(links.groups[1]!.links[0]!.url);
    expect(jumpItems(shoot, { linksError: "forbidden" })[at]!.note).toBe("forbidden");
    expect(jumpItems({ ...shoot, observability: undefined }).some((i) => i.section === "links")).toBe(false);
  });

  it("the highlight doesn't start on them", () => {
    expect(firstJumpable(jumpItems(shoot))).toBe(0);
    const items = jumpItems(pod);
    expect(items[firstJumpable(items)]!.section).not.toBe("links");
  });
});

it("offers the relationship pane independently of target and scan entries", () => {
  const items = allJumpItems({ kind: "Pod", name: "p", items: [] });
  const item = items.find((i) => i.relationships)!;
  expect(item).toMatchObject({ id: "relationships", label: "Relationship tree…", section: "relationships", relationships: true });
  expect(item.disabled).toBeUndefined();
});
