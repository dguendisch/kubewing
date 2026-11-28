import { create } from "zustand";

export interface TrustReview {
  id: string;
  context: string;
  sources: string[];
  server: string;
  proxy?: string;
  tlsName?: string;
  insecure: boolean;
  authentication: string[];
  user?: string;
  userSource?: string;
  caFingerprint?: string;
  files: { kind: string; path: string }[];
  command?: string;
  args?: string[];
  env?: { name: string; value: string }[];
  pluginConfig?: string;
  warnings: string[];
}

export interface TrustRequest {
  review: TrustReview;
  approve(remember: boolean): Promise<void>;
  cancel(): void;
}

export const useKubeconfigTrust = create<{ requests: TrustRequest[] }>(() => ({ requests: [] }));
type Call = <T>(method: string, ...args: unknown[]) => Promise<T>;

// Only operations that stop before doing work on a trust failure are retried.
// Never replay mutations or session starts through a generic RPC interceptor.
const reviewable = new Set(["Open", "OpenCluster", "ImportKubeconfig", "OtherPlane", "PrepareTerminal", "Reconnect"]);

export function withKubeconfigTrust(call: Call): Call {
  const pending = new Map<string, Promise<void>>();
  const review = (id: string): Promise<void> => {
    let p = pending.get(id);
    if (p) return p;
    p = call<TrustReview>("KubeconfigReview", id).then((r) => {
      if (r.id !== id) throw new Error("Kubeconfig review does not match the blocked configuration");
      return new Promise<void>((resolve, reject) => {
        const remove = () => useKubeconfigTrust.setState((s) => ({ requests: s.requests.filter((x) => x !== request) }));
        const request: TrustRequest = {
          review: r,
          approve: async (remember) => {
            await call("ApproveKubeconfig", id, remember);
            remove();
            resolve();
          },
          cancel: () => {
            remove();
            reject(new Error("Kubeconfig was not trusted; connection cancelled"));
          },
        };
        useKubeconfigTrust.setState((s) => ({ requests: [...s.requests, request] }));
      });
    }).finally(() => pending.delete(id));
    pending.set(id, p);
    return p;
  };
  return async <T>(method: string, ...args: unknown[]): Promise<T> => {
    const seen = new Set<string>();
    for (;;) {
      try {
        return await call<T>(method, ...args);
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        const id = /kubeconfig trust required \[([a-f0-9]{64})\]/.exec(message)?.[1];
        if (!reviewable.has(method) || !id || seen.has(id) || seen.size >= 8) throw e;
        seen.add(id);
        await review(id);
      }
    }
  };
}

/** Quote values individually so arguments, newlines and bidi controls cannot hide the invocation. */
export function trustValue(value: unknown): string {
  return (JSON.stringify(value) ?? "null").replace(/[\u202a-\u202e\u2066-\u2069]/g, (c) => String.fromCharCode(92) + "u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
}
