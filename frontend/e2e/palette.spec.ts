import { expect, test, type Page } from "./fixtures";

// ⌘P, the command palette, against the relation tapes (testdata/tapes/rel-*.yaml) and the safety model's
// read-only "tape-prod" context (testdata/config/config.yaml).

type State = {
  focus: string;
  focusedPane: string;
  overlays: string[];
  objects: Record<string, { view: string; split: boolean }>;
  panes: Record<string, { serverId?: string; total: number; spec: { context: string; resource: string; namespace: string; grep: string; filter: string }; status?: { synced: boolean }; rows: { key: string }[] }>;
};
const inspect = (page: Page) => page.evaluate(() => (window as unknown as { __kw: { inspect(): State } }).__kw.inspect());
const focused = async (page: Page) => {
  const s = await inspect(page);
  return s.panes[s.focusedPane]!;
};
const palette = (page: Page) => page.getByRole("dialog", { name: "command palette" });
const field = (page: Page) => palette(page).getByRole("combobox", { name: "command" });
const options = (page: Page) => palette(page).getByRole("listbox", { name: "palette suggestions" }).getByRole("option");
const chips = (page: Page) => palette(page).locator("[data-chip]");

async function ready(page: Page) {
  await page.goto("/");
  await expect
    .poll(async () => {
      const s = await inspect(page).catch(() => undefined);
      return !!s && !!s.panes[s.focusedPane]?.serverId;
    })
    .toBe(true);
}

/** ⌘O on a resource (in a context), until its rows are there (that many, or any). */
async function open(page: Page, resource: string, objects?: number, context = "") {
  await page.keyboard.press("ControlOrMeta+O");
  if (context) {
    await page.getByRole("combobox", { name: "context" }).fill(context);
    await page.getByRole("listbox", { name: "context suggestions" }).getByRole("option", { name: context, exact: true }).click();
  }
  await page.getByRole("combobox", { name: "resource" }).fill(resource);
  await page.keyboard.press("Enter");
  await expect
    .poll(async () => {
      const p = await focused(page);
      const n = p.spec.resource === resource && p.status?.synced ? p.total : -1;
      return objects === undefined ? n > 0 : n;
    })
    .toBe(objects ?? true);
}

