import { create } from "zustand";

type Call = <T>(method: string, ...args: unknown[]) => Promise<T>;

export interface GCloudLoginRequest {
  message: string;
  start(): Promise<string>;
  complete(): void;
  cancel(): void;
}

/** A connected cluster ("" = current) whose credential plugin needs a gcloud login. */
export interface GCloudLoginOffer {
  cluster: string;
  message: string;
}

export const useGCloudLogin = create<{ request?: GCloudLoginRequest }>(() => ({}));
let signIn: ((message: string) => Promise<void>) | undefined;

/**
 * The sign-in dialog for a connected cluster's failing credentials (or the
 * one open already): resolves after a successful login, rejects when cancelled.
 */
export function gcloudSignIn(message: string): Promise<void> {
  return signIn ? signIn(message) : Promise.reject(new Error(message));
}
const marker = "[gcloud-login-required] ";
// These operations stop at provider resolution, before opening/replacing a
// connection. Never replay mutations, session starts or background watches.
const retryable = new Set(["OpenCluster", "OtherPlane", "Reconnect"]);

export function withGCloudLogin(call: Call): Call {
  let pending: Promise<void> | undefined;
  const login = (message: string): Promise<void> => {
    if (pending) return pending;
    pending = new Promise<void>((resolve, reject) => {
      let settled = false;
      let session: string | undefined;
      const close = () => {
        if (session) void call("SessionClose", session).catch(() => {});
        session = undefined;
      };
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        close();
        useGCloudLogin.setState({ request: undefined });
        if (ok) resolve();
        else reject(new Error(message)); // preserve the original recovery instructions
      };
      useGCloudLogin.setState({ request: {
        message,
        start: async () => {
          close();
          session = await call<string>("GCloudLoginStart", 100, 24);
          if (settled) {
            close();
            throw new Error("Google Cloud sign-in cancelled");
          }
          return session;
        },
        complete: () => finish(true),
        cancel: () => finish(false),
      } });
    }).finally(() => { pending = undefined; });
    return pending;
  };
  signIn = login;
  return async <T>(method: string, ...args: unknown[]): Promise<T> => {
    try {
      return await call<T>(method, ...args);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (!retryable.has(method) || !message.includes(marker)) throw e;
      await login(message.replace(marker, ""));
      // One retry per operation, even if gcloud still asks for login.
      try {
        return await call<T>(method, ...args);
      } catch (retryError) {
        const detail = retryError instanceof Error ? retryError.message : String(retryError);
        if (detail.includes(marker)) throw new Error(detail.replace(marker, ""));
        throw retryError;
      }
    }
  };
}
