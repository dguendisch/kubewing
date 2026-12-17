import { beforeEach, expect, it, vi } from "vitest";
import { gcloudSignIn, useGCloudLogin, withGCloudLogin } from "./gcloud";
import { useKubeconfigTrust, withKubeconfigTrust } from "./trust";

type Call = <T>(method: string, ...args: unknown[]) => Promise<T>;
const diagnostic = "GKE cluster canary: Reauthentication failed. Please run: gcloud auth login";
const blocked = () => new Error(`[gcloud-login-required] ${diagnostic}`);
const request = async () => {
  await vi.waitFor(() => expect(useGCloudLogin.getState().request).toBeDefined());
  return useGCloudLogin.getState().request!;
};
beforeEach(() => {
  useGCloudLogin.setState({ request: undefined });
  useKubeconfigTrust.setState({ requests: [] });
});

it.each(["OpenCluster", "OtherPlane", "Reconnect"])("resumes %s once after login and shares concurrent requests", async (method) => {
  let authenticated = false;
  const raw = vi.fn(async (method: string) => {
    if (method === "GCloudLoginStart") return "login-session";
    if (method === "SessionClose") return;
    if (!authenticated) throw blocked();
    return "connected";
  });
  const call = withGCloudLogin(raw as Call);
  const first = call(method, "one"), second = call(method, "two");
  const login = await request();
  expect(raw.mock.calls.map(([m]) => m)).toEqual([method, method]);
  expect(login.message).toBe(diagnostic);
  expect(await login.start()).toBe("login-session");
  expect(raw).toHaveBeenCalledWith("GCloudLoginStart", 100, 24);
  authenticated = true;
  login.complete();
  expect(await Promise.all([first, second])).toEqual(["connected", "connected"]);
  expect(raw).toHaveBeenCalledWith("SessionClose", "login-session");
  expect(useGCloudLogin.getState().request).toBeUndefined();
});

it("cancels before login without starting a command or retrying", async () => {
  const raw = vi.fn(async () => { throw blocked(); });
  const result = withGCloudLogin(raw as Call)("OpenCluster").catch((e: Error) => e.message);
  (await request()).cancel();
  expect(await result).toBe(diagnostic);
  expect(raw).toHaveBeenCalledTimes(1);
});

it("closes a login whose start reply arrives after cancellation", async () => {
  let started!: (id: string) => void;
  const raw = vi.fn(async (method: string) => {
    if (method === "GCloudLoginStart") return new Promise<string>((resolve) => { started = resolve; });
    if (method === "SessionClose") return;
    throw blocked();
  });
  const result = withGCloudLogin(raw as Call)("Reconnect").catch((e: Error) => e.message);
  const login = await request();
  const start = login.start().catch((e: Error) => e.message);
  login.cancel();
  started("late-session");
  expect(await result).toBe(diagnostic);
  expect(await start).toContain("cancelled");
  expect(raw).toHaveBeenCalledWith("SessionClose", "late-session");
});

it("does not loop when the retry still needs login", async () => {
  const raw = vi.fn(async () => { throw blocked(); });
  const result = withGCloudLogin(raw as Call)("OtherPlane").catch((e: Error) => e.message);
  (await request()).complete();
  expect(await result).toBe(diagnostic);
  expect(raw).toHaveBeenCalledTimes(2);
  expect(useGCloudLogin.getState().request).toBeUndefined();
});

it("does not intercept ordinary diagnostics, mutations or background calls", async () => {
  const raw = vi.fn(async () => { throw blocked(); });
  const call = withGCloudLogin(raw as Call);
  for (const method of ["Open", "Delete", "EditApply", "TerminalStart", "Catalog"]) await expect(call(method)).rejects.toThrow(diagnostic);
  await expect(withGCloudLogin((async () => { throw new Error(diagnostic); }) as Call)("OpenCluster")).rejects.toThrow(diagnostic);
  expect(useGCloudLogin.getState().request).toBeUndefined();
});

it("still requires kubeconfig trust after recovering login", async () => {
  let authenticated = false, trusted = false;
  const id = "a".repeat(64);
  const raw = vi.fn(async (method: string) => {
    if (method === "KubeconfigReview") return { id };
    if (method === "ApproveKubeconfig") { trusted = true; return; }
    if (!authenticated) throw blocked();
    if (!trusted) throw new Error(`kubeconfig trust required [${id}]`);
    return "connected";
  });
  const result = withGCloudLogin(withKubeconfigTrust(raw as Call))("OpenCluster");
  const login = await request();
  authenticated = true;
  login.complete();
  await vi.waitFor(() => expect(useKubeconfigTrust.getState().requests).toHaveLength(1));
  expect(trusted).toBe(false);
  await useKubeconfigTrust.getState().requests[0]!.approve(false);
  expect(await result).toBe("connected");
});

it("signs in for a connected cluster's credentials, sharing a dialog already open", async () => {
  const raw = vi.fn(async (method: string) => {
    if (method === "GCloudLoginStart") return "login-session";
    if (method === "SessionClose") return;
    throw blocked();
  });
  const call = withGCloudLogin(raw as Call);
  const opening = call("OpenCluster").catch((e: Error) => e.message);
  const login = await request();
  const offered = gcloudSignIn("plugin: please run gcloud auth login");
  expect(useGCloudLogin.getState().request).toBe(login);
  expect(login.message).toBe(diagnostic);
  login.complete();
  await expect(offered).resolves.toBeUndefined();
  await opening;
  const cancelled = gcloudSignIn("plugin: please run gcloud auth login");
  (await request()).cancel();
  await expect(cancelled).rejects.toThrow("plugin: please run gcloud auth login");
});
