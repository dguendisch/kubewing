import { beforeEach, describe, expect, it, vi } from "vitest";
import { trustValue, useKubeconfigTrust, withKubeconfigTrust, type TrustReview } from "./trust";

const id = "a".repeat(64);
const changed = "b".repeat(64);
const blocked = (key = id) => new Error(`context: kubeconfig trust required [${key}]`);
const details = (key = id): TrustReview => ({ id: key, context: "test", sources: ["/config"], server: "https://example.test", insecure: false, authentication: ["local credential program"], files: [], warnings: [] });
type Call = <T>(method: string, ...args: unknown[]) => Promise<T>;

beforeEach(() => useKubeconfigTrust.setState({ requests: [] }));

describe("kubeconfig review", () => {
  it.each(["Open", "ImportKubeconfig"])("deduplicates simultaneous %s calls, waits for explicit approval and retries both", async (method) => {
    let approved = false;
    const raw = vi.fn(async (method: string) => {
      if (method === "KubeconfigReview") return details();
      if (method === "ApproveKubeconfig") { approved = true; return; }
      if (!approved) throw blocked();
      return "opened";
    });
    const call = withKubeconfigTrust(raw as Call);
    const first = call(method, "one"), second = call(method, "two");
    await vi.waitFor(() => expect(useKubeconfigTrust.getState().requests).toHaveLength(1));
    expect(raw.mock.calls.filter(([m]) => m === "KubeconfigReview")).toHaveLength(1);
    expect(approved).toBe(false);
    await useKubeconfigTrust.getState().requests[0]!.approve(true);
    expect(await Promise.all([first, second])).toEqual(["opened", "opened"]);
    expect(raw).toHaveBeenCalledWith("ApproveKubeconfig", id, true);
    expect(useKubeconfigTrust.getState().requests).toHaveLength(0);
  });

  it.each(["Open", "ImportKubeconfig"])("cancellation rejects %s without approval or retry", async (method) => {
    const raw = vi.fn(async (method: string) => { if (method === "KubeconfigReview") return details(); throw blocked(); });
    const outcome = withKubeconfigTrust(raw as Call)(method).catch((e: Error) => e.message);
    await vi.waitFor(() => expect(useKubeconfigTrust.getState().requests).toHaveLength(1));
    useKubeconfigTrust.getState().requests[0]!.cancel();
    expect(await outcome).toContain("cancelled");
    expect(raw.mock.calls.map(([m]) => m)).toEqual([method, "KubeconfigReview"]);
  });

  it("requires another review if the backend finds changed settings on retry", async () => {
    const approved = new Set<string>();
    const raw = vi.fn(async (method: string, key?: unknown) => {
      if (method === "KubeconfigReview") return details(key as string);
      if (method === "ApproveKubeconfig") { approved.add(key as string); return; }
      if (!approved.has(id)) throw blocked();
      if (!approved.has(changed)) throw blocked(changed);
      return "opened";
    });
    const result = withKubeconfigTrust(raw as Call)("OpenCluster");
    await vi.waitFor(() => expect(useKubeconfigTrust.getState().requests[0]?.review.id).toBe(id));
    await useKubeconfigTrust.getState().requests[0]!.approve(false);
    await vi.waitFor(() => expect(useKubeconfigTrust.getState().requests[0]?.review.id).toBe(changed));
    await useKubeconfigTrust.getState().requests[0]!.approve(false);
    expect(await result).toBe("opened");
  });

  it("never retries mutations or terminal starts", async () => {
    const raw = vi.fn(async () => { throw blocked(); });
    const call = withKubeconfigTrust(raw as Call);
    for (const method of ["Delete", "EditApply", "TerminalStart"]) await expect(call(method)).rejects.toThrow("trust required");
    expect(raw).toHaveBeenCalledTimes(3);
    expect(useKubeconfigTrust.getState().requests).toHaveLength(0);
  });

  it("cannot manufacture a review using remote error text", async () => {
    const raw = vi.fn(async (method: string) => {
      if (method === "KubeconfigReview") throw new Error("review expired");
      throw blocked();
    });
    await expect(withKubeconfigTrust(raw as Call)("Open")).rejects.toThrow("review expired");
    expect(useKubeconfigTrust.getState().requests).toHaveLength(0);
  });

  it("keeps a failed approval open so the user can retry or cancel", async () => {
    const raw = vi.fn(async (method: string) => {
      if (method === "KubeconfigReview") return details();
      if (method === "ApproveKubeconfig") throw new Error("disk full");
      throw blocked();
    });
    const result = withKubeconfigTrust(raw as Call)("PrepareTerminal").catch((e: Error) => e.message);
    await vi.waitFor(() => expect(useKubeconfigTrust.getState().requests).toHaveLength(1));
    const request = useKubeconfigTrust.getState().requests[0]!;
    await expect(request.approve(true)).rejects.toThrow("disk full");
    expect(useKubeconfigTrust.getState().requests).toEqual([request]);
    request.cancel();
    expect(await result).toContain("cancelled");
  });

  it("quotes argument boundaries and escapes invisible controls", () => {
    expect(trustValue(["-c", "line\nnext", "a b"])).toBe(JSON.stringify(["-c", "line\nnext", "a b"]));
    expect(trustValue("abc\u202edef")).toContain(String.fromCharCode(92) + "u202e");
  });
});
