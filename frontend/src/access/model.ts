import { findResource } from "../complete/complete";
import type { AccessCheck, AccessIdentity, AccessResult, AccessTarget, ResourceType } from "../transport/types";

export interface AccessEntry {
  id: string;
  label: string;
  check: AccessCheck;
  result?: AccessResult;
  error?: string;
}
export interface AccessForm { resource: string; namespace: string; name: string; verb: string; subresource: string }
export interface IdentityForm { kind: AccessIdentity["kind"]; namespace: string; name: string; user: string; groups: string }
export interface AccessState {
  identity?: AccessIdentity;
  identityForm: IdentityForm;
  namespaced: boolean;
  entries: AccessEntry[];
  selected: number;
  customOpen: boolean;
  form: AccessForm;
}

export const collectionCheck = (verb: string, subresource: string) => ["list", "watch", "deletecollection"].includes(verb) || (verb === "create" && !subresource);

export function newAccess(target: AccessTarget): AccessState {
  const root = target.root.object;
  const slash = root.apiVersion.indexOf("/");
  const group = slash < 0 ? "" : root.apiVersion.slice(0, slash);
  const version = (slash < 0 ? root.apiVersion : root.apiVersion.slice(slash + 1)) || "*";
  const base: AccessCheck = { group, version, resource: root.resource.split(".")[0]!, namespace: root.namespace ?? "", name: root.name, verb: "get", subresource: "" };
  const entries: AccessEntry[] = [];
  const add = (id: string, label: string, verb: string, subresource = "") => entries.push({ id, label, check: { ...base, verb, subresource } });
  if (root.name) {
    add("read", "Read object", "get");
    if (!group && root.kind === "Pod") {
      add("logs", "Read logs", "get", "log");
      add("exec", "Open exec session", "create", "exec");
    }
    if ((group === "apps" && ["Deployment", "StatefulSet", "ReplicaSet"].includes(root.kind)) || (!group && root.kind === "ReplicationController")) add("scale", "Scale", "patch", "scale");
    add("patch", "Patch object", "patch");
    add("delete", "Delete object", "delete");
  }
  return { identity: { kind: "self" }, identityForm: { kind: "self", namespace: base.namespace, name: "", user: "", groups: "" }, namespaced: target.namespaced, entries, selected: 0, customOpen: !root.name, form: { resource: root.resource, namespace: base.namespace, name: base.name, verb: base.name ? "get" : "list", subresource: "" } };
}

export function accessIdentity(form: IdentityForm): AccessIdentity | string {
  if (form.kind === "self") return { kind: "self" };
  if (form.kind === "serviceAccount") {
    const namespace = form.namespace.trim(), name = form.name.trim();
    const label = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/;
    if (!label.test(namespace) || namespace.length > 63 || name.length > 253 || !name.split(".").every((s) => label.test(s))) return "Enter a valid service account namespace and name.";
    return { kind: "serviceAccount", namespace, name };
  }
  const user = form.user.trim();
  if (!user) return "Enter a username.";
  return { kind: "user", user, groups: [...new Set(form.groups.split(",").map((s) => s.trim()).filter(Boolean))] };
}

export const identityDescription = (i: AccessIdentity) => i.kind === "self" ? "Current connection" : i.kind === "serviceAccount" ? `Service account ${i.namespace}/${i.name}` : `User ${i.user}`;
export const identityGroups = (i: AccessIdentity): string[] => i.kind === "serviceAccount" ? ["system:authenticated", "system:serviceaccounts", `system:serviceaccounts:${i.namespace}`] : i.kind === "user" ? i.groups ?? [] : [];

/** Completion is optional: qualified plural names work with partial or absent discovery. */
export function customCheck(form: AccessForm, resources: ResourceType[], fallback?: { resource: string; version: string; namespaced: boolean }): AccessCheck | string {
  const resource = form.resource.trim(), verb = form.verb.trim(), subresource = form.subresource.trim();
  if (!resource || resource === "all" || !verb) return "Enter a resource type and verb.";
  if (/[\s/]/.test(resource + verb + subresource)) return "Use separate resource, subresource and verb fields.";
  const known = findResource(resources, resource);
  const dot = resource.indexOf(".");
  const group = known?.group ?? (dot < 0 ? "" : resource.slice(dot + 1));
  const same = fallback?.resource === resource;
  const namespaced = known?.namespaced ?? (same ? fallback.namespaced : undefined);
  return {
    group, version: known?.version || (same ? fallback.version : "") || "*",
    resource: known?.name ?? (dot < 0 ? resource : resource.slice(0, dot)),
    namespace: namespaced === false ? "" : form.namespace.trim().replace(/^\*$/, ""),
    name: collectionCheck(verb, subresource) ? "" : form.name.trim(), verb, subresource,
  };
}

export function accessOutcome(entry: AccessEntry): "Checking…" | "Allowed" | "Not allowed" | "Couldn’t check" {
  if (entry.error) return "Couldn’t check";
  const r = entry.result;
  if (!r) return "Checking…";
  if (r.allowed && r.denied) return "Couldn’t check";
  if (r.allowed) return "Allowed";
  if (r.denied) return "Not allowed";
  return r.evaluationError ? "Couldn’t check" : "Not allowed";
}

export const checkDescription = (c: AccessCheck) => `${c.verb} ${c.resource}${c.subresource ? "/" + c.subresource : ""}${c.group ? "." + c.group : ""} · ${c.namespace ? "namespace " + c.namespace : "no namespace"}${c.name ? " · name " + c.name : " · no name restriction"}`;
