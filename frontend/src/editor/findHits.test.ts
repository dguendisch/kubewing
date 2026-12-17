import { describe, expect, it } from "vitest";
import { findHits, nextHit } from "./findHits";

const yaml = `apiVersion: v1
kind: Pod
metadata:
  annotations:
    kubectl.kubernetes.io/last-applied-configuration: |
      {"spec":{"containers":[{"image":"nginx:1.0"}]}}
    owner: "team-nginx"
  name: web-0
spec:
  containers:
  - image: nginx:1.25
    name: web
  - args:
    - --upstream=nginx
`;

const at = (text: string) => findHits(yaml, text).map((h) => `${h.line}:${yaml.split("\n")[h.line]!.slice(h.start, h.end)}`);

describe("findHits", () => {
  it("finds keys and values, skipping the last-applied configuration", () => {
    expect(at("nginx")).toEqual(["6:nginx", "10:nginx", "13:nginx"]);
    expect(at("image")).toEqual(["10:image"]);
  });
  it("anchors to a key or a value", () => {
    expect(at("^nginx")).toEqual(["10:nginx"]);
    expect(at("^web$")).toEqual(["11:web"]);
    expect(at("nginx$")).toEqual(["6:nginx", "13:nginx"]); // the quotes are off
    expect(at("^name")).toEqual(["7:name", "11:name"]);
  });
  it("ignores negated terms and an empty query", () => {
    expect(at("!nginx")).toEqual([]);
    expect(at("")).toEqual([]);
    expect(at("web !x")).toEqual(["7:web", "11:web"]);
  });
  it("steps through the hits, wrapping around", () => {
    const hits = findHits(yaml, "nginx");
    expect(nextHit(hits, 0, 0, 1)?.line).toBe(6);
    expect(nextHit(hits, 10, 4, 1)?.line).toBe(10);
    expect(nextHit(hits, 13, 30, 1)?.line).toBe(6);
    expect(nextHit(hits, 6, 0, -1)?.line).toBe(13);
    expect(nextHit([], 0, 0, 1)).toBeUndefined();
  });
});
