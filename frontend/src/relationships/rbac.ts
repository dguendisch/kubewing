import type { RBACGrant, RBACReport, RBACRule, RBACSubject, RelationshipIdentity } from "../transport/types";

export const permissionsKind = (kind: string) => kind === "ServiceAccount" || kind === "Pod";
export const supportsRBAC = (r: RelationshipIdentity) => r.apiVersion === "v1" && permissionsKind(r.kind) || r.apiVersion.startsWith("rbac.authorization.k8s.io/") && ["Role", "ClusterRole"].includes(r.kind);
export const rbacLabel = (kind: string) => permissionsKind(kind) ? "RBAC permissions" : "RBAC granted to";
export const subjectLabel = (s: RBACSubject) => s.kind + " " + (s.namespace ? s.namespace + "/" : "") + s.name;
export const objectLabel = (r: RelationshipIdentity) => r.kind + " " + (r.namespace ? r.namespace + "/" : "") + r.name;
export const grantScope = (g: RBACGrant) => g.binding.kind === "RoleBinding" ? g.binding.namespace + " (namespaced requests only)" : "Cluster + all namespaces";
export const ruleCells = (r: RBACRule): string[] => [
  r.nonResourceURLs?.length ? "—" : (r.apiGroups ?? []).map((g) => g || "core").join(", "),
  r.nonResourceURLs?.length ? "URL: " + r.nonResourceURLs.join(", ") : (r.resources ?? []).join(", "),
  r.verbs.join(", "),
  r.nonResourceURLs?.length ? "—" : r.resourceNames?.length ? r.resourceNames.join(", ") : "All names",
];

export interface RBACRow {
  grant: RBACGrant;
  subject?: RBACSubject;
  rule?: RBACRule;
  cells: string[];
}

/** One rule per binding retains the source and scope; equal rules from two
 * bindings remain independently explainable. No wildcard expansion. */
export function rbacRows(report: RBACReport): RBACRow[] {
  return report.grants.flatMap((grant): RBACRow[] => {
    if (!permissionsKind(report.root.kind)) return grant.subjects.map((subject) => ({ grant, subject, cells: [subjectLabel(subject), grantScope(grant), objectLabel(grant.binding)] }));
    const rules: (RBACRule | undefined)[] = grant.rules?.length ? grant.rules : [undefined];
    return rules.map((rule) => ({ grant, rule, cells: [
      ...(rule ? ruleCells(rule) : ["—", grant.error ? "Rules unavailable" : "No resource rules in this scope", "—", "—"]),
      grantScope(grant), grant.subjects.map(subjectLabel).join(", "), objectLabel(grant.role), objectLabel(grant.binding),
    ] }));
  });
}
