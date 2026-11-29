import { describe, expect, it } from "vitest";
import { accessIdentity, identityGroups, accessOutcome, collectionCheck, customCheck, newAccess, type AccessEntry, type AccessForm } from "./model";
import type { AccessResult, AccessTarget, ResourceType } from "../transport/types";

const pod: AccessTarget = { namespaced: true, root: { object: { resource: "pods", apiVersion: "v1", kind: "Pod", namespace: "payments", name: "api-7d4" }, groups: [], fetchedAt: "" } };
const form: AccessForm = { resource: "pods", namespace: "payments", name: "api-7d4", verb: "get", subresource: "" };
const resources: ResourceType[] = [
  { name: "pods", kind: "Pod", group: "", version: "v1", namespaced: true, shortNames: ["po"] },
  { name: "nodes", kind: "Node", group: "", version: "v1", namespaced: false },
  { name: "deployments", kind: "Deployment", group: "apps", version: "v1", namespaced: true },
];

describe("current-connection access", () => {
  it("uses explicit user groups and canonical service account groups", () => {
    const draft = newAccess(pod).identityForm;
    const user = accessIdentity({ ...draft, kind: "user", user: " alice ", groups: "team:readers, team:readers, system:authenticated" });
    expect(user).toEqual({ kind: "user", user: "alice", groups: ["team:readers", "system:authenticated"] });
    expect(accessIdentity({ ...draft, kind: "user", user: "alice" })).toEqual({ kind: "user", user: "alice", groups: [] });
    expect(typeof accessIdentity({ ...draft, kind: "user" })).toBe("string");
    expect(typeof accessIdentity({ ...draft, kind: "serviceAccount", name: "bad:name" })).toBe("string");
    expect(accessIdentity({ ...draft, kind: "serviceAccount", name: "worker" })).toEqual({ kind: "serviceAccount", namespace: "payments", name: "worker" });
    expect(identityGroups({ kind: "serviceAccount", namespace: "payments", name: "worker" })).toEqual(["system:authenticated", "system:serviceaccounts", "system:serviceaccounts:payments"]);
  });
  it("checks named pod subresources with their actual request verbs", () => {
    const state = newAccess(pod);
    expect(state.entries.map((e) => [e.check.verb, e.check.resource, e.check.subresource])).toEqual([
      ["get", "pods", ""], ["get", "pods", "log"], ["create", "pods", "exec"], ["patch", "pods", ""], ["delete", "pods", ""],
    ]);
    expect(state.entries.every((e) => e.check.name === "api-7d4" && e.check.namespace === "payments")).toBe(true);
    expect(state.customOpen).toBe(false);
    const lookalike = newAccess({ ...pod, root: { ...pod.root, object: { ...pod.root.object, resource: "pods.example.org", apiVersion: "example.org/v1" } } });
    expect(lookalike.entries).toHaveLength(3);
  });

  it("offers scaling only for recognized scalable kinds and opens empty panes as a form", () => {
    const state = newAccess({ ...pod, root: { ...pod.root, object: { ...pod.root.object, resource: "deployments.apps", apiVersion: "apps/v1", kind: "Deployment" } } });
    expect(state.entries.find((e) => e.id === "scale")?.check).toMatchObject({ group: "apps", resource: "deployments", subresource: "scale", verb: "patch" });
    const empty = newAccess({ ...pod, root: { ...pod.root, object: { ...pod.root.object, name: "" } } });
    expect(empty.entries).toEqual([]);
    expect(empty.customOpen).toBe(true);
  });

  it("distinguishes collection operations from creating a named subresource", () => {
    for (const verb of ["create", "list", "watch", "deletecollection"]) {
      expect(collectionCheck(verb, "")).toBe(true);
      expect(customCheck({ ...form, verb }, resources)).toMatchObject({ name: "", namespace: "payments" });
    }
    expect(customCheck({ ...form, verb: "create", subresource: "exec" }, resources)).toMatchObject({ name: "api-7d4", subresource: "exec" });
  });

  it("resolves aliases and scope, while allowing explicit checks without discovery", () => {
    expect(customCheck({ ...form, resource: "po" }, resources)).toMatchObject({ resource: "pods", group: "", version: "v1" });
    expect(customCheck({ ...form, resource: "nodes" }, resources)).toMatchObject({ resource: "nodes", namespace: "" });
    expect(customCheck({ ...form, resource: "widgets.example.org", namespace: "*" }, [])).toMatchObject({ resource: "widgets", group: "example.org", version: "*", namespace: "" });
    expect(typeof customCheck({ ...form, resource: "pods/exec" }, [])).toBe("string");
    expect(typeof customCheck({ ...form, resource: "all" }, [])).toBe("string");
  });

  it("keeps failed reviews and incomplete evaluations distinct from denied access", () => {
    const entry: AccessEntry = newAccess(pod).entries[0]!;
    const result: AccessResult = { identity: { kind: "self" }, check: entry.check, allowed: false, denied: false, checkedAt: "now" };
    expect(accessOutcome(entry)).toBe("Checking…");
    expect(accessOutcome({ ...entry, error: "Forbidden to create selfsubjectaccessreviews" })).toBe("Couldn’t check");
    expect(accessOutcome({ ...entry, result })).toBe("Not allowed");
    expect(accessOutcome({ ...entry, result: { ...result, evaluationError: "webhook timeout" } })).toBe("Couldn’t check");
    expect(accessOutcome({ ...entry, result: { ...result, allowed: true, evaluationError: "another authorizer failed" } })).toBe("Allowed");
    expect(accessOutcome({ ...entry, result: { ...result, denied: true, evaluationError: "another authorizer failed" } })).toBe("Not allowed");
    expect(accessOutcome({ ...entry, result: { ...result, allowed: true, denied: true } })).toBe("Couldn’t check");
  });
});
