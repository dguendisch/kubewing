import { expect, test, type Page } from "./fixtures";
import type { inspect } from "../src/inspect";

type TestWindow = Window & { __kw: { inspect: typeof inspect } };
const diagnostic = "GKE cluster canary-soil-gcp: Reauthentication failed. Please run: gcloud auth login";

// Exercise the real transport, modal and terminal. Only the SDK command and
// failing provider lookup are faked: tests never open a real sign-in browser.
async function loginGate(page: Page) {
  const calls: string[] = [], input: string[] = [];
  let authenticated = false, count = 0;
  let exit!: (code: string) => void;
  await page.routeWebSocket("**/kw-ws", (route) => {
    const server = route.connectToServer();
    route.onMessage((data) => {
      const req = JSON.parse(String(data)) as { id: number; method: string; args: unknown[] };
      const reply = (message: Record<string, unknown>) => route.send(JSON.stringify({ id: req.id, ...message }));
      if (req.method === "Reconnect") {
        calls.push(req.method);
        if (!authenticated) reply({ error: `[gcloud-login-required] ${diagnostic}` });
        else server.send(data);
      } else if (req.method === "GCloudLoginStart") {
        calls.push(req.method);
        const id = `gcloud-test-${++count}`;
        // Output can arrive before the RPC reply, as with a real fast command.
        route.send(JSON.stringify({ event: "kw:session", data: { id, seq: 1, data: btoa("Complete sign-in in your browser\r\n") } }));
        reply({ result: id });
        exit = (code) => {
          authenticated = code === "0";
          route.send(JSON.stringify({ event: "kw:session", data: { id, seq: 2, exit: code } }));
        };
      } else if (["SessionInput", "SessionResize", "SessionClose"].includes(req.method) && String(req.args[0]).startsWith("gcloud-test-")) {
        calls.push(req.method);
        if (req.method === "SessionInput") input.push(atob(String(req.args[1])));
        reply({ result: null });
      } else server.send(data);
    });
  });
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => {
    const kw = (window as unknown as TestWindow).__kw;
    return kw && Object.values(kw.inspect().panes).some((p) => p.serverId);
  })).toBe(true);
  await page.keyboard.press("ControlOrMeta+Shift+R");
  const dialog = page.getByRole("dialog", { name: "Google Cloud sign-in required" });
  await expect(dialog).toBeVisible();
  return { dialog, calls, input, exit: (code: string) => exit(code) };
}

test("gcloud login uses an interactive terminal and retries after success", async ({ page }) => {
  const gate = await loginGate(page);
  expect(gate.calls).toEqual(["Reconnect"]);
  const tabs = await page.getByRole("tab").count();
  await page.keyboard.press("ControlOrMeta+T");
  await expect(page.getByRole("tab")).toHaveCount(tabs);
  // ⏎ is enough
  await expect(gate.dialog.getByRole("button", { name: "Run gcloud auth login" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(gate.dialog.getByRole("textbox", { name: "Terminal input" })).toBeFocused();
  await expect.poll(() => page.evaluate(() => Object.values((window as unknown as TestWindow).__kw.inspect().terminals)[0]?.screen)).toContain("Complete sign-in in your browser");
  await page.keyboard.insertText("yes");
  await page.keyboard.press("Enter");
  await expect.poll(() => gate.input.join("")).toBe("yes\r");
  gate.exit("0");
  await expect(gate.dialog).toHaveCount(0);
  await expect.poll(() => gate.calls.filter((m) => m === "Reconnect").length).toBe(2);
});

test("gcloud login cancellation keeps the original error without running login", async ({ page }) => {
  const gate = await loginGate(page);
  await gate.dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(gate.dialog).toHaveCount(0);
  expect(gate.calls).toEqual(["Reconnect"]);
  await expect(page.getByText(diagnostic, { exact: false }).first()).toBeVisible();
});

test("gcloud login failure stays visible, can retry and cancels its session", async ({ page }) => {
  const gate = await loginGate(page);
  await gate.dialog.getByRole("button", { name: "Run gcloud auth login" }).click();
  await expect(gate.dialog.getByRole("textbox", { name: "Terminal input" })).toBeVisible();
  gate.exit("1");
  await expect(gate.dialog.getByRole("alert")).toContainText("gcloud auth login ended: 1");
  expect(gate.calls.filter((m) => m === "Reconnect")).toHaveLength(1);
  await gate.dialog.getByRole("button", { name: "Run gcloud auth login" }).click();
  await expect(gate.dialog.locator('[data-terminal="gcloud-test-2"]')).toBeVisible();
  await gate.dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(gate.dialog).toHaveCount(0);
  await expect.poll(() => gate.calls.filter((m) => m === "SessionClose").length).toBe(2);
  expect(gate.calls.filter((m) => m === "Reconnect")).toHaveLength(1);
});

test("expired credentials of a connected cluster offer gcloud login, then reconnect it", async ({ page }) => {
  const reconnects: unknown[] = [];
  let push!: (event: unknown) => void;
  let exit!: (code: string) => void;
  await page.routeWebSocket("**/kw-ws", (route) => {
    const server = route.connectToServer();
    push = (event) => route.send(JSON.stringify(event));
    route.onMessage((data) => {
      const req = JSON.parse(String(data)) as { id: number; method: string; args: unknown[] };
      const reply = (message: Record<string, unknown>) => route.send(JSON.stringify({ id: req.id, ...message }));
      if (req.method === "Reconnect") reconnects.push(req.args[0]);
      if (req.method === "GCloudLoginStart") {
        reply({ result: "gcloud-test-1" });
        exit = (code) => route.send(JSON.stringify({ event: "kw:session", data: { id: "gcloud-test-1", seq: 1, exit: code } }));
      } else if (["SessionInput", "SessionResize", "SessionClose"].includes(req.method) && String(req.args[0]).startsWith("gcloud-test-")) {
        reply({ result: null });
      } else server.send(data);
    });
  });
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => {
    const kw = (window as unknown as TestWindow).__kw;
    return kw && Object.values(kw.inspect().panes).some((p) => p.serverId);
  })).toBe(true);
  const context = await page.evaluate(() => Object.values((window as unknown as TestWindow).__kw.inspect().panes).find((p) => p.serverId)!.spec.context);
  const message = 'Credential plugin "gke-gcloud-auth-plugin" failed: exit status 1\n\nReauthentication failed. Please run:\n\n  $ gcloud auth login';
  push({ event: "kw:gcloudlogin", data: { cluster: context, message } });
  const dialog = page.getByRole("dialog", { name: "Google Cloud sign-in required" });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("pre")).toHaveText(message);
  await dialog.getByRole("button", { name: "Run gcloud auth login" }).click();
  await expect(dialog.locator('[data-terminal="gcloud-test-1"]')).toBeVisible();
  exit("0");
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => reconnects).toEqual([context]);
  await expect(page.getByText(/reconnected .*reloading/).first()).toBeVisible();
});
