import { describe, expect, it } from "vitest";
import type { RBACGrant, RBACReport, RelationshipIdentity } from "../transport/types";
import { rbacRows, ruleCells, supportsRBAC } from "./rbac";

const root: RelationshipIdentity = { apiVersion: "v1", kind: "ServiceAccount", resource: "serviceaccounts", namespace: "shop", name: "worker" };
const grant: RBACGrant = { binding: { ...root, kind: "RoleBinding", name: "reader", namespace: "tools" }, role: { ...root, kind: "ClusterRole", name: "reader", namespace: undefined }, subjects: [{ kind: "Group", name: "system:serviceaccounts:shop" }], rules: [{ apiGroups: [""], resources: ["pods/log", "pods/exec"], verbs: ["get", "create"], resourceNames: ["web"] }] };
const report: RBACReport = { root, grants: [grant], rules: [], issues: [], fetchedAt: "2026-11-29T12:00:00Z" };

describe("RBAC evidence table", () => {
  it("retains scope, subject and both granting objects on every rule", () => {
    const rows = rbacRows(report);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.cells).toEqual(["core", "pods/log, pods/exec", "get, create", "web", "tools (namespaced requests only)", "Group system:serviceaccounts:shop", "ClusterRole reader", "RoleBinding tools/reader"]);
    expect(rows[0]!.grant).toBe(grant);
  });
  it("does not merge equal rules from independent bindings or turn unreadable roles into empty grants", () => {
    const rows = rbacRows({ ...report, grants: [grant, { ...grant, binding: { ...grant.binding, name: "another" } }, { ...grant, rules: null, error: "forbidden" }] });
    expect(rows).toHaveLength(3);
    expect(rows[1]!.cells.at(-1)).toContain("another");
    expect(rows[2]!.cells).toContain("Rules unavailable");
  });
  it("keeps wildcard and non-resource URL rules literal", () => {
    expect(ruleCells({ apiGroups: ["*"], resources: ["*"], verbs: ["*"] })).toEqual(["*", "*", "*", "All names"]);
    expect(ruleCells({ nonResourceURLs: ["/healthz/*"], verbs: ["get"] })).toEqual(["—", "URL: /healthz/*", "get", "—"]);
  });
  it("lists bound users and groups without inventing their membership", () => {
    const rows = rbacRows({ ...report, root: grant.role, grants: [{ ...grant, subjects: [{ kind: "User", name: "alice" }, { kind: "Group", name: "devs" }] }] });
    expect(rows.map((r) => r.cells[0])).toEqual(["User alice", "Group devs"]);
  });
  it("requires the Kubernetes API group, not merely a familiar kind name", () => {
    expect(supportsRBAC(root)).toBe(true);
    expect(supportsRBAC({ ...root, kind: "Pod" })).toBe(true);
    expect(supportsRBAC({ ...root, kind: "Pod", apiVersion: "other.example/v1" })).toBe(false);
    expect(supportsRBAC({ ...root, apiVersion: "other.example/v1" })).toBe(false);
    expect(supportsRBAC({ ...grant.role, apiVersion: "rbac.authorization.k8s.io/v1" })).toBe(true);
  });
  it("a pod shows its account's rule rows rather than a role's recipients", () => {
    expect(rbacRows({ ...report, root: { ...root, kind: "Pod", name: "web" }, serviceAccount: root })).toEqual(rbacRows(report));
  });
});