test.describe("command palette (⌘P)", () => {
  test("runs a command by name; ⌘P again and Esc close it", async ({ page }) => {
    await ready(page);
    const before = (await inspect(page)).focusedPane;
    await page.keyboard.press("ControlOrMeta+P");
    await expect(palette(page)).toBeVisible();
    expect((await inspect(page)).focus).toBe("palette");
    // with the cursor in the table: its keys are listed beside the commands
    await field(page).fill("split down");
    await expect(options(page).first()).toContainText("split down");
    await expect(options(page).first()).toContainText("⌘D");
    await page.keyboard.press("Enter");
    await expect(palette(page)).toHaveCount(0);
    await expect.poll(async () => (await inspect(page)).focusedPane).not.toBe(before);

    await page.keyboard.press("ControlOrMeta+P");
    await expect(palette(page)).toBeVisible();
    // just run: first in the list
    await expect(options(page).first()).toContainText("split down");
    await page.keyboard.press("ControlOrMeta+P");
    await expect(palette(page)).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+P");
    await page.keyboard.press("Escape");
    await expect(palette(page)).toHaveCount(0);
    expect((await inspect(page)).focus).toBe("table");
  });

  test("several words find a command in any order", async ({ page }) => {
    await ready(page);
    const before = (await inspect(page)).focusedPane;
    await page.keyboard.press("ControlOrMeta+P");
    // "describe" alone would become a chip: not while another command has the words
    await field(page).pressSequentially("describe split");
    await expect(chips(page)).toHaveCount(0);
    await expect(options(page).first()).toContainText("describe in a split");
    await field(page).fill("");
    await field(page).pressSequentially("down split");
    await expect(options(page).first()).toContainText("split down");
    await page.keyboard.press("Enter");
    await expect(palette(page)).toHaveCount(0);
    await expect.poll(async () => (await inspect(page)).focusedPane).not.toBe(before);
  });

  test("a typed target: type and name complete, the command runs on its row, ⌘← goes back", async ({ page }) => {
    await ready(page);
    await open(page, "e2e-static");
    await page.keyboard.press("ControlOrMeta+P");
    // "describe " could still be "describe in a split": the command becomes a chip with the next word
    await field(page).pressSequentially("describe e2e-po");
    await expect(chips(page)).toHaveText(["describe"]);
    await expect(options(page).first()).toContainText("e2e-pods");
    await page.keyboard.press("Tab");
    await expect(chips(page)).toHaveText(["describe", "e2e-pods"]);
    // the names, listed in the background (every namespace: each with its own)
    await field(page).pressSequentially("etcd");
    await expect(options(page).first()).toContainText("etcd-0");
    await expect(options(page).first()).toContainText("kube-system");
    await page.keyboard.press("Enter");
    await expect(palette(page)).toHaveCount(0);
    await expect.poll(async () => {
      const s = await inspect(page);
      return [s.panes[s.focusedPane]?.spec.resource, s.panes[s.focusedPane]?.spec.namespace, s.objects[s.focusedPane]?.view];
    }).toEqual(["e2e-pods", "kube-system", "describe"]);
    expect((await focused(page)).spec.filter).toBe('o.metadata.name == "etcd-0"');
    await page.keyboard.press("Escape");
    await page.keyboard.press("ControlOrMeta+ArrowLeft");
    await expect.poll(async () => (await focused(page)).spec.resource).toBe("e2e-static");
  });

  test("a pasted kubectl line becomes chips; ⌫ takes the last one back", async ({ page }) => {
    await ready(page);
    await open(page, "e2e-static");
    await page.keyboard.press("ControlOrMeta+P");
    await field(page).fill("logs e2e-pods/etcd-0 -n kube-system ");
    await expect(chips(page)).toHaveText(["logs…", "e2e-pods", "etcd-0", "-n", "kube-system"]);
    await page.keyboard.press("Backspace");
    await expect(chips(page)).toHaveText(["logs…", "e2e-pods", "etcd-0", "-n"]);
    await expect(field(page)).toHaveValue("kube-system");
  });

  test("jump to… lists the row's ⌘J entries; ⇧⏎ opens one in a split", async ({ page }) => {
    await ready(page);
    await open(page, "rel-pods", 6);
    // the pane down to one row (a stage on it), that row the cursor's
    await page.keyboard.press("ControlOrMeta+P");
    await field(page).pressSequentially("| grep web-7d9f-a");
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await focused(page)).rows.map((r) => r.key)).toEqual(["rp-web-a"]);
    const table = (await inspect(page)).focusedPane;

    await page.keyboard.press("ControlOrMeta+P");
    await field(page).fill("jump");
    await expect(options(page).first()).toContainText("jump to…");
    await page.keyboard.press("Enter");
    await expect(chips(page)).toHaveText(["jump to…"]);
    await field(page).fill("replicaset");
    await expect(options(page).first()).toContainText("replicaset web-7d9f");
    await page.keyboard.press("Shift+Enter");
    await expect(palette(page)).toHaveCount(0);
    await expect.poll(async () => (await focused(page)).spec.resource).toBe("rel-replicasets");
    const s = await inspect(page);
    expect(s.focusedPane).not.toBe(table);
    expect(s.panes[table]?.spec.resource).toBe("rel-pods");
  });

  test("pipeline stages on the pane: | grep filters it, ⌘← undoes", async ({ page }) => {
    await ready(page);
    await open(page, "rel-pods", 6);
    await page.keyboard.press("ControlOrMeta+P");
    await field(page).pressSequentially("| grep stray");
    await expect(chips(page)).toHaveText(["| grep"]);
    await page.keyboard.press("Enter");
    await expect(palette(page)).toHaveCount(0);
    await expect.poll(async () => {
      const p = await focused(page);
      return p.status?.synced ? [p.spec.grep, p.total] : [];
    }).toEqual(["stray", 1]);
    await page.keyboard.press("ControlOrMeta+ArrowLeft");
    await expect.poll(async () => (await focused(page)).spec.grep).toBe("");
  });

  test("a read-only context: its mutations are listed, disabled with why", async ({ page }) => {
    await ready(page);
    await open(page, "e2e-static", undefined, "tape-prod");
    await page.keyboard.press("ControlOrMeta+P");
    await field(page).fill("delete");
    const del = options(page).filter({ hasText: "delete…" }).first();
    await expect(del).toHaveAttribute("aria-disabled", "true");
    await expect(del).toContainText("read-only context");
    await page.keyboard.press("Enter");
    // nothing ran
    await expect(palette(page)).toBeVisible();
    expect((await inspect(page)).overlays).toEqual(["palette"]);
  });

  test("jump to… Observability Links opens its links in the list; a link opens in the browser", async ({ page }) => {
    type W = { __opened: string[]; __kw: { bridge(): { openURL(u: string): Promise<void> } } };
    await ready(page);
    await page.evaluate(() => {
      const w = window as unknown as W;
      w.__opened = [];
      w.__kw.bridge().openURL = async (u) => void w.__opened.push(u);
    });
    await page.keyboard.press("ControlOrMeta+Shift+O");
    await page.getByRole("combobox", { name: "cluster" }).fill("tape-garden");
    await page.getByRole("option").filter({ has: page.locator('[data-clip="label"]').filter({ hasText: /^tape-garden$/ }) }).first().click();
    await expect(page.getByRole("combobox", { name: "resource" })).toBeVisible();
    await page.keyboard.press("Escape");
    await open(page, "shoots", 3);
    await page.keyboard.press("ControlOrMeta+P");
    await field(page).fill("| grep baz");
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await focused(page)).total).toBe(1);

    await page.keyboard.press("ControlOrMeta+P");
    await field(page).fill("jump");
    await page.keyboard.press("Enter");
    await field(page).fill("observ");
    await expect(options(page).first()).toContainText("Observability Links");
    await page.keyboard.press("Enter");
    // its links on their own, the first highlighted; ⌫ goes back to the jump entries, ⏎ comes back
    await expect(chips(page)).toHaveText(["jump to…", "Observability Links"]);
    await expect(field(page)).toHaveValue("");
    await expect(options(page).filter({ hasText: /^Plutono https:\/\/plutono-foo--baz/ })).toHaveAttribute("aria-selected", "true");
    await expect(options(page).filter({ hasText: /^events/ })).toHaveCount(0);
    await page.keyboard.press("Backspace");
    await expect(chips(page)).toHaveText(["jump to…"]);
    await field(page).fill("observ");
    await expect(options(page).first()).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Enter");
    await expect(chips(page)).toHaveText(["jump to…", "Observability Links"]);
    await expect(options(page).filter({ hasText: /^Plutono https:\/\/plutono-foo--baz/ })).toHaveCount(1);
    await field(page).fill("prometheus foo");
    await expect(options(page).first()).toContainText("https://prometheus-foo--baz");
    await page.keyboard.press("Enter");
    await expect(palette(page)).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => (window as unknown as W).__opened)).toEqual([expect.stringMatching(/^https:\/\/prometheus-foo--baz/)]);
  });
});
