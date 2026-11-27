import { expect, test, type Page } from "@playwright/test";

// Exercise the actual RPC wrapper and modal against the tape backend. The
// source tests cover real exec/file access; here the wire injects its review.
async function trustGate(page: Page, changeAfterApproval = false, failure?: string) {
  const first = "a".repeat(64), second = "b".repeat(64);
  const approvals: { id: string; remember: boolean }[] = [];
  let opened = 0;
  await page.routeWebSocket("**/kw-ws", (route) => {
    const server = route.connectToServer();
    route.onMessage((data) => {
      const req = JSON.parse(String(data)) as { id: number; method: string; args: unknown[] };
      const reply = (message: Record<string, unknown>) => route.send(JSON.stringify({ id: req.id, ...message }));
      if (req.method === "KubeconfigReview") {
        reply({ result: {
          id: req.args[0], context: "downloaded-context", sources: ["/downloads/cluster.yaml"],
          server: req.args[0] === second ? "https://changed.example" : "https://api.example",
          insecure: false, authentication: ["local credential program"],
          command: "/usr/local/bin/credential-plugin", args: ["login", "--cluster=example"],
          env: [{ name: "PROFILE", value: "example" }],
          files: [{ kind: "tokenFile", path: "/private/local-token" }],
          warnings: [],
        } });
      } else if (req.method === "ApproveKubeconfig") {
        approvals.push({ id: req.args[0] as string, remember: req.args[1] as boolean });
        reply({ result: null });
      } else if (req.method === "Open") {
        const required = changeAfterApproval && approvals.length ? second : first;
        if (!approvals.some((a) => a.id === required)) reply({ error: `kubeconfig trust required [${required}]` });
        else if (failure) reply({ error: failure });
        else { opened++; server.send(data); }
      } else server.send(data);
    });
  });
  await page.goto("/");
  await expect(page.getByRole("dialog", { name: "Trust this kubeconfig?" })).toBeVisible();
  return { approvals, opened: () => opened, clearFailure: () => { failure = undefined; } };
}

test("kubeconfig review defaults to cancel and blocks app shortcuts", async ({ page }) => {
  const gate = await trustGate(page);
  const dialog = page.getByRole("dialog", { name: "Trust this kubeconfig?" });
  await expect(dialog.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
  const tabs = await page.getByRole("tab").count();
  await page.keyboard.press("ControlOrMeta+T");
  await expect(page.getByRole("tab")).toHaveCount(tabs);
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  expect(gate.approvals).toEqual([]);
  expect(gate.opened()).toBe(0);
});

test("kubeconfig review shows access and resumes only after explicit trust", async ({ page }) => {
  const gate = await trustGate(page);
  const dialog = page.getByRole("dialog", { name: "Trust this kubeconfig?" });
  for (const value of ["https://api.example", "/usr/local/bin/credential-plugin", "--cluster=example", "PROFILE", "/private/local-token"]) await expect(dialog).toContainText(value);
  expect(gate.opened()).toBe(0);
  await dialog.getByRole("checkbox").uncheck();
  await dialog.getByRole("button", { name: "Trust and continue" }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(gate.opened).toBeGreaterThan(0);
  expect(gate.approvals).toEqual([{ id: "a".repeat(64), remember: false }]);
});

test("changed kubeconfig settings get another review and Escape cancels", async ({ page }) => {
  const gate = await trustGate(page, true);
  const dialog = page.getByRole("dialog", { name: "Trust this kubeconfig?" });
  await dialog.getByRole("button", { name: "Trust and continue" }).click();
  await expect(dialog).toContainText("https://changed.example");
  expect(gate.opened()).toBe(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  expect(gate.approvals).toHaveLength(1);
  expect(gate.opened()).toBe(0);
});

test("credential plugin failure after trust shows login instructions and reconnect recovers", async ({ page }) => {
  const message = 'Credential plugin "gke-gcloud-auth-plugin" failed: exit status 1\n\nReauthentication failed. cannot prompt during non-interactive execution.\nPlease run:\n\n  $ gcloud auth login\n\nto obtain new credentials.';
  const gate = await trustGate(page, false, message);
  await page.getByRole("dialog", { name: "Trust this kubeconfig?" }).getByRole("button", { name: "Trust and continue" }).click();
  const error = page.getByRole("alert", { name: "connection error" });
  await expect(error).toHaveText(message);
  await expect(error).toHaveCSS("white-space", "pre-wrap");
  await error.selectText();
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(message);
  await page.evaluate(() => window.getSelection()?.removeAllRanges());
  gate.clearFailure();
  await page.keyboard.press("ControlOrMeta+Shift+R");
  await expect.poll(gate.opened).toBeGreaterThan(0);
  await expect(error).toHaveCount(0);
  expect(gate.approvals).toHaveLength(1);
});
