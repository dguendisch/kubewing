import { expect, test, type Page } from "@playwright/test";

const kubeconfig = `apiVersion: v1
kind: Config
current-context: clipboard-e2e
clusters: [{name: c, cluster: {server: "https://clipboard.example"}}]
contexts:
- {name: clipboard-e2e, context: {cluster: c, namespace: imported-ns}}
- {name: clipboard-other, context: {cluster: c}}
`;

type State = { focusedPane: string; tabs: unknown[]; panes: Record<string, { serverId?: string; spec: { context: string; namespace: string; resource: string } }> };
const inspect = (page: Page) => page.evaluate(() => (window as unknown as { __kw: { inspect(): State } }).__kw.inspect());
const picker = (page: Page) => page.getByRole("dialog", { name: "open cluster", exact: true });
const importButton = (page: Page) => picker(page).getByRole("button", { name: "from clipboard", exact: true });

async function clipboard(page: Page, text: string, failure = false) {
  // Keep the test independent of the machine's clipboard and browser permissions.
  await page.evaluate(({ text, failure }) => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
      readText: () => failure ? Promise.reject(new Error("Clipboard access denied")) : Promise.resolve(text),
    } });
  }, { text, failure });
}

async function ready(page: Page) {
  await page.goto("/");
  await expect.poll(async () => {
    const state = await inspect(page).catch(() => undefined);
    return state && !!state.panes[state.focusedPane]?.serverId;
  }).toBe(true);
  await page.keyboard.press("ControlOrMeta+Shift+O");
  await expect(picker(page)).toBeVisible();
}

for (const target of ["here", "split", "tab"] as const) {
  test(`clipboard kubeconfig opens ${target} with its context and namespace`, async ({ page }) => {
    await ready(page);
    const before = await inspect(page);
    await clipboard(page, kubeconfig);
    await importButton(page).click({ modifiers: target === "split" ? ["Shift"] : target === "tab" ? ["Meta"] : [] });
    const source = page.getByRole("dialog", { name: "open source", exact: true });
    await expect(source).toBeVisible();
    await expect(source.getByRole("combobox", { name: "context", exact: true })).toHaveValue("clipboard-e2e");
    await expect(source.getByRole("combobox", { name: "namespace", exact: true })).toHaveValue("imported-ns");
    const after = await inspect(page);
    expect(after.panes[after.focusedPane]?.spec).toMatchObject({ context: expect.stringMatching(/^@\d+\/clipboard-e2e$/), namespace: "imported-ns", resource: "" });
    expect(after.tabs.length).toBe(before.tabs.length + (target === "tab" ? 1 : 0));
    expect(Object.keys(after.panes).length).toBe(Object.keys(before.panes).length + (target === "here" ? 0 : 1));
    // Completion is available before the empty pane lists its first resource.
    await source.getByRole("combobox", { name: "resource", exact: true }).fill("po");
    await expect(source.getByRole("listbox", { name: "resource suggestions" }).getByRole("option", { name: /^pods/ })).toBeVisible();
    await source.getByRole("combobox", { name: "namespace", exact: true }).fill("kube-sys");
    await expect(source.getByRole("listbox", { name: "namespace suggestions" }).getByRole("option", { name: "kube-system", exact: true })).toBeVisible();
    // The entire kubeconfig remains available for context selection.
    await source.getByRole("combobox", { name: "context", exact: true }).fill("clipboard-other");
    await expect(source.getByRole("option", { name: "clipboard-other", exact: true })).toBeVisible();
  });
}

test("clipboard kubeconfig errors keep the picker and current pane usable", async ({ page }) => {
  await ready(page);
  const before = await inspect(page);
  for (const [text, message, failure] of [
    ["", "clipboard is empty", false],
    ["apiVersion: v1\nkind: Config\nusers: secret-token", "valid kubeconfig", false],
    [kubeconfig, "Clipboard access denied", true],
  ] as const) {
    await clipboard(page, text, failure);
    await importButton(page).click();
    await expect(picker(page).getByRole("status")).toContainText(message);
    await expect(importButton(page)).toBeEnabled();
    expect((await inspect(page)).panes[before.focusedPane]?.spec).toEqual(before.panes[before.focusedPane]?.spec);
  }
  await clipboard(page, kubeconfig);
  await importButton(page).click();
  await expect(page.getByRole("dialog", { name: "open source", exact: true })).toBeVisible();
});

test("clipboard kubeconfig finishing after the picker was reopened does not switch the pane", async ({ page }) => {
  let release: (() => void) | undefined;
  let requestID: number | undefined;
  const received = new Promise<void>((resolve) => page.on("websocket", (socket) => {
    socket.on("framereceived", ({ payload }) => {
      if (requestID !== undefined && JSON.parse(String(payload)).id === requestID) resolve();
    });
  }));
  await page.routeWebSocket("**/kw-ws", (route) => {
    const server = route.connectToServer();
    route.onMessage((data) => {
      const request = JSON.parse(String(data));
      if (request.method === "ImportKubeconfig") {
        requestID = request.id;
        release = () => server.send(data);
      }
      else server.send(data);
    });
  });
  await ready(page);
  const before = await inspect(page);
  await clipboard(page, kubeconfig);
  await importButton(page).click();
  await expect.poll(() => !!release).toBe(true);
  await expect(importButton(page)).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(picker(page)).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+Shift+O");
  await expect(importButton(page)).toBeEnabled();
  release!();
  await received;
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  await expect(picker(page)).toBeVisible();
  expect((await inspect(page)).panes[before.focusedPane]?.spec).toEqual(before.panes[before.focusedPane]?.spec);
});
