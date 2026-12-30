import { expect, test, type Locator, type Page } from "./fixtures";
import type { Config, Detail, FramePayload, Transport } from "../src/transport/types";

type Inspect = {
  focus: string;
  focusedPane: string;
  overlays: string[];
  /** The active tab's object views, by pane. */
  objects: Record<string, { key: string; view: string; diff: boolean; split: boolean; from?: string; follow: boolean; followOff?: string; decoded: number; editing: boolean; editLevels: number; title?: string }>;
  cursor: number;
  decodeCursor: number;
  editCursor: number;
  place?: { line: number; col: number };
  selected?: string;
  activeTab: number;
  tabs: { id: string; name?: string; focused: string; layout: unknown }[];
  panes: Record<string, { spec: { resource: string; grep: string; filter: string; labelSelector?: string; sort?: string }; serverId?: string; total: number; selected: number; selectedInView?: boolean; type?: string; view?: { columns?: { name: string; path?: string; expr?: string }[]; widths?: Record<string, number> }; columns: string[]; rows: { key: string; cells: string[]; mark?: string; changed?: number[]; hidden?: boolean; tooltips?: Record<number, string>; activity?: number[]; marked?: boolean }[]; status?: { synced: boolean; at?: string; recording?: boolean; marked?: number }; textSel?: { key: string; column: string; text: string; start: number; end: number; age?: boolean }; logs?: { session: string; title: string; filter: string; timestamps: boolean; wrap: boolean; containers?: string[]; follow: boolean; exited?: string } }>;
  terminals: Record<string, { screen: string; selection: string; rows: number; cols: number; cellHeight: number; viewportY: number; fontSize: number; fontFamily: string }>;
  logs?: Record<string, { lines: number; streams: { pod: string; container: string; state: string }[]; containers: string[]; dropped: number; screen: string; selection: string; viewportY: number; length: number; rows: number; cols: number; cellHeight: number; fontSize: number; fontFamily: string }>;
};

const inspect = (page: Page) => page.evaluate(() => (window as unknown as { __kw: { inspect(): Inspect } }).__kw.inspect());

/** Rendered terminal text from the emulator; Ghostty renders to a canvas. */
const terminalScreens = async (page: Page) => Object.values((await inspect(page)).terminals).map((t) => t.screen);
const terminalText = async (page: Page, pane?: string) => {
  const s = await inspect(page);
  if (!pane) return Object.values(s.terminals).map((t) => t.screen).join("\n");
  const id = (s.panes[pane] as unknown as { term?: { session: string } })?.term?.session;
  return id ? s.terminals[id]?.screen ?? "" : "";
};

/** Waits until the app is mounted, key handling is live and the first pane is connected. */
async function ready(page: Page) {
  await page.goto("/");
  await expect
    .poll(() => page.evaluate(() => {
      const kw = (window as unknown as { __kw?: { inspect(): Inspect & { panes: Record<string, { serverId?: string }> } } }).__kw;
      if (!kw) return false;
      const s = kw.inspect();
      return !!s.panes[s.focusedPane]?.serverId;
    }))
    .toBe(true);
}

async function openTape(page: Page, resource = "e2e-pods", objects = 3) {
  await ready(page);
  await page.keyboard.press("ControlOrMeta+O");
  await page.getByRole("combobox", { name: "resource" }).fill(resource);
  await page.keyboard.press("Enter");
  await expect
    .poll(async () => {
      const p = await focused(page);
      return p.spec.resource === resource && !!p.serverId && p.status?.synced ? p.total : -1;
    })
    .toBe(objects);
}

/** Opens a new search field (/) and sets its mode with the keyboard: ⇧⇥ to its mode chip, ↓ opens the list, ↓ to the mode, ⏎. */
async function searchMode(page: Page, mode: "grep" | "yaml" | "labels" | "cel") {
  await page.keyboard.press("/");
  if (mode === "grep") return;
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("ArrowDown");
  for (let i = 0; i < ["grep", "yaml", "labels", "cel"].indexOf(mode); i++) await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
}

/** Pick a context in ⌘O without submitting the source yet. */
async function pickContext(page: Page, context: string) {
  await page.getByRole("combobox", { name: "context" }).fill(context);
  await page.getByRole("listbox", { name: "context suggestions" }).getByRole("option", { name: context, exact: true }).click();
}

const focused = async (page: Page) => {
  const s = await inspect(page);
  return s.panes[s.focusedPane]!;
};

/** What was the detail overlay: the focused pane shows an object (in place or in a split), nothing over it. */
const viewing = async (page: Page) => {
  const s = await inspect(page);
  return s.overlays.length === 0 && !!s.objects[s.focusedPane];
};

// e2e-pods steps run on wall-clock time from the watch start (restart at 2s, recreate
// at 3s); the default 5s poll leaves too little slack for them on a loaded machine.
const tapeSteps = { timeout: 10_000 };

// e2e-pods after its last step (recreate at 3s): rows no longer shift.
/**
 * A resizable dialog: its bottom-right corner resizes it by 20 × dy (the top-left stays put), `fills` taking the height,
 * and a double-click there puts the default size back. The keys stay in the dialog (the caller's next Esc).
 */
async function expectResizable(page: Page, dialog: Locator, dy = 30, fills?: Locator) {
  // a dialog still filling (a list loading) changes its size: measured once it holds still for a moment
  // (the poll's first call compares with nothing: two boxes measured back to back always match)
  const seen: { box?: { x: number; y: number; width: number; height: number } } = {};
  await expect
    .poll(async () => {
      const now = (await dialog.boundingBox())!;
      const still = !!seen.box && JSON.stringify(now) === JSON.stringify(seen.box);
      seen.box = now;
      return still;
    }, { intervals: [250] })
    .toBe(true);
  const before = seen.box!;
  const content = fills && (await fills.boundingBox())!;
  const grip = dialog.locator(":scope > [data-grip=se]");
  const g = (await grip.boundingBox())!;
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(g.x + g.width / 2 + 20, g.y + g.height / 2 + dy, { steps: 2 });
  await page.mouse.up();
  const after = (await dialog.boundingBox())!;
  expect([after.x, after.y]).toEqual([before.x, before.y]);
  expect(after.width).toBeCloseTo(before.width + 20, 0);
  expect(after.height).toBeCloseTo(before.height + dy, 0);
  if (fills) expect((await fills.boundingBox())!.height).toBeCloseTo(content!.height + dy, 0);
  await grip.dblclick();
  expect(await dialog.boundingBox()).toEqual(before);
}

async function afterTapeSteps(page: Page) {
  await expect.poll(async () => (await focused(page)).rows.map((r) => r.key), tapeSteps).toContain("e-api-0-b");
}

test("live table shows server-side columns and rows", async ({ page }) => {
  await openTape(page);
  const p = await focused(page);
  expect(p.columns).toEqual(["NAMESPACE", "NAME", "STATUS", "RESTARTS", "AGE"]);
  expect(p.rows.map((r) => r.cells[1])).toEqual(["etcd-0", "api-0", "api-1"]);
  expect(p.status?.synced).toBe(true);
  await expect(page.getByRole("status", { name: "pane status" })).toContainText("3 shown / 3 objects");
});

test("a large list shows its progress while syncing, until the objects arrive", async ({ page }) => {
  // e2e-slow: the list takes 2s, reporting 1,500 of 4,213 objects meanwhile
  await ready(page);
  await page.keyboard.press("ControlOrMeta+O");
  await page.getByRole("combobox", { name: "resource" }).fill("e2e-slow");
  await page.keyboard.press("Enter");
  const status = page.getByRole("status", { name: "pane status" });
  await expect(status.getByLabel("syncing")).toHaveText("syncing 35% (1,500/4,213)");
  await expect(status.getByLabel("syncing").locator("[aria-hidden]")).toHaveCSS("animation-name", "spin");
  await status.getByRole("button", { name: "connection details" }).click();
  const pop = page.getByRole("dialog", { name: "connection details" });
  await expect(pop).toContainText("Initial list35% (1,500/4,213)");
  await expect(pop.getByRole("button", { name: /^Reconnect/ })).toBeEnabled();
  await expect.poll(async () => (await focused(page)).status?.synced, tapeSteps).toBe(true);
  await expect(status.getByLabel("syncing")).toHaveCount(0);
  await expect(status).toContainText("1 shown / 1 objects");
  await expect(pop).toContainText("Connection · connected");
  await page.keyboard.press("Escape");
  await expect(pop).toHaveCount(0);
  expect((await inspect(page)).focus).toBe("table");

  // Reconnecting a loaded pane must show activity too, keeping its rows.
  await page.keyboard.press("ControlOrMeta+Shift+R");
  await expect(status.getByLabel("syncing")).toHaveText("syncing 35% (1,500/4,213)");
  await expect(status).toContainText("1 shown / 1 objects");
  await status.getByRole("button", { name: "connection details" }).click();
  await expect(pop).toContainText("Reload35% (1,500/4,213)");
  await expect(status.getByLabel("connected")).toBeVisible();
  await expect(status.getByLabel("syncing")).toHaveCount(0);
});

test("switching sources shows a spinner during discovery, clearing it on success or failure", async ({ page }) => {
  await openTape(page);
  type HeldOpen = { __kw: { bridge(): Transport }; finishOpen(fail?: boolean): void };
  await page.evaluate(() => {
    const w = window as unknown as HeldOpen;
    const b = w.__kw.bridge(), open = b.open.bind(b);
    b.open = async (yaml) => {
      await new Promise<void>((resolve, reject) => {
        w.finishOpen = (fail) => fail ? reject(new Error("discovery failed")) : resolve();
      });
      return open(yaml);
    };
  });
  const status = page.getByRole("status", { name: "pane status" });
  for (const fail of [false, true]) {
    await page.keyboard.press("ControlOrMeta+O");
    await page.getByRole("combobox", { name: "resource" }).fill(fail ? "e2e-slow" : "e2e-static");
    await page.keyboard.press("Enter");
    await expect(status.getByLabel("syncing")).toHaveText("syncing");
    await expect(status.getByLabel("syncing").locator("[aria-hidden]")).toHaveCSS("animation-name", "spin");
    await expect(status).toContainText("0 shown / 0 objects");
    await page.evaluate((fail) => (window as unknown as HeldOpen).finishOpen(fail), fail);
    if (fail) {
      await expect(page.locator("section[data-pane]").getByRole("alert")).toContainText("discovery failed");
      await expect(status.getByLabel("syncing")).toHaveCount(0);
      await expect(status.getByLabel("disconnected")).toBeVisible();
    } else {
      await expect(status.getByLabel("connected")).toBeVisible();
    }
  }
});

test("a context discovery timeout is visible in the pane, status and connection details; reconnect retries", async ({ page }) => {
  await openTape(page);
  const failure = 'resolve "e2e-pods": discover API resources: Get "https://192.0.2.1/api": dial tcp 192.0.2.1:443: i/o timeout';
  await page.evaluate((failure) => {
    const b = (window as unknown as { __kw: { bridge(): Transport } }).__kw.bridge();
    const open = b.open.bind(b);
    b.open = async () => {
      b.open = open;
      throw new Error(failure);
    };
  }, failure);
  await page.keyboard.press("ControlOrMeta+O");
  await pickContext(page, "tape-prod");
  await page.getByRole("button", { name: "open ⏎", exact: true }).click();
  const status = page.getByRole("status", { name: "pane status" });
  await expect(page.getByRole("alert", { name: "connection error" })).toHaveText(failure);
  await expect(status.getByLabel("disconnected")).toBeVisible();
  await expect(status.getByLabel("syncing")).toHaveCount(0);
  const entry = status.getByRole("button", { name: "pane error" });
  await expect(entry).toHaveText(failure);
  await entry.click();
  await expect(page.getByRole("dialog", { name: "error detail" }).getByLabel("error text")).toHaveText(failure);
  await page.keyboard.press("Escape");
  await status.getByRole("button", { name: "connection details" }).click();
  const detail = page.getByRole("dialog", { name: "connection details" });
  await expect(detail).toContainText("Connection · disconnected");
  await expect(detail).toContainText("tape-prod");
  await expect(detail).toContainText(failure);
  await expect(detail).toContainText("Use Reconnect to try again");
  await expect(detail).not.toContainText("Retrying automatically");
  await detail.getByRole("button", { name: /^Reconnect/ }).click();
  await expect(status.getByLabel("connected")).toBeVisible();
  await expect(entry).toHaveCount(0);
  await expect(page.getByRole("alert", { name: "connection error" })).toHaveCount(0);
});

test("a late discovery failure from the previous context cannot replace the current pane", async ({ page }) => {
  await openTape(page);
  type HeldOpen = { __kw: { bridge(): Transport }; failOpen(): void };
  await page.evaluate(() => {
    const w = window as unknown as HeldOpen;
    const b = w.__kw.bridge(), open = b.open.bind(b);
    b.open = async () => {
      b.open = open;
      return new Promise((_, reject) => { w.failOpen = () => reject(new Error("previous context timed out")); });
    };
  });
  await page.keyboard.press("ControlOrMeta+O");
  await pickContext(page, "tape-prod");
  await page.getByRole("button", { name: "open ⏎", exact: true }).click();
  const status = page.getByRole("status", { name: "pane status" });
  await expect(status.getByLabel("syncing")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+O");
  await pickContext(page, "tape-dev");
  await page.getByRole("button", { name: "open ⏎", exact: true }).click();
  await expect(status.getByLabel("connected")).toBeVisible();
  const serverId = (await focused(page)).serverId;
  await page.evaluate(() => (window as unknown as HeldOpen).failOpen());
  await expect(status.getByLabel("connected")).toBeVisible();
  await expect(page.getByRole("alert", { name: "connection error" })).toHaveCount(0);
  expect((await focused(page)).serverId).toBe(serverId);
});

test.describe("columns (per resource type)", () => {
  // One backend serves the whole run, and columns.yaml with it: reset the tested types.
  test.afterEach(async ({ page }) => {
    await page.evaluate(async () => {
      const b = (window as unknown as { __kw: { bridge(): Transport } }).__kw.bridge();
      // the columns and both metric groups' saved places
      for (const t of ["e2e-wide", "nodes", "e2e-shoot-conditions", "e2e-seed-conditions", "e2e-operation-details", "managedseeds", "managedresources"]) {
        await b.saveColumns(t, { columns: null, nodeExporter: [], titles: {}, places: { usage: null, alloc: null } });
        await b.setColumnWidths(t, null);
        await b.setTypeMatch(t, null);
      }
    });
  });
  const dialog = (page: Page) => page.getByRole("dialog", { name: "columns" });
  const columnList = (page: Page) => dialog(page).getByRole("listbox", { name: "columns" }).getByRole("option");
  // The grid is canvas: check the shown columns and their persisted labels via the app inspector.
  const titleCount = async (page: Page, title: string) => Object.values((await inspect(page)).panes).flatMap((p) => {
    const titles = (p.view as { titles?: Record<string, string> } | undefined)?.titles;
    return p.columns.map((name) => titles?.[name.toUpperCase()] ?? name);
  }).filter((name) => name === title).length;

  test("dragging a header edge saves the width for the type; a new pane of it has it too", async ({ page }) => {
    await openTape(page, "e2e-wide", 2);
    const box = (await page.locator("section[data-pane] canvas").first().boundingBox())!;
    // NAMESPACE is the first column, 120px wide; its right edge is the resize handle
    const y = box.y + 12;
    await page.mouse.move(box.x + 119, y);
    await page.mouse.down();
    await page.mouse.move(box.x + 160, y, { steps: 4 });
    await page.mouse.move(box.x + 200, y, { steps: 4 });
    await page.mouse.up();
    await expect.poll(async () => (await focused(page)).view?.widths?.["NAMESPACE"]).toBe(200);
    await page.keyboard.press("ControlOrMeta+D");
    await expect.poll(async () => (await focused(page)).view?.widths?.["NAMESPACE"]).toBe(200);
  });

  test("o: -o wide shows the wide columns in every pane of the type; esc cancels, reset goes back", async ({ page }) => {
    await openTape(page, "e2e-wide", 2);
    await page.keyboard.press("ControlOrMeta+D"); // a second pane of the type
    await expect.poll(async () => (await focused(page)).columns).toEqual(["NAMESPACE", "NAME", "STATUS", "AGE"]);
    await page.keyboard.press("o");
    await expect(dialog(page)).toBeVisible();
    // the keyboard starts in the list, no click needed
    await expect(columnList(page).first()).toBeFocused();
    await expect(columnList(page)).toHaveText([/NAMESPACE/, /NAME/, /CHANGES\s*while recording/, /STATUS/, /AGE/, /IP\s*wide/, /NODE\s*wide/, /CPU\s*metrics/, /%CPU\/R/, /%CPU\/L/, /MEM\s*metrics/, /%MEM\/R/, /%MEM\/L/]);
    // esc: nothing changes
    await expectResizable(page, dialog(page));
    await page.getByLabel("wide", { exact: true }).check();
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toBeHidden();
    expect((await focused(page)).columns).toEqual(["NAMESPACE", "NAME", "STATUS", "AGE"]);
    // so does the cancel button
    await page.keyboard.press("o");
    await page.getByLabel("wide", { exact: true }).check();
    await dialog(page).getByRole("button", { name: "cancel" }).click();
    await expect(dialog(page)).toBeHidden();
    expect((await focused(page)).columns).toEqual(["NAMESPACE", "NAME", "STATUS", "AGE"]);

    await page.keyboard.press("o");
    await page.getByLabel("wide", { exact: true }).check();
    await dialog(page).getByRole("button", { name: "OK" }).click();
    await expect(dialog(page)).toBeHidden();
    const wide = ["NAMESPACE", "NAME", "STATUS", "AGE", "IP", "NODE"];
    await expect.poll(async () => (await focused(page)).columns).toEqual(wide);
    expect((await focused(page)).rows.map((r) => r.cells[4])).toEqual(["10.0.0.1", "10.0.0.2"]);
    // the other pane follows, live (its own frames: polled too)
    await expect.poll(async () => Object.values((await inspect(page)).panes).filter((p) => p.spec.resource === "e2e-wide").map((p) => p.columns)).toEqual([wide, wide]);
    expect((await focused(page)).view?.columns?.map((c) => c.name)).toEqual(wide);

    // reset: the server's defaults, saved as no settings
    await page.keyboard.press("o");
    await dialog(page).getByRole("button", { name: "reset columns" }).click();
    await dialog(page).getByRole("button", { name: "OK" }).click();
    await expect.poll(async () => (await focused(page)).columns).toEqual(["NAMESPACE", "NAME", "STATUS", "AGE"]);
    expect((await focused(page)).view?.columns).toBeUndefined();
  });

  test("reorder and hide with the keyboard; a custom column by field path, completed from the objects", async ({ page }) => {
    await openTape(page, "e2e-wide", 2);
    await page.keyboard.press("o");
    const options = columnList(page);
    await expect(options.first()).toBeFocused();
    await page.keyboard.press("Space"); // NAMESPACE off
    for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowDown"); // STATUS
    await page.keyboard.press("Alt+ArrowUp"); // before CHANGES
    await page.keyboard.press("Alt+ArrowUp"); // before NAME
    await expect(options.nth(1)).toHaveText(/STATUS/);
    // node name, by completing the path one key at a time
    const path = dialog(page).getByRole("combobox", { name: "column path" });
    await path.fill("spec.nod");
    await page.getByRole("option", { name: /nodeName/ }).click();
    await expect(path).toHaveValue("spec.nodeName");
    await page.getByLabel("column name").fill("host");
    await path.press("Enter");
    await expect(options).toHaveText([/NAMESPACE/, /STATUS/, /NAME/, /CHANGES/, /AGE/, /HOST\s*spec\.nodeName/, /IP/, /NODE/, /CPU/, /%CPU\/R/, /%CPU\/L/, /MEM/, /%MEM\/R/, /%MEM\/L/]);
    // a bad CEL expression is refused by Go, the dialog stays
    await page.getByLabel("column source").selectOption("expr");
    await page.getByLabel("column expression").fill("o.spec.");
    await page.getByLabel("column expression").press("Enter");
    await options.first().focus();
    await page.keyboard.press("Enter");
    await expect(dialog(page).getByRole("alert")).toBeVisible();
    await page.getByRole("button", { name: "remove SPEC" }).click();
    await options.first().focus();
    await page.keyboard.press("Enter");
    await expect(dialog(page)).toBeHidden();
    await expect.poll(async () => (await focused(page)).columns).toEqual(["STATUS", "NAME", "AGE", "HOST"]);
    expect((await focused(page)).rows.map((r) => r.cells[3])).toEqual(["node-a", "node-b"]);
  });

  test("keyboard only: ⏎ completes a path step by step, adds it, saves from the empty fields; ⌫ keeps the focus in the list", async ({ page }) => {
    await openTape(page, "e2e-wide", 2);
    await page.keyboard.press("o");
    const path = dialog(page).getByRole("combobox", { name: "column path" });
    const suggestions = dialog(page).getByRole("listbox", { name: "column path suggestions" });
    await path.focus();
    await page.keyboard.type("sp");
    await page.keyboard.press("Enter");
    // a map key is a step: the list goes on with its keys, no ↓ needed
    await expect(path).toHaveValue("spec.");
    await expect(suggestions).toContainText("nodeName");
    await page.keyboard.type("nod");
    await page.keyboard.press("Enter");
    await expect(path).toHaveValue("spec.nodeName");
    await expect(suggestions).toBeHidden();
    await page.keyboard.press("Enter");
    await expect(columnList(page)).toHaveText([/NAMESPACE/, /NAME/, /CHANGES\s*while recording/, /STATUS/, /AGE/, /NODENAME\s*spec\.nodeName/, /IP/, /NODE/, /CPU/, /%CPU\/R/, /%CPU\/L/, /MEM/, /%MEM\/R/, /%MEM\/L/]);
    await expect(path).toHaveValue("");
    // ⏎ again, with nothing to add: saves
    await page.keyboard.press("Enter");
    await expect(dialog(page)).toBeHidden();
    await expect.poll(async () => (await focused(page)).columns).toEqual(["NAMESPACE", "NAME", "STATUS", "AGE", "NODENAME"]);

    await page.keyboard.press("o");
    await columnList(page).nth(5).focus();
    await page.keyboard.press("Delete");
    await expect(columnList(page)).toHaveText([/NAMESPACE/, /NAME/, /CHANGES\s*while recording/, /STATUS/, /AGE/, /IP/, /NODE/, /CPU/, /%CPU\/R/, /%CPU\/L/, /MEM/, /%MEM\/R/, /%MEM\/L/]);
    await expect(columnList(page).nth(5)).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(dialog(page)).toBeHidden();
    await expect.poll(async () => (await focused(page)).columns).toEqual(["NAMESPACE", "NAME", "STATUS", "AGE"]);
  });

  test("⌫ on a completed path's final dot stops there: the list closes and ⏎ adds the map itself", async ({ page }) => {
    await openTape(page, "e2e-wide", 2);
    await page.keyboard.press("o");
    const path = dialog(page).getByRole("combobox", { name: "column path" });
    const suggestions = dialog(page).getByRole("listbox", { name: "column path suggestions" });
    await path.focus();
    await page.keyboard.type("sp");
    await page.keyboard.press("Enter");
    await expect(path).toHaveValue("spec.");
    await expect(suggestions).toBeVisible();
    await page.keyboard.press("Backspace");
    await expect(path).toHaveValue("spec");
    await expect(suggestions).toBeHidden();
    await page.keyboard.press("Enter");
    await expect(columnList(page).nth(5)).toHaveText(/SPEC\s*spec(?!\.)/);
    await expect(path).toHaveValue("");
    // ↓ still opens the list there, and typing on does too
    await page.keyboard.type("spec.");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("ArrowDown");
    await expect(suggestions).toBeVisible();
    await page.keyboard.press("Escape");
    await page.keyboard.type(".");
    await expect(suggestions).toContainText("nodeName");
  });

  test("CEL columns complete from the objects, as the filter bar's CEL field", async ({ page }) => {
    await openTape(page, "e2e-wide", 2);
    await page.keyboard.press("o");
    await page.getByLabel("column source").selectOption("expr");
    const expr = page.getByLabel("column expression");
    await expr.fill("o.spec.");
    const list = dialog(page).getByRole("listbox", { name: "cel suggestions" });
    await expect(list.getByRole("option").first()).toBeVisible();
    await expect(list).toContainText("nodeName");
    await page.keyboard.type("nod");
    await page.keyboard.press("Tab");
    await expect(expr).toHaveValue("o.spec.nodeName");
    await expect(list).toBeHidden();
    // ⏎ on a highlighted suggestion takes it, the next ⏎ adds the column; esc closes only the list
    await page.keyboard.type(".size() > 0 && o.metadata.lab");
    await expect(list).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(list).toBeHidden();
    await expect(dialog(page)).toBeVisible();
    await expr.fill("o.spec.nodeName");
    await page.getByLabel("column name").fill("node2");
    await expr.press("Enter");
    await expect(columnList(page)).toContainText(["NODE2"]);
  });

  for (const resource of ["e2e-shoot-conditions", "e2e-seed-conditions"]) {
    test(resource + ": all conditions and constraints are independent and saved across panes", async ({ page }) => {
      const shoot = resource === "e2e-shoot-conditions";
      await openTape(page, resource, shoot ? 2 : 1);
      const defaults = (await focused(page)).columns;
      const conditions = shoot ? ["APIServerAvailable", "ControlPlaneHealthy", "EveryNodeReady"] : ["BackupBucketsReady", "GardenletReady"];
      const constraints = shoot ? ["HibernationPossible"] : ["ExampleConstraint"];
      const all = [...defaults, ...conditions.map((c) => "CONDITION: " + c), ...constraints.map((c) => "CONSTRAINT: " + c)];
      await page.keyboard.press("o");
      const dialog = page.getByRole("dialog", { name: "columns", exact: true });
      await expect(dialog.getByLabel("all conditions", { exact: true })).not.toBeChecked();
      await dialog.getByLabel("all conditions", { exact: true }).check();
      await expect(dialog.getByLabel("all constraints", { exact: true })).not.toBeChecked();
      await dialog.getByLabel("all constraints", { exact: true }).check();
      await dialog.getByRole("button", { name: "OK", exact: true }).click();
      await expect.poll(async () => (await focused(page)).columns).toEqual(all);
      await expect.poll(async () => (await focused(page)).rows.map((r) => r.cells.slice(defaults.length))).toEqual(
        shoot ? [["True", "", "False", "Unknown"], ["False", "True", "Progressing", ""]] : [["False", "True", "True"]],
      );
      await page.keyboard.press("ControlOrMeta+D");
      await expect.poll(async () => (await focused(page)).columns).toEqual(all);
      await page.keyboard.press("o");
      await expect(dialog.getByLabel("all conditions", { exact: true })).toBeChecked();
      await expect(dialog.getByLabel("all constraints", { exact: true })).toBeChecked();
      await dialog.getByLabel("all conditions", { exact: true }).uncheck();
      await dialog.getByRole("button", { name: "OK", exact: true }).click();
      const constraintsOnly = [...defaults, ...constraints.map((c) => "CONSTRAINT: " + c)];
      await expect.poll(async () => Object.values((await inspect(page)).panes).filter((p) => p.spec.resource === resource).map((p) => p.columns)).toEqual([constraintsOnly, constraintsOnly]);
      await page.keyboard.press("o");
      await dialog.getByRole("button", { name: "reset columns", exact: true }).click();
      await expect(dialog.getByLabel("all constraints", { exact: true })).not.toBeChecked();
      await dialog.getByRole("button", { name: "OK", exact: true }).click();
      await expect.poll(async () => (await focused(page)).columns).toEqual(defaults);
    });
  }

  for (const resource of ["e2e-shoot-conditions", "e2e-seed-conditions"]) {
    test(resource + ": condition and constraint tooltips show details, allow copying and dismiss on leaving", async ({ page, context }) => {
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
      const shoot = resource === "e2e-shoot-conditions";
      await openTape(page, resource, shoot ? 2 : 1);
      const condition = "CONDITION: " + (shoot ? "APIServerAvailable" : "GardenletReady");
      const constraint = "CONSTRAINT: " + (shoot ? "HibernationPossible" : "ExampleConstraint");
      await page.keyboard.press("o");
      await dialog(page).getByRole("checkbox", { name: condition, exact: true }).check();
      await dialog(page).getByRole("checkbox", { name: constraint, exact: true }).check();
      await dialog(page).getByRole("button", { name: "rename " + condition, exact: true }).click();
      const input = dialog(page).getByRole("textbox", { name: "rename " + condition, exact: true });
      await input.fill("Health");
      await input.press("Enter");
      await dialog(page).getByRole("button", { name: "OK", exact: true }).click();
      await expect.poll(async () => (await focused(page)).columns).toContain(constraint);
      const p = await focused(page);
      // Fixed widths keep the pointer over known cells, independent of NAME's growth.
      await page.evaluate(async ({ type, columns }) => {
        const b = (window as unknown as { __kw: { bridge(): { setColumnWidths(t: string, w: Record<string, number>): Promise<void> } } }).__kw.bridge();
        await b.setColumnWidths(type!, Object.fromEntries(columns.map((c) => [c, 160])));
      }, { type: p.type, columns: p.columns });
      await expect.poll(async () => (await focused(page)).view?.widths?.[condition]).toBe(160);
      const canvas = page.locator("section[data-pane] canvas").first();
      const box = (await canvas.boundingBox())!;
      const tip = page.getByRole("dialog", { name: "cell details" });
      const hover = async (column: string, row = 0) => {
        await page.mouse.move(box.x + p.columns.indexOf(column) * 160 + 20, box.y + 24 + row * 22 + 10);
      };
      await hover(condition);
      await expect(tip).toBeVisible();
      await expect(tip).toContainText(/reason: (HealthzRequestSucceeded|GardenletReady)/);
      await expect(tip).toContainText(/message: (API server \/healthz endpoint responded with success status code\.|Gardenlet is ready\.)/);
      await expect(tip).toContainText("lastTransitionTime: 2026-11-20T14:04:41Z");
      await expect(tip).toContainText("lastUpdateTime: 2026-11-20T15:52:23Z");
      const bounds = (await tip.boundingBox())!;
      expect(bounds.width).toBeGreaterThan(100);
      expect(bounds.height).toBeGreaterThan(60);
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(page.viewportSize()!.width);
      // Entering the card keeps it open beyond the dismissal delay, with native word selection.
      const content = tip.locator(".select-text");
      const point = await content.evaluate((el) => {
        const r = document.createRange();
        r.setStart(el.firstChild!, 7);
        r.setEnd(el.firstChild!, 8);
        const b = r.getBoundingClientRect();
        return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
      });
      await page.mouse.move(point.x, point.y);
      await page.waitForTimeout(350);
      await expect(tip).toBeVisible();
      await hover(condition); // moving back to the source cell keeps the same card
      await page.waitForTimeout(350);
      await expect(tip).toBeVisible();
      const selectedRow = (await focused(page)).selected;
      await page.mouse.dblclick(point.x, point.y);
      const word = shoot ? "APIServerAvailable" : "GardenletReady";
      await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe(word);
      await page.keyboard.press("ControlOrMeta+C");
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(word);
      await expect(tip).toBeVisible();
      expect((await focused(page)).selected).toBe(selectedRow);
      const fullText = await content.innerText();
      await tip.getByRole("button", { name: "Copy all", exact: true }).click();
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(fullText);
      await expect(tip.getByRole("status")).toHaveText("Copied");
      await page.screenshot({ path: test.info().outputPath("condition-tooltip.png") });
      // Clicking Copy all does not pin it; leaving the card closes it.
      await page.mouse.move(box.x + 10, box.y - 10);
      await expect(tip).toBeHidden();
      await hover(condition);
      await expect(tip).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(tip).toBeHidden();
      await page.mouse.move(box.x + p.columns.indexOf(condition) * 160 + 25, box.y + 34);
      await page.waitForTimeout(350);
      await expect(tip).toBeHidden();
      await hover("NAME");
      await hover(condition);
      await expect(tip).toBeVisible();
      // A selection drag may leave the card: keep it until the mouse is released.
      await page.mouse.move(point.x, point.y);
      await page.mouse.down();
      await page.mouse.move(box.x + 10, box.y - 10, { steps: 4 });
      await page.waitForTimeout(350);
      await expect(tip).toBeVisible();
      await page.mouse.up();
      await expect(tip).toBeHidden();
      await hover(constraint);
      await expect(tip).toBeVisible();
      await expect(tip).toContainText(/reason: (WebhookCheckPending|ConstraintSatisfied)/);
      if (shoot) {
        // The card covers the next row, so leave it before hovering that cell.
        await page.mouse.move(box.x + 10, box.y - 10);
        await expect(tip).toBeHidden();
        await hover(constraint, 1); // this resource has no such constraint
        await expect(tip).toBeHidden();
      }
      await hover("NAME");
      await expect(tip).toBeHidden();
      await hover(condition);
      await expect(tip).toBeVisible();
      await page.mouse.move(box.x + 10, box.y - 10);
      await expect(tip).toBeHidden();
    });
  }

  test("last operation and error tooltips show full deletion details and copy all errors", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await openTape(page, "e2e-operation-details", 2);
    const p = await focused(page);
    await page.evaluate(async ({ type, columns }) => {
      const b = (window as unknown as { __kw: { bridge(): { setColumnWidths(t: string, w: Record<string, number>): Promise<void> } } }).__kw.bridge();
      await b.setColumnWidths(type!, Object.fromEntries(columns.map((c) => [c, 160])));
    }, { type: p.type, columns: p.columns });
    await expect.poll(async () => (await focused(page)).view?.widths?.["LAST OPERATION"]).toBe(160);
    const box = (await page.locator("section[data-pane] canvas").first().boundingBox())!;
    const tip = page.getByRole("dialog", { name: "cell details" });
    const hover = async (column: string, row = 0) => {
      await page.mouse.move(box.x + p.columns.indexOf(column) * 160 + 20, box.y + 34 + row * 22);
    };
    for (const column of ["LAST OPERATION", "LAST ERROR"]) {
      await hover(column);
      await expect(tip).toBeVisible();
      await expect(tip).toContainText("lastUpdateTime: 2026-11-20T06:26:01Z");
      await expect(tip).toContainText("DELETE https://volume.example:443/v3/project/volumes/disk");
      await expect(tip).toContainText("Aborting operation. Initiate VM deletion");
      if (column === "LAST OPERATION") {
        await expect(tip).toContainText("type: Delete\nstate: Failed\nprogress: 48");
      } else {
        await expect(tip).toContainText("taskID: Waiting until shoot worker nodes have been terminated");
        await expect(tip).toContainText("taskID: Delete network\ndescription: Network still in use.");
        await expect(tip).toContainText('codes: ["ERR_INFRA_DEPENDENCIES"]');
      }
      const text = await tip.locator(".select-text").innerText();
      await tip.getByRole("button", { name: "Copy all", exact: true }).click();
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(text);
      await page.screenshot({ path: test.info().outputPath(column.toLowerCase().replaceAll(" ", "-") + ".png") });
      await page.keyboard.press("Escape");
      await expect(tip).toBeHidden();
      await hover(column, 1);
      await expect(tip).toBeHidden();
    }
    // the modal cluster dialog: the table under it shows no cards, and they're back once it closes
    await hover("LAST OPERATION");
    await expect(tip).toBeVisible();
    await page.keyboard.press("ControlOrMeta+Shift+O");
    const picker = page.getByRole("dialog", { name: "open cluster" });
    await expect(picker).toBeVisible();
    await expect(tip).toBeHidden();
    const dialog = (await picker.boundingBox())!;
    const cell = { x: box.x + p.columns.indexOf("LAST OPERATION") * 160 + 20, y: box.y + 34 };
    expect(cell.x < dialog.x || cell.x > dialog.x + dialog.width || cell.y < dialog.y || cell.y > dialog.y + dialog.height).toBe(true);
    await hover("LAST OPERATION", 1);
    await hover("LAST OPERATION");
    await page.waitForTimeout(600);
    await expect(tip).toBeHidden();
    await page.keyboard.press("Escape");
    await expect(picker).toBeHidden();
    await hover("LAST OPERATION", 1);
    await hover("LAST OPERATION");
    await expect(tip).toBeVisible();
  });

  test("table tooltips refresh over the cell, freeze during selection and scroll long details", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    let changeDetails: (text: string) => void = () => { throw new Error("no frame received"); };
    let seq = 1_000_000;
    // Detail-only frames arrive through the real transport, at deterministic points in the interaction.
    await page.routeWebSocket(/\/kw-ws$/, (ws) => {
      const server = ws.connectToServer();
      server.onMessage((m) => {
        const msg = JSON.parse(String(m));
        if (msg.event === "kw:frame") {
          const data = msg.data as FramePayload;
          const row = data.frame.rows?.find((r) => r.key === "w-web-0");
          if (row) {
            row.tooltips = { 0: "original detail" };
            changeDetails = (text) => ws.send(JSON.stringify({ event: "kw:frame", data: {
              pane: data.pane,
              frame: { ...data.frame, columns: undefined, seq: seq++, rows: [{ ...row, tooltips: { 0: text } }] },
            } }));
          }
        }
        ws.send(JSON.stringify(msg));
      });
    });
    await openTape(page, "e2e-wide", 2);
    const box = (await page.locator("section[data-pane] canvas").first().boundingBox())!;
    const tip = page.getByRole("dialog", { name: "cell details" });
    const content = tip.locator(".select-text");
    await page.mouse.move(box.x + 20, box.y + 34);
    await expect(content).toHaveText("original detail");
    changeDetails("updated detail");
    await expect(content).toHaveText("updated detail");
    await content.dblclick({ position: { x: 20, y: 14 } });
    await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("updated");
    const long = "message:\n" + Array.from({ length: 80 }, (_, i) => "detail line " + i).join("\n");
    changeDetails(long);
    await page.waitForTimeout(350);
    await expect(content).toHaveText("updated detail");
    await page.keyboard.press("ControlOrMeta+C");
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("updated");
    await page.mouse.move(box.x + 10, box.y - 10);
    await expect(tip).toBeHidden();
    await page.mouse.move(box.x + 20, box.y + 34);
    await expect(content).toHaveText(long);
    const bounds = (await tip.boundingBox())!;
    expect(bounds.y).toBeGreaterThanOrEqual(box.y + 46); // source cell stays uncovered
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(page.viewportSize()!.height);
    await content.hover();
    await page.mouse.wheel(0, 500);
    await expect.poll(() => content.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    await tip.getByRole("button", { name: "Copy all" }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(long);
    await page.keyboard.press("Escape");
    await expect(tip).toBeHidden();
  });

  test("a pinned table tooltip stays open, follows its cell's live text and closes on unpin", async ({ page }) => {
    let changeDetails: (text: string) => void = () => { throw new Error("no frame received"); };
    let seq = 2_000_000;
    await page.routeWebSocket(/\/kw-ws$/, (ws) => {
      const server = ws.connectToServer();
      server.onMessage((m) => {
        const msg = JSON.parse(String(m));
        if (msg.event === "kw:frame") {
          const data = msg.data as FramePayload;
          const row = data.frame.rows?.find((r) => r.key === "w-web-0");
          if (row) {
            row.tooltips = { 0: "reconciling 10%" };
            changeDetails = (text) => ws.send(JSON.stringify({ event: "kw:frame", data: {
              pane: data.pane,
              frame: { ...data.frame, columns: undefined, seq: seq++, rows: [{ ...row, tooltips: { 0: text } }] },
            } }));
          }
        }
        ws.send(JSON.stringify(msg));
      });
    });
    await openTape(page, "e2e-wide", 2);
    const box = (await page.locator("section[data-pane] canvas").first().boundingBox())!;
    const tip = page.getByRole("dialog", { name: "cell details" });
    await page.mouse.move(box.x + 20, box.y + 34);
    await expect(tip.locator(".select-text")).toHaveText("reconciling 10%");
    // the icon button is as high as the text one, the pin inset in it
    const pinHeight = (await tip.getByRole("button", { name: "Pin" }).boundingBox())!.height;
    expect(Math.abs(pinHeight - (await tip.getByRole("button", { name: "Copy all" }).boundingBox())!.height)).toBeLessThan(1);
    expect(pinHeight).toBeGreaterThan(15);
    const at = (await tip.boundingBox())!;
    await tip.getByRole("button", { name: "Pin" }).click();
    await expect(tip).toBeHidden();
    const pinned = page.locator("[data-pinned-card]");
    await expect(pinned).toHaveCount(1);
    const pinnedBox = (await pinned.boundingBox())!;
    expect(Math.abs(pinnedBox.x - at.x)).toBeLessThan(2);
    expect(Math.abs(pinnedBox.y - at.y)).toBeLessThan(2);
    // leaving the cell and clicking the table don't close it; its text stays live
    await page.mouse.move(box.x + 10, box.y - 10);
    await page.waitForTimeout(400);
    await expect(pinned).toBeVisible();
    changeDetails("reconciling 60%");
    await expect(pinned.locator(".select-text")).toHaveText("reconciling 60%");
    await page.mouse.click(box.x + 20, box.y + 34); // the cell itself (the card covers the rows below it)
    await expect(pinned).toBeVisible();
    await page.mouse.move(box.x + 10, box.y - 10);
    // dragging its head moves it
    const head = pinned.locator(".kw-cardhead");
    const hb = (await head.boundingBox())!;
    await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2); // the title, not the pin
    await page.mouse.down();
    await page.mouse.move(hb.x + hb.width / 2 + 100, hb.y + hb.height / 2 + 40, { steps: 4 });
    await page.mouse.up();
    await expect.poll(async () => (await pinned.boundingBox())!.x).toBeGreaterThan(pinnedBox.x + 90);
    // hovering the cell again still shows its own hover card beside the pinned one
    await page.mouse.move(box.x + 20, box.y + 34);
    await expect(tip).toBeVisible();
    await expect(pinned).toBeVisible();
    await page.mouse.move(box.x + 10, box.y - 10);
    await expect(tip).toBeHidden();
    await page.screenshot({ path: test.info().outputPath("pinned-tooltip.png") });
    // dialogs opened over it stay on top: moved under where they open, the card is beneath them
    const moved = (await head.boundingBox())!;
    const width = page.viewportSize()!.width;
    await page.mouse.move(moved.x + moved.width / 2, moved.y + moved.height / 2); // the title, not the pin
    await page.mouse.down();
    await page.mouse.move(width / 2, 90, { steps: 4 }); // its head centered under the dialogs
    await page.mouse.up();
    for (const [keys, name] of [["ControlOrMeta+O", "open source"], ["ControlOrMeta+Shift+O", "open cluster"]] as const) {
      await page.keyboard.press(keys);
      const modal = page.getByRole("dialog", { name });
      await expect(modal).toBeVisible();
      const a = (await modal.boundingBox())!, b = (await pinned.boundingBox())!;
      const x = (Math.max(a.x, b.x) + Math.min(a.x + a.width, b.x + b.width)) / 2;
      const y = (Math.max(a.y, b.y) + Math.min(a.y + a.height, b.y + b.height)) / 2;
      expect(x > a.x && x < a.x + a.width && x > b.x && x < b.x + b.width && y > a.y && y < a.y + a.height && y > b.y && y < b.y + b.height).toBe(true);
      expect(await page.evaluate(({ x, y, name }) => !!document.elementFromPoint(x, y)?.closest(`[role=dialog][aria-label="${name}"]`), { x, y, name })).toBe(true);
      await page.keyboard.press("Escape");
      await expect(modal).toBeHidden();
    }
    // with the focus left on the page, Esc (closing the topmost dialog) passes the card by
    await page.keyboard.press("Escape");
    await expect(pinned).toHaveCount(1);
    // it lives in its tab and over its table: hidden and shown again with either at once
    await page.keyboard.press("ControlOrMeta+t");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("tab")).toHaveCount(2);
    await expect(pinned).toBeHidden({ timeout: 50 });
    await page.getByRole("tab").first().click();
    await expect(pinned).toBeVisible({ timeout: 50 });
    await page.mouse.click(box.x + 20, box.y + 34);
    await page.keyboard.press("y");
    const detail = page.getByRole("region", { name: "object detail" });
    await expect(detail).toBeVisible();
    await expect(pinned).toBeHidden({ timeout: 50 });
    await page.keyboard.press("Escape");
    await expect(detail).toBeHidden();
    await expect(pinned).toBeVisible({ timeout: 50 });
    await pinned.getByRole("button", { name: "Unpin" }).click();
    await expect(pinned).toHaveCount(0);
    // Esc in a pinned card closes it
    await page.mouse.move(box.x + 10, box.y - 10);
    await page.mouse.move(box.x + 20, box.y + 34);
    await tip.getByRole("button", { name: "Pin" }).click();
    await expect(pinned).toHaveCount(1);
    await pinned.locator(".select-text").click();
    await page.keyboard.press("Escape");
    await expect(pinned).toHaveCount(0);
  });

  for (const { resource, count, conditions } of [
    { resource: "managedseeds", count: 1, conditions: ["SeedRegistered"] },
    { resource: "managedresources", count: 4, conditions: ["ResourcesApplied", "ResourcesHealthy", "ResourcesProgressing"] },
    { resource: "nodes", count: 3, conditions: ["Ready"] },
  ]) {
    test(resource + ": discover condition columns for any resource and keep their tooltips and saved selections", async ({ page }) => {
      await openTape(page, resource, count);
      const defaults = (await focused(page)).columns;
      await page.keyboard.press("o");
      await expect(dialog(page).getByRole("checkbox", { name: "all constraints", exact: true })).toHaveCount(0);
      await dialog(page).getByRole("checkbox", { name: "all conditions", exact: true }).check();
      await dialog(page).getByRole("button", { name: "OK", exact: true }).click();
      const shown = [...defaults, ...conditions.map((type) => "CONDITION: " + type)];
      await expect.poll(async () => (await focused(page)).columns).toEqual(shown);
      const p = await focused(page);
      await page.evaluate(async ({ type, columns }) => {
        const b = (window as unknown as { __kw: { bridge(): { setColumnWidths(t: string, w: Record<string, number>): Promise<void> } } }).__kw.bridge();
        await b.setColumnWidths(type!, Object.fromEntries(columns.map((c) => [c, 140])));
      }, { type: p.type, columns: shown });
      await expect.poll(async () => (await focused(page)).view?.widths?.[shown[0]!]).toBe(140);
      const canvas = (await page.locator("section[data-pane] canvas").first().boundingBox())!;
      await page.mouse.move(canvas.x + defaults.length * 140 + 20, canvas.y + 34);
      await expect(page.getByRole("dialog", { name: "cell details" })).toBeVisible();
      await expect(page.getByRole("dialog", { name: "cell details" })).toContainText("type: " + conditions[0]);
      await expect(page.getByRole("dialog", { name: "cell details" })).toContainText("status: True");
      await page.keyboard.press("ControlOrMeta+D");
      await expect.poll(async () => (await focused(page)).columns).toEqual(shown);
      await page.keyboard.press("o");
      await expect(dialog(page).getByRole("checkbox", { name: "all conditions", exact: true })).toBeChecked();
      await dialog(page).getByRole("checkbox", { name: "all conditions", exact: true }).uncheck();
      await dialog(page).getByRole("button", { name: "OK", exact: true }).click();
      await expect.poll(async () => Object.values((await inspect(page)).panes).filter((p) => p.spec.resource === resource).map((p) => p.columns)).toEqual([defaults, defaults]);
    });
  }

  test("rename server, custom and hidden metric columns; cancel, save, reopen, hide and restore names", async ({ page }) => {
    await openTape(page, "e2e-wide", 2);
    await page.keyboard.press("o");
    await dialog(page).getByRole("button", { name: "rename STATUS", exact: true }).click();
    const statusName = dialog(page).getByRole("textbox", { name: "rename STATUS", exact: true });
    await statusName.fill("Discarded");
    await statusName.press("Escape");
    await expect(dialog(page)).toBeVisible();
    await expect(columnList(page).nth(3)).toContainText("STATUS");
    // F2 edits the selected row; spaces and Backspace are text input, not row actions.
    await columnList(page).nth(3).focus();
    await page.keyboard.press("F2");
    await statusName.fill("Current statex");
    await statusName.press("Backspace");
    await statusName.press("Enter");
    await expect(dialog(page)).toBeVisible();
    await expect(dialog(page).getByRole("checkbox", { name: "STATUS", exact: true })).toBeChecked();
    await dialog(page).getByRole("button", { name: "rename CPU", exact: true }).click();
    await dialog(page).getByRole("textbox", { name: "rename CPU", exact: true }).fill("Processor");
    await dialog(page).getByRole("textbox", { name: "rename CPU", exact: true }).press("Enter");
    await page.getByLabel("column name", { exact: true }).fill("Host");
    await page.getByRole("combobox", { name: "column path", exact: true }).fill("spec.nod");
    await page.getByRole("option", { name: /nodeName/ }).click();
    await page.getByRole("combobox", { name: "column path", exact: true }).press("Enter");
    await dialog(page).getByRole("button", { name: "rename HOST", exact: true }).click();
    await dialog(page).getByRole("textbox", { name: "rename HOST", exact: true }).fill("Machine");
    // Clicking OK commits an active edit too.
    await dialog(page).getByRole("button", { name: "OK", exact: true }).click();
    await expect.poll(() => titleCount(page, "Current state")).toBe(1);
    await expect.poll(() => titleCount(page, "Machine")).toBe(1);
    expect((await focused(page)).columns).toContain("STATUS");
    expect((await focused(page)).columns).toContain("HOST");
    await page.keyboard.press("ControlOrMeta+Shift+C");
    await expect(page.getByRole("menuitem", { name: /^Current state/ })).toHaveCount(1);
    await page.keyboard.press("Escape");
    await page.keyboard.press("ControlOrMeta+D");
    await expect.poll(() => titleCount(page, "Current state")).toBe(2);
    await page.keyboard.press("o");
    await expect(columnList(page)).toContainText(["Current state", "Machine", "Processor"]);
    await dialog(page).getByRole("checkbox", { name: "STATUS", exact: true }).uncheck();
    await dialog(page).getByRole("button", { name: "OK", exact: true }).click();
    await expect.poll(() => titleCount(page, "Current state")).toBe(0);
    await page.keyboard.press("o");
    await dialog(page).getByRole("checkbox", { name: "STATUS", exact: true }).check();
    await dialog(page).getByRole("checkbox", { name: "metrics", exact: true }).check();
    await dialog(page).getByRole("button", { name: "OK", exact: true }).click();
    await expect.poll(() => titleCount(page, "Processor")).toBe(2);
    await page.keyboard.press("o");
    await dialog(page).getByRole("button", { name: "reset names", exact: true }).click();
    await dialog(page).getByRole("button", { name: "OK", exact: true }).click();
    await expect.poll(() => titleCount(page, "Processor")).toBe(0);
    await expect.poll(() => titleCount(page, "CPU")).toBe(2);
  });

  for (const { mode, label, original, replacement, cells } of [
    { mode: "path", label: "path", original: "spec.nodeName", replacement: "metadata.name", cells: ["web-0", "web-1"] },
    { mode: "expr", label: "expression", original: "o.spec.nodeName", replacement: 'o.spec.nodeName + "!"', cells: ["node-a!", "node-b!"] },
  ]) {
    test(`Tab edits a custom column's ${label}; Shift+Tab returns to its name, saves and cancels`, async ({ page }) => {
      await openTape(page, "e2e-wide", 2);
      await page.keyboard.press("o");
      await page.getByLabel("column source").selectOption(mode);
      await page.getByRole(mode === "path" ? "combobox" : "textbox", { name: `column ${label}`, exact: true }).fill(original);
      await page.getByLabel("column name", { exact: true }).fill("Host");
      await page.getByLabel("column name", { exact: true }).press("Enter");
      await dialog(page).getByRole("button", { name: "OK", exact: true }).click();
      await expect.poll(async () => (await focused(page)).rows.map((r) => r.cells[4])).toEqual(["node-a", "node-b"]);

      const name = dialog(page).getByRole("textbox", { name: "rename HOST", exact: true });
      const definition = dialog(page).getByRole("textbox", { name: `${label} HOST`, exact: true });
      const edit = async () => {
        await columnList(page).nth(5).focus();
        await page.keyboard.press("F2");
        await name.press("Tab");
        await expect(definition).toBeFocused();
      };
      const saved = () => expect.poll(async () => (await focused(page)).view?.columns?.find((c) => c.name === "HOST"));

      await page.keyboard.press("o");
      await columnList(page).nth(5).focus();
      await page.keyboard.press("F2");
      await name.fill("Machine");
      await name.press("Tab");
      await expect(definition).toBeFocused();
      await expect(definition).toHaveValue(original);
      await definition.fill(replacement);
      await definition.press("Shift+Tab");
      await expect(name).toBeFocused();
      await expect(name).toHaveValue("Machine");
      await name.press("Tab");
      await expect(definition).toHaveValue(replacement);
      await definition.press("End");
      await page.keyboard.type("x");
      await definition.press("Backspace"); // edits text without removing the column
      await definition.press("Enter");
      await expect(columnList(page).nth(5)).toBeFocused();
      await expect(dialog(page).getByRole("checkbox", { name: "HOST", exact: true })).toBeChecked();
      await page.keyboard.press("Enter");
      await expect(dialog(page)).toBeHidden();
      await saved().toEqual({ name: "HOST", [mode]: replacement });
      await expect.poll(async () => (await focused(page)).rows.map((r) => r.cells[4])).toEqual(cells);
      await expect.poll(() => titleCount(page, "Machine")).toBe(1);

      await page.keyboard.press("o");
      await edit();
      await expect(definition).toHaveValue(replacement);
      await definition.fill("   ");
      await definition.press("Enter");
      await expect(dialog(page).getByRole("alert")).toContainText("required");
      await dialog(page).getByRole("button", { name: "OK", exact: true }).click();
      await expect(dialog(page)).toBeVisible();
      await saved().toEqual({ name: "HOST", [mode]: replacement });
      await definition.press("Escape");
      await expect(columnList(page).nth(5)).toBeFocused();
      await expect(columnList(page).nth(5)).toContainText(replacement);
      await edit();
      await definition.fill(original);
      await dialog(page).getByRole("button", { name: "cancel", exact: true }).click();
      await expect(dialog(page)).toBeHidden();
      await saved().toEqual({ name: "HOST", [mode]: replacement });

      // OK also commits a definition while its editor still has focus.
      await page.keyboard.press("o");
      await edit();
      await definition.fill(original);
      await dialog(page).getByRole("button", { name: "OK", exact: true }).click();
      await expect(dialog(page)).toBeHidden();
      await saved().toEqual({ name: "HOST", [mode]: original });
      await page.keyboard.press("o");
      await edit();
      await expect(definition).toHaveValue(original);
      await definition.press("Tab");
      await expect(page.getByLabel("column name", { exact: true })).toBeFocused();
      // Removing a column with an invalid draft must also discard its editor.
      await columnList(page).nth(5).getByText(original, { exact: true }).dblclick();
      await expect(definition).toBeFocused();
      await definition.fill("");
      await dialog(page).getByRole("button", { name: "remove HOST", exact: true }).click();
      await expect(columnList(page).nth(5)).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(dialog(page)).toBeHidden();
      await saved().toBeUndefined();
    });
  }

  test("rename an inferred condition column and cancel the dialog without saving", async ({ page }) => {
    await openTape(page, "e2e-shoot-conditions", 2);
    await page.keyboard.press("o");
    await dialog(page).getByRole("checkbox", { name: "all conditions", exact: true }).check();
    const rename = async (title: string) => {
      await dialog(page).getByRole("button", { name: "rename CONDITION: APIServerAvailable", exact: true }).click();
      const input = dialog(page).getByRole("textbox", { name: "rename CONDITION: APIServerAvailable", exact: true });
      await input.fill(title);
      await input.press("Enter");
    };
    await rename("API server");
    await dialog(page).getByRole("button", { name: "OK", exact: true }).click();
    await expect.poll(() => titleCount(page, "API server")).toBe(1);
    await page.keyboard.press("o");
    await rename("Discarded");
    await dialog(page).getByRole("button", { name: "cancel", exact: true }).click();
    await expect.poll(() => titleCount(page, "API server")).toBe(1);
    await page.keyboard.press("o");
    await rename("");
    await dialog(page).getByRole("button", { name: "OK", exact: true }).click();
    await expect.poll(() => titleCount(page, "CONDITION: APIServerAvailable")).toBe(1);
  });

  test("the status line's columns button opens it; the focus comes back to the table", async ({ page }) => {
    await openTape(page, "e2e-wide", 2);
    await page.getByRole("status", { name: "pane status" }).getByRole("button", { name: "columns" }).click();
    await expect(dialog(page)).toBeVisible();
    await expect(columnList(page).first()).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toBeHidden();
    expect((await inspect(page)).focus).toBe("table");
  });

  test("reorder by drag & drop in the dialog", async ({ page }) => {
    await openTape(page, "e2e-wide", 2);
    await page.keyboard.press("o");
    // AGE onto NAME: it lands where NAME was
    await columnList(page).nth(4).dragTo(columnList(page).nth(1));
    await expect(columnList(page)).toHaveText([/NAMESPACE/, /AGE/, /NAME/, /CHANGES/, /STATUS/, /IP/, /NODE/, /CPU/, /%CPU\/R/, /%CPU\/L/, /MEM/, /%MEM\/R/, /%MEM\/L/]);
    await dialog(page).getByRole("button", { name: "OK" }).click();
    await expect.poll(async () => (await focused(page)).columns).toEqual(["NAMESPACE", "AGE", "NAME", "STATUS"]);
  });

  test("drag a header in the table to move the column: saved for the type, the other panes follow", async ({ page }) => {
    await openTape(page, "e2e-wide", 2);
    await page.keyboard.press("ControlOrMeta+D");
    await expect.poll(async () => (await focused(page)).columns).toEqual(["NAMESPACE", "NAME", "STATUS", "AGE"]);
    const box = (await page.locator("section[data-pane] canvas").first().boundingBox())!;
    // NAMESPACE (120px, first) onto STATUS: NAME grows, so STATUS (120px) sits right before AGE (70px) at the right
    // edge; pressed mid-header (not the resize edge) and moved past Glide's 20px drag threshold
    const y = box.y + 12;
    await page.mouse.move(box.x + 40, y);
    await page.mouse.down();
    await page.mouse.move(box.x + 160, y, { steps: 6 });
    await page.mouse.move(box.x + box.width - 140, y, { steps: 10 });
    await page.mouse.up();
    await expect.poll(async () => (await focused(page)).columns).toEqual(["NAME", "STATUS", "NAMESPACE", "AGE"]);
    await expect
      .poll(async () => Object.values((await inspect(page)).panes).filter((p) => p.spec.resource === "e2e-wide").map((p) => p.columns))
      .toEqual([["NAME", "STATUS", "NAMESPACE", "AGE"], ["NAME", "STATUS", "NAMESPACE", "AGE"]]);
    expect((await focused(page)).view?.columns?.map((c) => c.name)).toEqual(["NAME", "STATUS", "NAMESPACE", "AGE"]);
  });

  test("the full-YAML search's MATCH column: right after NAME; dragged, it stays where it was dropped (for the type); other columns move around it", async ({ page }) => {
    await openTape(page, "e2e-wide", 2);
    await page.keyboard.press("Alt+Slash");
    await page.keyboard.type("web");
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await focused(page)).columns).toEqual(["NAMESPACE", "NAME", "MATCH", "STATUS", "AGE"]);
    expect((await focused(page)).rows[0]!.cells[2]).toMatch(/^\d+× /);
    // every column 160px wide: MATCH's header is the third (320–480)
    await page.evaluate(async () => {
      const b = (window as unknown as { __kw: { bridge(): Transport } }).__kw.bridge();
      await b.setColumnWidths("e2e-wide", Object.fromEntries(["NAMESPACE", "NAME", "MATCH", "STATUS", "AGE"].map((c) => [c, 160])));
    });
    const box = (await page.locator("section[data-pane] canvas").first().boundingBox())!;
    const drag = async (from: number, to: number) => {
      await page.mouse.move(box.x + from, box.y + 12);
      await page.mouse.down();
      await page.mouse.move(box.x + from + (to > from ? 30 : -30), box.y + 12, { steps: 6 });
      await page.mouse.move(box.x + to, box.y + 12, { steps: 10 });
      await page.mouse.up();
    };
    // MATCH onto the first column: it stays first
    await drag(400, 20);
    await expect.poll(async () => (await focused(page)).columns).toEqual(["MATCH", "NAMESPACE", "NAME", "STATUS", "AGE"]);
    // and comes back there with the next search
    await page.keyboard.press("Alt+Slash");
    await page.getByLabel("yaml search").fill("");
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await focused(page)).columns).toEqual(["NAMESPACE", "NAME", "STATUS", "AGE"]);
    await page.keyboard.press("Alt+Slash");
    await page.keyboard.type("web");
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await focused(page)).columns).toEqual(["MATCH", "NAMESPACE", "NAME", "STATUS", "AGE"]);
    // another column moves among the resource's own: NAMESPACE after STATUS
    await drag(240, 560);
    await expect.poll(async () => (await focused(page)).columns).toEqual(["MATCH", "NAME", "STATUS", "NAMESPACE", "AGE"]);
    // shown at once, saved a moment later
    await expect.poll(async () => (await focused(page)).view?.columns?.map((c) => c.name)).toEqual(["NAME", "STATUS", "NAMESPACE", "AGE"]);
  });

  test("a header click sorts by the column: ascending, descending, back to kubectl's order", async ({ page }) => {
    await openTape(page, "e2e-wide", 2);
    const box = (await page.locator("section[data-pane] canvas").first().boundingBox())!;
    const names = async () => (await focused(page)).rows.map((r) => r.cells[1]);
    await expect.poll(names).toEqual(["web-0", "web-1"]);
    // the NODE column isn't shown: sort by NAME (the column after NAMESPACE, which ends at 120px)
    const name = () => page.mouse.click(box.x + 180, box.y + 12);
    // the sorted header shows a triangle near its right edge: bright pixels there, none before the click
    // (Glide draws the headers on its overlay canvas, the one after the cells')
    const canvas = page.locator("section[data-pane] canvas").nth(1);
    const nameEnd = box.width - 190; // NAME grows: STATUS (120) and AGE (70) follow it
    const arrow = () =>
      canvas.evaluate((c: HTMLCanvasElement, x: number) => {
        const dpr = window.devicePixelRatio;
        const px = c.getContext("2d")!.getImageData((x - 16) * dpr, 6 * dpr, 12 * dpr, 12 * dpr).data;
        let n = 0;
        for (let i = 0; i < px.length; i += 4) if (px[i]! + px[i + 1]! + px[i + 2]! > 450) n++;
        return n;
      }, nameEnd);
    expect(await arrow()).toBe(0);
    await name();
    await expect.poll(async () => (await focused(page)).spec.sort).toBe("NAME");
    await expect.poll(names).toEqual(["web-0", "web-1"]);
    await expect.poll(arrow).toBeGreaterThan(4);
    await name();
    await expect.poll(async () => (await focused(page)).spec.sort).toBe("-NAME");
    await expect.poll(names).toEqual(["web-1", "web-0"]);
    await name();
    await expect.poll(async () => (await focused(page)).spec.sort).toBeUndefined();
    await expect.poll(names).toEqual(["web-0", "web-1"]);
    await expect.poll(arrow).toBe(0);
    // a click on the resize edge doesn't sort
    await page.mouse.click(box.x + 119, box.y + 12);
    await page.waitForTimeout(300);
    expect((await focused(page)).spec.sort).toBeUndefined();
  });

  test("AGE sorts by time, not by its text: 5m before 3d ascending", async ({ page }) => {
    await openTape(page, "e2e-wide", 2);
    // web-0 is 3 days old, web-1 5 minutes ("3d" < "5m" as text, the other way round in time)
    const box = (await page.locator("section[data-pane] canvas").first().boundingBox())!;
    const age = () => page.mouse.click(box.x + box.width - 35, box.y + 12); // AGE is last, 70px
    const names = async () => (await focused(page)).rows.map((r) => r.cells[1]);
    await age();
    await expect.poll(async () => (await focused(page)).spec.sort).toBe("AGE");
    await expect.poll(names).toEqual(["web-1", "web-0"]);
    await age();
    await expect.poll(async () => (await focused(page)).spec.sort).toBe("-AGE");
    await expect.poll(names).toEqual(["web-0", "web-1"]);
  });

  test("the path and CEL fields are equally wide", async ({ page }) => {
    await openTape(page, "e2e-wide", 2);
    await page.keyboard.press("o");
    const path = (await dialog(page).getByRole("combobox", { name: "column path" }).boundingBox())!;
    await page.getByLabel("column source").selectOption("expr");
    const cel = (await page.getByLabel("column expression").boundingBox())!;
    expect(Math.round(path.width)).toBe(Math.round(cel.width));
    expect(Math.round(path.x)).toBe(Math.round(cel.x));
  });

  test("right-click on the header opens it too", async ({ page }) => {
    await openTape(page, "e2e-wide", 2);
    const box = (await page.locator("section[data-pane] canvas").first().boundingBox())!;
    await page.mouse.click(box.x + 60, box.y + 12, { button: "right" });
    await expect(dialog(page)).toBeVisible();
  });

  test("m: the metric columns (kubectl top) for the type, filled from the polled usage; m again hides them", async ({ page }) => {
    await openTape(page, "e2e-wide", 2);
    await page.keyboard.press("ControlOrMeta+D"); // a second pane of the type
    await expect.poll(async () => (await focused(page)).columns).toEqual(["NAMESPACE", "NAME", "STATUS", "AGE"]);
    await page.keyboard.press("m");
    // right after NAME
    const top = ["NAMESPACE", "NAME", "CPU", "%CPU/R", "%CPU/L", "MEM", "%MEM/R", "%MEM/L", "STATUS", "AGE"];
    await expect.poll(async () => (await focused(page)).columns).toEqual(top);
    await expect(page.getByLabel("message")).toContainText("metrics on");
    // web-0 requests 500m/256Mi and is limited to 1/1Gi; web-1 sets nothing (no percentages)
    await expect.poll(async () => (await focused(page)).rows.map((r) => r.cells.slice(2, 8))).toEqual([
      ["400m", "80%", "40%", "240.0Mi", "93%", "23%"],
      ["1200m", "", "", "64.0Mi", "", ""],
    ]);
    // the other pane follows
    await expect.poll(async () => Object.values((await inspect(page)).panes).filter((p) => p.spec.resource === "e2e-wide").map((p) => p.columns)).toEqual([top, top]);
    // the column dialog shows them as the metrics switch
    await page.keyboard.press("o");
    await expect(page.getByLabel("metrics", { exact: true })).toBeChecked();
    await page.keyboard.press("Escape");
    await page.keyboard.press("m");
    await expect.poll(async () => (await focused(page)).columns).toEqual(["NAMESPACE", "NAME", "STATUS", "AGE"]);
  });

  test("metric gauges use green, warn and bad segments", async ({ page }) => {
    await openTape(page, "e2e-wide", 2);
    expect((await tonePixels(page, 0, "warn")) + (await tonePixels(page, 0, "bad"))).toBe(0);
    await page.keyboard.press("m");
    await expect.poll(async () => (await focused(page)).rows[0]?.cells.slice(2, 8)).toEqual(["400m", "80%", "40%", "240.0Mi", "93%", "23%"]);
    // web-0: green lower bands, 80% reaches warn, 93% reaches bad
    await expect.poll(() => tonePixels(page, 0, "gauge-low")).toBeGreaterThan(5);
    await expect.poll(() => tonePixels(page, 0, "warn")).toBeGreaterThan(5);
    expect(await tonePixels(page, 0, "bad")).toBeGreaterThan(5);
    // web-1 has no percentages
    expect((await tonePixels(page, 1, "warn")) + (await tonePixels(page, 1, "bad"))).toBe(0);
    await page.keyboard.press("m");
  });

  test("metric gauges: delayed non-sticky tooltips, optional live, numeric sorting and copying unchanged", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await openTape(page, "e2e-gauges", 5);
    await page.keyboard.press("m");
    const values = async () => (await focused(page)).rows.map((r) => r.cells[3]);
    const ascending = ["0%", "9%", "90%", "140%", ""];
    await expect.poll(values).toEqual(ascending);
    const box = (await page.locator("section[data-pane] canvas").first().boundingBox())!;
    // %CPU/R follows CPU; the other four metric columns finish the row.
    const x = box.x + box.width - (68 + 68 + 72 + 68 + 68) + 34;
    const hover = (row: number) => page.mouse.move(x, box.y + 24 + row * 22 + 11);
    const tip = page.getByRole("tooltip", { name: "cell details" });
    const outside = () => page.mouse.move(box.x + 30, box.y - 5);
    await outside();
    const now = new Date();
    await page.clock.install({ time: now });
    await page.clock.pauseAt(now);
    await hover(0);
    await page.clock.runFor(249);
    await expect(tip).toHaveCount(0);
    await page.clock.runFor(1);
    await expect(tip).toHaveText("%CPU/R: 0%");
    await expect(tip.getByRole("button")).toHaveCount(0);
    await expect(tip).toHaveCSS("pointer-events", "none");
    await expect(page.locator('section[data-pane] [title^="%CPU/R:"]')).toHaveCount(0);
    // Moving onto the hint leaves the source: it closes immediately, even with the clock paused.
    const hint = (await tip.boundingBox())!;
    await page.mouse.move(hint.x + hint.width / 2, hint.y + hint.height / 2);
    await expect(tip).toHaveCount(0);
    await outside();
    // A brief hover cancels the pending open.
    await hover(3);
    await page.clock.runFor(100);
    await outside();
    await page.clock.runFor(300);
    await expect(tip).toHaveCount(0);
    await page.clock.resume();
    for (const [row, text] of [[0, "0%"], [3, "140%"], [4, "unavailable"]] as const) {
      await hover(row);
      await expect(tip).toHaveText(`%CPU/R: ${text}`);
    }
    await expect(page.getByRole("dialog", { name: "cell details" })).toHaveCount(0);
    await page.mouse.move(box.x + 30, box.y + 12);
    await expect(tip).toHaveCount(0);
    await hover(3);
    await expect(tip).toHaveText("%CPU/R: 140%");
    await outside();
    await expect(tip).toHaveCount(0);

    // A double-click exposes and selects the number, so the usual copy still works.
    await page.mouse.dblclick(x, box.y + 24 + 3 * 22 + 11);
    await expect.poll(async () => (await focused(page)).textSel?.text).toBe("140%");
    await page.keyboard.press("ControlOrMeta+C");
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("140%");
    await page.mouse.click(x, box.y + 24 + 3 * 22 + 11);

    // All styles apply live, with segments as the default. None changes the data or order.
    for (const gauges of [undefined, "text", "dial", "segments", undefined] as const) {
      await hover(4); // leave the clicked cell before starting a fresh hover
      await hover(3);
      await page.evaluate((gauges) => {
        const kw = (window as unknown as { __kw: { config: { getState(): { config: Config } }; applyConfig(c: Config): void } }).__kw;
        const c = kw.config.getState().config;
        kw.applyConfig({ ...c, config: { ...c.config, metrics: { gauges } } });
      }, gauges);
      if (gauges === "text") {
        await expect(tip).toHaveCount(0);
        await expect.poll(() => tonePixels(page, 3, "gauge-low")).toBe(0);
      } else {
        await expect(tip).toHaveText("%CPU/R: 140%");
        await expect.poll(() => tonePixels(page, 3, "gauge-low")).toBeGreaterThan(5);
        expect(await tonePixels(page, 3, "warn")).toBeGreaterThan(5);
        expect(await tonePixels(page, 3, "bad")).toBeGreaterThan(5);
        expect(await tonePixels(page, 0, "gauge-low")).toBe(0);
        expect(await tonePixels(page, 4, "gauge-low")).toBe(0);
      }
      if (gauges === "dial") await page.screenshot({ path: test.info().outputPath("metric-dials.png") });
      await expect.poll(values).toEqual(ascending);
      await page.mouse.click(x, box.y + 12);
      await expect.poll(async () => (await focused(page)).spec.sort).toBe("%CPU/R");
      await expect.poll(values).toEqual(ascending);
      await page.mouse.click(x, box.y + 12);
      await expect.poll(async () => (await focused(page)).spec.sort).toBe("-%CPU/R");
      await expect.poll(values).toEqual(["140%", "90%", "9%", "0%", ""]);
      await page.mouse.click(x, box.y + 12);
      await expect.poll(async () => (await focused(page)).spec.sort).toBeUndefined();
      await expect.poll(values).toEqual(ascending);
    }
  });

  test("metric columns start narrow; a dragged width stays across m off and on", async ({ page }) => {
    await openTape(page, "e2e-wide", 2);
    await page.keyboard.press("m");
    await expect.poll(async () => (await focused(page)).columns).toContain("CPU");
    // NAMESPACE 120, NAME 260 (it grows into the free width: measured from the right instead) — CPU's edge is
    // found by its default width of 64 after NAME's end; NAME's end is where CPU's header starts
    const box = (await page.locator("section[data-pane] canvas").first().boundingBox())!;
    const y = box.y + 12;
    // the metric columns and STATUS/AGE after them: 64+68+68+72+68+68 + 120 + 70 from the right edge
    const cpuStart = box.x + box.width - (64 + 68 + 68 + 72 + 68 + 68 + 120 + 70);
    await page.mouse.move(cpuStart + 63, y);
    await page.mouse.down();
    await page.mouse.move(cpuStart + 80, y, { steps: 4 });
    await page.mouse.move(cpuStart + 100, y, { steps: 4 });
    await page.mouse.up();
    await expect.poll(async () => (await focused(page)).view?.widths?.["CPU"]).toBe(100);
    await page.keyboard.press("m");
    await expect.poll(async () => (await focused(page)).columns).not.toContain("CPU");
    await page.keyboard.press("m");
    await expect.poll(async () => (await focused(page)).columns).toContain("CPU");
    expect((await focused(page)).view?.widths?.["CPU"]).toBe(100);
  });

  test("moved metric columns come back where they were after m off and on, here and from the dialog", async ({ page }) => {
    await openTape(page, "e2e-wide", 2);
    await page.keyboard.press("m");
    await expect.poll(async () => (await focused(page)).columns).toEqual(["NAMESPACE", "NAME", "CPU", "%CPU/R", "%CPU/L", "MEM", "%MEM/R", "%MEM/L", "STATUS", "AGE"]);
    // STATUS moved before them (⌥↑ six times), and MEM before CPU
    await page.keyboard.press("o");
    await columnList(page).nth(9).focus();
    for (let i = 0; i < 6; i++) await page.keyboard.press("Alt+ArrowUp");
    await columnList(page).nth(7).focus();
    for (let i = 0; i < 3; i++) await page.keyboard.press("Alt+ArrowUp");
    await page.keyboard.press("Enter");
    const moved = ["NAMESPACE", "NAME", "STATUS", "MEM", "CPU", "%CPU/R", "%CPU/L", "%MEM/R", "%MEM/L", "AGE"];
    await expect.poll(async () => (await focused(page)).columns).toEqual(moved);
    await page.keyboard.press("m");
    await expect.poll(async () => (await focused(page)).columns).toEqual(["NAMESPACE", "NAME", "STATUS", "AGE"]);
    await page.keyboard.press("m");
    await expect.poll(async () => (await focused(page)).columns).toEqual(moved);
    // the dialog's switch too: off and OK, then on and OK
    await page.keyboard.press("o");
    await page.getByLabel("metrics", { exact: true }).uncheck();
    await dialog(page).getByRole("button", { name: "OK" }).click();
    await expect.poll(async () => (await focused(page)).columns).toEqual(["NAMESPACE", "NAME", "STATUS", "AGE"]);
    await page.keyboard.press("o");
    await page.getByLabel("metrics", { exact: true }).check();
    await dialog(page).getByRole("button", { name: "OK" }).click();
    await expect.poll(async () => (await focused(page)).columns).toEqual(moved);
  });

  test("node-exporter custom columns: completion, edit, hide, reopen and remove", async ({ page }) => {
    let catalogs = 0;
    await page.routeWebSocket(/\/kw-ws$/, (ws) => {
      const server = ws.connectToServer();
      ws.onMessage((m) => {
        if (JSON.parse(String(m)).method === "NodeExporterCatalog") catalogs++;
        server.send(m);
      });
    });
    await openTape(page, "nodes", 3);
    await page.keyboard.press("o");
    expect(catalogs).toBe(0);
    await dialog(page).getByLabel("column source").selectOption("nodeExporter");
    await expect(dialog(page).getByLabel("metric completion status")).toContainText("Sampled 2 of 2 exporters");
    await dialog(page).getByLabel("column name", { exact: true }).fill("ROOT FREE");
    const metric = dialog(page).getByRole("combobox", { name: "exporter metric", exact: true });
    await metric.fill("node_filesystem_avail");
    await expect(dialog(page).getByRole("listbox", { name: "exporter metric suggestions" })).toContainText("node_filesystem_avail_bytes");
    await metric.press("Tab");
    await expect(metric).toHaveValue("node_filesystem_avail_bytes");
    await expect(dialog(page)).toContainText("Filesystem space available");
    await dialog(page).getByLabel("metric column type").selectOption("bytes");
    await dialog(page).getByRole("button", { name: "add label filter" }).click();
    const label = dialog(page).getByRole("combobox", { name: "metric label 1", exact: true });
    await label.fill("mount");
    await label.press("Tab");
    await expect(label).toHaveValue("mountpoint");
    const value = dialog(page).getByRole("combobox", { name: "metric label value 1", exact: true });
    await value.fill("/");
    await expect(dialog(page).getByRole("listbox", { name: "metric label value 1 suggestions" })).toContainText("/tmp");
    await value.press("Tab");
    await expect(value).toHaveValue("/");
    const collector = dialog(page).getByRole("combobox", { name: "metric collector", exact: true });
    await collector.fill("file");
    await collector.press("Tab");
    await expect(collector).toHaveValue("filesystem");
    expect(catalogs).toBe(1); // typing and completion never make another request
    await dialog(page).getByRole("button", { name: "add metric column" }).click();
    await dialog(page).getByRole("button", { name: "OK", exact: true }).click();
    const values = async () => { const p = await focused(page); return p.rows.map((r) => r.cells[p.columns.indexOf("ROOT FREE")]); };
    await expect.poll(values).toEqual(["1.0Gi", "2.0Gi", ""]);

    await page.keyboard.press("o");
    await dialog(page).getByRole("button", { name: "edit metric ROOT FREE", exact: true }).click();
    await expect(metric).toHaveValue("node_filesystem_avail_bytes");
    await expect(value).toHaveValue("/");
    await value.fill("/tmp");
    await dialog(page).getByRole("button", { name: "cancel metric edit" }).click();
    await dialog(page).getByRole("button", { name: "edit metric ROOT FREE", exact: true }).click();
    await expect(value).toHaveValue("/");
    await value.fill("/tmp");
    // OK includes a pending edit, without a separate apply step.
    await dialog(page).getByRole("button", { name: "OK", exact: true }).click();
    await expect.poll(values).toEqual(["512.0Mi", "256.0Mi", ""]);

    await page.keyboard.press("m"); // show the rest of the group
    await expect.poll(async () => (await focused(page)).columns).toContain("LOAD1");
    await page.keyboard.press("m"); // hide all, retaining definitions
    await expect.poll(async () => (await focused(page)).columns).not.toContain("ROOT FREE");
    await page.keyboard.press("o");
    await expect(dialog(page).getByRole("checkbox", { name: "ROOT FREE", exact: true })).not.toBeChecked();
    await dialog(page).getByRole("button", { name: "OK", exact: true }).click();
    await expect(dialog(page)).toBeHidden();
    await page.keyboard.press("m");
    await expect.poll(values).toEqual(["512.0Mi", "256.0Mi", ""]);
    await page.keyboard.press("o");
    await dialog(page).getByRole("button", { name: "remove ROOT FREE", exact: true }).click();
    await dialog(page).getByRole("button", { name: "OK", exact: true }).click();
    await expect.poll(async () => (await focused(page)).columns).not.toContain("ROOT FREE");
    await page.keyboard.press("o");
    await expect(dialog(page).getByRole("button", { name: "edit metric ROOT FREE", exact: true })).toHaveCount(0);
  });

  test("node-exporter completion failure permits manual entry and refresh; unavailable on pods", async ({ page }) => {
    let catalogs = 0;
    await page.routeWebSocket(/\/kw-ws$/, (ws) => {
      const server = ws.connectToServer();
      ws.onMessage((m) => {
        const request = JSON.parse(String(m));
        if (request.method === "NodeExporterCatalog" && ++catalogs === 1) {
          ws.send(JSON.stringify({ id: request.id, error: "pods/proxy forbidden" }));
        } else server.send(m);
      });
    });
    await openTape(page, "nodes", 3);
    await page.keyboard.press("o");
    await dialog(page).getByLabel("column source").selectOption("nodeExporter");
    await expect(dialog(page).getByLabel("metric completion status")).toContainText("You can enter a metric manually");
    await dialog(page).getByLabel("column name", { exact: true }).fill("MANUAL");
    await dialog(page).getByRole("combobox", { name: "exporter metric", exact: true }).fill("node_load1");
    await dialog(page).getByRole("button", { name: "add metric column" }).click();
    await dialog(page).getByRole("button", { name: "refresh metrics" }).click();
    await expect(dialog(page).getByLabel("metric completion status")).toContainText("Sampled 2");
    await dialog(page).getByRole("button", { name: "OK", exact: true }).click();
    await expect.poll(async () => (await focused(page)).rows[0]?.cells.at(-1)).toBe("7.97");
    await openTape(page, "e2e-wide", 2);
    await page.keyboard.press("o");
    await expect(dialog(page).getByLabel("column source").locator("option")).toHaveText(["path", "CEL"]);
  });

  test("node-exporter works without metrics-server; partial failures, toggling and allocation remain independent", async ({ page }) => {
    await openTape(page, "nodes", 3);
    const status = page.getByRole("status", { name: "pane status" });
    const metrics = ["CPU", "%CPU", "MEM", "%MEM", "LOAD1", "LOAD5", "LOAD15"];
    // m: usage plus node-exporter, with no metrics-server on this tape.
    await page.keyboard.press("m");
    await expect.poll(async () => (await focused(page)).columns).toEqual(["NAMESPACE", "NAME", ...metrics, "STATUS"]);
    await expect(status.getByLabel("metrics hint")).toHaveText("metrics issue · details");
    expect((await focused(page)).rows.map((r) => r.cells.slice(2, 6).join(""))).toEqual(["", "", ""]);
    await expect.poll(async () => (await focused(page)).rows.map((r) => r.cells.slice(6, 9))).toEqual([
      ["7.97", "8.92", "9.37"], ["0", "0.12", "0.25"], ["", "", ""],
    ]);
    await status.getByLabel("metrics hint").click();
    const metricError = page.getByRole("dialog", { name: "error detail" });
    await expect(metricError.getByLabel("error text")).toContainText("metrics unavailable");
    await expect(metricError.getByLabel("error text")).toContainText("node-exporter");
    await page.keyboard.press("Escape");
    // Definitions remain available after hiding, reopening and showing again.
    await page.keyboard.press("m");
    await expect(status.getByLabel("metrics hint")).toHaveCount(0);
    await page.keyboard.press("o");
    await expect(dialog(page).getByRole("checkbox", { name: "LOAD1", exact: true })).toBeVisible();
    await expect(dialog(page).getByRole("checkbox", { name: "LOAD1", exact: true })).not.toBeChecked();
    await page.keyboard.press("Escape");

    // ⇧M: the requests and limits of the nodes' pods (unfinished-pods.yaml), no metrics-server needed, as kubectl describe node;
    // listing the pods takes a while (the tape's 1s): the status line says so meanwhile
    await page.keyboard.press("Shift+M");
    const alloc = ["%CPU REQ", "%CPU LIM", "%MEM REQ", "%MEM LIM", "%EPH REQ", "%EPH LIM", "PODS", "%PODS", "%nvidia.com/gpu REQ"];
    await expect.poll(async () => (await focused(page)).columns).toEqual(["NAMESPACE", "NAME", ...alloc, "STATUS"]);
    await expect(status.getByLabel("requests/limits loading")).toHaveText("loading requests/limits…");
    // 1500m and 4Gi requested of 2 cpu / 8Gi, 1 cpu limited, 5Gi/10Gi of 50Gi ephemeral storage, 2 of 10 pods, 1 of 2 GPUs;
    // the init container counts as the max (1 cpu), a node without GPUs has no GPU percentage; a node without pods
    await expect.poll(async () => (await focused(page)).rows.map((r) => r.cells.slice(2, 11))).toEqual([
      ["75%", "50%", "50%", "0%", "10%", "20%", "2", "20%", "50%"],
      ["50%", "0%", "0%", "0%", "0%", "0%", "1", "10%", ""],
      ["0%", "0%", "0%", "0%", "0%", "0%", "0", "0%", ""],
    ]);
    await expect(status.getByLabel("requests/limits loading")).toHaveCount(0);
    // m and ⇧M are independent: with both on, requests/limits stay where they are
    await page.keyboard.press("m");
    await expect.poll(async () => (await focused(page)).columns).toEqual(["NAMESPACE", "NAME", ...metrics, ...alloc, "STATUS"]);
    await page.keyboard.press("Shift+M");
    await expect.poll(async () => (await focused(page)).columns).toEqual(["NAMESPACE", "NAME", ...metrics, "STATUS"]);
    await page.keyboard.press("m");

    await openTape(page, "e2e-deploys");
    await page.keyboard.press("m");
    await expect(page.getByLabel("message")).toContainText("metrics are for pods and nodes");
    await page.keyboard.press("Shift+M");
    await expect(page.getByLabel("message")).toContainText("requests/limits of their pods are for nodes");
  });
});

test("keyed diff: restart is a changed cell, recreate is remove + add", async ({ page }) => {
  await openTape(page);
  await expect.poll(async () => (await focused(page)).rows.find((r) => r.key === "e-api-1")?.changed, tapeSteps).toEqual([3]);
  await expect.poll(async () => (await focused(page)).rows.map((r) => [r.key, r.mark ?? ""]), tapeSteps).toEqual([
    ["e-etcd-0", ""],
    ["e-api-0", "deleted"],
    ["e-api-0-b", "added"],
    ["e-api-1", ""],
  ]);
});

test("the selection stays on its pod while rows come and go above it", async ({ page }) => {
  await openTape(page);
  await page.keyboard.press("g");
  await page.keyboard.press("j");
  await page.keyboard.press("j");
  const selectedKey = async () => {
    const p = await focused(page);
    return p.rows[p.selected]?.key;
  };
  expect(await selectedKey()).toBe("e-api-1");
  // selected before the recreate at 3s, which adds a tombstone and a new pod above it
  expect((await focused(page)).rows.map((r) => r.key)).not.toContain("e-api-0-b");
  await afterTapeSteps(page);
  await expect.poll(selectedKey).toBe("e-api-1");
  expect((await focused(page)).selected).toBe(3);
});

test("cmd+shift+d / cmd+d split, ctrl+d closes, focus stays valid", async ({ page }) => {
  await openTape(page);
  // swapped vs. iTerm: ⌘⇧D side by side, ⌘D stacked
  await page.keyboard.press("ControlOrMeta+Shift+D");
  await page.keyboard.press("ControlOrMeta+D");
  let s = await inspect(page);
  expect(s.tabs[0]!.layout).toEqual({
    type: "split", dir: "row",
    children: [{ type: "pane", id: "v1" }, { type: "split", dir: "column", children: [{ type: "pane", id: "v2" }, { type: "pane", id: "v3" }] }],
  });
  expect(s.focusedPane).toBe("v3");
  // splits on the same source share data
  await expect.poll(async () => (await inspect(page)).panes.v3?.total).toBe(3);
  await page.keyboard.press("Control+D");
  s = await inspect(page);
  expect(s.focusedPane).toBe("v2");
  expect(Object.keys(s.panes).sort()).toEqual(["v1", "v2"]);
});

test("cmd+w closes a single-pane tab, but asks when the tab has splits", async ({ page }) => {
  await openTape(page);
  await page.keyboard.press("ControlOrMeta+T"); // second tab, one pane
  expect((await inspect(page)).tabs).toHaveLength(2);
  await page.keyboard.press("ControlOrMeta+W");
  let s = await inspect(page);
  expect(s.tabs).toHaveLength(1);
  expect(s.overlays).toEqual([]);
  // a tab with two panes asks first; esc keeps it
  await page.keyboard.press("ControlOrMeta+Shift+D");
  await page.keyboard.press("ControlOrMeta+W");
  s = await inspect(page);
  expect(s.overlays).toEqual(["closeTab"]);
  expect(s.focus).toBe("confirm");
  await expect(page.getByRole("alertdialog", { name: "confirm close tab" })).toContainText("2 panes");
  await page.keyboard.press("Escape");
  s = await inspect(page);
  expect(s.overlays).toEqual([]);
  expect(Object.keys(s.panes).sort()).toEqual(["v1", "v3"]);
  // ⏎ accepts; the only window starts fresh at the cluster picker
  await page.keyboard.press("ControlOrMeta+W");
  await page.keyboard.press("Enter");
  s = await inspect(page);
  expect(s.overlays).toEqual(["clusters"]);
  expect(s.tabs).toHaveLength(1);
  expect(Object.keys(s.panes)).toHaveLength(1);
  expect((await focused(page)).spec.resource).toBe("");
  expect((await focused(page)).serverId).toBeUndefined();
  await expect(page.getByRole("dialog", { name: "open cluster" })).toBeVisible();
});

test("closing the last pane or tab in the only window opens the cluster picker without a listing", async ({ page }) => {
  await openTape(page);
  for (const key of ["ControlOrMeta+W", "Control+D"]) {
    const old = (await inspect(page)).focusedPane;
    await page.keyboard.press(key);
    await expect(page.getByRole("dialog", { name: "open cluster" })).toBeVisible();
    // an empty picker is short: a drag past its minimum height
    await expectResizable(page, page.getByRole("dialog", { name: "open cluster" }), 150);
    const s = await inspect(page);
    expect(s.tabs).toHaveLength(1);
    expect(s.focusedPane).not.toBe(old);
    expect(s.panes[s.focusedPane]!.spec).toMatchObject({ resource: "", context: "", namespace: "", grep: "" });
    expect(s.panes[s.focusedPane]!.serverId).toBeUndefined();
    await page.keyboard.press("Escape");
    expect((await inspect(page)).focus).toBe("table");
    await page.keyboard.press("ControlOrMeta+O");
    await page.getByRole("combobox", { name: "resource" }).fill("e2e-static");
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await focused(page)).total).toBe(8);
  }
});

test("filter bar: / focuses, grep narrows rows, esc puts the previous grep back and returns to table", async ({ page }) => {
  await openTape(page);
  await page.keyboard.press("/");
  expect((await inspect(page)).focus).toBe("filter");
  await expect(page.getByLabel("filter")).toBeFocused();
  await page.keyboard.type("etcd");
  await expect.poll(async () => (await focused(page)).rows.map((r) => r.cells[1])).toEqual(["etcd-0"]);
  // typing j in the filter must not move the selection
  expect((await focused(page)).spec.grep).toBe("etcd");
  await page.keyboard.press("Escape");
  expect((await inspect(page)).focus).toBe("table");
  // emptied, the field goes: the search button is back
  await expect(page.getByLabel("filter")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "search", exact: true })).toBeVisible();
  await expect.poll(async () => (await focused(page)).total).toBe(3);
  // ⏎ keeps it; esc goes back to that, not to empty
  await page.keyboard.press("/");
  await page.keyboard.type("etcd");
  await page.keyboard.press("Enter");
  await page.keyboard.press("/");
  await page.keyboard.type(" !x");
  await page.keyboard.press("Escape");
  await expect(page.getByLabel("filter")).toHaveValue("etcd");
  expect((await focused(page)).spec.grep).toBe("etcd");
  expect((await inspect(page)).focus).toBe("table");
});

test("filter bar: / selects the grep's text, so typing replaces it; a click keeps the caret", async ({ page }) => {
  await openTape(page);
  await page.keyboard.press("/");
  await page.keyboard.type("etcd");
  await page.keyboard.press("Enter");
  expect((await inspect(page)).focus).toBe("table");
  await page.keyboard.press("/");
  const grep = page.getByLabel("filter");
  await expect(grep).toBeFocused();
  expect(await grep.evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd])).toEqual([0, 4]);
  await page.keyboard.type("api");
  await expect(grep).toHaveValue("api");
  await expect.poll(async () => (await focused(page)).rows.map((r) => r.cells[1])).toEqual(["api-0", "api-1"]);
  await page.keyboard.press("Enter");
  // clicking into the field selects nothing
  await grep.click();
  expect(await grep.evaluate((el: HTMLInputElement) => el.selectionStart === el.selectionEnd)).toBe(true);
});

test("grep: !x excludes; a negated term applies once finished, so typing it never blanks the table", async ({ page }) => {
  await openTape(page);
  await page.keyboard.press("/");
  const totals: number[] = [];
  for (const ch of "!etc") {
    await page.keyboard.type(ch);
    await page.waitForTimeout(250); // slower than the debounce
    totals.push((await focused(page)).total);
  }
  expect(totals).toEqual([3, 3, 3, 3]);
  await expect(page.getByRole("status", { name: "grep draft" })).toContainText("!etc · ⏎ apply");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await focused(page)).rows.map((r) => r.cells[1])).toEqual(["api-0", "api-1"]);
  // ⏎ also goes back to the list, like esc
  expect((await inspect(page)).focus).toBe("table");
  await expect(page.getByLabel("filter", { exact: true })).not.toBeFocused();
  // a following term applies the negated one as well; quotes make a phrase
  await page.getByLabel("filter", { exact: true }).fill('"api-1" !etcd');
  await expect.poll(async () => (await focused(page)).rows.map((r) => r.cells[1])).toEqual(["api-1"]);
});

test("grep: a held-back term after an applied grep keeps the field (regression: it reset to the applied part)", async ({ page }) => {
  await openTape(page);
  await page.keyboard.press("/");
  const field = page.getByLabel("filter", { exact: true });
  for (const [typed, applied] of [["etcd | ", "etcd | "], ["a", "etcd"], ["pi-1", "etcd"]] as const) {
    await page.keyboard.type(typed);
    await expect.poll(async () => (await focused(page)).spec.grep).toBe(applied);
    await page.waitForTimeout(250); // slower than the debounce
  }
  await expect(field).toHaveValue("etcd | api-1");
  await expect(page.getByRole("status", { name: "grep draft" })).toContainText("| api-1 · ⏎ apply");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await focused(page)).rows.map((r) => r.cells[1]).sort()).toEqual(["api-1", "etcd-0"]);
  // the same for a negated term
  await page.keyboard.press("/");
  await field.fill("api ");
  await expect.poll(async () => (await focused(page)).spec.grep).toBe("api ");
  await page.keyboard.type("!api-1");
  await page.waitForTimeout(250);
  await expect(field).toHaveValue("api !api-1");
  // ^ and $ anchor to a cell
  await field.fill("^api -0$");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await focused(page)).rows.map((r) => r.cells[1])).toEqual(["api-0"]);
});

test("grep highlights its matches in the cells, and the highlight goes with the grep", async ({ page }) => {
  await openTape(page);
  const canvas = page.locator("section[data-pane] canvas").first();
  // match-colored pixels in the first row's band (header 24px, rows 22px): blue-grey, brighter than the selected row's bluish background
  const highlighted = () =>
    canvas.evaluate((c: HTMLCanvasElement) => {
      const dpr = window.devicePixelRatio;
      const px = c.getContext("2d")!.getImageData(0, 24 * dpr, c.width, 22 * dpr).data;
      let n = 0;
      for (let i = 0; i < px.length; i += 4) if (px[i + 2]! > px[i]! + 35 && px[i + 2]! > 90) n++;
      return n;
    });
  expect(await highlighted()).toBe(0);
  await page.keyboard.press("/");
  await page.keyboard.type("etcd");
  await expect.poll(async () => (await focused(page)).rows.map((r) => r.cells[1])).toEqual(["etcd-0"]);
  await expect.poll(highlighted).toBeGreaterThan(20);
  await page.getByLabel("filter", { exact: true }).fill("");
  await expect.poll(async () => (await focused(page)).total).toBe(3);
  await expect.poll(highlighted).toBe(0);
});

test("full-YAML search: ⌥/ opens its own field, rows match by their objects, MATCH says where, the YAML steps through the hits; the field goes once left empty", async ({ page }) => {
  await openTape(page);
  const search = page.getByLabel("yaml search");
  await expect(search).toHaveCount(0);
  await expect(page.getByRole("button", { name: "search", exact: true })).toBeVisible();
  // shown while focused; Esc with nothing in it hides it again
  await page.keyboard.press("Alt+Slash");
  await expect(search).toBeFocused();
  expect((await inspect(page)).focus).toBe("filter");
  await page.keyboard.press("Escape");
  await expect(search).toHaveCount(0);
  expect((await inspect(page)).focus).toBe("table");
  // kube-system is only in etcd-0's object (its namespace isn't a column)
  await page.keyboard.press("Alt+Slash");
  await page.keyboard.type("etcd");
  await expect.poll(async () => (await focused(page)).rows.map((r) => r.cells[1])).toEqual(["etcd-0"]);
  await expect.poll(async () => (await focused(page)).columns).toContain("MATCH");
  // right after NAME, the count first
  const cols = (await focused(page)).columns;
  expect(cols.indexOf("MATCH")).toBe(cols.indexOf("NAME") + 1);
  expect((await focused(page)).rows[0]!.cells[cols.indexOf("MATCH")]).toBe("3× metadata.labels.app: etcd");
  await page.keyboard.press("Enter");
  expect((await inspect(page)).focus).toBe("table");
  expect((await focused(page)).spec).toMatchObject({ find: "etcd", grep: "" });
  // holding a search, the field stays
  await expect(search).toHaveValue("etcd");
  // the YAML opens on the first hit; n / ⇧N step
  await page.keyboard.press("Enter");
  await expect(page.locator('[data-viewer="single"] .monaco-editor')).toBeVisible();
  const at = page.getByRole("status", { name: "hit position" });
  await expect(at).toHaveText("hit 1 / 3");
  await expect(page.locator(".kw-find-hit")).toHaveCount(3);
  await page.keyboard.press("n");
  await expect(at).toHaveText("hit 2 / 3");
  await page.keyboard.press("n");
  await page.keyboard.press("n");
  await expect(at).toHaveText("hit 1 / 3");
  await page.keyboard.press("Shift+N");
  await expect(at).toHaveText("hit 3 / 3");
  await page.keyboard.press("Escape");
  await expect.poll(() => viewing(page)).toBe(false);
  // emptied, the search is off and its field and column go
  await page.keyboard.press("Alt+Slash");
  await expect(search).toBeFocused();
  await search.fill("");
  await page.keyboard.press("Enter");
  await expect(search).toHaveCount(0);
  await expect.poll(async () => (await focused(page)).total).toBe(3);
  expect((await focused(page)).columns).not.toContain("MATCH");
});

// pixels of the first pane's row near a theme token's color (summed channel distance), in its band (header 24px, rows 22px)
function tonePixels(page: Page, row: number, token: string) {
  return page.locator("section[data-pane] canvas").first().evaluate((c: HTMLCanvasElement, [row, token]) => {
    const hex = getComputedStyle(document.documentElement).getPropertyValue(`--color-${token}`).trim().slice(1);
    const want = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
    const dpr = window.devicePixelRatio;
    const px = c.getContext("2d")!.getImageData(0, (24 + 22 * row) * dpr, c.width, 22 * dpr).data;
    let n = 0;
    for (let i = 0; i < px.length; i += 4) if (Math.abs(px[i]! - want[0]!) + Math.abs(px[i + 1]! - want[1]!) + Math.abs(px[i + 2]! - want[2]!) < 40) n++;
    return n;
  }, [row, token] as const);
}

// e2e-tones: a-running (Running, 1/1), b-pending (Pending, 0/1), c-crashing (CrashLoopBackOff, 0/1)
test("status colors: a pending pod's status and readiness in the warn color, a crash-looping one's status in bad, a running one's uncolored", async ({ page }) => {
  await openTape(page, "e2e-tones", 3);
  const near = (row: number, token: string) => tonePixels(page, row, token);
  // b-pending: "0/1" and "Pending" in warn
  await expect.poll(() => near(1, "warn")).toBeGreaterThan(20);
  expect(await near(1, "bad")).toBe(0);
  // c-crashing: "CrashLoopBackOff" in bad ("0/1" in warn)
  expect(await near(2, "bad")).toBeGreaterThan(20);
  // a-running: ok is the text color by default, nothing warn or bad
  expect((await near(0, "warn")) + (await near(0, "bad"))).toBe(0);
});

test("label selector: its search mode focuses it and keeps focus while typing, ⏎ goes back to the table; ⇥ reaches the add button, ⇧⇥ the mode chip", async ({ page }) => {
  await openTape(page);
  const labels = page.getByLabel("label selector");
  await searchMode(page, "labels");
  await expect(labels).toBeFocused();
  expect((await inspect(page)).focus).toBe("filter");
  await page.keyboard.type("app=api");
  await expect(labels).toHaveValue("app=api");
  // a draft until ⏎: the table is untouched, the preview counts what it would show
  await expect(page.getByRole("status", { name: "labels draft" })).toContainText("→ 2 / 3");
  expect((await focused(page)).total).toBe(3);
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await page.evaluate(() => {
    const kw = (window as unknown as { __kw: { inspect(): { focusedPane: string; panes: Record<string, { spec: { labelSelector: string } }> } } }).__kw;
    const s = kw.inspect();
    return s.panes[s.focusedPane]?.spec.labelSelector;
  }))).toBe("app=api");
  // ⏎ applies and goes back to the list, like grep's
  await expect(labels).not.toBeFocused();
  expect((await inspect(page)).focus).toBe("table");
  // holding a selector, it stays; a click focuses it, ⇥ goes on to the add button, which adds a grep after it
  await labels.click();
  await page.keyboard.press("Tab");
  const addField = page.getByRole("button", { name: "add search field" });
  await expect(addField).toBeFocused();
  expect((await inspect(page)).focus).toBe("filter");
  await page.keyboard.press("Enter");
  const grep = page.getByLabel("filter", { exact: true });
  await expect(grep).toBeFocused();
  await expect(grep).toHaveAttribute("placeholder", "the rows' text");
  // ⇧⇥ from its text to its mode chip; ↓ lists the modes, the one in use by the label field greyed out and skipped
  await page.keyboard.press("Shift+Tab");
  const chip = page.locator("section[data-pane] header").getByRole("button", { name: "search mode" }).nth(1);
  await expect(chip).toBeFocused();
  await expect(chip).toHaveText("grep");
  await page.keyboard.press("ArrowDown");
  const modes = page.getByRole("listbox", { name: "search modes" });
  await expect(modes.getByRole("option", { selected: true })).toContainText("grep");
  await expect(modes.getByRole("option", { name: /^labels/ })).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("ArrowDown");
  await expect(modes.getByRole("option", { selected: true })).toContainText("yaml");
  await page.keyboard.press("ArrowDown");
  await expect(modes.getByRole("option", { selected: true })).toContainText("cel");
  // Esc closes the list, back in the text, the mode unchanged
  await page.keyboard.press("Escape");
  await expect(modes).toHaveCount(0);
  await expect(grep).toBeFocused();
  // ⌫ in the empty field removes it and goes to the one before
  await page.keyboard.press("Backspace");
  await expect(grep).toHaveCount(0);
  await expect(labels).toBeFocused();
  expect((await inspect(page)).focus).toBe("filter");
  await page.keyboard.press("Escape");
  expect((await inspect(page)).focus).toBe("table");
  await expect(labels).not.toBeFocused();
  // / goes back to the field used last (l is the logs' key)
  await page.keyboard.press("/");
  await expect(labels).toBeFocused();
  await expect(labels).toHaveValue("app=api");
  // esc drops a draft: the applied selector comes back, nothing applied
  await page.keyboard.type(",tier=x");
  await page.keyboard.press("Escape");
  if ((await inspect(page)).focus !== "table") await page.keyboard.press("Escape"); // the first may only close the suggestions
  expect((await inspect(page)).focus).toBe("table");
  await expect(labels).toHaveValue("app=api");
  expect((await focused(page)).spec.labelSelector).toBe("app=api");
  // back in the field, the shorter value from esc completes as before (the caret was past its end)
  await page.keyboard.press("/");
  await expect(labels).toBeFocused();
  await page.keyboard.press("End");
  await page.keyboard.type(",ap");
  await expect(page.getByRole("listbox", { name: "label suggestions" }).getByRole("option").first()).toContainText("app");
  await page.keyboard.press("Escape");
  if ((await inspect(page)).focus !== "table") await page.keyboard.press("Escape");
  await page.keyboard.press("/");
  await expect(labels).toBeFocused();
});

test("filter bar: a search button until used; the add button adds fields in the modes not in use, four at most; a mode chip changes the mode keeping the text", async ({ page }) => {
  await openTape(page);
  const header = page.locator("section[data-pane] header");
  const search = page.getByRole("button", { name: "search", exact: true });
  const addField = page.getByRole("button", { name: "add search field" });
  const grep = page.getByLabel("filter", { exact: true });
  const yaml = page.getByLabel("yaml search");
  const labels = page.getByLabel("label selector");
  const cel = page.getByLabel("cel", { exact: true });
  const fields = header.locator("input:not([type=checkbox])");
  await expect(fields).toHaveCount(0);
  await expect(addField).toHaveCount(0);
  // grep first
  await search.click();
  await expect(grep).toBeFocused();
  expect((await inspect(page)).focus).toBe("filter");
  await page.keyboard.type("api");
  // ⇥ to the add button, ⏎ adds a field in the first mode not in use
  await page.keyboard.press("Tab");
  await expect(addField).toBeFocused();
  await expect.poll(async () => (await focused(page)).spec.grep).toBe("api");
  await page.keyboard.press("Enter");
  await expect(yaml).toBeFocused();
  await page.keyboard.type("api");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(labels).toBeFocused();
  await page.keyboard.type("!tier"); // no such key: nothing to complete
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(cel).toBeFocused();
  await page.keyboard.type("1 == 1");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await inspect(page)).focus).toBe("table");
  // all four in use: nothing left to add
  await expect(addField).toHaveCount(0);
  await expect.poll(async () => (await focused(page)).spec).toMatchObject({ grep: "api", find: "api", labelSelector: "!tier", filter: "1 == 1" });
  expect(await fields.evaluateAll((els) => els.map((el) => el.getAttribute("aria-label")))).toEqual(["filter", "yaml search", "label selector", "cel"]);
  // / goes back to the field used last
  await page.keyboard.press("/");
  await expect(cel).toBeFocused();
  // emptied fields go once left
  await cel.fill("");
  await page.keyboard.press("Enter");
  await yaml.fill("");
  await page.keyboard.press("Enter");
  await expect(fields).toHaveCount(2);
  await expect(addField).toBeVisible();
  // a click on the mode chip lists the modes; picking one keeps the text: grep's api becomes the YAML search's
  await header.getByRole("button", { name: "search mode" }).first().click();
  await page.getByRole("listbox", { name: "search modes" }).getByRole("option", { name: /^yaml/ }).click();
  await expect(yaml).toBeFocused();
  await expect(yaml).toHaveValue("api");
  await expect(grep).toHaveCount(0);
  await expect.poll(async () => (await focused(page)).spec).toMatchObject({ grep: "", find: "api" });
  await expect(header.getByRole("button", { name: "search mode" }).first()).toHaveText("yaml");
});

test("filter bar: a field grows in when opened, not again when its split is resized", async ({ page }) => {
  await openTape(page);
  await page.evaluate(() => {
    const w = window as unknown as { grown: number };
    w.grown = 0;
    document.addEventListener("animationstart", (e) => { if (e.animationName === "kw-filter-in") w.grown++; });
  });
  const grown = () => page.evaluate(() => (window as unknown as { grown: number }).grown);
  await page.keyboard.press("/");
  await expect.poll(grown).toBe(1);
  await page.keyboard.type("api");
  await page.keyboard.press("Enter");
  // played out (a split inside its 120ms, faster than by hand, would put it back into the page while it runs)
  await expect.poll(() => page.evaluate(() => document.querySelectorAll(".kw-filter-in").length)).toBe(0);
  await page.keyboard.press("ControlOrMeta+D");
  await expect(page.locator("[data-pane=v2]")).toBeVisible();
  await expect(page.locator("[data-pane=v2]").getByLabel("filter", { exact: true })).toHaveValue("api"); // the split's copy doesn't grow in
  await page.keyboard.press("Alt+Meta+ArrowLeft"); // back to the pane holding the grep
  for (const key of ["Control+Meta+ArrowRight", "Control+Meta+ArrowLeft"]) await page.keyboard.press(key);
  await page.waitForTimeout(300);
  expect(await grown()).toBe(1);
  // the add button's new field does
  await page.keyboard.press("/");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect.poll(grown).toBe(2);
  await expect(page.locator("[data-pane=v1]").getByLabel("filter", { exact: true })).toHaveValue("api");
});

test("label selector completes keys and values from the live objects; ↓ opens the list", async ({ page }) => {
  await openTape(page);
  await searchMode(page, "labels");
  const labels = page.getByLabel("label selector");
  const list = page.getByRole("listbox", { name: "label suggestions" });
  // ↓ in the empty field lists every key, the first one highlighted
  await page.keyboard.press("ArrowDown");
  await expect(list.getByRole("option", { selected: true })).toContainText("app");
  await expect(list.getByRole("option").first()).toContainText("3/3");
  await page.keyboard.press("Tab");
  await expect(labels).toHaveValue("app");
  // values open right after the operator, most common first
  await page.keyboard.type("=");
  await expect(list.getByRole("option")).toHaveText(["api2/3", "etcd1/3"]);
  await page.keyboard.type("et");
  await expect(list.getByRole("option", { selected: true })).toContainText("etcd");
  // Skipping the c keeps the closest match selected, so ⏎ completes before applying.
  await page.keyboard.type("d");
  await expect(list.getByRole("option", { selected: true })).toContainText("etcd");
  await page.keyboard.press("Enter");
  await expect(labels).toHaveValue("app=etcd");
  await expect(labels).toBeFocused();
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await focused(page)).spec.labelSelector).toBe("app=etcd");
  // after a key and a space: the operators; in (…) lists the values
  await labels.fill("app ");
  await expect(list.getByRole("option").first()).toContainText("=");
  await page.keyboard.type("in");
  await page.keyboard.press("Tab");
  await expect(labels).toHaveValue("app in (");
  await expect(list.getByRole("option")).toHaveCount(2);
  await page.keyboard.press("Escape");
  await expect(list).toHaveCount(0);
  await expect(labels).toBeFocused();
  // ↓ opens it again where typing alone doesn't
  await page.keyboard.press("ArrowDown");
  await expect(list.getByRole("option", { selected: true })).toContainText("api");
});

test("label completion isn't limited by the applied selector, only by the draft's other requirements", async ({ page }) => {
  // rel-pods honors selectors: app=web leaves 4 of its 6 pods loaded
  await openTape(page, "rel-pods", 6);
  await searchMode(page, "labels");
  const labels = page.getByLabel("label selector");
  const list = page.getByRole("listbox", { name: "label suggestions" });
  await page.keyboard.type("app=web");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await focused(page)).total).toBe(4);
  // the keys of every pod, also those app=web filtered out
  await labels.fill("");
  await page.keyboard.press("ArrowDown");
  await expect(list.getByRole("option")).toHaveText(["app4/6", "widget1/6"]);
  // switching the selector: the other key's values, without emptying the field first
  await labels.fill("widget=");
  await expect(list.getByRole("option")).toHaveText(["gizmo1/6"]);
  // the draft's other requirements still narrow: no widget among app=web
  await labels.fill("app=web,");
  await page.keyboard.press("ArrowDown");
  await expect(list.getByRole("option")).toHaveText(["app4/4"]);
});

test("cel filter: / ⇥ ⇥ ⇥ focuses, a draft previews without touching the table, ⏎ applies and goes back to the table", async ({ page }) => {
  await openTape(page);
  await searchMode(page, "cel");
  const cel = page.getByLabel("cel", { exact: true });
  await expect(cel).toBeFocused();
  const preview = page.getByRole("status", { name: "cel draft" });
  // an open string is a parse error with a caret; the table stays as it is
  await page.keyboard.type('o.metadata.labels.app == "et');
  await expect(preview).toContainText("^");
  await expect(cel).toHaveAttribute("aria-invalid", "true");
  // half-typed value: valid, matches nothing, still nothing applied
  await page.keyboard.type('"');
  await expect(preview).toContainText("→ 0 / 3");
  expect((await focused(page)).total).toBe(3);
  await page.keyboard.press("Backspace");
  await page.keyboard.type('cd"');
  await expect(preview).toContainText("→ 1 / 3");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await focused(page)).rows.map((r) => r.cells[1])).toEqual(["etcd-0"]);
  await expect(preview).toHaveCount(0); // applied: nothing pending
  await expect(cel).not.toBeFocused();
  expect((await inspect(page)).focus).toBe("table");
  // a parse error is refused with the reason; the applied filter stays, and so does the focus (/ goes back to it)
  await page.keyboard.press("/");
  await page.keyboard.press("End");
  await page.keyboard.type(" &&");
  await expect(cel).toHaveAttribute("aria-invalid", "true");
  await page.keyboard.press("Enter");
  expect((await focused(page)).spec.filter).toBe('o.metadata.labels.app == "etcd"');
  await expect(cel).toBeFocused();
  // the error only shows while the field has focus; unfocused, the red border and tooltip remain (⇥ to the add button)
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "add search field" })).toBeFocused();
  await expect(preview).toHaveCount(0);
  await expect(cel).toHaveAttribute("aria-invalid", "true");
  await expect(cel).toHaveAttribute("title", /Syntax error/);
  await page.keyboard.press("Escape");
  await page.keyboard.press("/");
  await expect(cel).toBeFocused();
  await expect(preview).toContainText("Syntax error");
  // esc drops the draft: the applied filter is back in the field, and keys go to the table
  await page.keyboard.press("Escape");
  await expect(cel).toHaveValue('o.metadata.labels.app == "etcd"');
  await expect(cel).not.toHaveAttribute("aria-invalid", "true");
  await expect(cel).not.toBeFocused();
  expect((await inspect(page)).focus).toBe("table");
  expect((await focused(page)).spec.filter).toBe('o.metadata.labels.app == "etcd"');
  // empty + ⏎ clears, and the field goes
  await cel.fill("");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await focused(page)).total).toBe(3);
  await expect(cel).toHaveCount(0);
  // leaving the field applies a valid draft, like ⏎
  await searchMode(page, "cel");
  await cel.fill('o.metadata.labels.app == "api"');
  const rows = (await page.locator("section[data-pane] canvas").first().boundingBox())!;
  await page.mouse.click(rows.x + rows.width / 2, rows.y + rows.height / 2);
  await expect.poll(async () => (await focused(page)).rows.map((r) => r.cells[1])).toEqual(["api-0", "api-1"]);
  await expect(cel).not.toHaveClass(/border-dashed/);
});

test("cel filter completes field paths from the live objects", async ({ page }) => {
  await openTape(page);
  await searchMode(page, "cel");
  await page.keyboard.type("o.metadata.la");
  const list = page.getByRole("listbox", { name: "cel suggestions" });
  await expect(list.getByRole("option").first()).toContainText("labels");
  await expect(list.getByRole("option").first()).toContainText("map · 3/3");
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("cel", { exact: true })).toHaveValue("o.metadata.labels");
  // Nonconsecutive field names are also selected for ⏎.
  const cel = page.getByLabel("cel", { exact: true });
  await cel.fill("o.mtd");
  await expect(list.getByRole("option", { selected: true })).toContainText("metadata");
  await page.keyboard.press("Enter");
  await expect(cel).toHaveValue("o.metadata");
  await expect(cel).toBeFocused();
});

test("cel filter: ↓ opens the suggestions at the caret, ↑ in an empty field recalls recent filters", async ({ page }) => {
  await openTape(page);
  await searchMode(page, "cel");
  const cel = page.getByLabel("cel", { exact: true });
  const list = page.getByRole("listbox", { name: "cel suggestions" });
  await page.keyboard.press("ArrowDown");
  await expect(list.getByRole("option", { selected: true })).toContainText("o");
  await page.keyboard.press("Enter");
  await expect(cel).toHaveValue("o.");
  await page.keyboard.type('metadata.labels.app == "api"');
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await focused(page)).total).toBe(2);
  // where typing opens nothing (a value goes after the operator), ↓ lists what can go there
  await cel.fill("o.metadata.labels.app == ");
  await expect(list).toHaveCount(0);
  await page.keyboard.press("ArrowDown");
  await expect(list).toContainText("has(o.…)");
  await page.keyboard.press("Escape");
  await expect(list).toHaveCount(0);
  await expect(cel).toBeFocused(); // the first Esc only closes the list
  // ↑ in the empty field: the filter applied last, ↓ back to empty
  await cel.fill("");
  await page.keyboard.press("ArrowUp");
  await expect(cel).toHaveValue('o.metadata.labels.app == "api"');
  await page.keyboard.press("ArrowDown");
  await expect(cel).toHaveValue("");
});

test("cel filter brackets keys that aren't identifiers, and completes after them", async ({ page }) => {
  // runs before the safety tests delete web-0 from this tape (serial, in file order)
  await openTape(page, "e2e-static", 8);
  await searchMode(page, "cel");
  const cel = page.getByLabel("cel", { exact: true });
  const list = page.getByRole("listbox", { name: "cel suggestions" });
  await page.keyboard.type("o.metadata.annotations.kub");
  await expect(list.getByRole("option").first()).toContainText("kubectl.kubernetes.io/default-container");
  await page.keyboard.press("Tab");
  await expect(cel).toHaveValue('o.metadata.annotations["kubectl.kubernetes.io/default-container"]');
  // the operator after it fits the key's type (a string)
  await page.keyboard.type(" ");
  await expect(list.getByRole("option").first()).toContainText("==");
  await page.keyboard.type('== "sidecar"');
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await focused(page)).rows.map((r) => r.cells[1])).toEqual(["web-0"]);
});

test("cel filter completes operators that fit the field's type", async ({ page }) => {
  await openTape(page);
  await searchMode(page, "cel");
  await page.keyboard.type("o.status.phase ");
  const list = page.getByRole("listbox", { name: "cel suggestions" });
  await expect(list.getByRole("option").first()).toContainText("==");
  await expect(list).toContainText("in […]");
  await expect(list).not.toContainText("&&"); // a string, not a bool
  await page.keyboard.type("!");
  await page.keyboard.press("Tab");
  const cel = page.getByLabel("cel", { exact: true });
  await expect(cel).toHaveValue("o.status.phase != ");
  await page.keyboard.type('"Pending"');
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await focused(page)).spec.filter).toBe('o.status.phase != "Pending"');
});

test("= in the YAML view filters by the field under the cursor", async ({ page }) => {
  await openTape(page);
  await page.keyboard.press("Enter"); // YAML of etcd-0
  const dialog = page.getByRole("region", { name: "object detail" });
  await expect(dialog).toContainText("app: etcd");
  await dialog.getByText("app: etcd").click();
  await page.keyboard.press("=");
  await expect.poll(async () => (await focused(page)).spec.filter).toBe('o.metadata.labels.app == "etcd"');
  await expect.poll(async () => (await focused(page)).rows.map((r) => r.cells[1])).toEqual(["etcd-0"]);
  // back in the table it filtered
  expect((await inspect(page)).objects).toEqual({});
  expect((await inspect(page)).focus).toBe("table");
});

test("an error in the status line: its first line, a click shows all of it above, selectable and copyable", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await openTape(page, "e2e-error", 1);
  const entry = page.getByRole("button", { name: "pane error" });
  await expect(entry).toHaveText("the server rejected our request for an unknown reason (get pods)");
  await entry.click();
  const pop = page.getByRole("dialog", { name: "error detail" });
  await expect(pop.getByLabel("error text")).toHaveText(
    "the server rejected our request for an unknown reason (get pods)\nfield label not supported: involvedObject.kind\nHTTP 400 BadRequest",
  );
  // above the status line, not over it
  const [p, e] = [await pop.boundingBox(), await entry.boundingBox()];
  expect(p!.y + p!.height).toBeLessThanOrEqual(e!.y);
  // keys go to it, not the table: ⌘C is the native copy of a selection
  expect((await inspect(page)).focus).toBe("dialog");
  await pop.getByLabel("error text").selectText();
  await page.keyboard.press("ControlOrMeta+C");
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain("field label not supported: involvedObject.kind");
  // "copy all" takes the whole message
  await page.evaluate(() => navigator.clipboard.writeText(""));
  await pop.getByRole("button", { name: "copy all" }).click();
  await expect(pop.getByRole("status")).toHaveText("Copied");
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain("HTTP 400 BadRequest");
  // esc closes, back on the table
  await page.keyboard.press("Escape");
  await expect(pop).toHaveCount(0);
  expect((await inspect(page)).focus).toBe("table");
  // a click on the entry again, or elsewhere, closes it too
  await entry.click();
  await expect(pop).toBeVisible();
  await entry.click();
  await expect(pop).toHaveCount(0);
  await entry.click();
  await page.locator("section[data-pane] header").getByRole("button", { name: "search", exact: true }).click();
  await expect(pop).toHaveCount(0);
});

test("metric errors in the status line: compact entries open complete, scrollable and copyable details", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const metrics = "metrics unavailable: metrics-server is not installed\n\nnode-exporter: discover pods in kube-system (component=node-exporter,origin=gardener): Get https://api.example.test/" + "long-path/".repeat(40) + "\nHTTP 403 Forbidden\n" + Array.from({ length: 50 }, (_, i) => `detail line ${i}`).join("\n") + "\nGrant list on pods and get on pods/proxy.";
  const allocation = "requests/limits: pods is forbidden\nUser cannot list pods at cluster scope\nHTTP 403 Forbidden";
  await page.routeWebSocket(/\/kw-ws$/, (ws) => {
    const server = ws.connectToServer();
    server.onMessage((m) => {
      const msg = JSON.parse(String(m));
      if (msg.event === "kw:frame" && msg.data.frame.status) {
        msg.data.frame.status.metricsError = metrics;
        msg.data.frame.status.allocError = allocation;
      }
      ws.send(JSON.stringify(msg));
    });
  });
  await openTape(page);
  const status = page.getByRole("status", { name: "pane status" });
  const entry = status.getByRole("button", { name: "metrics hint" });
  const pop = page.getByRole("dialog", { name: "error detail" });
  await expect(entry).toHaveText("metrics issue · details");
  await expect(status).not.toContainText("long-path");
  await expect(status.getByText("3 shown / 3 objects", { exact: true })).toBeVisible();
  await entry.focus();
  await entry.press("Enter");
  await expect(pop.getByLabel("error text")).toHaveText(metrics);
  await expect(pop).toContainText("Reads retry automatically");
  await expect(entry).toHaveAttribute("aria-expanded", "true");
  const text = pop.getByLabel("error text");
  await expect.poll(() => text.evaluate((e) => e.scrollHeight > e.clientHeight)).toBe(true);
  await text.hover();
  await page.mouse.wheel(0, 600);
  await expect.poll(() => text.evaluate((e) => e.scrollTop)).toBeGreaterThan(0);
  await pop.getByRole("button", { name: "copy all" }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(metrics);
  // Resizing keeps the details inside the window and counts on one line.
  await page.setViewportSize({ width: 800, height: 500 });
  await expect.poll(async () => { const b = (await pop.boundingBox())!; return b.y >= 0 && b.x >= 0 && b.x + b.width <= 800 && b.y + b.height <= 500; }).toBe(true);
  const count = status.getByText("3 shown / 3 objects", { exact: true });
  expect(await count.evaluate((e) => e.getBoundingClientRect().height <= parseFloat(getComputedStyle(e).lineHeight) + 1)).toBe(true);
  await pop.getByRole("button", { name: "close error detail" }).click();
  await expect(pop).toHaveCount(0);
  await expect(entry).toHaveAttribute("aria-expanded", "false");
  await status.getByRole("button", { name: "requests/limits hint" }).click();
  await expect(pop.getByLabel("error text")).toHaveText(allocation);
  await page.keyboard.press("Escape");
  await expect(pop).toHaveCount(0);
  expect((await inspect(page)).focus).toBe("table");
});

test("ordinary status messages can be expanded and copied after the hint expires", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await openTape(page);
  await page.clock.install();
  await page.keyboard.press("ControlOrMeta+C");
  const entry = page.getByRole("status", { name: "pane status" }).getByRole("button", { name: "message", exact: true });
  const message = await entry.innerText();
  await entry.click();
  const pop = page.getByRole("dialog", { name: "message detail" });
  await expect(pop.getByLabel("message text")).toHaveText(message);
  await pop.getByRole("button", { name: "copy all" }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(message);
  await page.clock.fastForward(6000);
  await expect(entry).toHaveCount(0);
  await expect(pop.getByLabel("message text")).toHaveText(message);
  await page.keyboard.press("Escape");
  await expect(pop).toHaveCount(0);
});

test("connection details show live transfer totals and close back to the table", async ({ page }) => {
  await openTape(page);
  const entry = page.getByRole("status", { name: "pane status" }).getByRole("button", { name: "connection details" });
  const pop = page.getByRole("dialog", { name: "connection details" });
  // Tapes have no API connection; the real RPC must report this honestly.
  await page.keyboard.press("Control+Shift+?");
  await expect(pop).toContainText("Transfer statistics aren’t available");
  await expect(entry).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Control+Shift+?");
  await expect(pop).toHaveCount(0);
  expect((await inspect(page)).focus).toBe("table");
  // Feed known traffic through the transport boundary to check live rendering.
  await page.evaluate(() => {
    const b = (window as unknown as { __kw: { bridge(): { connectionStats: () => Promise<unknown> } } }).__kw.bridge();
    b.connectionStats = async () => ({ server: "https://api.example.test", receivedBytes: 1536, receivedUncompressedBytes: 8192, sentBytes: 128, startedAt: new Date(Date.now() - 600_000).toISOString(), lastReceivedAt: new Date(Date.now() - 300_000).toISOString() });
  });
  await entry.click();
  await expect(entry).toHaveAttribute("aria-expanded", "true");
  await expect(pop).toContainText("https://api.example.test");
  await expect(pop.getByLabel("data received", { exact: true })).toHaveText("1.5 KiB (8.0 KiB uncompressed)");
  await expect(pop.getByLabel("data sent", { exact: true })).toHaveText("128 B");
  await expect(pop.getByLabel("last data received")).toHaveText("5m ago");
  await expect(pop).toContainText("Connected since");
  await expect(pop).not.toContainText("API TCP connections");
  await expect(pop).not.toContainText("reloads every pane on this context");
  const statsHelp = pop.getByRole("button", { name: "About connection statistics" });
  await statsHelp.click();
  const statsExplanation = pop.getByRole("dialog", { name: "About connection statistics" });
  await expect(statsExplanation).toContainText("API TCP connections");
  await expect(statsExplanation).toContainText("HTTP headers, compressed payloads");
  await expect(statsExplanation).toContainText("A quiet watch can be healthy");
  await page.keyboard.press("Escape");
  await expect(statsExplanation).toHaveCount(0);
  await expect(pop).toBeVisible();
  await expect(statsHelp).toBeFocused();
  await statsHelp.click();
  // WebKit can blur the panel on a mouse press without focusing the button.
  // Model that default behavior in Chromium too, unless the press cancels it.
  await statsHelp.evaluate((button) => {
    if (button.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }))) {
      (document.activeElement as HTMLElement | null)?.blur();
    }
  });
  await statsHelp.dispatchEvent("click");
  await expect(statsExplanation).toHaveCount(0);
  const reconnectHelp = pop.getByRole("button", { name: "About reconnect" });
  await reconnectHelp.click();
  const reconnectExplanation = pop.getByRole("dialog", { name: "About reconnect" });
  await expect(reconnectExplanation).toContainText("reloads every pane on this context");
  await reconnectHelp.click();
  await expect(reconnectExplanation).toHaveCount(0);
  await expect(reconnectHelp).toBeFocused();
  await reconnectHelp.click();
  await pop.getByLabel("data received", { exact: true }).click();
  await expect(reconnectExplanation).toHaveCount(0);
  await expect(pop).toBeVisible();
  await page.evaluate(() => {
    const b = (window as unknown as { __kw: { bridge(): { connectionStats: () => Promise<unknown> } } }).__kw.bridge();
    b.connectionStats = async () => ({ server: "https://api.example.test", receivedBytes: 1048576, receivedUncompressedBytes: 4194304, sentBytes: 512, startedAt: new Date().toISOString() });
  });
  await expect(pop.getByLabel("data received", { exact: true })).toHaveText("1.0 MiB (4.0 MiB uncompressed)");
  await expect(pop.getByLabel("data sent", { exact: true })).toHaveText("512 B");
  await expect(pop.getByLabel("last data received")).toHaveText("No data received yet");
  await page.evaluate(() => {
    const b = (window as unknown as { __kw: { bridge(): { connectionStats: () => Promise<unknown> } } }).__kw.bridge();
    b.connectionStats = async () => { throw new Error("test connection unavailable"); };
  });
  await expect(pop.getByRole("alert")).toContainText("test connection unavailable");
  await page.keyboard.press("Escape");
  await expect(pop).toHaveCount(0);
  expect((await inspect(page)).focus).toBe("table");
  await entry.click();
  await expect(pop).toBeVisible();
  await page.locator("section[data-pane] header").getByRole("button", { name: "search", exact: true }).click();
  await expect(pop).toHaveCount(0);
});

test("a failing watch shows disconnected; ⌘⇧R or its connection pop-up reconnects", async ({ page }) => {
  await openTape(page, "e2e-disconnect", 1);
  const status = page.getByRole("status", { name: "pane status" });
  const state = status.getByRole("button", { name: "connection details" });
  await expect(state).toHaveText("● connected");
  // the watch fails: the rows stay, the state says so
  await expect(state).toHaveText("● disconnected", tapeSteps);
  await expect(status.getByRole("button", { name: "pane error" })).toContainText("network is unreachable");
  expect((await focused(page)).total).toBe(1);
  // a reconnect lists anew: connected again (until the tape's failure comes again)
  await page.keyboard.press("ControlOrMeta+Shift+R");
  await expect(state).toHaveText("● connected");
  // The launch table is retained in navigation history and reconnects too.
  await expect(status.getByLabel("message")).toHaveText("reconnected (current): 2 views reloading");
  await expect(status.getByRole("button", { name: "pane error" })).toHaveCount(0);
  // what failed can still be read
  await status.getByRole("button", { name: "1 past error" }).click();
  await expect(page.getByRole("list", { name: "past errors" })).toContainText("network is unreachable");
  await page.keyboard.press("Escape");
  await expect(state).toHaveText("● disconnected", tapeSteps);
  await state.click();
  const pop = page.getByRole("dialog", { name: "connection details" });
  await expect(pop).toBeVisible();
  await expect(pop).toContainText("network is unreachable");
  await expect(pop).toContainText("Retrying automatically");
  await pop.getByRole("button", { name: /^Reconnect/ }).click();
  await expect(pop).toHaveCount(0);
  await expect(state).toHaveText("● connected");
  // keys still go to the table
  expect((await inspect(page)).focus).toBe("table");
});

test("⌘C copies the selected row's name; in a text field it stays the native copy", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await openTape(page);
  await page.keyboard.press("j"); // api-0
  await page.keyboard.press("ControlOrMeta+C");
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("api-0");
  await expect(page.getByRole("status", { name: "pane status" })).toContainText("copied api-0");
  // in the grep field ⌘C copies the field's selection, not the row
  await page.keyboard.press("/");
  await page.keyboard.type("xyz");
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.press("ControlOrMeta+C");
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("xyz");
});

test.describe("text selection in a cell", () => {
  // e2e-wide (stable, no steps): NAMESPACE 120px, NAME grows, STATUS 120px, AGE 70px; header 24px, rows 22px, padding 8px
  const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText());
  const sel = async (page: Page) => (await focused(page)).textSel;
  /** Viewport point over char i of a row's cell (left-aligned text). */
  async function at(page: Page, row: number, x0: number, text: string, i: number) {
    const box = (await page.locator("section[data-pane] canvas").first().boundingBox())!;
    const w = await page.evaluate(([t, n]) => {
      const ctx = document.createElement("canvas").getContext("2d")!;
      ctx.font = `12px ${getComputedStyle(document.body).fontFamily}`;
      return [ctx.measureText(t.slice(0, n)).width, ctx.measureText(t.slice(0, n + 1)).width];
    }, [text, i] as const);
    return { x: box.x + x0 + 8 + (w[0]! + w[1]!) / 2, y: box.y + 24 + row * 22 + 11 };
  }

  test("double-click selects a word, triple-click the cell, a drag a range; ⌘C copies it; esc clears", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await openTape(page, "e2e-wide", 2);
    const row = (await focused(page)).rows[0]!;
    const ns = row.cells[0]!, name = row.cells[1]!;
    // double-click on a namespace selects it (one word) and opens nothing
    const p = await at(page, 0, 0, ns, 1);
    await page.mouse.dblclick(p.x, p.y);
    await expect.poll(() => sel(page)).toMatchObject({ key: row.key, column: "NAMESPACE", start: 0, end: ns.length });
    expect((await inspect(page)).overlays).toEqual([]);
    expect((await focused(page)).selected).toBe(0);
    await page.keyboard.press("ControlOrMeta+C");
    await expect.poll(() => clipboard(page)).toBe(ns);
    await expect(page.getByRole("status", { name: "pane status" })).toContainText(`copied ${ns}`);

    // a drag over the first three chars of the name
    const a = await at(page, 0, 120, name, 0), b = await at(page, 0, 120, name, 2);
    await page.mouse.move(a.x - 3, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x + 3, b.y, { steps: 5 });
    await page.mouse.up();
    await expect.poll(() => sel(page)).toMatchObject({ column: "NAME", start: 0, end: 3 });
    await page.keyboard.press("ControlOrMeta+C");
    await expect.poll(() => clipboard(page)).toBe(name.slice(0, 3));

    // triple-click: the whole cell
    await page.mouse.click(b.x, b.y, { clickCount: 3 });
    await expect.poll(() => sel(page)).toMatchObject({ column: "NAME", start: 0, end: name.length });

    // esc clears it: ⌘C is the name again
    await page.keyboard.press("Escape");
    await expect.poll(() => sel(page)).toBeUndefined();
    await page.evaluate(() => navigator.clipboard.writeText(""));
    await page.keyboard.press("ControlOrMeta+C");
    await expect.poll(() => clipboard(page)).toBe(name);
    // ⏎ still opens the YAML
    await page.keyboard.press("Enter");
    await expect.poll(() => viewing(page)).toBe(true);
    await page.keyboard.press("Escape");
  });

  test("an age cell is selected whole and copies its timestamp; another row clears the selection", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await openTape(page, "e2e-wide", 2);
    const box = (await page.locator("section[data-pane] canvas").first().boundingBox())!;
    const { rows, columns } = await focused(page);
    const age = rows[0]!.cells[columns.indexOf("AGE")]!;
    expect(age).toMatch(/^\d{4}-\d\d-\d\dT/); // the cell holds the timestamp, the table shows "5m"
    await page.mouse.dblclick(box.x + box.width - 70 + 12, box.y + 24 + 11);
    await expect.poll(() => sel(page)).toMatchObject({ column: "AGE", clock: { type: "age" } });
    await page.keyboard.press("ControlOrMeta+C");
    await expect.poll(() => clipboard(page)).toBe(age);
    // j: another row, the selection goes
    await page.keyboard.press("j");
    await expect.poll(() => sel(page)).toBeUndefined();
  });
});

test("⌘O: picking a context that sets a namespace in the kubeconfig prefills it", async ({ page }) => {
  await ready(page);
  await page.keyboard.press("ControlOrMeta+O");
  const ns = page.getByRole("combobox", { name: "namespace" });
  await expect(ns).toHaveValue(""); // the current context (tape) sets none
  await pickContext(page, "tape-dev");
  await expect(ns).toHaveValue("prod");
  await pickContext(page, "tape-live");
  await expect(ns).toHaveValue("");
});

test("j/k move selection, enter shows the object in place, d toggles diff, esc back to the table", async ({ page }) => {
  await openTape(page);
  await page.keyboard.press("j");
  await page.keyboard.press("j");
  await page.keyboard.press("k");
  expect((await focused(page)).selected).toBe(1);
  const serverId = (await focused(page)).serverId;
  await page.keyboard.press("Enter");
  let s = await inspect(page);
  expect(s.overlays).toEqual([]);
  expect(s.focus).toBe("detail");
  // in the pane, not over the tab: the same pane, its table hidden under it
  expect(Object.keys(s.objects)).toEqual([s.focusedPane]);
  expect(s.objects[s.focusedPane]).toMatchObject({ split: false, view: "yaml" });
  const pane = page.locator(`section[data-pane="${s.focusedPane}"]`);
  await expect(pane.getByRole("region", { name: "object detail" })).toContainText("kind: Pod");
  // the table's grid and filter bar are hidden under it (not gone: back, it's as it was)
  const grid = pane.locator("canvas:not(.decorationsOverviewRuler)").first();
  await expect(grid).toBeHidden();
  await expect(pane.getByRole("textbox", { name: "filter" })).toBeHidden();
  await page.keyboard.press("d");
  await expect(page.getByRole("region", { name: "object detail" })).toContainText("diff");
  await page.keyboard.press("Escape");
  s = await inspect(page);
  expect(s.objects).toEqual({});
  expect(s.focus).toBe("table");
  expect((await focused(page)).selected).toBe(1);
  // the same table, not a new watch
  expect((await focused(page)).serverId).toBe(serverId);
  await expect(grid).toBeVisible();
});

test("back from an object opened over the table, the table is scrolled as it was", async ({ page }) => {
  // short enough that the tape's rows don't fit: the last row is scrolled to
  await page.setViewportSize({ width: 1400, height: 260 });
  await openTape(page, "e2e-static", 8);
  await page.keyboard.press("Shift+G");
  const pane = page.locator(`section[data-pane="${(await inspect(page)).focusedPane}"]`);
  const scroller = pane.locator(".dvn-scroller");
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  const top = await scroller.evaluate((el) => el.scrollTop);
  await page.keyboard.press("Enter");
  await expect(pane.getByRole("region", { name: "object detail" })).toContainText("kind:");
  await page.keyboard.press("Escape");
  await expect.poll(async () => Object.keys((await inspect(page)).objects)).toEqual([]);
  expect(await scroller.evaluate((el) => el.scrollTop)).toBe(top);
});

test("⏎ in place is a history step: Esc back to the table, ⌘→ forward to the object again", async ({ page }) => {
  await openTape(page);
  await page.keyboard.press("j");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("region", { name: "object detail" })).toContainText("kind: Pod");
  await expect(page.getByRole("button", { name: "back" })).toBeEnabled();
  // (⌘← is the start of the line in the YAML view, as in VS Code)
  await page.keyboard.press("Escape");
  await expect.poll(async () => Object.keys((await inspect(page)).objects)).toEqual([]);
  expect((await focused(page)).selected).toBe(1);
  await page.keyboard.press("ControlOrMeta+ArrowRight");
  await expect.poll(() => viewing(page)).toBe(true);
  await expect(page.getByRole("region", { name: "object detail" })).toContainText("kind: Pod");
});

test("⇧⏎ opens the object in a split to the right; esc closes it, focus back on its table", async ({ page }) => {
  await openTape(page);
  await page.keyboard.press("j");
  const table = (await inspect(page)).focusedPane;
  const serverId = (await focused(page)).serverId;
  await page.keyboard.press("Shift+Enter");
  let s = await inspect(page);
  const split = s.focusedPane;
  expect(split).not.toBe(table);
  expect(s.focus).toBe("detail");
  expect(s.objects[split]).toMatchObject({ split: true, from: table, follow: false, view: "yaml" });
  // side by side, on the table's watch (no second one)
  expect(s.tabs[s.activeTab]!.layout).toMatchObject({ type: "split", dir: "row" });
  expect(s.panes[split]!.serverId).toBe(serverId);
  const right = page.locator(`section[data-pane="${split}"]`);
  await expect(right.getByRole("region", { name: "object detail" })).toContainText("kind: Pod");
  // the table is still there, next to it
  await expect(page.locator(`section[data-pane="${table}"] canvas`).first()).toBeVisible();
  // a second one, to compare: back in the table (⌘⌥←), the next row, ⇧⏎ again
  await page.keyboard.press("ControlOrMeta+Alt+ArrowLeft");
  await expect.poll(async () => (await inspect(page)).focus).toBe("table");
  expect((await inspect(page)).focusedPane).toBe(table);
  await page.keyboard.press("j");
  await page.keyboard.press("Shift+Enter");
  await expect.poll(async () => Object.keys((await inspect(page)).objects).length).toBe(2);
  s = await inspect(page);
  expect(Object.keys(s.objects).sort()).toEqual([split, s.focusedPane].sort());
  // esc closes the newest split; the focus goes back to the table
  await page.keyboard.press("Escape");
  s = await inspect(page);
  expect(s.focusedPane).toBe(table);
  expect(s.focus).toBe("table");
  expect(Object.keys(s.objects)).toEqual([split]);
  expect(s.panes[table]!.serverId).toBe(serverId);
});

test("closing a split next to an object view gives the keys back to its viewer", async ({ page }) => {
  await openTape(page);
  await page.keyboard.press("Shift+Enter");
  const view = (await inspect(page)).focusedPane;
  await expect(page.locator(`section[data-pane="${view}"]`).getByRole("region", { name: "object detail" })).toContainText("kind: Pod");
  const inViewer = () => page.evaluate((id) => !!document.activeElement?.closest(`section[data-pane="${id}"] .monaco-editor`), view);
  await expect.poll(inViewer).toBe(true);
  // a split of the viewer pane (⌘D), closed again: the viewer has the keys, not just the border
  await page.keyboard.press("ControlOrMeta+D");
  await expect.poll(async () => (await inspect(page)).focusedPane).not.toBe(view);
  await page.keyboard.press("Control+D");
  await expect.poll(async () => (await inspect(page)).focusedPane).toBe(view);
  await expect.poll(inViewer).toBe(true);
  expect((await inspect(page)).focus).toBe("detail");
});

test("follow: off by default; on, the split shows the table's selected row; off, it stays", async ({ page }) => {
  await openTape(page);
  await afterTapeSteps(page);
  const table = (await inspect(page)).focusedPane;
  const rows = (await focused(page)).rows;
  await page.keyboard.press("Shift+Enter");
  const split = (await inspect(page)).focusedPane;
  const right = page.locator(`section[data-pane="${split}"]`);
  const view = right.getByRole("region", { name: "object detail" }).locator(".view-lines");
  await expect(view).toContainText(`name: ${rows[0]!.cells[1]}`);
  const follow = right.getByRole("checkbox", { name: "follow selection" });
  await expect(follow).not.toBeChecked();
  // the table's selection moves: a pinned split stays
  await page.keyboard.press("ControlOrMeta+Alt+ArrowLeft");
  await page.keyboard.press("j");
  await expect.poll(async () => (await inspect(page)).panes[table]!.selected).toBe(1);
  await expect(view).toContainText(`name: ${rows[0]!.cells[1]}`);
  // on: it shows the selected row, and follows it
  await follow.check();
  await expect(follow).toBeChecked();
  await expect(view).toContainText(`name: ${rows[1]!.cells[1]}`);
  await page.keyboard.press("ControlOrMeta+Alt+ArrowLeft");
  await page.keyboard.press("j");
  await expect(view).toContainText(`name: ${rows[2]!.cells[1]}`);
  expect((await inspect(page)).objects[split]).toMatchObject({ follow: true, key: rows[2]!.key });
  // off again: it stays on the object it shows
  await follow.uncheck();
  await page.keyboard.press("ControlOrMeta+Alt+ArrowLeft");
  await page.keyboard.press("k");
  await expect.poll(async () => (await inspect(page)).panes[table]!.selected).toBe(1);
  await expect(view).toContainText(`name: ${rows[2]!.cells[1]}`);
  // its table closed: it stays (its own hold on the watch), following can't be turned on
  await page.keyboard.press("Control+D");
  await expect.poll(async () => (await inspect(page)).focusedPane).toBe(split);
  await expect(view).toContainText(`name: ${rows[2]!.cells[1]}`);
  await expect(follow).toBeDisabled();
  await expect(follow).not.toBeChecked();
});

test("a held esc climbs out of a decoded value but stops at the top; a fresh press closes the split", async ({ page }) => {
  await openTape(page);
  await page.keyboard.press("Shift+Enter");
  const split = (await inspect(page)).focusedPane;
  // a held key: keydown with repeat set
  const held = () => page.evaluate(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", repeat: true, bubbles: true })));
  await held();
  await held();
  expect((await inspect(page)).objects[split]).toBeDefined();
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await inspect(page)).objects[split]).toBeUndefined();
});

test("? shows the cheat sheet with the live keymap, esc closes it", async ({ page }) => {
  await openTape(page);
  await page.keyboard.press("j");
  await page.keyboard.press("?");
  let s = await inspect(page);
  expect(s.overlays).toEqual(["help"]);
  expect(s.focus).toBe("help");
  const sheet = page.getByRole("dialog", { name: "keyboard shortcuts" });
  await expect(sheet).toContainText("split down");
  await expect(sheet).toContainText("⌘1–⌘9");
  await expect(sheet.getByText("exec shell")).toBeVisible();
  // longer than the window: it scrolls down, never sideways (two columns, not more to the right)
  const scroller = sheet.locator("[tabindex='-1']");
  const size = await scroller.evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth, sh: el.scrollHeight, ch: el.clientHeight }));
  expect(size.sw).toBeLessThanOrEqual(size.cw);
  expect(size.sh).toBeGreaterThan(size.ch);
  // ? toggles it back off, leaving the table as it was
  await page.keyboard.press("?");
  expect((await inspect(page)).overlays).toEqual([]);
  await page.keyboard.press("?");
  await page.keyboard.press("Escape");
  s = await inspect(page);
  expect(s.overlays).toEqual([]);
  expect(s.focus).toBe("table");
  expect((await focused(page)).selected).toBe(1);
});

test("cmd+f searches the cheat sheet; enter steps matches, esc closes find then the sheet", async ({ page }) => {
  await openTape(page);
  await page.keyboard.press("?");
  const sheet = page.getByRole("dialog", { name: "keyboard shortcuts" });
  await expect(sheet).toContainText("split down");
  // ⌘F opens the find box and focuses it
  await page.keyboard.press("ControlOrMeta+F");
  expect((await inspect(page)).focus).toBe("helpfind");
  const find = sheet.getByRole("textbox", { name: "find" });
  await expect(find).toBeFocused();
  // typing narrows to the matches (the match count shows how many)
  await page.keyboard.type("port-forward");
  await expect(sheet.getByLabel("matches")).toContainText("of");
  // the active match row is highlighted and scrolled into view
  await expect(sheet.getByText("port-forward…", { exact: true })).toBeVisible();
  // ⏎ steps to the next match, the count's position advances
  const first = await sheet.getByLabel("matches").textContent();
  await page.keyboard.press("Enter");
  expect(await sheet.getByLabel("matches").textContent()).not.toBe(first);
  // a section heading matches too: "time-travel" has no entry by that word, yet its rows are found
  await find.fill("time-travel");
  await expect(sheet.getByLabel("matches")).toContainText("of");
  await expect(sheet.getByRole("heading", { name: "time-travel" })).toBeVisible();
  // Esc closes the find but leaves the sheet open
  await page.keyboard.press("Escape");
  let s = await inspect(page);
  expect(s.focus).toBe("help");
  expect(s.overlays).toEqual(["help"]);
  await expect(find).toHaveCount(0);
  // Esc again closes the sheet
  await page.keyboard.press("Escape");
  s = await inspect(page);
  expect(s.overlays).toEqual([]);
  expect(s.focus).toBe("table");
});

test("the ? button at the right end of the tab bar toggles the cheat sheet", async ({ page }) => {
  await openTape(page);
  const button = page.getByRole("button", { name: "keyboard shortcuts" });
  await expect(button).toHaveAttribute("title", "keyboard shortcuts (?)");
  await button.click();
  const sheet = page.getByRole("dialog", { name: "keyboard shortcuts" });
  await expect(sheet).toContainText("split down");
  expect((await inspect(page)).focus).toBe("help");
  await button.click();
  await expect(sheet).toHaveCount(0);
  expect((await inspect(page)).overlays).toEqual([]);
});

test("? in the filter bar is typed, not a shortcut", async ({ page }) => {
  await openTape(page);
  await page.keyboard.press("/");
  await page.keyboard.type("?");
  await expect.poll(async () => (await focused(page)).spec.grep).toBe("?");
  expect((await inspect(page)).overlays).toEqual([]);
});

test("tabs: cmd+t opens, cmd+shift+] cycles; ARIA structure", async ({ page }) => {
  await openTape(page);
  await page.keyboard.press("ControlOrMeta+T");
  expect((await inspect(page)).activeTab).toBe(1);
  await page.keyboard.press("ControlOrMeta+Shift+BracketRight");
  expect((await inspect(page)).activeTab).toBe(0);
  await expect(page.getByRole("tablist")).toMatchAriaSnapshot(`
    - tablist:
      - tab "e2e-pods" [selected]
      - tab /pods/
      - button "new tab"
  `);
});

test("naming: double-click or cmd+shift+i names a tab, cmd+i or a double-click on the header a pane; esc undoes, empty clears", async ({ page }) => {
  await openTape(page);
  const tab = page.getByRole("tab", { selected: true });
  const tabField = page.getByRole("textbox", { name: "tab name" });
  // unnamed, the field starts with the title shown, selected; ⏎ untouched keeps the tab unnamed
  await page.keyboard.press("ControlOrMeta+Shift+I");
  await expect(tabField).toHaveValue("e2e-pods");
  expect(await tabField.evaluate((e: HTMLInputElement) => [e.selectionStart, e.selectionEnd])).toEqual([0, "e2e-pods".length]);
  await page.keyboard.press("Enter");
  expect((await inspect(page)).tabs[0]!.name).toBeUndefined();
  await tab.dblclick();
  await expect(tabField).toBeFocused();
  await page.keyboard.type("incident");
  await page.keyboard.press("Enter");
  await expect(tab).toHaveAccessibleName("incident");
  expect((await inspect(page)).focus).toBe("table");
  // esc puts the old name back
  await page.keyboard.press("ControlOrMeta+Shift+I");
  await page.keyboard.type("other");
  await expect(tabField).toHaveValue("other");
  await page.keyboard.press("Escape");
  await expect(tab).toHaveAccessibleName("incident");

  // the pane: its name shows in the header; the tab has its own name, so it stays
  await page.keyboard.press("ControlOrMeta+I");
  await page.keyboard.type("web pods");
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-pane=v1] header").getByLabel("pane name")).toHaveText("web pods");
  await expect(tab).toHaveAccessibleName("incident");
  // an empty tab name clears it: the tab shows the focused pane's name
  await tab.dblclick();
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Enter");
  await expect(tab).toHaveAccessibleName("web pods");

  // a double-click on the header's empty stretch renames the pane; typing goes to the field, not the table's keys
  const header = (await page.locator("[data-pane=v1] header").boundingBox())!;
  const filter = (await page.locator("[data-pane=v1]").getByRole("button", { name: "search", exact: true }).boundingBox())!;
  await page.mouse.dblclick(filter.x - 20, header.y + header.height / 2);
  await expect(page.getByRole("textbox", { name: "pane name" })).toBeFocused();
  await page.keyboard.type("dj");
  await page.keyboard.press("Enter");
  expect((await inspect(page)).panes.v1!.selected).toBe(0);
  await expect(page.locator("[data-pane=v1] header").getByLabel("pane name")).toHaveText("dj");
  // a split doesn't take the name along
  await page.keyboard.press("ControlOrMeta+D");
  await expect(page.locator("[data-pane=v2]")).toBeVisible();
  await expect(page.locator("[data-pane=v2] header").getByLabel("pane name")).toHaveCount(0);
});

test("dragging a tab moves it where the marker shows, and shows it; esc cancels; a click still just selects", async ({ page }) => {
  await openTape(page);
  await page.keyboard.press("ControlOrMeta+T");
  await page.keyboard.press("ControlOrMeta+T");
  const order = async () => (await inspect(page)).tabs.map((t) => t.id);
  const [a, b, c] = await order();
  // dx: from the tab's middle, in its widths (±0.45: its last or first tenth)
  const at = async (id: string, dx = 0) => {
    const r = (await page.locator(`[role=tablist] [data-tab=${id}]`).boundingBox())!;
    return { x: r.x + r.width / 2 + dx * r.width, y: r.y + r.height / 2 };
  };
  const drag = async (id: string, to: { x: number; y: number }, finish: () => Promise<void>) => {
    const from = await at(id);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 10, from.y, { steps: 2 });
    await page.mouse.move(to.x, to.y, { steps: 8 });
    await finish();
  };
  // the first tab to the last one's right end: a line there, the title at the pointer; the bar stays as it is meanwhile
  await drag(a!, await at(c!, 0.45), async () => {
    await expect(page.getByLabel("drop target")).toHaveAttribute("data-drop", "between");
    await expect(page.getByLabel("moving tab")).toHaveText("e2e-pods");
    expect(await order()).toEqual([a, b, c]);
    await page.mouse.up();
  });
  await expect(page.getByLabel("drop target")).toHaveCount(0);
  expect(await order()).toEqual([b, c, a]);
  expect((await inspect(page)).tabs[(await inspect(page)).activeTab]!.id).toBe(a); // released on it: it's the one shown
  // the shortcuts follow the order
  await expect(page.locator(`[role=tablist] [data-tab=${a}]`)).toHaveAttribute("aria-keyshortcuts", "Meta+3");

  // esc while dragging: nothing moves
  await drag(c!, await at(b!, -0.45), () => page.keyboard.press("Escape"));
  await expect(page.getByLabel("drop target")).toHaveCount(0);
  await page.mouse.up();
  expect(await order()).toEqual([b, c, a]);

  // a press without moving is a click: the tab is shown, nothing moves
  await page.locator(`[role=tablist] [data-tab=${b}]`).click();
  expect(await order()).toEqual([b, c, a]);
  expect((await inspect(page)).activeTab).toBe(0);
});

test("a tab's ✕ shows on hover at its left: clicking on the same spot closes tab after tab; splits ask first", async ({ page }) => {
  await openTape(page);
  await page.keyboard.press("ControlOrMeta+Shift+D"); // t1 holds two panes
  for (let i = 0; i < 3; i++) await page.keyboard.press("ControlOrMeta+T");
  const order = async () => (await inspect(page)).tabs.map((t) => t.id);
  const [t1, t2, t3, t4] = await order();
  const close = (id: string) => page.locator(`[role=tablist] :has(> [data-tab=${id}]) > button[aria-label^="close tab"]`);
  await expect(close(t2!)).toBeHidden();
  await page.locator(`[role=tablist] [data-tab=${t2}]`).hover();
  await expect(close(t2!)).toBeVisible();
  const r = (await close(t2!).boundingBox())!;
  const tab = (await page.locator(`[role=tablist] [data-tab=${t2}]`).boundingBox())!;
  expect(r.x - tab.x).toBeLessThan(tab.width / 3); // on the left
  // the pointer stays put: the next tab moves under it
  await page.mouse.click(r.x + r.width / 2, r.y + r.height / 2);
  expect(await order()).toEqual([t1, t3, t4]);
  await page.mouse.click(r.x + r.width / 2, r.y + r.height / 2);
  expect(await order()).toEqual([t1, t4]);
  // the tab with splits asks, as ⌘W does
  await page.locator(`[role=tablist] [data-tab=${t1}]`).hover();
  await close(t1!).click();
  await expect(page.getByRole("alertdialog", { name: "confirm close tab" })).toBeVisible();
  await page.keyboard.press("Enter");
  expect(await order()).toEqual([t4]);
});

test("more tabs than fit wrap into rows (same height each, full titles); the panes make room", async ({ page }) => {
  await page.setViewportSize({ width: 700, height: 600 });
  await openTape(page);
  const bar = page.getByRole("tablist");
  const one = (await bar.boundingBox())!.height;
  const tabs = page.getByRole("tab");
  const tabHeight = (await tabs.first().boundingBox())!.height;
  for (let i = 0; i < 7; i++) await page.keyboard.press("ControlOrMeta+T");
  await expect(tabs).toHaveCount(8);
  const rows = new Set(await Promise.all((await tabs.all()).map(async (t) => Math.round((await t.boundingBox())!.y))));
  expect(rows.size).toBeGreaterThan(1);
  for (const t of await tabs.all()) expect((await t.boundingBox())!.height).toBe(tabHeight); // not squeezed
  const barBox = (await bar.boundingBox())!;
  expect(barBox.height).toBeGreaterThan(one);
  // the pane area starts below the last row, nothing overlaps
  const area = (await page.locator(`[data-tab-area]:visible`).boundingBox())!;
  expect(area.y).toBeGreaterThanOrEqual(barBox.y + barBox.height);
  // dragging the last tab onto the first row's start puts it first
  const order = async () => (await inspect(page)).tabs.map((t) => t.id);
  const ids = await order();
  const last = (await tabs.last().boundingBox())!;
  const first = (await tabs.first().boundingBox())!;
  await page.mouse.move(last.x + last.width / 2, last.y + last.height / 2);
  await page.mouse.down();
  await page.mouse.move(last.x + last.width / 2 + 10, last.y + last.height / 2, { steps: 2 });
  await page.mouse.move(first.x + 5, first.y + first.height / 2, { steps: 10 });
  await page.mouse.up();
  expect(await order()).toEqual([ids.at(-1), ...ids.slice(0, -1)]);
});

test("switching tabs keeps each tab's live table", async ({ page }) => {
  await openTape(page);
  await page.keyboard.press("ControlOrMeta+T");
  await expect.poll(async () => (await focused(page)).status?.synced).toBe(true);
  await page.keyboard.press("ControlOrMeta+Shift+BracketLeft");
  await expect(page.getByRole("tab", { selected: true })).toHaveAccessibleName("e2e-pods");
  await expect.poll(async () => (await focused(page)).rows.length).toBe(3);
  await expect(page.getByRole("status", { name: "pane status" })).toContainText("3 shown / 3 objects");
});

test("splits fill the tab width and the split pane keeps its data", async ({ page }) => {
  await openTape(page);
  await page.keyboard.press("ControlOrMeta+Shift+D");
  await expect.poll(async () => (await inspect(page)).panes.v1?.rows.length).toBe(3);
  const main = (await page.locator("main").boundingBox())!;
  const panes = await Promise.all(["v1", "v2"].map(async (id) => (await page.locator(`[data-pane=${id}]`).boundingBox())!));
  const width = panes.reduce((w, b) => w + b.width, 0);
  expect(width).toBeGreaterThan(main.width - 8);
  expect(Math.abs(panes[0]!.width - panes[1]!.width)).toBeLessThan(2);
});

test("unknown resource shows an error in the pane", async ({ page }) => {
  await ready(page);
  await page.keyboard.press("ControlOrMeta+O");
  await page.getByRole("combobox", { name: "resource" }).fill("zzzz");
  await page.keyboard.press("Enter");
  await expect(page.locator("section[data-pane]").getByRole("alert")).toContainText("doesn't have a resource type");
});

test("cmd+opt+arrows move focus between tiles and stop at the edge", async ({ page }) => {
  await openTape(page);
  // v1 | (v2 / v3)
  await page.keyboard.press("ControlOrMeta+Shift+D");
  await page.keyboard.press("ControlOrMeta+D");
  const at = async () => (await inspect(page)).focusedPane;
  expect(await at()).toBe("v3");
  await page.keyboard.press("ControlOrMeta+Alt+ArrowUp");
  expect(await at()).toBe("v2");
  await page.keyboard.press("ControlOrMeta+Alt+ArrowLeft");
  expect(await at()).toBe("v1");
  await page.keyboard.press("ControlOrMeta+Alt+ArrowLeft"); // edge: stays
  expect(await at()).toBe("v1");
  await page.keyboard.press("ControlOrMeta+Alt+ArrowRight");
  expect(await at()).toBe("v2");
  await page.keyboard.press("ControlOrMeta+Alt+ArrowDown");
  expect(await at()).toBe("v3");
  await expect(page.locator("[data-pane=v3]")).toHaveClass(/border-accent/);
});

test("cmd+ctrl+arrows move the focused pane's divider, also in what dockview shows", async ({ page }) => {
  await openTape(page);
  // v1 | (v2 / v3), focus v3
  await page.keyboard.press("ControlOrMeta+Shift+D");
  await page.keyboard.press("ControlOrMeta+D");
  const box = async (id: string) => (await page.locator(`[data-pane=${id}]`).boundingBox())!;
  const w1 = (await box("v1")).width;
  const h3 = (await box("v3")).height;
  await page.keyboard.press("Control+Meta+ArrowLeft"); // v3's left divider: v1 shrinks
  await expect.poll(async () => (await box("v1")).width).toBeLessThan(w1 - 20);
  await page.keyboard.press("Control+Meta+ArrowUp"); // v3's divider above it: v3 grows
  await expect.poll(async () => (await box("v3")).height).toBeGreaterThan(h3 + 20);
  await page.keyboard.press("Control+Meta+ArrowDown"); // and back
  await expect.poll(async () => Math.abs((await box("v3")).height - h3)).toBeLessThan(3);
  expect((await inspect(page)).focusedPane).toBe("v3"); // the focus stays
});

test("opt+up / opt+down jump to the first / last row", async ({ page }) => {
  await openTape(page);
  await page.keyboard.press("Alt+ArrowDown");
  expect((await focused(page)).selected).toBe(2);
  await page.keyboard.press("Alt+ArrowUp");
  expect((await focused(page)).selected).toBe(0);
});

test.describe("ctrl+tab MRU tab switching", () => {
  /** Three tabs, used in order 1, 2, 3 (active): MRU = [3, 2, 1]. */
  async function threeTabs(page: Page) {
    await openTape(page);
    await page.keyboard.press("ControlOrMeta+T");
    await page.keyboard.press("ControlOrMeta+T");
    expect((await inspect(page)).activeTab).toBe(2);
  }
  const active = async (page: Page) => (await inspect(page)).activeTab;

  test("a quick tap flips between the two most recent tabs, without an overlay", async ({ page }) => {
    await threeTabs(page);
    await page.keyboard.press("Control+Tab");
    expect(await active(page)).toBe(1);
    await expect(page.getByRole("listbox", { name: "tab switcher" })).toBeHidden();
    await page.keyboard.press("Control+Tab");
    expect(await active(page)).toBe(2);
    // MRU, not positional: going back from 3 skips over nothing, 1 is now least recent
    await page.keyboard.press("ControlOrMeta+Shift+BracketLeft"); // tab 2 (positional cycle counts as use)
    await page.keyboard.press("ControlOrMeta+Shift+BracketLeft"); // tab 1
    await page.keyboard.press("Control+Tab");
    expect(await active(page)).toBe(1); // tab 2, the previously used one
  });

  test("holding ctrl shows the switcher; tab steps back, release commits", async ({ page }) => {
    await threeTabs(page);
    await page.keyboard.down("Control");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    const sw = page.getByRole("listbox", { name: "tab switcher" });
    await expect(sw).toBeVisible();
    await expect(sw.getByRole("option")).toHaveCount(3);
    await expect(sw.getByRole("option", { selected: true })).toContainText("⌘1"); // least recent = first tab
    expect(await active(page)).toBe(2); // nothing switched while browsing
    await page.keyboard.up("Control");
    await expect(sw).toBeHidden();
    expect(await active(page)).toBe(0);
    expect((await inspect(page)).focus).toBe("table");
  });

  test("ctrl+shift+tab goes the other way; esc cancels", async ({ page }) => {
    await threeTabs(page);
    await page.keyboard.down("Control");
    await page.keyboard.press("Shift+Tab");
    const sw = page.getByRole("listbox", { name: "tab switcher" });
    await expect(sw.getByRole("option", { selected: true })).toContainText("⌘1");
    await page.keyboard.press("Escape");
    await expect(sw).toBeHidden();
    await page.keyboard.up("Control");
    expect(await active(page)).toBe(2);
    expect((await inspect(page)).overlays).toEqual([]);
  });
});

test("cmd+1..9 jump to tabs (9 = last); tab headers show the shortcut", async ({ page }) => {
  await openTape(page);
  for (let i = 0; i < 3; i++) await page.keyboard.press("ControlOrMeta+T"); // 4 tabs
  const tabs = page.getByRole("tab");
  await expect(tabs.nth(0)).toHaveAttribute("aria-keyshortcuts", "Meta+1");
  await expect(tabs.nth(2)).toContainText("⌘3");
  await expect(tabs.nth(3)).toHaveAttribute("aria-keyshortcuts", "Meta+4");
  await page.keyboard.press("ControlOrMeta+1");
  expect((await inspect(page)).activeTab).toBe(0);
  await page.keyboard.press("ControlOrMeta+3");
  expect((await inspect(page)).activeTab).toBe(2);
  await page.keyboard.press("ControlOrMeta+9");
  expect((await inspect(page)).activeTab).toBe(3);
  await page.keyboard.press("ControlOrMeta+6"); // no 6th tab
  expect((await inspect(page)).activeTab).toBe(3);
  // the hint is decoration: accessible tab names stay the pane titles
  for (let i = 0; i < 4; i++) await expect(tabs.nth(i)).toHaveAccessibleName("e2e-pods");
});

test.describe("tab groups", () => {
  type Groups = { groups: Record<string, { name?: string }> };
  /** Whether each tab is in a group, in order. */
  const grouped = async (page: Page) => (await inspect(page)).tabs.map((t) => !!(t as { group?: string }).group);
  /** t1, then a group "incident" with the tab after it (and, more: another one). */
  async function withGroup(page: Page, more = false) {
    await openTape(page);
    await page.keyboard.press("ControlOrMeta+T");
    await page.keyboard.press("Alt+ControlOrMeta+G");
    await expect(page.getByRole("textbox", { name: "group name" })).toBeFocused();
    await page.keyboard.type("incident");
    await page.keyboard.press("Enter");
    if (more) await page.keyboard.press("ControlOrMeta+T");
    expect(await grouped(page)).toEqual(more ? [false, true, true] : [false, true]);
  }
  const setPosition = (page: Page, position: "top" | "left") =>
    page.evaluate((position) => {
      const kw = (window as unknown as { __kw: { config: { getState(): { config?: { config: object } } }; applyConfig(c: object): void } }).__kw;
      const c = kw.config.getState().config!;
      kw.applyConfig({ ...c, config: { ...c.config, tabs: { position } } });
    }, position);
  const center = async (l: Locator, dy = 0) => {
    const r = (await l.boundingBox())!;
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 + dy };
  };
  /** Presses on `from`, moves past the threshold, then to `to`. */
  async function drag(page: Page, from: Locator, to: { x: number; y: number }) {
    const a = await center(from);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(a.x + 8, a.y + 8, { steps: 2 });
    await page.mouse.move(to.x, to.y, { steps: 8 });
  }

  test("⌥⌘G groups the tab, named in place: a chip in the top bar, its tabs in a second row; ⌘T adds to it, ⌥⌘T not; ⌥⌘1–⌥⌘9 go to its tabs; ⌥⌘I names it; ⌥⌘W asks and closes it", async ({ page }) => {
    await withGroup(page);
    expect((await inspect(page)).focus).toBe("table");
    expect(Object.values(((await inspect(page)) as unknown as Groups).groups)).toMatchObject([{ name: "incident" }]);
    const chip = page.getByRole("button", { name: /^group incident/ });
    await expect(chip).toHaveAttribute("aria-current", "true");
    await expect(chip).toHaveAttribute("aria-keyshortcuts", "Meta+2");
    const row2 = page.locator("[data-tabbar=top] [data-row='2']");
    await expect(row2.getByRole("tab")).toHaveCount(1);
    // a new tab from a grouped one joins the group; its row grows, the panes make room
    await page.keyboard.press("ControlOrMeta+T");
    expect(await grouped(page)).toEqual([false, true, true]);
    await expect(row2.getByRole("tab")).toHaveCount(2);
    const area = (await page.locator("[data-tab-area]:visible").boundingBox())!;
    const bar = (await page.getByRole("tablist").boundingBox())!;
    expect(area.y).toBeGreaterThanOrEqual(bar.y + bar.height);
    // ⌥⌘1–⌥⌘9: the group's tabs, as its row shows; ⌥⌘9 the last
    await expect(row2.getByRole("tab").first()).toHaveAttribute("aria-keyshortcuts", "Alt+Meta+1");
    await page.keyboard.press("Alt+ControlOrMeta+1");
    expect((await inspect(page)).activeTab).toBe(1);
    await page.keyboard.press("Alt+ControlOrMeta+9");
    expect((await inspect(page)).activeTab).toBe(2);
    // ⌥⌘T from inside the group: a tab outside it, last
    await page.keyboard.press("Alt+ControlOrMeta+T");
    expect(await grouped(page)).toEqual([false, true, true, false]);
    expect((await inspect(page)).activeTab).toBe(3);
    await expect(row2).toHaveCount(0);
    await page.keyboard.press("Alt+ControlOrMeta+1"); // outside a group: nothing
    expect((await inspect(page)).activeTab).toBe(3);
    // ⌘1: the ungrouped tab, no second row; the chip counts its tabs, no ▸/▾; ⌘2: the group, at the tab used last there
    await page.keyboard.press("ControlOrMeta+1");
    await expect(row2).toHaveCount(0);
    await expect(chip).not.toHaveAttribute("aria-current", "true");
    await expect(chip.getByLabel("tabs in the group")).toHaveText("2");
    const frame = page.locator("[data-tabbar=top] [data-group-item]");
    await expect(frame.getByRole("button", { name: /(collapse|expand) group/ })).toHaveCount(0);
    const width = (await frame.boundingBox())!.width;
    await page.keyboard.press("ControlOrMeta+2");
    expect((await inspect(page)).activeTab).toBe(2);
    await expect(row2.getByRole("tab")).toHaveCount(2);
    expect((await frame.boundingBox())!.width).toBe(width); // entering the group doesn't change its chip
    // its ✕ (on hover) on the left, as a tab's
    await frame.hover();
    expect((await frame.getByRole("button", { name: "close group incident" }).boundingBox())!.x).toBeLessThan((await chip.boundingBox())!.x + 20);
    // a click on a row's tab shows it; a click on the chip, the tab used last
    await row2.getByRole("tab").first().click();
    expect((await inspect(page)).activeTab).toBe(1);
    await page.keyboard.press("ControlOrMeta+1");
    await chip.click();
    expect((await inspect(page)).activeTab).toBe(1);
    await expect(row2.getByRole("tab")).toHaveCount(2);
    // ⌥⌘I names the group, as a double-click does
    await page.keyboard.press("Alt+ControlOrMeta+I");
    await expect(page.getByRole("textbox", { name: "group name" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(chip).toBeVisible();
    // ⌥⌘W: asks, ⏎ closes both tabs, the group with them
    await page.keyboard.press("Alt+ControlOrMeta+W");
    await expect(page.getByRole("alertdialog", { name: "confirm close group" })).toContainText("Its 2 tabs close");
    await page.keyboard.press("Enter");
    expect(await grouped(page)).toEqual([false, false]);
    await expect(chip).toHaveCount(0);
  });

  test("⌥⌘[ / ⌥⌘] move the tab, into and out of a group at its edges; Ungroup keeps the tabs", async ({ page }) => {
    await withGroup(page);
    await page.keyboard.press("ControlOrMeta+1");
    const id = (await inspect(page)).tabs[0]!.id;
    const at = async () => (await inspect(page)).tabs.findIndex((t) => t.id === id);
    await page.keyboard.press("Alt+ControlOrMeta+BracketRight"); // next to the group: into it, in place
    expect(await grouped(page)).toEqual([true, true]);
    expect(await at()).toBe(0);
    await page.keyboard.press("Alt+ControlOrMeta+BracketRight");
    expect(await at()).toBe(1);
    await page.keyboard.press("Alt+ControlOrMeta+BracketRight"); // the group's last: out of it
    expect(await grouped(page)).toEqual([true, false]);
    expect(await at()).toBe(1);
    await page.keyboard.press("Alt+ControlOrMeta+BracketLeft");
    expect(await grouped(page)).toEqual([true, true]);
    await page.evaluate(() => (window as unknown as { __kw: { dispatch(c: string): void } }).__kw.dispatch("tab.ungroup"));
    expect(await grouped(page)).toEqual([false, false]);
    await expect(page.getByRole("button", { name: /^group / })).toHaveCount(0);
  });

  test("right-click on a tab or a group: its menu, acting on it (keys shown for the active one); Esc, a press elsewhere or another right-click closes it", async ({ page }) => {
    await withGroup(page, true);
    const first = page.locator("[data-tabbar=top] [data-tab]").first();
    const tabMenu = page.getByRole("menu", { name: /^tab / });
    await first.click({ button: "right" });
    await expect(tabMenu.getByRole("menuitem")).toHaveText(["rename tab…", "new tab", "new group", "close tab"]);
    expect((await inspect(page)).focus).toBe("menu");
    await page.keyboard.press("Escape");
    await expect(tabMenu).toHaveCount(0);
    expect((await inspect(page)).focus).toBe("table");
    await first.click({ button: "right" });
    const area = (await page.locator("[data-tab-area]:visible").boundingBox())!;
    await page.mouse.click(area.x + area.width / 2, area.y + area.height / 2);
    await expect(tabMenu).toHaveCount(0);
    // another right-click replaces it (the menu opens right of the pointer: the first tab stays clear)
    const chip = page.getByRole("button", { name: /^group incident/ });
    const groupMenu = page.getByRole("menu", { name: "group incident" });
    await chip.click({ button: "right" });
    await expect(groupMenu).toBeVisible();
    await first.click({ button: "right" });
    await expect(groupMenu).toHaveCount(0);
    await expect(tabMenu).toBeVisible();
    await page.keyboard.press("Escape");
    // the group holds the active tab: its keys show
    await chip.click({ button: "right" });
    await expect(groupMenu.getByRole("menuitem")).toHaveText([/^rename group…/, /^new tab in group/, /^ungroup/, /^close group/]);
    await expect(groupMenu.getByRole("menuitem", { name: /^rename group…/ })).toHaveAttribute("aria-keyshortcuts", "Alt+Meta+I");
    // j/k move, ⏎ runs: the second entry, a new tab in the group
    await page.keyboard.press("j");
    await page.keyboard.press("Enter");
    await expect(groupMenu).toHaveCount(0);
    expect(await grouped(page)).toEqual([false, true, true, true]);
    // the first tab's "close tab" closes it, not the active one
    const active = async () => (await inspect(page)).tabs[(await inspect(page)).activeTab]!.id;
    const was = await active();
    await first.click({ button: "right" });
    await tabMenu.getByRole("menuitem", { name: "close tab" }).click();
    expect(await grouped(page)).toEqual([true, true, true]);
    expect(await active()).toBe(was);
  });

  test("top bar: a tab dropped onto another's middle makes a group of the two; onto a group's chip it joins; beside the chip it leaves", async ({ page }) => {
    await openTape(page);
    await page.keyboard.press("ControlOrMeta+T");
    await page.keyboard.press("ControlOrMeta+T");
    const [a, b, c] = (await inspect(page)).tabs.map((t) => t.id);
    const tab = (id: string) => page.locator(`[data-tabbar=top] [data-tab="${id}"]`);
    const target = page.getByLabel("drop target");
    const moving = page.getByLabel("moving tab");
    // c onto b's middle: an outline around b; released, b and c are a group, its name field open
    await drag(page, tab(c!), await center(tab(b!)));
    await expect(target).toHaveAttribute("data-drop", "onto");
    await expect(moving).toContainText("new group");
    await page.mouse.up();
    await expect(page.getByRole("textbox", { name: "group name" })).toBeFocused();
    await page.keyboard.type("pair");
    await page.keyboard.press("Enter");
    expect((await inspect(page)).tabs.map((t) => t.id)).toEqual([a, b, c]);
    expect(await grouped(page)).toEqual([false, true, true]);
    // c onto b's middle in the group's row: groups don't nest, so a line beside b, no outline
    await drag(page, tab(c!), await center(tab(b!)));
    await expect(target).toHaveAttribute("data-drop", "between");
    await expect(moving).not.toContainText("→");
    await page.mouse.up();
    expect((await inspect(page)).tabs.map((t) => t.id)).toEqual([a, b, c]);
    expect(await grouped(page)).toEqual([false, true, true]);
    // a onto the group's chip: into it, last; it's shown
    const chip = page.locator("[data-tabbar=top] [data-group-item]");
    await drag(page, tab(a!), await center(chip));
    await expect(target).toHaveAttribute("data-drop", "onto");
    await expect(moving).toContainText("→ pair");
    await page.mouse.up();
    expect((await inspect(page)).tabs.map((t) => t.id)).toEqual([b, c, a]);
    expect(await grouped(page)).toEqual([true, true, true]);
    expect((await inspect(page)).activeTab).toBe(2);
    // from the group's row to the chip's right end: a line, then out of the group, after it
    const r = (await chip.boundingBox())!;
    await drag(page, tab(a!), { x: r.x + r.width - 3, y: r.y + r.height / 2 });
    await expect(target).toHaveAttribute("data-drop", "between");
    await page.mouse.up();
    expect(await grouped(page)).toEqual([true, true, false]);
    expect((await inspect(page)).tabs.map((t) => t.id)).toEqual([b, c, a]);
  });

  test("the only tab, in the only group, drags out of it: in the top bar to the +, in the side bar to its last row", async ({ page }) => {
    await openTape(page);
    await page.keyboard.press("Alt+ControlOrMeta+G");
    await page.keyboard.press("Enter");
    expect(await grouped(page)).toEqual([true]);
    const [a] = (await inspect(page)).tabs.map((t) => t.id);
    const target = page.getByLabel("drop target");
    // top bar: from the group's row up to the first row's +: a line before it; released, out of the group
    await drag(page, page.locator(`[data-tabbar=top] [data-tab="${a}"]`), await center(page.locator('[data-tabbar=top] [data-row="1"] > [data-new-tab=""]')));
    await expect(target).toHaveAttribute("data-drop", "between");
    await page.mouse.up();
    expect(await grouped(page)).toEqual([false]);
    // side bar: grouped again, to the last row (the end, in no group)
    await page.keyboard.press("Alt+ControlOrMeta+G");
    await page.keyboard.press("Enter");
    expect(await grouped(page)).toEqual([true]);
    await setPosition(page, "left");
    await drag(page, page.locator(`[data-tabbar=side] [data-tab="${a}"]`), await center(page.locator('[data-tabbar=side] [data-new-tab=""]')));
    await expect(target).toHaveAttribute("data-drop", "between");
    await page.mouse.up();
    expect(await grouped(page)).toEqual([false]);
  });

  test("side bar (tabs.position: left): a row per tab, a group's below its header; back to the top, live", async ({ page }) => {
    await withGroup(page, true);
    await setPosition(page, "left");
    const side = page.locator("[data-tabbar=side]");
    await expect(side).toBeVisible();
    await expect(page.locator("[data-tabbar=top]")).toHaveCount(0);
    const rows = side.locator("[data-tab], [data-group]");
    await expect(rows).toHaveCount(4);
    // top to bottom: the ungrouped tab, the header, its two tabs (indented)
    expect(await rows.evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.group ? "header" : "tab"))).toEqual(["tab", "header", "tab", "tab"]);
    const lefts = await rows.evaluateAll((els) => els.map((e) => e.querySelector("span")!.getBoundingClientRect().left));
    expect(lefts[2]).toBeGreaterThan(lefts[0]!);
    // the panes beside the bar, from the window's top
    const bar = (await side.boundingBox())!;
    const area = (await page.locator("[data-tab-area]:visible").boundingBox())!;
    expect(area.x).toBeGreaterThanOrEqual(bar.x + bar.width - 1);
    expect(area.y).toBeLessThan(10);
    // a row's ✕ at its right end
    const first = rows.first();
    await first.hover();
    const close = side.getByRole("button", { name: /^close tab / }).first();
    await expect(close).toBeVisible();
    const fb = (await first.boundingBox())!;
    expect((await close.boundingBox())!.x).toBeGreaterThan(fb.x + fb.width / 2);
    // the last row's + opens a tab outside any group, the group's own + one in the group (as in the top bar)
    await side.getByRole("button", { name: "new tab", exact: true }).click();
    expect(await grouped(page)).toEqual([false, true, true, false]);
    await side.getByRole("button", { name: "new tab in the group" }).click();
    expect(await grouped(page)).toEqual([false, true, true, true, false]);
    // no ▸/▾: a group's tabs are always listed
    await expect(side.getByRole("button", { name: /(collapse|expand) group/ })).toHaveCount(0);
    await expect(rows).toHaveCount(6);
    await setPosition(page, "top");
    await expect(side).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^group incident/ })).toBeVisible();
  });

  test("side bar: onto a group's header or its + a tab joins it, just below the header first in it, onto the last row out of it; Esc cancels; the edge resizes the bar", async ({ page }) => {
    await withGroup(page, true);
    await setPosition(page, "left");
    const side = page.locator("[data-tabbar=side]");
    const id = (await inspect(page)).tabs[0]!.id;
    const row = side.locator(`[data-tab="${id}"]`);
    const header = side.locator("[data-group]");
    const target = page.getByLabel("drop target");
    const order = async () => (await inspect(page)).tabs.map((t) => `${t.id === id ? "x" : "o"}${(t as { group?: string }).group ? "g" : ""}`);
    // onto the header: an outline around it; into the group, last
    await drag(page, row, await center(header));
    await expect(target).toHaveAttribute("data-drop", "onto");
    await expect(page.getByLabel("moving tab")).toContainText("→ incident");
    await page.mouse.up();
    expect(await order()).toEqual(["og", "og", "xg"]);
    // the last "new tab" row: a line above it; last, out of the group
    await drag(page, row, await center(side.getByRole("button", { name: "new tab", exact: true })));
    await expect(target).toHaveAttribute("data-drop", "between");
    await page.mouse.up();
    expect(await order()).toEqual(["og", "og", "x"]);
    // the header's bottom edge: first in the group
    const h = (await header.boundingBox())!;
    await drag(page, row, { x: h.x + h.width / 2, y: h.y + h.height - 2 });
    await page.mouse.up();
    expect(await order()).toEqual(["xg", "og", "og"]);
    // the group's own "new tab" row: last in the group
    await drag(page, row, await center(side.getByRole("button", { name: "new tab in the group" })));
    await page.mouse.up();
    expect(await order()).toEqual(["og", "og", "xg"]);
    // Esc while dragging: nothing moves
    await drag(page, row, await center(header));
    await page.keyboard.press("Escape");
    await expect(target).toHaveCount(0);
    await page.mouse.up();
    expect(await order()).toEqual(["og", "og", "xg"]);
    // the right edge: wider, remembered; a double-click: the default again
    const width = async () => (await side.boundingBox())!.width;
    const before = await width();
    const edge = side.getByRole("separator", { name: "resize the tab bar" });
    const e = await center(edge);
    await page.mouse.move(e.x, e.y);
    await page.mouse.down();
    await page.mouse.move(e.x + 80, e.y, { steps: 4 });
    await page.mouse.up();
    expect(Math.round(await width())).toBe(Math.round(before + 80));
    type Kw = { __kw: { bridge(): { tabsWidth(): Promise<number> } } };
    await expect.poll(() => page.evaluate(() => (window as unknown as Kw).__kw.bridge().tabsWidth())).toBe(Math.round(before + 80));
    await edge.dblclick();
    expect(Math.round(await width())).toBe(Math.round(before));
    await expect.poll(() => page.evaluate(() => (window as unknown as Kw).__kw.bridge().tabsWidth())).toBe(0);
  });
});

// ⌘O completion: data comes from the backend catalog (testdata/catalog.yaml),
// fetched after the first pane opened on the context.
test.describe("⌘O completion", () => {
  const options = (page: Page, field: string) => page.getByRole("listbox", { name: `${field} suggestions` }).getByRole("option");

  test("contexts complete fuzzy names with Tab, browse with arrows and close with Esc", async ({ page }) => {
    await ready(page);
    await page.keyboard.press("ControlOrMeta+O");
    const context = page.getByRole("combobox", { name: "context" });
    const resource = page.getByRole("combobox", { name: "resource" });
    const ns = page.getByRole("combobox", { name: "namespace" });
    await expect(resource).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(context).toBeFocused();
    await context.fill("tpdv");
    await expect(options(page, "context").first()).toHaveText("tape-dev");
    await expect(options(page, "context").first()).toHaveAttribute("aria-selected", "true");
    await context.press("Tab");
    await expect(context).toHaveValue("tape-dev");
    await expect(context).toBeFocused();
    await expect(ns).toHaveValue("prod");
    await context.press("Tab");
    await expect(resource).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await context.press("ArrowDown");
    await expect(options(page, "context").first()).toContainText("(current)");
    await expect(options(page, "context").filter({ hasText: /^tape-prod$/ })).toBeVisible();
    await context.press("Alt+ArrowDown");
    await expect(options(page, "context").last()).toHaveAttribute("aria-selected", "true");
    await context.press("Escape");
    await expect(options(page, "context")).toHaveCount(0);
    expect((await inspect(page)).overlays).toEqual(["open"]);
    await context.press("Escape");
    expect((await inspect(page)).overlays).toEqual([]);
  });

  test("Enter opens the completed context with its namespace; an unchanged context keeps an edited namespace", async ({ page }) => {
    await ready(page);
    await page.keyboard.press("ControlOrMeta+O");
    const context = page.getByRole("combobox", { name: "context" });
    await page.getByRole("combobox", { name: "resource" }).fill("e2e-static");
    await context.fill("tape-d");
    await expect(options(page, "context").first()).toHaveText("tape-dev");
    await context.press("Enter");
    await expect.poll(async () => (await focused(page)).spec).toMatchObject({ context: "tape-dev", namespace: "prod", resource: "e2e-static" });
    await page.keyboard.press("ControlOrMeta+O");
    await page.getByRole("combobox", { name: "namespace" }).fill("custom");
    await context.focus();
    await context.press("Enter");
    await expect.poll(async () => (await focused(page)).spec).toMatchObject({ context: "tape-dev", namespace: "custom" });
    // The current-context entry is also completable and clears the dev namespace.
    await page.keyboard.press("ControlOrMeta+O");
    await context.fill("current");
    await expect(options(page, "context").first()).toContainText("(current)");
    await context.press("Enter");
    await expect.poll(async () => (await focused(page)).spec).toMatchObject({ context: "", namespace: "" });
  });

  test("prefix completes, enter opens the completed resource", async ({ page }) => {
    await ready(page);
    await page.keyboard.press("ControlOrMeta+O");
    const resource = page.getByRole("combobox", { name: "resource" });
    await resource.fill("");
    await resource.pressSequentially("e2e");
    await expect(options(page, "resource").first()).toContainText("e2e-pods");
    await expect(options(page, "resource").first()).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Enter");
    await expect.poll(async () => {
      const p = await focused(page);
      return p.spec.resource === "e2e-pods" && p.status?.synced ? p.total : -1;
    }).toBe(3);
  });

  test("nonconsecutive matches keep the closest resource selected for Enter", async ({ page }) => {
    await ready(page);
    await page.keyboard.press("ControlOrMeta+O");
    const resource = page.getByRole("combobox", { name: "resource" });
    await resource.fill("e2e-p");
    await expect(options(page, "resource").first()).toContainText("e2e-pods");
    await expect(options(page, "resource").first()).toHaveAttribute("aria-selected", "true");
    await resource.pressSequentially("s");
    // Several resources match; the closer one stays selected.
    await expect(options(page, "resource")).toContainText(["e2e-pods", "e2e-deploys"]);
    await expect(options(page, "resource").first()).toContainText("e2e-pods");
    await expect(options(page, "resource").first()).toHaveAttribute("aria-selected", "true");
    await resource.press("Enter");
    await expect.poll(async () => {
      const p = await focused(page);
      return p.spec.resource === "e2e-pods" && p.status?.synced ? p.total : -1;
    }).toBe(3);
  });

  test("ranking, scope and ambiguous groups are shown", async ({ page }) => {
    await ready(page);
    await page.keyboard.press("ControlOrMeta+O");
    const resource = page.getByRole("combobox", { name: "resource" });
    await resource.fill("deploy");
    await expect(options(page, "resource").first()).toContainText("deployments");
    await expect(options(page, "resource").first()).toContainText("apps · namespaced · deploy");
    await resource.fill("machines");
    // same plural in two groups: both offered qualified, the group isn't repeated in the detail
    await expect(options(page, "resource")).toHaveCount(2);
    await expect(options(page, "resource").filter({ hasText: "machines.machine.sapcloud.io" })).toContainText("namespaced · mach");
    await expect(options(page, "resource").filter({ hasText: "machines.cluster.x-k8s.io" })).toHaveText(/^machines\.cluster\.x-k8s\.ionamespaced · ma$/);
  });

  test("tab completes and stays; esc closes the list, then the dialog", async ({ page }) => {
    await ready(page);
    await page.keyboard.press("ControlOrMeta+O");
    const resource = page.getByRole("combobox", { name: "resource" });
    await resource.fill("svc");
    // Tab only completes once the catalog has arrived and the list shows
    await expect(options(page, "resource").first()).toContainText("services");
    await page.keyboard.press("Tab");
    await expect(resource).toHaveValue("services");
    await expect(resource).toBeFocused();
    expect((await inspect(page)).overlays).toEqual(["open"]);
    await resource.fill("po");
    await expect(options(page, "resource").first()).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("listbox", { name: "resource suggestions" })).toBeHidden();
    expect((await inspect(page)).overlays).toEqual(["open"]);
    await page.keyboard.press("Escape");
    expect((await inspect(page)).overlays).toEqual([]);
  });

  test("arrow keys pick a namespace; cluster-scoped types hide it", async ({ page }) => {
    await ready(page);
    await page.keyboard.press("ControlOrMeta+O");
    const ns = page.getByRole("combobox", { name: "namespace" });
    await ns.fill("kube");
    await expect(options(page, "namespace")).toHaveText(["kube-public", "kube-system"]);
    // the best prefix match is preselected; one ↓ moves to the next
    await expect(options(page, "namespace").first()).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("ArrowDown");
    await expect(options(page, "namespace").nth(1)).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Tab");
    await expect(ns).toHaveValue("kube-system");
    await page.getByRole("combobox", { name: "resource" }).fill("nodes");
    await expect(ns).toBeHidden();
  });

  test("from a cluster-scoped type back to a namespaced one: the namespace last used is filled in", async ({ page }) => {
    await ready(page);
    const resource = page.getByRole("combobox", { name: "resource" });
    const ns = page.getByRole("combobox", { name: "namespace" });
    const shown = async () => {
      const p = await focused(page);
      return p.status?.synced ? `${p.spec.resource} -n ${(p.spec as { namespace?: string }).namespace ?? ""}` : "";
    };
    await page.keyboard.press("ControlOrMeta+O");
    await ns.fill("shop");
    await resource.fill("rel-pods");
    await page.keyboard.press("Enter");
    await expect.poll(shown).toBe("rel-pods -n shop");
    await page.keyboard.press("ControlOrMeta+O");
    await ns.fill("");
    await resource.fill("rel-nodes");
    await page.keyboard.press("Enter");
    await expect.poll(shown).toBe("rel-nodes -n ");
    await page.keyboard.press("ControlOrMeta+O");
    await expect(resource).toHaveValue("rel-nodes");
    await expect(ns).toBeHidden();
    await resource.fill("rel-pods");
    await expect(ns).toHaveValue("shop");
    await resource.press("Enter");
    await expect.poll(shown).toBe("rel-pods -n shop");
  });

  test("text without a match still submits as typed", async ({ page }) => {
    await ready(page);
    await page.keyboard.press("ControlOrMeta+O");
    const resource = page.getByRole("combobox", { name: "resource" });
    await resource.fill("po");
    await expect(options(page, "resource").first()).toContainText("pods");
    // No match even once the catalog has arrived: Enter submits the text unchanged.
    await resource.fill("zzzz");
    await expect(options(page, "resource")).toHaveCount(0);
    await page.keyboard.press("Enter");
    await expect(page.locator("section[data-pane]").getByRole("alert")).toContainText("doesn't have a resource type");
    expect((await focused(page)).spec.resource).toBe("zzzz");
  });

  test("fields open with their value selected, so typing replaces it", async ({ page }) => {
    await ready(page);
    await page.keyboard.press("ControlOrMeta+O");
    const resource = page.getByRole("combobox", { name: "resource" });
    await expect(resource).toHaveValue("pods");
    // no list until typing
    await expect(page.getByRole("listbox", { name: "resource suggestions" })).toBeHidden();
    await page.keyboard.type("svc");
    await expect(options(page, "resource").first()).toContainText("services");
    await expect(resource).toHaveValue("svc");
    // abandoned edits don't stick: reopening starts from the pane's spec, selected again
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    expect((await inspect(page)).overlays).toEqual([]);
    await page.keyboard.press("ControlOrMeta+O");
    await expect(resource).toHaveValue("pods");
    await page.keyboard.type("deploy");
    await expect(resource).toHaveValue("deploy");
  });

  test("↓ on an untouched field opens the full list for browsing", async ({ page }) => {
    await ready(page);
    await page.keyboard.press("ControlOrMeta+O");
    await page.keyboard.press("Tab"); // to namespace; still no list
    await expect(page.getByRole("listbox", { name: "namespace suggestions" })).toBeHidden();
    await page.keyboard.press("ArrowDown");
    await expect(options(page, "namespace").first()).toHaveText(/all namespaces/);
    await expect(options(page, "namespace").first()).toHaveAttribute("aria-selected", "true");
  });

  test("a cluster still loading lists its steps: login, connection, API groups with their share; done, it completes", async ({ page }) => {
    let answer: Record<string, unknown> | undefined;
    await page.routeWebSocket(/\/kw-ws$/, (ws) => {
      const server = ws.connectToServer();
      ws.onMessage((m) => {
        const request = JSON.parse(String(m));
        if (request.method === "Catalog" && answer) ws.send(JSON.stringify({ id: request.id, result: { context: request.args[0], resources: [], namespaces: [], loading: true, pending: ["resources", "namespaces"], gen: 1, ...answer } }));
        else server.send(m);
      });
    });
    await ready(page);
    const login = { step: "login", plugin: "kubectl-gardenlogin", host: "api.dev.example", loginMs: 2000 };
    answer = { progress: login };
    await page.keyboard.press("ControlOrMeta+O");
    const progress = page.getByRole("dialog", { name: "open source" }).getByRole("group", { name: "cluster progress" });
    const step = (key: string) => progress.locator(`[data-step=${key}]`);
    await expect(step("login")).toHaveText("logging in with kubectl-gardenlogin…2s");
    await expect(step("connect")).toHaveAttribute("data-state", "waiting");
    const resource = page.getByRole("combobox", { name: "resource" });
    const before = await resource.boundingBox();
    // progress moves on without a new generation of the lists
    answer = { progress: { ...login, loginMs: 9000 } };
    await expect(step("login")).toContainText("waiting for a login in your browser");
    answer = { progress: { ...login, step: "load", groups: 12, groupsTotal: 48 } };
    await expect(step("login")).toHaveAttribute("data-state", "done");
    await expect(step("connect")).toContainText("connected to api.dev.example");
    await expect(step("resources")).toContainText("25% (12/48) API groups");
    await expect(step("resources").getByRole("progressbar")).toHaveAttribute("aria-valuenow", "25");
    // the resource types complete while the namespaces are still to come
    answer = { gen: 2, pending: ["namespaces"], resources: [{ name: "gadgets", group: "", version: "v1", kind: "Gadget", namespaced: true }], progress: { step: "load" } };
    await expect(step("resources")).toHaveText("✓1 resource type");
    await resource.fill("gad");
    await expect(options(page, "resource").first()).toContainText("gadgets");
    answer = undefined;
    await expect(progress).toHaveCount(0);
    // the fields never moved
    expect(await resource.boundingBox()).toEqual(before);
  });

  test("a pane still opening its cluster says what it waits for", async ({ page }) => {
    let hold = false;
    let open = () => {};
    await page.routeWebSocket(/\/kw-ws$/, (ws) => {
      const server = ws.connectToServer();
      ws.onMessage((m) => {
        const request = JSON.parse(String(m));
        if (hold && request.method === "Open") open = () => server.send(m);
        else if (hold && request.method === "Catalog") {
          ws.send(JSON.stringify({ id: request.id, result: { context: request.args[0], resources: [], namespaces: [], loading: true, pending: ["resources", "namespaces"], gen: 1, progress: { step: "connect", host: "api.dev.example", connectMs: 3000 } } }));
        } else server.send(m);
      });
    });
    await ready(page);
    hold = true;
    await page.keyboard.press("ControlOrMeta+O");
    await page.getByRole("combobox", { name: "resource" }).fill("e2e-static");
    await page.keyboard.press("Enter");
    const progress = page.locator("section[data-pane]").getByRole("group", { name: "cluster progress" });
    await expect(progress.locator("[data-step=connect]")).toHaveText("connecting to api.dev.example…3s");
    hold = false;
    open();
    await expect.poll(async () => (await focused(page)).serverId).toBeTruthy();
    await expect(progress).toHaveCount(0);
  });

  test("ARIA structure of the completion list", async ({ page }) => {
    await ready(page);
    await page.keyboard.press("ControlOrMeta+O");
    await page.getByRole("combobox", { name: "resource" }).fill("crd");
    await expect(page.getByRole("dialog", { name: "open source" })).toMatchAriaSnapshot(`
      - combobox "resource" [expanded]: crd
      - listbox "resource suggestions":
        - option /customresourcedefinitions.*cluster · crd,crds/ [selected]
    `);
  });
});

test.describe("config (a copy of testdata/config)", () => {
  test("keybindings.yaml: cmd+k moves the selection down in the table", async ({ page }) => {
    await openTape(page);
    await page.keyboard.press("Meta+K");
    await page.keyboard.press("Meta+K");
    await expect.poll(async () => (await focused(page)).selected).toBe(2);
  });

  test("theme file overrides a token on the document; no config errors", async ({ page }) => {
    await ready(page);
    await expect
      .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--color-accent").trim()))
      .toBe("#3b8eea");
    const s = (await page.evaluate(() => (window as unknown as { __kw: { inspect(): { config: { errors: string[]; dir: string } } } }).__kw.inspect())).config;
    expect(s.errors).toEqual([]);
    expect(s.dir).toMatch(/\/config$/);
    await expect(page.getByRole("alert", { name: "config errors" })).toHaveCount(0);
  });

  test("a theme's style tokens: labels, corners and frames on the document, back to the default without them", async ({ page }) => {
    await openTape(page);
    type Kw = { __kw: { config: { getState(): { config: { theme: Record<string, string> } } }; applyConfig(c: object): void } };
    const apply = (theme: Record<string, string>) =>
      page.evaluate((t) => {
        const kw = (window as unknown as Kw).__kw;
        const c = kw.config.getState().config;
        kw.applyConfig({ ...c, theme: { ...c.theme, ...t } });
      }, theme);
    const look = () =>
      page.evaluate(() => {
        const root = document.documentElement;
        const tab = getComputedStyle(document.querySelector('[role="tab"][aria-selected="true"]')!);
        const pane = document.querySelector("section[data-pane][data-focused]")!;
        return {
          frame: root.getAttribute("data-kw-frame"),
          corners: root.getAttribute("data-kw-corners"),
          transform: tab.textTransform,
          radius: tab.borderTopLeftRadius,
          clip: tab.clipPath,
          brackets: getComputedStyle(pane, "::after").backgroundImage.includes("gradient"),
        };
      });
    await apply({ "label-case": "upper", corners: "chamfer", frame: "brackets", glow: "0.5" });
    await expect.poll(look).toMatchObject({ frame: "brackets", corners: "chamfer", transform: "uppercase", radius: "0px", brackets: true });
    expect((await look()).clip).toContain("polygon");
    await apply({ "label-case": "none", corners: "round", frame: "plain", glow: "0" });
    await expect.poll(look).toMatchObject({ frame: null, corners: null, transform: "none", radius: "6px", clip: "none", brackets: false });
  });

  // the file is the shared fixture: edits are dropped, and only its own text is saved back
  test("⌘, edits config.yaml: the reference beside it, problems while typing, ⌘S saves and applies", async ({ page }) => {
    await ready(page);
    await page.keyboard.press("ControlOrMeta+,");
    const dialog = page.getByRole("dialog", { name: "settings" });
    await expect(dialog).toContainText("/config/config.yaml");
    await expect.poll(async () => (await inspect(page)).overlays).toEqual(["config"]);
    const editor = dialog.locator("[data-editor=yaml]");
    await expect(editor.locator(".view-lines")).toContainText("theme: e2e");
    // an existing file has the reference beside it, every setting with its default
    const reference = dialog.getByRole("textbox", { name: "reference" });
    await expect(reference).toHaveCount(1);
    await expect(dialog).toContainText("every setting with its default");
    await expect(dialog).toContainText("⌘R hide the reference");
    // ⌘R toggles it from the editor, and the focus stays there
    await dialog.getByRole("textbox", { name: "config.yaml" }).focus();
    await page.keyboard.press("ControlOrMeta+r");
    await expect(reference).toHaveCount(0);
    await expect(dialog).toContainText("⌘R show the reference");
    await page.keyboard.press("ControlOrMeta+r");
    await expect(reference).toHaveCount(1);
    expect(await page.evaluate(() => !!document.activeElement?.closest("[data-editor]"))).toBe(true);
    // the reference hidden while it has the focus: the dialog takes it, Esc still closes
    await reference.focus();
    await page.keyboard.press("ControlOrMeta+r");
    await expect(reference).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+,");
    await expect(editor.locator(".view-lines")).toContainText("theme: e2e");
    await expect(reference).toHaveCount(1);

    // a typo shows while typing, as Go would load it
    const textarea = dialog.getByRole("textbox", { name: "config.yaml" });
    await textarea.focus();
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.insertText("\nbogus: 1");
    await expect(dialog).toContainText("edited");
    await expect(dialog.getByRole("alert", { name: "config problems" })).toContainText('unknown field "bogus"');
    // Esc on edits asks first, a second one drops them
    await page.keyboard.press("Escape");
    await expect(dialog).toContainText("esc again drops the edits");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect.poll(async () => (await inspect(page)).focus).toBe("table");

    // reopened, the file is as it was; ⌘S writes it back unchanged and applies it
    await page.keyboard.press("ControlOrMeta+,");
    await expect(editor.locator(".view-lines")).toContainText("theme: e2e");
    await expect(dialog.getByRole("alert", { name: "config problems" })).toHaveCount(0);
    await textarea.focus();
    await page.keyboard.press("ControlOrMeta+S");
    await expect(dialog).toContainText("saved and applied");
    await expect(page.getByRole("alert", { name: "config errors" })).toHaveCount(0);
    // saved: Esc closes at once
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  });

  test("settings color picker edits quoted YAML, supports undo and saves through ⌘S", async ({ page }) => {
    await ready(page);
    const original = 'contexts:\n  - {match: "*-dev", color: "#679ad1"} # keep this comment\n  - {match: "*-prod", color: prod}\n';
    type Kw = { __kw: { bridge(): Transport }; colorSaved?: string };
    // Keep the shared config fixture intact; check the exact text sent to SaveConfig.
    await page.evaluate((text) => {
      const w = window as unknown as Kw;
      const b = w.__kw.bridge();
      const read = b.configFile.bind(b);
      b.configFile = (file) => read(file).then((c) => ({ ...c, text }));
      b.saveConfig = async (_file, text) => {
        w.colorSaved = text;
        return b.config();
      };
    }, original);
    await page.keyboard.press("ControlOrMeta+,");
    const dialog = page.getByRole("dialog", { name: "settings" });
    const editor = dialog.locator("[data-editor=yaml]");
    const textarea = dialog.getByRole("textbox", { name: "config.yaml" });
    const swatch = editor.locator(".colorpicker-color-decoration");
    await expect(swatch).toHaveCount(1);
    await expect(swatch).toHaveCSS("background-color", "rgb(103, 154, 209)");
    // The reference remains read-only, without color controls.
    await expect(dialog.locator(".colorpicker-color-decoration")).toHaveCount(1);
    await swatch.click();
    const picker = editor.locator(".colorpicker-widget");
    await expect(picker).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(picker).toBeHidden();
    await expect(dialog).toBeVisible();
    await expect(dialog).not.toContainText("esc again drops the edits");
    await swatch.hover();
    await expect(picker).toBeVisible();
    await picker.locator(".saturation-wrap").click({ position: { x: 30, y: 30 } });
    const chosen = (await picker.locator(".picked-color-presentation").textContent())!;
    expect(chosen).toMatch(/^#[a-f0-9]{6}$/);
    expect(chosen).not.toBe("#679ad1");
    // Rendered text includes swatch spacing; the saved YAML below must remain exact.
    await expect(editor.locator(".view-lines")).toContainText(chosen);
    await expect(dialog).toContainText("edited");
    await textarea.focus();
    await page.keyboard.press("ControlOrMeta+Z");
    await expect(editor.locator(".view-lines")).toContainText("#679ad1");
    await expect(dialog.getByText("edited", { exact: true })).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+Shift+Z");
    await expect(editor.locator(".view-lines")).toContainText(chosen);
    await page.keyboard.press("ControlOrMeta+S");
    await expect(dialog).toContainText("saved and applied");
    expect(await page.evaluate(() => (window as unknown as Kw).colorSaved)).toBe(original.replace("#679ad1", chosen));
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  });

  test("⌘, resizes by its edges and corners, keeps the size when reopened, double-click restores it", async ({ page }) => {
    await ready(page);
    await page.keyboard.press("ControlOrMeta+,");
    const dialog = page.getByRole("dialog", { name: "settings" });
    await expect(dialog).toContainText("/config/config.yaml");
    const before = (await dialog.boundingBox())!;
    const drag = async (edge: string, dx: number, dy: number) => {
      const grip = (await dialog.locator(`[data-grip=${edge}]`).boundingBox())!;
      const x = grip.x + grip.width / 2;
      const y = grip.y + grip.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dx / 2, y + dy / 2);
      await page.mouse.move(x + dx, y + dy);
      await page.mouse.up();
    };
    // the bottom-right corner: the top-left stays put
    await drag("se", -200, -150);
    let box = (await dialog.boundingBox())!;
    expect(box.x).toBeCloseTo(before.x, 0);
    expect(box.y).toBeCloseTo(before.y, 0);
    expect(box.width).toBeCloseTo(before.width - 200, 0);
    expect(box.height).toBeCloseTo(before.height - 150, 0);
    // the left edge: the right one stays put
    await drag("w", 100, 0);
    box = (await dialog.boundingBox())!;
    expect(box.x).toBeCloseTo(before.x + 100, 0);
    expect(box.width).toBeCloseTo(before.width - 300, 0);
    // not smaller than its minimum
    await drag("e", -5000, 0);
    expect((await dialog.boundingBox())!.width).toBeCloseTo(480, 0);
    // reopened, it keeps the size
    const resized = (await dialog.boundingBox())!;
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+,");
    await expect(dialog).toContainText("/config/config.yaml");
    expect(await dialog.boundingBox()).toEqual(resized);
    // a double-click on a grip: the default size, centered
    await dialog.locator("[data-grip=s]").dblclick();
    expect(await dialog.boundingBox()).toEqual(before);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  });

  // Go asks the system (CoreText) whether the font is installed on load and save, not while typing (config_test.go);
  // the save here is stubbed to what Go's would return, so the shared fixture isn't written. The main banner waits behind the dialog.
  test("⌘, reports a font that isn't installed on save, not while typing; the main banner is hidden while the editor is open", async ({ page }) => {
    await ready(page);
    type Kw = { __kw: { bridge(): { saveConfig(f: string, t: string): Promise<unknown>; config(): Promise<{ errors: string[] }> }; config: { setState(s: object): void } } };
    // a problem of the saved config: the banner shows it, until the editor opens
    await page.evaluate(() => (window as unknown as Kw).__kw.config.setState({ errors: ["config.yaml: saved problem"], dismissed: false }));
    const banner = page.getByRole("alert", { name: "config errors" });
    await expect(banner).toContainText("saved problem");
    await page.keyboard.press("ControlOrMeta+,");
    const dialog = page.getByRole("dialog", { name: "settings" });
    await expect(dialog.locator("[data-editor=yaml] .view-lines")).toContainText("theme: e2e");
    await expect(banner).toHaveCount(0);
    // a save that writes nothing and comes back as Go's reload would: the font's problem among the file's
    await page.evaluate(() => {
      const b = (window as unknown as Kw).__kw.bridge();
      b.saveConfig = (_f, text) =>
        b.config().then((c) => ({ ...c, errors: text.includes("No Such Font") ? ['config.yaml: font.family: "No Such Font Anywhere" is not installed, using the default font'] : [] }));
    });
    const textarea = dialog.getByRole("textbox", { name: "config.yaml" });
    await textarea.focus();
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.insertText("\nfont: {family: No Such Font Anywhere}");
    const problems = dialog.getByRole("alert", { name: "config problems" });
    // while typing: nothing (the live check doesn't look fonts up)
    await expect(dialog).toContainText("edited");
    await page.waitForTimeout(600);
    await expect(problems).toHaveCount(0);
    // saved: the editor lists it (the banner stays hidden behind it)
    await page.keyboard.press("ControlOrMeta+S");
    await expect(dialog).toContainText("saved and applied, defaults used where there are problems");
    await expect(problems).toHaveText('font.family: "No Such Font Anywhere" is not installed, using the default font');
    await expect(banner).toHaveCount(0);
    // typing again clears it until the next save
    await page.keyboard.press("End");
    await page.keyboard.insertText(" ");
    await expect(dialog).toContainText("edited");
    await expect(problems).toHaveCount(0);
    // closed (the edit dropped): the banner is back
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(banner).toContainText("saved problem");
    await page.getByRole("button", { name: "dismiss" }).click();
  });

  // the file is the shared fixture: edits are dropped, and only its own text is saved back
  test("⌥⌘, edits keybindings.yaml: every default beside it, unknown commands while typing, ⌘S saves and applies", async ({ page }) => {
    await ready(page);
    await page.keyboard.press("ControlOrMeta+Alt+,");
    const dialog = page.getByRole("dialog", { name: "keyboard shortcuts" });
    await expect(dialog).toContainText("/config/keybindings.yaml");
    await expect.poll(async () => (await inspect(page)).overlays).toEqual(["config"]);
    const editor = dialog.locator("[data-editor=yaml]");
    await expect(editor.locator(".view-lines")).toContainText("row.down");
    // the reference: every default binding as an entry
    await expect(dialog.getByRole("textbox", { name: "reference" })).toHaveCount(1);
    await expect(dialog).toContainText("every default binding");

    // an unknown command shows while typing, numbered as in the file
    const textarea = dialog.getByRole("textbox", { name: "keybindings.yaml" });
    await textarea.focus();
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.insertText('\n- {key: "cmd+k", command: row.dwn}');
    await expect(dialog.getByRole("alert", { name: "config problems" })).toContainText('[1] (cmd+k): unknown command "row.dwn"');
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect.poll(async () => (await inspect(page)).focus).toBe("table");

    // reopened as it was; ⌘S writes it back unchanged and applies it
    await page.keyboard.press("ControlOrMeta+Alt+,");
    await expect(dialog.getByRole("alert", { name: "config problems" })).toHaveCount(0);
    await textarea.focus();
    await page.keyboard.press("ControlOrMeta+S");
    await expect(dialog).toContainText("saved and applied");
    await expect(page.getByRole("alert", { name: "config errors" })).toHaveCount(0);
    // outside the editor (whose keys are Monaco's): ⌘, doesn't switch files (edits would go unasked), ⌥⌘, again closes it
    await dialog.focus();
    await page.keyboard.press("ControlOrMeta+,");
    await expect(page.getByRole("dialog", { name: "settings" })).toHaveCount(0);
    await expect(dialog).toHaveCount(1);
    await page.keyboard.press("ControlOrMeta+Alt+,");
    await expect(dialog).toHaveCount(0);
  });
});

// config.yaml's font, applied as a reload would (the shared config.yaml keeps the default font)
test.describe("font (config.yaml font)", () => {
  type Font = { family?: string; size?: number; ligatures?: boolean };
  const setFont = (page: Page, font: Font | undefined, terminalFont?: Pick<Font, "family" | "size">) =>
    page.evaluate(({ font, terminalFont }) => {
      const kw = (window as unknown as { __kw: { config: { getState(): { config?: { config: { terminal?: object } } } }; applyConfig(c: object): void } }).__kw;
      const c = kw.config.getState().config!;
      kw.applyConfig({ ...c, config: { ...c.config, font, terminal: { ...c.config.terminal, font: terminalFont } } });
    }, { font, terminalFont });
  const applied = async (page: Page) => (await inspect(page) as unknown as { config: unknown }).config as { font: { family: string; size: number; ligatures: boolean }; errors: string[] };
  test.afterEach(async ({ page }) => setFont(page, undefined));

  test("the default: theme.css's stack (SF Mono, Menlo), 12px, no ligatures", async ({ page }) => {
    await ready(page);
    const f = (await applied(page)).font;
    expect(f.family).toContain("Menlo");
    expect(f.family).not.toContain("JetBrains");
    expect(f.size).toBe(12);
    expect(f.ligatures).toBe(false);
    expect(await page.evaluate(() => getComputedStyle(document.body).fontVariantLigatures)).toBe("none");
    expect(await page.evaluate(() => getComputedStyle(document.body).fontSize)).toBe("12px");
  });

  test("family, size and ligatures apply live to the DOM, the table, Monaco and terminals; the defaults stay behind the family", async ({ page }) => {
    await openTape(page);
    await setFont(page, { family: "Courier New", size: 16, ligatures: true });
    await expect.poll(async () => (await applied(page)).font.size).toBe(16);
    const f = (await applied(page)).font;
    expect(f.family).toMatch(/^"Courier New", .*Menlo/);
    expect(f.ligatures).toBe(true);
    // DOM: base size, smaller UI text follows it, ligatures from the setting
    const css = await page.evaluate(() => {
      const probe = document.createElement("span");
      probe.className = "text-small";
      document.body.append(probe);
      const small = getComputedStyle(probe).fontSize;
      probe.remove();
      const b = getComputedStyle(document.body);
      return { size: b.fontSize, family: b.fontFamily, ligatures: b.fontVariantLigatures, small };
    });
    expect(css).toEqual({ size: "16px", family: expect.stringContaining("Courier New"), ligatures: "normal", small: "15px" });
    // table: rows 16 + 10 px below a 16 + 12 px header (the row under a click is the one at that height)
    const rows = (await focused(page)).rows;
    const grid = page.locator("section[data-pane] canvas").first();
    const box = (await grid.boundingBox())!;
    await page.mouse.click(box.x + 60, box.y + 28 + 2 * 26 + 13);
    await expect.poll(async () => (await focused(page)).selected).toBe(2);
    await page.mouse.click(box.x + 60, box.y + 28 + 26 + 13);
    await expect.poll(async () => (await focused(page)).selected).toBe(1);
    expect(rows.length).toBeGreaterThan(2);
    // Monaco: an editor opened now, and one already open when the font changes again
    await page.keyboard.press("Enter");
    const viewer = page.locator('[data-viewer="single"] .monaco-editor');
    await expect(viewer).toBeVisible();
    const lines = viewer.locator(".view-lines");
    await expect.poll(() => lines.evaluate((el) => getComputedStyle(el).fontSize)).toBe("16px");
    expect(await lines.evaluate((el) => getComputedStyle(el).fontFamily)).toMatch(/^"Courier New", "SF Mono"/);
    await setFont(page, { size: 10 });
    await expect.poll(() => lines.evaluate((el) => getComputedStyle(el).fontSize)).toBe("10px");
    // Monaco appends its own fallbacks (Menlo, Monaco, "Courier New"): the configured stack leads
    expect(await lines.evaluate((el) => getComputedStyle(el).fontFamily)).toMatch(/^"SF Mono", ui-monospace, Menlo, monospace/);
    expect(await lines.evaluate((el) => getComputedStyle(el).fontFeatureSettings)).toContain('"liga" 0');
  });

  test("a terminal takes the font, also when it changes while it's open", async ({ page }) => {
    await openTape(page);
    await page.keyboard.press("Control+T");
    await expect.poll(async () => (await inspect(page)).focus).toBe("terminal");
    await expect.poll(() => terminalText(page)).toContain("local:tape$");
    const term = async () => {
      const s = await inspect(page);
      const id = (s.panes[s.focusedPane] as unknown as { term: { session: string } }).term.session;
      return (s as unknown as { terminals: Record<string, { fontSize: number; fontFamily: string }> }).terminals[id]!;
    };
    await expect.poll(async () => (await term()).fontSize).toBe(12);
    const rowHeight = async () => Object.values((await inspect(page)).terminals)[0]!.cellHeight;
    const before = await rowHeight();
    await setFont(page, { family: "Courier New", size: 18 });
    await expect.poll(async () => (await term()).fontSize).toBe(18);
    expect((await term()).fontFamily).toContain("Courier New");
    // the cells grew: a row of the screen is taller
    await expect.poll(rowHeight).toBeGreaterThan(before);
    await page.keyboard.press("Control+D");
  });

  for (const kind of ["shell", "logs"] as const) test(`${kind} output has its own font, inherits omitted fields, and refits live through reload and zoom`, async ({ page }) => {
    await openTape(page, kind === "shell" ? "e2e-pods" : "e2e-pod-logs");
    await setFont(page, { family: "Menlo", size: 12 }, { family: "Courier New", size: 18 });
    if (kind === "shell") {
      await page.keyboard.press("Control+T");
      await expect.poll(() => terminalText(page)).toContain("local:tape$");
    } else {
      await page.keyboard.press("g");
      await page.keyboard.press("l");
      const dialog = page.getByRole("dialog", { name: "logs" });
      await expect(dialog.getByRole("textbox", { name: "history" })).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(dialog).toBeHidden();
    }
    const output = async () => {
      const s = await inspect(page);
      return Object.values(kind === "shell" ? s.terminals : s.logs ?? {})[0];
    };
    await expect.poll(async () => (await output())?.fontSize).toBe(18);
    expect((await output())!.fontFamily).toMatch(/^"Courier New", .*Menlo/);
    await expect.poll(async () => (await output())?.screen).toContain(kind === "shell" ? "local:tape$" : "api-0 app ready");
    const canvas = await page.locator(`${kind === "shell" ? "[data-terminal]" : "[data-logview]"} canvas`).first().elementHandle();
    const beforeHeight = (await output())!.cellHeight;
    expect(await page.evaluate(() => getComputedStyle(document.body).fontSize)).toBe("12px");
    expect((await applied(page)).font.family).toMatch(/^"Menlo",/);

    // Family-only override inherits a changed app size; the canvas refits in place.
    await setFont(page, { family: "Menlo", size: 14 }, { family: "Courier New" });
    await expect.poll(async () => (await output())!.fontSize).toBe(14);
    await expect.poll(async () => (await output())!.cellHeight).toBeLessThan(beforeHeight);
    expect((await output())!.fontFamily).toContain("Courier New");

    // Even at the app's upper bound, zoom still updates shell/log output.
    await setFont(page, { family: "Menlo", size: 24 }, { size: 18 });
    await expect.poll(async () => (await output())!.fontFamily).toBe((await applied(page)).font.family);
    await page.keyboard.press("Meta+Equal");
    await expect.poll(async () => (await output())!.fontSize).toBe(19);
    expect((await applied(page)).font.size).toBe(24);
    await setFont(page, { family: "Menlo", size: 14 }, { size: 16 });
    await expect.poll(async () => (await output())!.fontSize).toBe(17);
    await page.keyboard.press("Meta+Digit0");
    await expect.poll(async () => (await output())!.fontSize).toBe(16);
    expect((await applied(page)).font.size).toBe(14);

    // Removing the override restores the app font without replacing the emulator.
    await setFont(page, { family: "Menlo", size: 14 });
    await expect.poll(async () => (await output())!.fontSize).toBe(14);
    expect((await output())!.fontFamily).toBe((await applied(page)).font.family);
    expect(await canvas!.evaluate((el) => el.isConnected)).toBe(true);
    expect((await output())!.screen).toContain(kind === "shell" ? "local:tape$" : "api-0 app ready");
    if (kind === "shell") await page.keyboard.press("Control+D");
  });

  test("⌘+ / ⌘- zoom every pane from font.size, within 8 … 24 px, a reload keeps the zoom, ⌘0 drops it", async ({ page }) => {
    await openTape(page);
    const size = async () => (await applied(page)).font.size;
    const body = () => page.evaluate(() => getComputedStyle(document.body).fontSize);
    await page.keyboard.press("Meta+Equal");
    await expect.poll(size).toBe(13);
    // ⌘+ as typed (⌘⇧=) zooms too
    await page.keyboard.press("Meta+Shift+Equal");
    await expect.poll(size).toBe(14);
    expect(await body()).toBe("14px");
    // the YAML editor takes the zoomed size, and follows a step while open
    await page.keyboard.press("Enter");
    const lines = page.locator('[data-viewer="single"] .monaco-editor .view-lines');
    await expect.poll(() => lines.evaluate((el) => getComputedStyle(el).fontSize)).toBe("14px");
    await page.keyboard.press("Meta+Minus");
    await expect.poll(() => lines.evaluate((el) => getComputedStyle(el).fontSize)).toBe("13px");
    // a reload with another font.size keeps the zoom on top of it
    await setFont(page, { size: 16 });
    await expect.poll(size).toBe(17);
    for (let i = 0; i < 10; i++) await page.keyboard.press("Meta+Equal");
    await expect.poll(size).toBe(24);
    // at the bound one step back is one px back
    await page.keyboard.press("Meta+Minus");
    await expect.poll(size).toBe(23);
    await page.keyboard.press("Meta+Digit0");
    await expect.poll(size).toBe(16);
    expect(await body()).toBe("16px");
  });
});

// Safety model (testdata/config/config.yaml): "tape-dev" is DEV (delete confirms),
// "tape-prod" is PROD and read-only, plain "tape" has no rule (delete still
// confirms). Go decides; the UI only shows decisions. Deletes persist in the
// shared backend, so each deleting test uses its own object (web-2, web-0)
// and the others check that nothing changed.
test.describe("safety model", () => {
  async function openStatic(page: Page, context = "") {
    await ready(page);
    await page.keyboard.press("ControlOrMeta+O");
    if (context) await pickContext(page, context);
    await page.getByRole("combobox", { name: "resource" }).fill("e2e-static");
    await page.keyboard.press("Enter");
    await expect.poll(async () => {
      const p = await focused(page);
      return p.spec.resource === "e2e-static" && p.status?.synced && p.rows.length > 0;
    }).toBe(true);
  }
  const pane = (page: Page) => page.locator("section[data-pane]").first();
  const marks = async (page: Page) => Object.fromEntries((await focused(page)).rows.map((r) => [r.key, r.mark ?? ""]));
  /** Selects a row by key (row order shifts as tests delete objects). */
  async function select(page: Page, key: string) {
    const rows = (await focused(page)).rows;
    await page.keyboard.press("g");
    for (let i = 0; i < rows.findIndex((r) => r.key === key); i++) await page.keyboard.press("j");
  }

  test("labeled context: badge on pane and tab; cmd+backspace confirms, esc cancels and restores focus", async ({ page }) => {
    await openStatic(page, "tape-dev");
    await expect(pane(page)).toHaveAttribute("data-context", "tape-dev");
    await expect(pane(page).getByLabel("context label")).toHaveText("DEV");
    await expect(pane(page).getByLabel("read-only")).toHaveCount(0);
    await expect(page.getByRole("tab", { selected: true })).toContainText("DEV · e2e-static");

    await select(page, "s-web-1"); // never deleted by any test
    const sel = (await focused(page)).selected;
    await page.keyboard.press("ControlOrMeta+Backspace");
    const dialog = page.getByRole("alertdialog", { name: "confirm delete" });
    await expect(dialog).toMatchAriaSnapshot(`
      - alertdialog "confirm delete":
        - heading "DEV delete?"
        - paragraph: on tape-dev
        - paragraph: e2e-static web-1 -n shop
        - group "delete options":
          - radiogroup "cascade":
            - radio "background" [checked]
            - radio "foreground"
            - radio "orphan"
          - checkbox "force"
          - checkbox "remove finalizers first"
        - button "delete"
        - text: ⏎ delete · esc cancel
    `);
    expect((await inspect(page)).focus).toBe("confirm");
    const before = await marks(page);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    expect((await inspect(page)).focus).toBe("table");
    expect((await focused(page)).selected).toBe(sel);
    expect(await marks(page)).toEqual(before);
  });

  test("delete options: cascade background by default, force, finalizers with a warning; fresh for every delete", async ({ page }) => {
    await openStatic(page);
    await select(page, "s-web-1"); // never deleted by any test
    await page.keyboard.press("ControlOrMeta+Backspace");
    const dialog = page.getByRole("alertdialog", { name: "confirm delete" });
    const options = dialog.getByRole("group", { name: "delete options" });
    const background = options.getByRole("radio", { name: "background" });
    const finalizers = options.getByRole("checkbox", { name: "remove finalizers first" });
    await expect(background).toBeChecked();
    await expect(options).toContainText("the object goes now, its dependents after it");
    await expect(options.getByRole("checkbox", { name: "force" })).not.toBeChecked();
    await expect(finalizers).not.toBeChecked();
    await expect(options).toContainText("⚠️ remove finalizers first");
    await expect(options).not.toContainText("cleanup is skipped");
    // Tab cycles within the dialog: delete button → cascade → force → finalizers → delete button, ⇧Tab back
    const button = dialog.getByRole("button", { name: "delete" });
    await expect(button).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(background).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(button).toBeFocused();
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press("Tab");
      await expect(dialog.locator(":focus")).toHaveCount(1);
    }
    await expect(button).toBeFocused();
    // arrows pick a cascade, space ticks a box
    await background.focus();
    await page.keyboard.press("ArrowRight");
    await expect(options.getByRole("radio", { name: "foreground" })).toBeChecked();
    await expect(options).toContainText("its dependents go first");
    await finalizers.focus();
    await page.keyboard.press("Space");
    await expect(finalizers).toBeChecked();
    await expect(options).toContainText("their controllers' cleanup is skipped");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    expect((await inspect(page)).focus).toBe("table");
    // the next delete starts from kubectl's defaults again
    await page.keyboard.press("ControlOrMeta+Backspace");
    await expect(background).toBeChecked();
    await expect(finalizers).not.toBeChecked();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  });

  test("confirmed delete: the watch shows the row as deleted", async ({ page }) => {
    await openStatic(page);
    await expect(pane(page).getByLabel("context label")).toHaveCount(0); // no rule for "tape"
    await select(page, "s-web-2");
    // the Delete key does the same as ⌘⌫
    await page.keyboard.press("Delete");
    await page.getByRole("alertdialog", { name: "confirm delete" }).waitFor();
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await marks(page))["s-web-2"]).toBe("deleted");
    await expect(pane(page).getByLabel("message")).toHaveText("deleted e2e-static/web-2");
    expect((await inspect(page)).focus).toBe("table");
  });

  test("strict context: delete needs the object name typed", async ({ page }) => {
    await openStatic(page, "tape-live");
    await select(page, "s-web-0");
    await page.keyboard.press("ControlOrMeta+Backspace");
    const dialog = page.getByRole("alertdialog", { name: "confirm delete" });
    const input = dialog.getByRole("textbox", { name: "type to confirm" });
    await expect(input).toBeFocused();
    await input.pressSequentially("web-");
    await page.keyboard.press("Enter"); // not yet: text doesn't match
    await expect(dialog).toBeVisible();
    await input.pressSequentially("0");
    await page.keyboard.press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect.poll(async () => (await marks(page))["s-web-0"]).toBe("deleted");
  });

  test("an error stays behind the status line's ⚠ once its message is gone: listed on a click, dismissed there", async ({ page }) => {
    await openStatic(page, "tape-prod");
    await page.clock.install();
    const status = pane(page).getByRole("status", { name: "pane status" });
    const past = status.getByRole("button", { name: /past error/ });
    await expect(past).toHaveCount(0);
    for (const n of [1, 2]) {
      await page.keyboard.press("ControlOrMeta+Backspace");
      await expect(past).toHaveText(`⚠︎ ${n}`);
    }
    await expect(status.getByLabel("message")).toContainText("read-only context");
    await page.clock.fastForward(6000);
    await expect(status.getByLabel("message")).toHaveCount(0);
    await past.click();
    const pop = page.getByRole("dialog", { name: "error detail" });
    const list = pop.getByRole("list", { name: "past errors" }).getByRole("listitem");
    await expect(list).toHaveText([/^\d\d:\d\d:\d\d.*read-only context/, /read-only context/]);
    // read, not dismissed: still there
    await page.keyboard.press("Escape");
    await expect(pop).toHaveCount(0);
    await expect(past).toHaveText("⚠︎ 2");
    await past.click();
    await list.first().getByRole("button", { name: "dismiss error" }).click();
    await expect(list).toHaveCount(1);
    await expect(past).toHaveText("⚠︎ 1");
    await pop.getByRole("button", { name: "dismiss all" }).click();
    await expect(pop).toHaveCount(0);
    await expect(past).toHaveCount(0);
    expect((await inspect(page)).focus).toBe("table");
  });

  test("read-only context: PROD + RO badges, delete is refused without a dialog", async ({ page }) => {
    await openStatic(page, "tape-prod");
    await expect(pane(page)).toHaveAttribute("data-context", "tape-prod");
    await expect(pane(page).getByLabel("context label")).toHaveText("PROD");
    await expect(pane(page).getByLabel("read-only")).toHaveText("RO");
    const before = await marks(page);
    await page.keyboard.press("ControlOrMeta+Backspace");
    await expect(pane(page).getByLabel("message")).toContainText("read-only context");
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    expect((await inspect(page)).overlays).toEqual([]);
    expect(await marks(page)).toEqual(before);
    // an error message is clickable: all of it, above the status line
    const msg = pane(page).getByRole("button", { name: "message" });
    await msg.click();
    const pop = page.getByRole("dialog", { name: "error detail" });
    await expect(pop.getByLabel("error text")).toContainText("read-only context");
    const [p, e] = [await pop.boundingBox(), await msg.boundingBox()];
    expect(p!.y + p!.height).toBeLessThanOrEqual(e!.y);
    await page.keyboard.press("Escape");
    await expect(pop).toHaveCount(0);
    // only the focused pane's frame has the rule's color (prod: #f14c4c); the others' stay plain, as without a rule;
    // all as thin as any pane's frame
    await page.keyboard.press("ControlOrMeta+D"); // split: the new (bottom) pane is focused
    const panes = page.locator("section[data-pane]");
    await expect(panes).toHaveCount(2);
    const red = "rgb(241, 76, 76)";
    await expect(panes.nth(1)).toHaveCSS("border-top-color", red);
    await expect(panes.nth(0)).not.toHaveCSS("border-top-color", red);
    await expect(panes.nth(0)).toHaveCSS("border-top-width", "1px");
    await expect(panes.nth(1)).toHaveCSS("border-top-width", "1px");
    await panes.nth(0).click();
    await expect(panes.nth(0)).toHaveCSS("border-top-color", red);
    await expect(panes.nth(1)).not.toHaveCSS("border-top-color", red);
  });
});

test.describe("dockview layout", () => {
  const sizesOf = async (page: Page) => ((await inspect(page)).tabs[0]!.layout as { sizes?: number[] }).sizes;

  for (const axis of ["row", "column"] as const) {
    for (const nested of [false, true]) {
      test("double-clicking a divider centers only its adjacent panes: " + axis + (nested ? " nested" : " flat"), async ({ page }) => {
        await openTape(page);
        const along = axis === "row" ? "ControlOrMeta+Shift+D" : "ControlOrMeta+D";
        const across = axis === "row" ? "ControlOrMeta+D" : "ControlOrMeta+Shift+D";
        // v1 | v2 | v3, or v1 / (v2 | v3 | v4); also transposed.
        if (nested) await page.keyboard.press(across);
        await page.keyboard.press(along);
        await page.keyboard.press(along);
        const count = nested ? 4 : 3;
        await expect(page.locator("section[data-pane]")).toHaveCount(count);
        const box = async (id: string) => (await page.locator('[data-pane="' + id + '"]').boundingBox())!;
        const beforeId = nested ? "v2" : "v1";
        const afterId = nested ? "v3" : "v2";
        const untouched = nested ? ["v1", "v4"] : ["v3"];
        const extent = axis === "row" ? "width" : "height";
        const position = axis === "row" ? "x" : "y";
        const sash = page.locator(".dv-split-view-container.dv-" + (axis === "row" ? "horizontal" : "vertical") + " > .dv-sash-container > .dv-sash").first();
        const b = (await sash.boundingBox())!;
        const x = b.x + b.width / 2;
        const y = b.y + b.height / 2;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + (axis === "row" ? 60 : 0), y + (axis === "column" ? 60 : 0), { steps: 5 });
        await page.mouse.up();
        const first = await box(beforeId);
        const second = await box(afterId);
        expect(Math.abs(first[extent] - second[extent])).toBeGreaterThan(50);
        const others = await Promise.all(untouched.map(box));
        const focus = (await inspect(page)).focusedPane;
        await sash.dblclick();
        // all of it retried: a tab switch lays the panes out again, equal sizes can come before the final positions
        const check = () =>
          expect(async () => {
            const a = await box(beforeId);
            const b = await box(afterId);
            expect(Math.abs(a[extent] - b[extent])).toBeLessThan(2);
            expect(Math.abs(a[position] - first[position])).toBeLessThan(2);
            expect(Math.abs(b[position] + b[extent] - second[position] - second[extent])).toBeLessThan(2);
            for (const [i, id] of untouched.entries()) {
              const after = await box(id);
              for (const k of ["x", "y", "width", "height"] as const) expect(Math.abs(after[k] - others[i]![k])).toBeLessThan(2);
            }
          }).toPass({ timeout: 5_000 });
        await check();
        expect((await inspect(page)).focusedPane).toBe(focus);
        const centered = (await inspect(page)).tabs[0]!.layout;
        await page.keyboard.press("ControlOrMeta+T");
        await page.keyboard.press("ControlOrMeta+1");
        await check();
        expect((await inspect(page)).tabs[0]!.layout).toEqual(centered);
        // A tiny drag can be below the store/dock comparison tolerance:
        // centering must still move the displayed divider.
        const seam = (await sash.boundingBox())!;
        const sx = seam.x + seam.width / 2;
        const sy = seam.y + seam.height / 2;
        await page.mouse.move(sx, sy);
        await page.mouse.down();
        await page.mouse.move(sx + (axis === "row" ? 3 : 0), sy + (axis === "column" ? 3 : 0), { steps: 2 });
        await page.mouse.up();
        expect(Math.abs((await box(beforeId))[extent] - (await box(afterId))[extent])).toBeGreaterThan(2);
        await sash.dblclick();
        await check();
      });

      test("closing a pane preserves nonadjacent panes: " + axis + (nested ? " nested" : " flat"), async ({ page }) => {
        await openTape(page);
        const along = axis === "row" ? "ControlOrMeta+Shift+D" : "ControlOrMeta+D";
        const across = axis === "row" ? "ControlOrMeta+D" : "ControlOrMeta+Shift+D";
        // v1 | v2 | v3, or v1 | (v2 / (v3 | v4)); also transposed.
        await page.keyboard.press(along);
        if (nested) await page.keyboard.press(across);
        await page.keyboard.press(along);
        const count = nested ? 4 : 3;
        await expect(page.locator("section[data-pane]")).toHaveCount(count);
        const box = async (id: string) => (await page.locator('[data-pane="' + id + '"]').boundingBox())!;
        const far = "v" + count;
        const before = await box(far);
        const neighbor = await box("v2");
        for (let i = 1; i < count; i++) await page.keyboard.press("ControlOrMeta+BracketLeft");
        expect((await inspect(page)).focusedPane).toBe("v1");
        await page.keyboard.press("Control+Shift+D");
        await expect(page.locator("[data-pane=v1]")).toHaveCount(0);
        await expect.poll(async () => {
          const after = await box(far);
          return Math.max(...(["x", "y", "width", "height"] as const).map((k) => Math.abs(after[k] - before[k])));
        }).toBeLessThan(2);
        const extent = axis === "row" ? "width" : "height";
        await expect.poll(async () => (await box("v2"))[extent]).toBeGreaterThan(neighbor[extent] + 50);
        expect(Object.keys((await inspect(page)).panes)).toHaveLength(count - 1);
      });
    }
  }

  test("dragging a divider resizes; the store keeps the weights and ⌘⌥-arrows follow the geometry", async ({ page }) => {
    await openTape(page);
    await page.keyboard.press("ControlOrMeta+Shift+D"); // v1 | v2
    const sash = page.locator(".dv-sash").first();
    const box = (await sash.boundingBox())!;
    const main = (await page.locator("main").boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(main.x + main.width * 0.25, box.y + box.height / 2, { steps: 8 });
    await page.mouse.up();
    await expect.poll(async () => ((await sizesOf(page))?.[0] ?? 1) < 0.35).toBe(true);
    const panes = page.locator("section[data-pane]");
    const [a, b] = [(await panes.nth(0).boundingBox())!, (await panes.nth(1).boundingBox())!];
    expect(a.width).toBeLessThan(b.width / 2);
    // focus is on v2 (the new split); ⌘⌥← goes to v1 and back
    await page.keyboard.press("ControlOrMeta+Alt+ArrowLeft");
    expect((await inspect(page)).focusedPane).toBe("v1");
    await page.keyboard.press("ControlOrMeta+Alt+ArrowRight");
    expect((await inspect(page)).focusedPane).toBe("v2");
  });

  test("a hovered divider takes the frame color of its panes: the focused one's when they differ, from either side", async ({ page }) => {
    await openTape(page);
    await page.keyboard.press("ControlOrMeta+Shift+D"); // v1 | v2, focus v2
    const panes = page.locator("main > div:not([hidden]) section[data-pane]");
    const frame = (i: number) => panes.nth(i).evaluate((el) => getComputedStyle(el).borderTopColor);
    const sash = page.locator("main > div:not([hidden]) .dv-sash").first();
    const hover = async () => {
      const b = (await sash.boundingBox())!;
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2 - 30);
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 2 });
    };
    // v2 (right) focused, v1 plain: v2's accent
    expect(await frame(0)).not.toBe(await frame(1));
    await hover();
    await expect(sash).toHaveCSS("background-color", await frame(1));
    // v1 (left) focused: its accent
    await page.keyboard.press("ControlOrMeta+BracketLeft");
    await page.mouse.move(10, 10);
    await hover();
    await expect(sash).toHaveCSS("background-color", await frame(0));
    // focus following the mouse: coming from the right focuses v2 on the way, and the divider follows
    await page.evaluate(() => {
      const c = (window as unknown as { __kw: { config: { setState(f: (s: { config?: { config: object } }) => object): void } } }).__kw.config;
      c.setState((s) => ({ config: { ...s.config!, config: { ...s.config!.config, focusFollowsMouse: true } } }));
    });
    const b = (await sash.boundingBox())!;
    await page.mouse.move(b.x + 200, b.y + b.height / 2, { steps: 4 });
    await expect.poll(async () => (await inspect(page)).focusedPane).toBe("v2");
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 8 });
    await expect(sash).toHaveCSS("background-color", await frame(1));
    await page.evaluate(() => {
      const c = (window as unknown as { __kw: { config: { setState(f: (s: { config?: { config: object } }) => object): void } } }).__kw.config;
      c.setState((s) => ({ config: { ...s.config!, config: { ...s.config!.config, focusFollowsMouse: false } } }));
    });
    await page.keyboard.press("ControlOrMeta+BracketLeft");
    // a third pane right of v2, focused: v1 | v2 both plain along their divider
    await page.keyboard.press("ControlOrMeta+BracketRight");
    await page.keyboard.press("ControlOrMeta+Shift+D");
    await expect(panes).toHaveCount(3);
    expect(await frame(0)).toBe(await frame(1));
    await page.mouse.move(10, 10);
    await hover();
    await expect(sash).toHaveCSS("background-color", await frame(0));
  });

  test("focusFollowsMouse: moving the mouse over a pane focuses it, not while a field or dialog has the focus", async ({ page }) => {
    await openTape(page);
    const setFollow = (on: boolean) =>
      page.evaluate((on) => {
        const c = (window as unknown as { __kw: { config: { setState(f: (s: { config?: { config: object } }) => object): void } } }).__kw.config;
        c.setState((s) => ({ config: { ...s.config!, config: { ...s.config!.config, focusFollowsMouse: on } } }));
      }, on);
    await page.keyboard.press("ControlOrMeta+Shift+D"); // v1 | v2, focus v2
    const panes = page.locator("main > div:not([hidden]) section[data-pane]");
    const center = async (i: number) => {
      const b = (await panes.nth(i).boundingBox())!;
      return [b.x + b.width / 2, b.y + b.height / 2] as const;
    };
    // off (the default): hovering does nothing
    await page.mouse.move(...(await center(0)), { steps: 4 });
    expect((await inspect(page)).focusedPane).toBe("v2");
    await setFollow(true);
    await page.mouse.move(...(await center(1)), { steps: 4 });
    await expect.poll(async () => (await inspect(page)).focusedPane).toBe("v2");
    await page.mouse.move(...(await center(0)), { steps: 4 });
    await expect.poll(async () => (await inspect(page)).focusedPane).toBe("v1");
    expect((await inspect(page)).focus).toBe("table");
    // the grep field keeps the focus while typing, the pointer elsewhere
    await page.keyboard.press("/");
    await expect.poll(async () => (await inspect(page)).focus).toBe("filter");
    await page.mouse.move(...(await center(1)), { steps: 4 });
    expect((await inspect(page)).focusedPane).toBe("v1");
    expect((await inspect(page)).focus).toBe("filter");
    await page.keyboard.press("Escape");
    await expect.poll(async () => (await inspect(page)).focus).toBe("table");
    // back in the table, the pointer resting over v2 changes nothing until it moves
    expect((await inspect(page)).focusedPane).toBe("v1");
    const [x, y] = await center(1);
    await page.mouse.move(x + 20, y, { steps: 4 });
    await expect.poll(async () => (await inspect(page)).focusedPane).toBe("v2");
    // a resting pointer under a new split doesn't take the focus from it
    await page.keyboard.press("ControlOrMeta+D"); // v2 over v3, focus v3
    await expect.poll(async () => (await inspect(page)).focusedPane).toBe("v3");
    await page.waitForTimeout(200);
    expect((await inspect(page)).focusedPane).toBe("v3");
    await setFollow(false);
  });

  test("a resized layout survives tab switches and further splits keep the other weights", async ({ page }) => {
    await openTape(page);
    await page.keyboard.press("ControlOrMeta+Shift+D");
    const sash = page.locator(".dv-sash").first();
    const box = (await sash.boundingBox())!;
    const main = (await page.locator("main").boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(main.x + main.width * 0.7, box.y + box.height / 2, { steps: 8 });
    await page.mouse.up();
    await expect.poll(async () => (await sizesOf(page))?.map((x) => Math.round(x * 10))).toEqual([7, 3]);
    const [w1, w2] = (await sizesOf(page))!;
    await page.keyboard.press("ControlOrMeta+T");
    await page.keyboard.press("ControlOrMeta+1");
    expect(await sizesOf(page)).toEqual([w1, w2]);
    const panes = page.locator("main > div:not([hidden]) section[data-pane]");
    await expect.poll(async () => Math.round(((await panes.nth(0).boundingBox())!.width / main.width) * 10)).toBe(7);
    // splitting v1 (focused via ⌘[) halves its share; v2 keeps its own (≈ 35 / 35 / 30)
    await page.keyboard.press("ControlOrMeta+BracketLeft");
    await page.keyboard.press("ControlOrMeta+Shift+D");
    await expect.poll(async () => (await sizesOf(page))?.length).toBe(3);
    // no waits between the keys above on purpose: a tab shown and split right away
    // must lay out in its real size (it once came back as equal thirds)
    const [a, b, c] = (await sizesOf(page))!;
    expect(Math.abs(a! - w1! / 2)).toBeLessThan(0.01);
    expect(Math.abs(b! - w1! / 2)).toBeLessThan(0.01);
    expect(Math.abs(c! - w2!)).toBeLessThan(0.01);
  });

  test("⌘⇧⏎ maximizes the focused pane; the others stay open behind it and come back", async ({ page }) => {
    await openTape(page);
    await page.keyboard.press("ControlOrMeta+Shift+D"); // v1 | v2, focus v2
    const layout = (await inspect(page)).tabs[0]!.layout;
    const main = (await page.locator("main").boundingBox())!;
    // dockview collapses a hidden pane to nothing rather than display:none: measure, as the user sees it
    const share = async (id: string) => {
      const b = await page.locator(`section[data-pane="${id}"]`).boundingBox();
      return Math.round(((b?.width ?? 0) * (b?.height ?? 0) * 10) / (main.width * main.height));
    };
    await page.keyboard.press("ControlOrMeta+Shift+Enter");
    const badge = page.getByRole("button", { name: "maximized pane" });
    await expect(badge).toHaveText("⤡1");
    await expect(badge).toHaveAttribute("title", /1 other pane hidden/);
    // it fills the tab: dashed, both bottom corners rounded (macOS: the window's curve; square in the browser, so the classes)
    const v2 = page.locator('section[data-pane="v2"]');
    await expect(v2).toHaveCSS("border-top-style", "dashed");
    await expect(v2).toHaveClass(/rounded-bl-/);
    await expect(v2).toHaveClass(/rounded-br-/);
    await expect.poll(() => share("v2")).toBe(10);
    await expect.poll(() => share("v1")).toBe(0);
    // still open: its pane (and watch) are there, the layout is unchanged
    const s = await inspect(page);
    expect(s.panes.v1?.serverId).toBeTruthy();
    expect(s.tabs[0]!.layout).toEqual(layout);
    // keys still go to the maximized pane's table
    expect(s.focus).toBe("table");
    // ⌘⇧⏎ again: both back, side by side
    await page.keyboard.press("ControlOrMeta+Shift+Enter");
    await expect(badge).toBeHidden();
    await expect(v2).toHaveCSS("border-top-style", "solid");
    await expect(v2).not.toHaveClass(/rounded-bl-/);
    await expect.poll(() => share("v1")).toBe(5);
    await expect.poll(() => share("v2")).toBe(5);
    // the badge un-maximizes too
    await page.keyboard.press("ControlOrMeta+Shift+Enter");
    await expect.poll(() => share("v1")).toBe(0);
    await badge.click();
    await expect.poll(() => share("v1")).toBe(5);
    expect((await inspect(page)).focusedPane).toBe("v2");
    // and so does moving focus to another pane
    await page.keyboard.press("ControlOrMeta+Shift+Enter");
    await expect.poll(() => share("v1")).toBe(0);
    await page.keyboard.press("ControlOrMeta+BracketLeft");
    await expect.poll(() => share("v1")).toBe(5);
    expect((await inspect(page)).focusedPane).toBe("v1");
    expect((await inspect(page)).tabs[0]!.layout).toEqual(layout);
  });

  test.describe("moving a pane by its grip", () => {
    const grip = (page: Page, id: string) => page.locator(`section[data-pane="${id}"]`).getByRole("button", { name: "move pane" });
    const center = async (page: Page, sel: string) => {
      const b = (await page.locator(sel).boundingBox())!;
      return { x: b.x + b.width / 2, y: b.y + b.height / 2, b };
    };
    /** Presses on the pane's grip (shown by moving over the pane first) and moves to (x, y). */
    const dragFrom = async (page: Page, id: string, x: number, y: number) => {
      const p = await center(page, `section[data-pane="${id}"]`);
      await page.mouse.move(p.x, p.y);
      await page.mouse.move(p.x + 5, p.y + 5);
      await expect(grip(page, id)).toHaveAttribute("data-shown", "true");
      const g = (await grip(page, id).boundingBox())!;
      await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
      await page.mouse.down();
      await page.mouse.move(x, y, { steps: 8 });
    };

    test("the grip shows while the mouse moves", async ({ page }) => {
      await openTape(page);
      await expect(grip(page, "v1")).toHaveCount(0); // the only pane there is: nowhere to go
      await page.keyboard.press("ControlOrMeta+Shift+D");
      await expect(grip(page, "v1")).not.toHaveAttribute("data-shown");
      const p = await center(page, 'section[data-pane="v1"]');
      await page.mouse.move(p.x, p.y);
      await page.mouse.move(p.x + 5, p.y);
      await expect(grip(page, "v1")).toHaveAttribute("data-shown", "true");
      await expect(grip(page, "v2")).not.toHaveAttribute("data-shown");
      // it goes again once the mouse rests
      await expect(grip(page, "v1")).not.toHaveAttribute("data-shown", { timeout: 3000 });
    });

    test("dropped on a side of another pane: it moves there with its data; esc cancels a drag", async ({ page }) => {
      await openTape(page);
      await page.keyboard.press("ControlOrMeta+Shift+D"); // v1 | v2
      await expect.poll(async () => !!(await inspect(page)).panes.v2?.serverId).toBe(true);
      const before = await inspect(page);
      // v2 onto the bottom half of v1: v1 / v2, stacked
      const v1 = await center(page, 'section[data-pane="v1"]');
      await dragFrom(page, "v2", v1.x, v1.b.y + v1.b.height * 0.85);
      await expect(page.getByLabel("drop target")).toBeVisible();
      await page.mouse.up();
      await expect(page.getByLabel("drop target")).toBeHidden();
      const s = await inspect(page);
      expect(s.tabs[0]!.layout).toEqual({ type: "split", dir: "column", children: [{ type: "pane", id: "v1" }, { type: "pane", id: "v2" }] });
      expect(s.focusedPane).toBe("v2");
      expect(s.panes.v2!.serverId).toBe(before.panes.v2!.serverId); // the same watch, not a new pane
      // esc mid-drag: nothing moves
      const top = await center(page, 'section[data-pane="v1"]');
      await dragFrom(page, "v2", top.b.x + top.b.width * 0.1, top.y);
      await page.keyboard.press("Escape");
      await page.mouse.up();
      expect((await inspect(page)).tabs[0]!.layout).toEqual(s.tabs[0]!.layout);
    });

    test("dropped on another tab's header it goes there; holding over it shows the tab to pick a pane; + makes a new tab", async ({ page }) => {
      await openTape(page);
      await page.keyboard.press("ControlOrMeta+Shift+D"); // t1: v1 | v2
      await page.keyboard.press("ControlOrMeta+T"); // t3: v3
      await page.keyboard.press("ControlOrMeta+1");
      await expect.poll(async () => !!(await inspect(page)).panes.v2?.serverId).toBe(true);
      const server = (await inspect(page)).panes.v2!.serverId;
      // onto the header of tab 2: its right edge
      const tab2 = await center(page, '[role="tab"] >> nth=1');
      await dragFrom(page, "v2", tab2.x, tab2.y);
      await page.mouse.up();
      let s = await inspect(page);
      expect(s.activeTab).toBe(1);
      expect(s.tabs[1]!.layout).toEqual({ type: "split", dir: "row", children: [{ type: "pane", id: "v3" }, { type: "pane", id: "v2" }] });
      expect(s.tabs[0]!.layout).toEqual({ type: "pane", id: "v1" });
      expect(s.panes.v2!.serverId).toBe(server);
      await expect(page.locator("section[data-pane]")).toHaveCount(3); // mounted once, in its new tab
      await expect(page.locator('main > div:not([hidden]) section[data-pane="v2"]')).toBeVisible();
      // back: v1 dragged over tab 2's header, held until it shows, then onto the top of v3
      await page.keyboard.press("ControlOrMeta+1");
      const t2 = await center(page, '[role="tab"] >> nth=1');
      await dragFrom(page, "v1", t2.x, t2.y);
      await expect.poll(async () => (await inspect(page)).activeTab).toBe(1);
      const v3 = await center(page, 'main > div:not([hidden]) section[data-pane="v3"]');
      await page.mouse.move(v3.x, v3.b.y + v3.b.height * 0.2, { steps: 8 });
      await page.mouse.up();
      s = await inspect(page);
      // tab 1 had nothing left and closed
      expect(s.tabs.map((t) => t.id)).toEqual(["t3"]);
      expect(s.tabs[0]!.layout).toEqual({
        type: "split",
        dir: "row",
        children: [{ type: "split", dir: "column", children: [{ type: "pane", id: "v1" }, { type: "pane", id: "v3" }] }, { type: "pane", id: "v2" }],
      });
      expect(s.focusedPane).toBe("v1");
      // onto +: a tab of its own
      const plus = await center(page, 'button[aria-label="new tab"]');
      await dragFrom(page, "v2", plus.x, plus.y);
      await page.mouse.up();
      s = await inspect(page);
      expect(s.tabs.length).toBe(2);
      expect(s.tabs[1]!.layout).toEqual({ type: "pane", id: "v2" });
      expect(s.activeTab).toBe(1);
      expect(s.panes.v2!.serverId).toBe(server);
    });
  });

  test("clicking a pane focuses it", async ({ page }) => {
    await openTape(page);
    await page.keyboard.press("ControlOrMeta+Shift+D");
    expect((await inspect(page)).focusedPane).toBe("v2");
    await page.locator('section[data-pane="v1"]').click({ position: { x: 40, y: 60 } });
    expect((await inspect(page)).focusedPane).toBe("v1");
  });
});

test.describe("detail view (Monaco)", () => {
  // e-api-1 restarts at t=2s, so it has a previous version to diff against.
  // Wait for the tape's last step (recreate at t=3s) so rows don't shift while navigating.
  async function openApi1(page: Page) {
    await openTape(page);
    await afterTapeSteps(page);
    const rows = (await focused(page)).rows;
    for (let i = 0; i < rows.findIndex((r) => r.key === "e-api-1"); i++) await page.keyboard.press("j");
    await page.keyboard.press("Enter");
    await expect(page.locator('[data-viewer="single"] .monaco-editor')).toBeVisible();
  }

  test("yaml in a read-only editor; d shows the Monaco diff of prev → current", async ({ page }) => {
    await openApi1(page);
    const dialog = page.getByRole("region", { name: "object detail" });
    await expect(dialog.locator(".view-lines")).toContainText("name: api-1");
    await page.keyboard.press("d");
    await expect(dialog.locator('[data-viewer="diff"] .monaco-diff-editor')).toBeVisible();
    // the restart added containerStatuses: an inserted line on the modified side
    await expect(dialog.locator('[data-viewer="diff"]').locator(".line-insert, .char-insert, .gutter-insert").first()).toBeAttached();
    await page.keyboard.press("d");
    await expect(dialog.locator('[data-viewer="single"]')).toBeVisible();
  });

  test("the YAML viewer's keys as in VS Code: ⌥←/⌥→ a word (⇧ selects), ⌘←/⌘→ start/end of line, ⌃←/⌃→ fold/unfold", async ({ page }) => {
    await openApi1(page);
    const view = page.getByRole("region", { name: "object detail" });
    const line = view.locator(".view-line", { hasText: "name: api-1" }).first();
    await line.click();
    const at = async () => (await inspect(page)).place!;
    const row = (await at()).line;
    const text = (await line.textContent())!.replace(/\u00a0/g, " ");
    const indent = text.length - text.trimStart().length;
    expect(indent).toBeGreaterThan(0);
    // as VS Code: the line's first non-blank, then its start
    await page.keyboard.press("Meta+ArrowLeft");
    expect(await at()).toMatchObject({ line: row, col: indent });
    await page.keyboard.press("Meta+ArrowLeft");
    expect(await at()).toMatchObject({ line: row, col: 0 });
    // still the YAML view: ⌘← isn't the history's back here
    await expect(view).toBeVisible();
    await page.keyboard.press("Meta+ArrowRight");
    expect(await at()).toMatchObject({ line: row, col: text.length });
    await page.keyboard.press("Meta+ArrowLeft");
    expect((await at()).col).toBe(indent);
    await page.keyboard.press("Alt+ArrowRight");
    expect((await at()).col).toBe(text.indexOf("name") + "name".length);
    // ":" is a word of its own, as in VS Code
    await page.keyboard.press("Alt+Shift+ArrowRight");
    await page.keyboard.press("Alt+Shift+ArrowRight");
    await expect.poll(async () => (await inspect(page)).selected).toBe(": api");
    // back a word, from the selection's end: the start of "api"
    await page.keyboard.press("Alt+ArrowLeft");
    expect((await at()).col).toBe(text.indexOf("api"));
    expect((await inspect(page)).selected).toBe("");

    // ⌃← folds the section at the cursor (its lines hidden), ⌃→ unfolds it
    await view.locator(".view-line", { hasText: /^metadata:/ }).click();
    await expect(view.locator(".view-lines")).toContainText("name: api-1");
    await page.keyboard.press("Control+ArrowLeft");
    await expect(view.locator(".view-lines")).not.toContainText("name: api-1");
    await page.keyboard.press("Control+ArrowRight");
    await expect(view.locator(".view-lines")).toContainText("name: api-1");
  });

  test("diff: ↑/↓ buttons and j/k step through the changes; the cursor starts on the first", async ({ page }) => {
    await openApi1(page);
    const dialog = page.getByRole("region", { name: "object detail" });
    await page.keyboard.press("d");
    const pos = dialog.getByRole("status", { name: "change position" });
    // two changes: the annotation (top) and the restart's containerStatuses (bottom)
    await expect(pos).toHaveText("1 / 2");
    await page.keyboard.press("j");
    await expect(pos).toHaveText("2 / 2");
    await page.keyboard.press("j"); // wraps around, like VS Code
    await expect(pos).toHaveText("1 / 2");
    await page.keyboard.press("k");
    await expect(pos).toHaveText("2 / 2");
    await dialog.getByRole("button", { name: "previous change" }).click();
    await expect(pos).toHaveText("1 / 2");
    await dialog.getByRole("button", { name: "next change" }).click();
    await expect(pos).toHaveText("2 / 2");
    expect((await inspect(page)).focus).toBe("detail"); // the buttons don't take the focus
    await page.keyboard.press("k"); // so the keys still work
    await expect(pos).toHaveText("1 / 2");
    // back in the yaml view there is no change navigation
    await page.keyboard.press("d");
    await expect(dialog.getByRole("button", { name: "next change" })).toHaveCount(0);
  });

  test("⌘F opens Monaco's find (not the pane filter); esc closes find, then the view", async ({ page }) => {
    await openApi1(page);
    await page.keyboard.press("ControlOrMeta+F");
    await expect(page.locator(".find-widget.visible")).toBeVisible();
    expect((await inspect(page)).focus).toBe("detail");
    // typed text stays in the field: d/y/w/j/k/r/= are not the detail view's keys there
    await page.keyboard.type("dywjkr=");
    await expect(page.locator(".find-widget.visible textarea").first()).toHaveValue("dywjkr=");
    expect(await viewing(page)).toBe(true); // still the yaml (d: diff), wrap untouched (w)
    await expect(page.locator('[data-viewer="single"]')).toHaveAttribute("data-wrap", "true");
    await page.keyboard.press("Escape");
    await expect(page.locator(".find-widget.visible")).toHaveCount(0);
    expect(await viewing(page)).toBe(true);
    await page.keyboard.press("Escape");
    expect((await inspect(page)).objects).toEqual({});
    expect((await inspect(page)).focus).toBe("table");
  });

  for (const diff of [false, true]) {
    test(`${diff ? "diff" : "yaml"}: live refresh keeps find focused; freeze holds the snapshot and resumes immediately`, async ({ page }) => {
      await page.clock.install();
      await openApi1(page);
      if (diff) {
        await page.keyboard.press("d");
        await expect(page.locator('[data-viewer="diff"] .monaco-diff-editor')).toBeVisible();
      }
      // Control successive replies without racing the tape's wall-clock steps.
      type RefreshWindow = {
        __kw: { bridge(): { object(...args: unknown[]): Promise<Detail> } };
        refreshVersion: number;
        refreshCalls: number;
        holdRefresh?: boolean;
        releaseRefresh?: () => void;
      };
      await page.evaluate(() => {
        const w = window as unknown as RefreshWindow;
        const b = w.__kw.bridge();
        const object = b.object.bind(b);
        w.refreshVersion = w.refreshCalls = 0;
        b.object = async (...args) => {
          w.refreshCalls++;
          const d = await object(...args);
          const text = (s: string) => s.replace("name: api-1", `name: api-1-refresh-${w.refreshVersion}`);
          const next = { ...d, yaml: text(d.yaml), curNorm: text(d.curNorm), prevNorm: d.prevNorm && text(d.prevNorm) };
          if (w.holdRefresh) await new Promise<void>((resolve) => { w.releaseRefresh = resolve; });
          return next;
        };
      });
      await page.keyboard.press("ControlOrMeta+F");
      const view = page.getByRole("region", { name: "object detail" });
      const find = view.locator(".find-widget.visible textarea").first();
      await find.fill("api-1");
      // Repeated actual text changes must leave both the input and its selection alone.
      await find.press("Home");
      await find.press("Shift+End");
      for (const version of [1, 2, 3]) {
        await page.evaluate((n) => { (window as unknown as RefreshWindow).refreshVersion = n; }, version);
        await page.clock.fastForward(2100);
        await expect(view.locator(".view-lines").last()).toContainText(`api-1-refresh-${version}`);
        await expect(find).toBeFocused();
        await expect(find).toHaveValue("api-1");
        expect(await find.evaluate((e: HTMLTextAreaElement) => [e.selectionStart, e.selectionEnd])).toEqual([0, 5]);
      }
      // Freeze also discards an already pending reply.
      await page.evaluate(() => {
        const w = window as unknown as RefreshWindow;
        w.refreshVersion = 4;
        w.holdRefresh = true;
      });
      await page.clock.fastForward(2100);
      await expect.poll(() => page.evaluate(() => !!(window as unknown as RefreshWindow).releaseRefresh)).toBe(true);
      const freeze = view.getByRole("button", { name: "freeze updates" });
      await expect(freeze).toHaveText("f: freeze");
      await freeze.click();
      await expect(freeze).toHaveAttribute("aria-pressed", "true");
      await expect(freeze).toHaveText("f: unfreeze");
      await expect(find).toBeFocused();
      const calls = await page.evaluate(() => {
        const w = window as unknown as RefreshWindow;
        w.holdRefresh = false;
        w.releaseRefresh!();
        return w.refreshCalls;
      });
      await page.clock.fastForward(6100);
      expect(await page.evaluate(() => (window as unknown as RefreshWindow).refreshCalls)).toBe(calls);
      await expect(view.locator(".view-lines").last()).toContainText("api-1-refresh-3");
      await freeze.click();
      await expect(freeze).toHaveAttribute("aria-pressed", "false");
      await expect(view.locator(".view-lines").last()).toContainText("api-1-refresh-4");
      await expect(find).toBeFocused();
      // Typing still goes to find, and Escape closes it without leaving the object.
      await page.keyboard.type("refresh");
      await expect(find).toHaveValue("refresh");
      await expect(freeze).toHaveText("f: freeze"); // f is text while finding
      await page.keyboard.press("Escape");
      await expect(view.locator(".find-widget.visible")).toHaveCount(0);
      expect(await viewing(page)).toBe(true);
      await page.keyboard.down("f");
      await expect(freeze).toHaveText("f: unfreeze");
      await page.keyboard.down("f"); // key repeat mustn't toggle it back
      await expect(freeze).toHaveAttribute("aria-pressed", "true");
      await page.keyboard.up("f");
      await page.keyboard.press("f");
      await expect(freeze).toHaveText("f: freeze");
      await page.keyboard.press("f");
      await page.keyboard.press("d");
      await expect(freeze).toHaveAttribute("aria-pressed", "true");
      await page.clock.fastForward(2100);
      await expect(view.locator(".view-lines").last()).toContainText("api-1-refresh-4");
      // Leaving the object clears the freeze for the next opening.
      await page.keyboard.press("Escape");
      await page.keyboard.press("Enter");
      await expect(freeze).toHaveAttribute("aria-pressed", "false");
    });
  }
});

// e2e-versions: deployment web scaled 1 → 2 (1s) → 3 (1.5s), then a new image (2s): four versions.
test("diff without recorded history: previous → current, no versions; record changes is off", async ({ page }) => {
  await openTape(page, "e2e-versions", 1);
  const record = page.getByRole("button", { name: "record changes" });
  await expect(record).toHaveAttribute("aria-pressed", "false");
  // after the scale-up to 3 (1.5s): the diff then has a previous version
  await expect.poll(async () => (await focused(page)).rows[0]?.cells, tapeSteps).toContain("3/3");
  await page.keyboard.press("Enter");
  await page.keyboard.press("d");
  const dialog = page.getByRole("region", { name: "object detail" });
  await expect(dialog.locator('[data-viewer="diff"] .monaco-diff-editor')).toBeVisible();
  await expect(dialog).toContainText("previous → current");
  await expect(dialog.getByRole("status", { name: "diff versions" })).toHaveCount(0);
  await page.keyboard.press("["); // nothing to step to
  expect(await viewing(page)).toBe(true);
});

test("diff versions: record changes (⇧R), then [ / ] step through it, the changed fields above the diff", async ({ page }) => {
  await openTape(page, "e2e-versions", 1);
  // before the tape's first change (1s): the current object is the first version
  await page.keyboard.press("Shift+R");
  const record = page.getByRole("button", { name: "record changes" });
  await expect(record).toHaveAttribute("aria-pressed", "true");
  await expect(record).toHaveText(/recording/);
  await page.keyboard.press("Enter");
  await expect(page.locator('[data-viewer="single"] .monaco-editor')).toBeVisible();
  const dialog = page.getByRole("region", { name: "object detail" });
  const versions = dialog.getByRole("status", { name: "diff versions" });
  const changed = dialog.getByRole("list", { name: "changed fields" });
  await page.keyboard.press("d");
  // the diff follows the newest version until the image change has come in
  await expect(versions).toContainText("v3", tapeSteps);
  // the header stays one line even when narrow, versions and change navigation in it (the key hints give way)
  await page.setViewportSize({ width: 900, height: 700 });
  const header = dialog.locator("> div").first();
  const lineHeight = async () => (await header.evaluate((el) => el.getBoundingClientRect().height)) / (await dialog.getByText("diff (normalized)").evaluate((el) => el.getBoundingClientRect().height));
  await expect.poll(lineHeight).toBeLessThan(1.8);
  await page.setViewportSize({ width: 1400, height: 800 }); // the config's
  await expect(versions).toContainText("v4 ");
  await expect(versions).toContainText("newest");
  await expect(changed).toHaveText('spec.template.spec.containers[name=app].image: "web:1" → "web:2"');
  await page.keyboard.press("[");
  await expect(versions).toContainText("v2");
  await expect(versions).toContainText("1 newer");
  await expect(changed).toHaveText("spec.replicas: 2 → 3");
  const diff = dialog.locator('[data-viewer="diff"]');
  await expect(diff.locator(".editor.original .view-lines")).toContainText("replicas: 2");
  await expect(diff.locator(".editor.modified .view-lines")).toContainText("replicas: 3");
  // quick presses add up (each steps from the version asked for, not the one loaded)
  await page.keyboard.press("[");
  await page.keyboard.press("[");
  // the oldest: nothing before it, and [ stops there
  await expect(versions).toHaveText(/^v1 \(\d+s ago\) · 3 newer$/);
  await expect(dialog).toContainText("version 1 is the oldest seen since watch start");
  await expect(dialog.getByRole("button", { name: "older version" })).toBeDisabled();
  await page.keyboard.press("[");
  expect(await viewing(page)).toBe(true);
  await expect(versions).toHaveText(/^v1 /);
  // the buttons don't take the focus; ] back to the newest
  await dialog.getByRole("button", { name: "newer version" }).click();
  await expect(changed).toHaveText("spec.replicas: 1 → 2");
  expect((await inspect(page)).focus).toBe("detail");
  await page.keyboard.press("]");
  await page.keyboard.press("]");
  await expect(versions).toContainText("newest");
  await expect(dialog.getByRole("button", { name: "newer version" })).toBeDisabled();
  // d leaves the diff; back in, it starts at the newest again
  await page.keyboard.press("[");
  await page.keyboard.press("d");
  await expect(versions).toHaveCount(0);
  await page.keyboard.press("d");
  await expect(versions).toContainText("newest");
  // stopped (the status line's button), the versions stay
  await page.keyboard.press("Escape");
  await record.click();
  await expect(record).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("Enter");
  await page.keyboard.press("d");
  await expect(versions).toContainText("newest");
  await page.keyboard.press("[");
  await expect(versions).toContainText("1 newer");
  // discarded, it's back to previous → current
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "discard recording" }).click();
  await expect(page.getByLabel("kept recording")).toHaveCount(0);
  await page.keyboard.press("Enter");
  await page.keyboard.press("d");
  await expect(dialog).toContainText("previous → current");
  await expect(versions).toHaveCount(0);
});

// e2e-secrets: a managed resource's brotli manifests (scaled 1 → 2 at 1s), a copy of them to write edits to, a TLS pair and a token.
// Each test opens its own namespace (its own watch, so the tape starts over), sorted by name.
test.describe("decode (⏎ in the YAML)", () => {
  async function openSecrets(page: Page, record = false) {
    await ready(page);
    await page.keyboard.press("ControlOrMeta+O");
    await page.getByRole("combobox", { name: "resource" }).fill("e2e-secrets");
    await page.getByRole("combobox", { name: "namespace" }).fill(`dec-${test.info().testId.slice(0, 8)}`);
    await page.getByRole("combobox", { name: "resource" }).press("Enter");
    if (record) {
      await expect.poll(async () => (await focused(page)).spec.resource === "e2e-secrets" && !!(await focused(page)).serverId).toBe(true);
      await page.keyboard.press("Shift+R");
    }
    await expect
      .poll(async () => {
        const p = await focused(page);
        return p.spec.resource === "e2e-secrets" && !!p.serverId && p.status?.synced ? p.total : -1;
      })
      .toBe(4);
  }
  /** Selects a row by name and opens its YAML. */
  async function yamlOf(page: Page, name: string) {
    const rows = (await focused(page)).rows;
    const i = rows.findIndex((r) => r.cells.includes(name));
    expect(i).toBeGreaterThanOrEqual(0);
    for (let n = 0; n < i; n++) await page.keyboard.press("j");
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("region", { name: "object detail" });
    await expect(dialog.locator(".view-lines")).toContainText(name);
    return dialog;
  }
  const decoded = (page: Page) => page.getByRole("region", { name: "decoded value" });
  // the object view's and the decoded value's cursor lines (0-based)
  const cursors = async (page: Page) => {
    const s = await inspect(page);
    return { detail: s.cursor, decode: s.decodeCursor };
  };
  const steps = (page: Page) => decoded(page).getByRole("group", { name: "decode steps" });
  // the pane's header: the object, then each decoded level's own path
  const crumbs = (page: Page) => page.getByRole("navigation", { name: "object path" });
  const status = (page: Page) => page.getByRole("status", { name: "object status" });

  test("a managed resource's brotli manifests, a kubeconfig in them (deeper), esc back up level by level", async ({ page }) => {
    await openSecrets(page);
    const dialog = await yamlOf(page, "managedresource-vpn");
    await expect(dialog).toContainText("⏎: decode");
    await dialog.locator(".view-line", { hasText: "data.yaml.br:" }).click();
    await page.keyboard.press("Enter");
    const dec = decoded(page);
    // in the object view's place, the field in its header's path
    await expect(crumbs(page)).toContainText('managedresource-vpn›data["data.yaml.br"]');
    await expect(dialog).toBeHidden();
    await expect(steps(page)).toHaveText(/base64→brotli→yaml· \d+(\.\d)? (B|KiB)/);
    await expect(dec.locator(".view-lines")).toContainText("name: vpn-shoot");
    expect((await inspect(page)).focus).toBe("detail");
    // deeper: the kubeconfig in the second document
    await dec.locator(".view-line", { hasText: "kubeconfig:" }).click();
    const kubeconfigLine = (await cursors(page)).decode;
    await page.keyboard.press("Enter");
    await expect(crumbs(page)).toContainText('managedresource-vpn›data["data.yaml.br"]›doc 2: data.kubeconfig');
    await expect(crumbs(page).getByRole("button", { name: "doc 2: data.kubeconfig" })).toHaveAttribute("title", 'data["data.yaml.br"] → doc 2: data.kubeconfig');
    await expect(dec.locator(".view-lines")).toContainText("server: https://api.shoot.example.com");
    await expect(dec).toContainText("esc: up");
    // a plain value has nothing to decode: it says so in the pane's status line, and stays (the cursor too)
    await dec.locator(".view-line", { hasText: "server:" }).click();
    const server = (await cursors(page)).decode;
    expect(server).toBeGreaterThan(0);
    await page.keyboard.press("Enter");
    await expect(status(page)).toContainText("is plain text: nothing to decode");
    await expect(crumbs(page)).toContainText("doc 2: data.kubeconfig");
    expect((await cursors(page)).decode).toBe(server);
    // esc: a level up (the cursor back on kubeconfig:), then back to the YAML, then to the table
    await page.keyboard.press("Escape");
    await expect(dec.locator(".view-lines")).toContainText("name: vpn-shoot");
    await expect(crumbs(page)).not.toContainText("data.kubeconfig");
    expect((await cursors(page)).decode).toBe(kubeconfigLine);
    await page.keyboard.press("Escape");
    await expect(dec).toHaveCount(0);
    await expect(dialog).toBeVisible();
    expect(await viewing(page)).toBe(true);
    // the object's keys work again, on its cursor (still on data.yaml.br: it stayed under the decoded value)
    await page.keyboard.press("Enter");
    await expect(steps(page)).toContainText("brotli");
    await page.keyboard.press("Escape");
    // nothing to decode on the first level: the YAML view says so, in its status line (the cursor stays)
    await dialog.locator(".view-line", { hasText: "kind: Secret" }).click();
    const kind = (await cursors(page)).detail;
    await page.keyboard.press("Enter");
    await expect(status(page)).toContainText("kind is plain text: nothing to decode");
    expect((await cursors(page)).detail).toBe(kind);
    expect(await viewing(page)).toBe(true);
    await page.keyboard.press("Escape");
    expect((await inspect(page)).objects).toEqual({});
    expect((await inspect(page)).focus).toBe("table");
  });

  test("⌘-click on a URL in the YAML opens it in the browser; a plain click only moves the cursor", async ({ page }) => {
    type W = { __opened: string[]; __kw: { bridge(): { openURL(u: string): Promise<void> } } };
    await openSecrets(page);
    const dialog = await yamlOf(page, "managedresource-vpn");
    await dialog.locator(".view-line", { hasText: "data.yaml.br:" }).click();
    await page.keyboard.press("Enter");
    const dec = decoded(page);
    await dec.locator(".view-line", { hasText: "kubeconfig:" }).click();
    await page.keyboard.press("Enter");
    const link = dec.locator(".view-line", { hasText: "server: https://api.shoot.example.com" }).locator(".detected-link").first();
    await expect(link).toBeVisible();
    await expect(link).toHaveCSS("text-decoration-style", "dashed");
    await page.evaluate(() => {
      const w = window as unknown as W;
      w.__opened = [];
      w.__kw.bridge().openURL = async (u) => void w.__opened.push(u);
    });
    const opened = () => page.evaluate(() => (window as unknown as W).__opened);
    // by the mouse: with ⌘ held, Monaco re-renders the link's span (the active link), detaching a locator's
    const box = (await link.boundingBox())!;
    await link.click();
    await page.keyboard.down("ControlOrMeta");
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.up();
    await page.keyboard.up("ControlOrMeta");
    await expect.poll(opened).toHaveLength(1);
    expect((await opened())[0]).toMatch(/^https:\/\/api\.shoot\.example\.com\/?$/);
    // still the decoded value: the webview didn't navigate
    await expect(dec.locator(".view-lines")).toContainText("server: https://api.shoot.example.com");
  });

  test.describe("editing decoded values (⌘E in the editor)", () => {
    const editor = (page: Page) => page.getByRole("region", { name: "edit object" });
    const levels = (page: Page) => page.getByRole("navigation", { name: "edit levels" });
    const shown = (page: Page) => editor(page).locator("[data-edit-level]:not(.hidden) .view-lines");
    const objectText = (page: Page) => editor(page).locator("[data-editor=yaml]").first().locator(".view-lines");
    const levelCount = async (page: Page) => {
      const s = await inspect(page);
      return s.objects[s.focusedPane]?.editLevels ?? -1;
    };
    /** Clicks the line of the shown editor (the top level's, else the object's) holding text. */
    async function clickLine(page: Page, text: string) {
      const n = await levelCount(page);
      const ed = n ? editor(page).locator(`[data-edit-level="${n}"]`) : editor(page).locator("[data-editor=yaml]").first();
      await ed.locator(".view-line", { hasText: text }).first().click();
    }
    /** Selects text in the shown editor (find) and types over it. */
    async function retype(page: Page, from: string, to: string) {
      await page.keyboard.press("ControlOrMeta+F");
      await page.keyboard.insertText(from);
      await page.keyboard.press("Escape");
      await expect(editor(page).locator(".find-widget.visible")).toHaveCount(0);
      await page.keyboard.type(to);
    }

    test("the editor wraps as the YAML view does; ⌃W there and w in the view toggle both", async ({ page }) => {
      await openSecrets(page);
      const dialog = await yamlOf(page, "managedresource-edit");
      const viewer = dialog.locator("[data-viewer]");
      await expect(viewer).toHaveAttribute("data-wrap", "true");
      await page.keyboard.press("e");
      const ed = editor(page).locator("[data-editor=yaml]").first();
      await expect(ed).toHaveAttribute("data-wrap", "true");
      await clickLine(page, "kind:");
      await page.keyboard.press("Control+W");
      await expect(ed).toHaveAttribute("data-wrap", "false");
      await expect(editor(page)).toContainText("⌃W: wrap");
      await expect(editor(page)).toContainText("⌘B: blame");
      // w is text in the editor
      await page.keyboard.press("Home");
      await page.keyboard.type("w");
      await expect(ed).toHaveAttribute("data-wrap", "false");
      await page.keyboard.press("Backspace");
      await page.keyboard.press("Escape");
      await expect(viewer).toHaveAttribute("data-wrap", "false");
      // and back in the view: w turns it on for both
      await page.keyboard.press("w");
      await expect(viewer).toHaveAttribute("data-wrap", "true");
      await page.keyboard.press("e");
      await expect(editor(page).locator("[data-editor=yaml]").first()).toHaveAttribute("data-wrap", "true");
    });

    test("a managed resource's kubeconfig two levels down: edited, esc encodes it back up, ⌘S previews and ⏎ writes it", async ({ page }) => {
      await openSecrets(page);
      const dialog = await yamlOf(page, "managedresource-edit");
      await page.keyboard.press("e");
      await expect(editor(page)).toContainText("Secret managedresource-edit");
      await clickLine(page, "data.yaml.br:");
      await page.keyboard.press("ControlOrMeta+E");
      await expect(levels(page)).toContainText('data["data.yaml.br"]');
      await expect(levels(page).getByLabel("edit chain")).toHaveText("base64 → brotli → yaml");
      await expect(shown(page)).toContainText("name: vpn-shoot");
      await expect.poll(() => levelCount(page)).toBe(1);
      expect((await inspect(page)).focus).toBe("edit");
      // deeper: doc 2's kubeconfig
      await clickLine(page, "kubeconfig:");
      await page.keyboard.press("ControlOrMeta+E");
      await expect(levels(page)).toContainText("doc 2: data.kubeconfig");
      await expect(shown(page)).toContainText("server: https://api.shoot.example.com");
      // a plain value can't go deeper: it says so, the level stays
      await clickLine(page, "server:");
      await page.keyboard.press("ControlOrMeta+E");
      await expect(page.getByRole("status", { name: "object status" })).toContainText("plain text");
      await expect.poll(() => levelCount(page)).toBe(2);
      await retype(page, "api.shoot.example.com", "api.new.example.com");
      await expect(shown(page)).toContainText("server: https://api.new.example.com");
      await expect(levels(page)).toContainText("changed");
      await expect(page.getByLabel("unsaved changes")).toBeVisible();
      // esc: up a level, the change encoded into the manifests (no "discard?" on the way)
      await page.keyboard.press("Escape");
      await expect.poll(() => levelCount(page)).toBe(1);
      await expect(levels(page)).toContainText("changed");
      await expect(shown(page)).toContainText("name: vpn-shoot");
      // ⌘S from a level: everything encoded into the object, then the server's dry run of it
      await page.keyboard.press("ControlOrMeta+S");
      await expect(editor(page)).toContainText("preview (server dry run");
      await expect.poll(() => levelCount(page)).toBe(0);
      const diff = editor(page).locator('[data-viewer="diff"]');
      await expect(diff).toContainText("data.yaml.br");
      await page.keyboard.press("Enter");
      await expect(editor(page)).toHaveCount(0);
      await expect(page.getByLabel("message").filter({ hasText: "edited" }).first()).toHaveText(/edited .*managedresource-edit/);
      // Saving returns to the object's YAML; another Enter would decode the restored cursor's field.
      // The object as written decodes to the edit.
      await expect(dialog).toBeVisible();
      await dialog.locator(".view-line", { hasText: "data.yaml.br:" }).click();
      await page.keyboard.press("Enter");
      await decoded(page).locator(".view-line", { hasText: "kubeconfig:" }).click();
      await page.keyboard.press("Enter");
      await expect(decoded(page).locator(".view-lines")).toContainText("server: https://api.new.example.com");
    });

    test("e in a decoded value opens the editor down to it; esc up keeps the change, ⌘Z there takes it back; a JWT can't be edited", async ({ page }) => {
      await openSecrets(page);
      const dialog = await yamlOf(page, "e2e-token");
      await dialog.locator(".view-line", { hasText: ".dockerconfigjson:" }).click();
      await page.keyboard.press("Enter");
      await expect(decoded(page).locator(".view-lines")).toContainText("registry.example.com");
      await expect(decoded(page)).toContainText("e: edit");
      // e: the editor, at the same value
      await page.keyboard.press("e");
      await expect(levels(page)).toContainText(".dockerconfigjson");
      await expect.poll(() => levelCount(page)).toBe(1);
      // one-line JSON: indented to edit
      await expect(shown(page)).toContainText('"registry.example.com": {');
      await retype(page, "registry.example.com", "registry.other.com");
      await page.keyboard.press("Escape");
      await expect.poll(() => levelCount(page)).toBe(0);
      await expect(objectText(page)).not.toContainText("eyJhdXRocyI6eyJyZWdpc3RyeS5leGFtcGxlLmNvbSI6");
      await expect(page.getByLabel("unsaved changes")).toBeVisible();
      // the encode is one edit in the object's editor: ⌘Z takes it back
      await page.keyboard.press("ControlOrMeta+Z");
      await expect(objectText(page)).toContainText("eyJhdXRocyI6eyJyZWdpc3RyeS5leGFtcGxlLmNvbSI6");
      await expect(page.getByLabel("unsaved changes")).toHaveCount(0);
      // a JWT: its signature would break
      await clickLine(page, "token:");
      await page.keyboard.press("ControlOrMeta+E");
      await expect(page.getByRole("status", { name: "object status" })).toContainText("JWT");
      await expect.poll(() => levelCount(page)).toBe(0);
      // a click on "object" in the header goes up from any level
      await clickLine(page, ".dockerconfigjson:");
      await page.keyboard.press("ControlOrMeta+E");
      await expect.poll(() => levelCount(page)).toBe(1);
      await levels(page).getByRole("button", { name: "object" }).click();
      await expect.poll(() => levelCount(page)).toBe(0);
    });
  });

  test("a click on the object in the header goes back up from any level; ⇧⏎ puts the decoded value in a split", async ({ page }) => {
    await openSecrets(page);
    const dialog = await yamlOf(page, "managedresource-vpn");
    await dialog.locator(".view-line", { hasText: "data.yaml.br:" }).click();
    await page.keyboard.press("Enter");
    await decoded(page).locator(".view-line", { hasText: "kubeconfig:" }).click();
    await page.keyboard.press("Enter");
    await expect(crumbs(page)).toContainText("doc 2: data.kubeconfig");
    // ⇧⏎: this level in a pane of its own, to compare; the one here stays
    const here = (await inspect(page)).focusedPane;
    await page.keyboard.press("Shift+Enter");
    const s = await inspect(page);
    expect(s.objects[s.focusedPane]).toMatchObject({ split: true, decoded: 2 });
    expect(s.objects[here]).toMatchObject({ split: false, decoded: 2 });
    await expect(page.locator(`section[data-pane="${s.focusedPane}"]`).getByRole("region", { name: "decoded value" }).locator(".view-lines")).toContainText("server: https://api.shoot.example.com");
    // back in the first: the object in its header, a click goes back to it from two levels down
    await page.keyboard.press("ControlOrMeta+Alt+ArrowLeft");
    await page.locator(`section[data-pane="${here}"]`).getByRole("navigation", { name: "object path" }).getByRole("button", { name: "managedresource-vpn" }).click();
    await expect.poll(async () => (await inspect(page)).objects[here]?.decoded).toBe(0);
    await expect(page.locator(`section[data-pane="${here}"]`).getByRole("region", { name: "object detail" })).toBeVisible();
  });

  test("a click on a step leaves it out (the raw brotli bytes as a hex dump); ↺ detects again", async ({ page }) => {
    await openSecrets(page);
    const dialog = await yamlOf(page, "managedresource-vpn");
    await dialog.locator(".view-line", { hasText: "data.yaml.br:" }).click();
    await page.keyboard.press("Enter");
    await expect(steps(page)).toContainText("brotli");
    await steps(page).getByRole("button", { name: "brotli" }).click();
    await expect(steps(page)).toHaveText(/^base64→binary/);
    await expect(decoded(page).locator(".view-lines")).toContainText("# binary,");
    await steps(page).getByRole("button", { name: "↺ auto" }).click();
    await expect(steps(page)).toHaveText(/^base64→brotli→yaml/);
    // the rendering: off shows the decoded text as it is
    await steps(page).getByRole("button", { name: "yaml" }).click();
    await expect(steps(page)).toHaveText(/^base64→brotli→text/);
  });

  test("a TLS key: matches its certificate; the certificate's details", async ({ page }) => {
    await openSecrets(page);
    const dialog = await yamlOf(page, "api-tls");
    await dialog.locator(".view-line", { hasText: "tls.key:" }).click();
    await page.keyboard.press("Enter");
    const view = decoded(page).locator(".view-lines");
    await expect(view).toContainText("type: private key");
    await expect(view).toContainText("key: ECDSA P-256");
    await expect(view).toContainText('- "tls.crt (api.e2e.example.com)"');
    await page.keyboard.press("Escape");
    await dialog.locator(".view-line", { hasText: "tls.crt:" }).click();
    await page.keyboard.press("Enter");
    await expect(view).toContainText('subject: "CN=api.e2e.example.com"');
    await expect(view).toContainText("notAfter: 2036-01-01T00:00:00Z");
    await expect(steps(page)).toHaveText(/^base64→pem/);
    // the PEM text itself: the rendering off
    await steps(page).getByRole("button", { name: "pem" }).click();
    await expect(view).toContainText("-----BEGIN CERTIFICATE-----");
  });

  test("a token: the JWT's claims, its times annotated", async ({ page }) => {
    await openSecrets(page);
    const dialog = await yamlOf(page, "e2e-token");
    await dialog.locator(".view-line", { hasText: "token:" }).click();
    await page.keyboard.press("Enter");
    const view = decoded(page).locator(".view-lines");
    await expect(view).toContainText("# JWT, signature not verified");
    await expect(view).toContainText("sub: system:serviceaccount:kube-system:e2e");
    await expect(view).toContainText("exp: 2082758400  # 2036-01-01T00:00:00Z, in");
  });

  test("JSON stays JSON (colored as such), and goes deeper by its lines", async ({ page }) => {
    await openSecrets(page);
    const dialog = await yamlOf(page, "e2e-token");
    await dialog.locator(".view-line", { hasText: ".dockerconfigjson:" }).click();
    await page.keyboard.press("Enter");
    const dec = decoded(page);
    await expect(steps(page)).toHaveText(/^base64→json/);
    await expect(dec.locator(".view-lines")).toContainText('"registry.example.com": {');
    await expect(dec.locator(".view-lines")).not.toContainText("auths:");
    expect(await dec.locator(".view-lines").evaluate((el) => el.closest("[data-mode-id]")?.getAttribute("data-mode-id"))).toBe("json");
    // tokenized as JSON: a key and a string value in different colors (Monaco tokenizes after rendering: poll)
    const color = (text: string) => dec.locator(".view-lines span span", { hasText: text }).first().evaluate((el) => getComputedStyle(el).color);
    await expect.poll(async () => (await color('"auths"')) !== (await color('"ZTJl'))).toBe(true);
    await dec.locator(".view-line", { hasText: '"auth":' }).click();
    await page.keyboard.press("Enter");
    await expect(crumbs(page)).toContainText('auths["registry.example.com"].auth');
    await expect(dec.locator(".view-lines")).toContainText("e2e:s3cret");
  });

  test("the decoded diff: ⏎ in the object diff decodes both versions, [ / ] step them", async ({ page }) => {
    await openSecrets(page, true);
    // the scale-up (1s) is in: two versions
    await expect.poll(async () => (await inspect(page)).panes[(await inspect(page)).focusedPane]!.status?.recording).toBe(true);
    const dialog = await yamlOf(page, "managedresource-vpn");
    await page.keyboard.press("d");
    const versions = dialog.getByRole("status", { name: "diff versions" });
    await expect(versions).toContainText("v2", tapeSteps);
    await expect(dialog).toContainText("⏎: decode both sides");
    await dialog.locator(".editor.modified .view-line", { hasText: "data.yaml.br:" }).click();
    await page.keyboard.press("Enter");
    const dec = decoded(page);
    const diff = dec.locator('[data-viewer="diff"]');
    await expect(diff.locator(".editor.original .view-lines")).toContainText("replicas: 1");
    await expect(diff.locator(".editor.modified .view-lines")).toContainText("replicas: 2");
    await expect(dec.getByRole("status", { name: "change position" })).toHaveText("1 / 1");
    await expect(dec.getByRole("status", { name: "diff versions" })).toContainText("newest");
    // [: the first version, nothing before it
    await page.keyboard.press("[");
    await expect(dec).toContainText("no version before this one");
    await page.keyboard.press("]");
    await expect(diff.locator(".editor.modified .view-lines")).toContainText("replicas: 2");
    // back to the object diff, its own versions and j/k
    await page.keyboard.press("Escape");
    await expect(dec).toHaveCount(0);
    await expect(versions).toContainText("newest");
    await expect(dialog.getByRole("status", { name: "change position" })).toHaveText("1 / 1");
  });
});

// e2e-travel: READY 1/1 → 2/2 (5s) → 3/3 (5.5s), then the image changes (6s), on the
// clock of the watch. Each test opens its own namespace: its own watch (the backend is
// shared), so the tape and the history start fresh. record: ⇧R as soon as the pane is
// there, well before the first change.
test.describe("time-travel", () => {
  async function openTravel(page: Page, record = false, resource = "e2e-travel", rows = 1) {
    await ready(page);
    await page.keyboard.press("ControlOrMeta+O");
    await page.getByRole("combobox", { name: "resource" }).fill(resource);
    await page.getByRole("combobox", { name: "namespace" }).fill(`travel-${test.info().testId.slice(0, 8)}`);
    await page.getByRole("combobox", { name: "resource" }).press("Enter");
    if (record) {
      await expect.poll(async () => (await focused(page)).spec.resource === resource && !!(await focused(page)).serverId).toBe(true);
      await page.keyboard.press("Shift+R");
    }
    await expect
      .poll(async () => {
        const p = await focused(page);
        return p.spec.resource === resource && !!p.serverId && p.status?.synced ? p.total : -1;
      })
      .toBe(rows);
  }
  const readyCell = async (page: Page) => (await focused(page)).rows[0]?.cells.find((c) => /^\d\/\d$/.test(c));
  const timeline = (page: Page) => page.getByRole("status", { name: "timeline" });
  // recording from the start, then all three changes in
  async function recorded(page: Page) {
    await openTravel(page, true);
    await expect(page.getByRole("button", { name: "record changes" })).toHaveAttribute("aria-pressed", "true");
    // recording began before the first change: all three are on the timeline later
    expect(await readyCell(page)).toBe("1/1");
    await expect.poll(async () => (await focused(page)).rows[0]?.cells.join(" "), tapeSteps).toContain("3/3");
    // the image change (4s) comes after the scale to 3: in the YAML once it's there
    await page.keyboard.press("Enter");
    await expect(page.getByRole("region", { name: "object detail" }).locator(".view-lines")).toContainText("web:2", tapeSteps);
    await page.keyboard.press("Escape");
  }

  test("t goes to the newest change; ←/→ step through the table as it was, esc back to live", async ({ page }) => {
    await recorded(page);
    await page.keyboard.press("t");
    await expect(timeline(page)).toBeVisible();
    await expect(page.getByRole("button", { name: "time-travel" })).toBeVisible();
    await expect(timeline(page)).toContainText("3 changes");
    expect(await readyCell(page)).toBe("3/3"); // the newest change is the image: 3 ready then
    // one step at a time: each waits for the moment to move (quick presses would add up)
    const moment = async () => (await focused(page)).status?.at ?? "";
    const step = async (key: string) => {
      const before = await moment();
      await page.keyboard.press(key);
      await expect.poll(moment).not.toBe(before);
    };
    await step("ArrowLeft"); // the scale to 3
    expect(await readyCell(page)).toBe("3/3");
    await step("ArrowLeft"); // the scale to 2
    await expect.poll(() => readyCell(page)).toBe("2/2");
    await step("ArrowLeft"); // the start
    await expect.poll(() => readyCell(page)).toBe("1/1");
    // the step marks the changed cell
    await step("ArrowRight");
    await expect.poll(() => readyCell(page)).toBe("2/2");
    await expect.poll(async () => (await focused(page)).rows[0]?.changed?.length ?? 0).toBeGreaterThan(0);
    // the table keys still work in the past: the YAML is the version then (no timeline in there)
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("region", { name: "object detail" });
    await expect(dialog.locator(".view-lines")).toContainText("replicas: 2");
    await expect(dialog.getByRole("status", { name: "timeline" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    // → past the newest change stays at it (only esc leaves); the bar shows the history's size
    for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowRight");
    await expect.poll(() => readyCell(page)).toBe("3/3");
    await expect(timeline(page)).toBeVisible();
    await expect(timeline(page).getByLabel("history size")).toHaveText(/^\d+(\.\d)? (B|KiB) \/ 512 MiB$/);
    // esc: back to live, the timeline goes
    await page.keyboard.press("Escape");
    await expect.poll(async () => (await focused(page)).status?.at ?? "").toBe("");
    await expect(timeline(page)).toHaveCount(0);
    expect(await readyCell(page)).toBe("3/3");
  });

  test("the timeline says what changed at the moment shown, whichever way it was reached", async ({ page }) => {
    await recorded(page);
    await page.keyboard.press("t");
    const change = page.getByLabel("change shown");
    const marks = async () => {
      const r = (await focused(page)).rows[0];
      return { cells: r?.changed?.length ?? 0, hidden: !!r?.hidden };
    };
    // entering shows the newest change, marked: the image, outside the shown columns
    await expect(change).toContainText('image: "web:1" → "web:2"');
    await expect.poll(marks).toEqual({ cells: 0, hidden: true });
    // back: the change at that moment, not the one just left
    await page.keyboard.press("ArrowLeft");
    await expect(change).toContainText("spec.replicas: 2 → 3");
    await expect.poll(marks).toEqual({ cells: 1, hidden: false });
    // ⌥: the selected row's changes; it's the only row, so all of them, and its ticks stand out
    await expect(page.locator("[data-row-change]")).toHaveCount(3);
    await page.keyboard.press("Alt+ArrowLeft");
    await expect(change).toContainText("spec.replicas: 1 → 2");
    await page.keyboard.press("Alt+ArrowLeft"); // the start
    await expect(change).toContainText("nothing changed up to here");
    await expect.poll(marks).toEqual({ cells: 0, hidden: false });
    await page.keyboard.press("Alt+ArrowLeft");
    await expect(page.getByLabel("message")).toContainText("no earlier change of this row");
  });

  test("in a long table a step scrolls to the row that changed; the selection stays", async ({ page }) => {
    await openTravel(page, true, "e2e-long", 160);
    // the rows loaded: those in view and some around them
    const loaded = async (key: string) => (await focused(page)).rows.some((r) => r.key === key);
    const selected = async () => (await focused(page)).selected;
    await expect.poll(async () => (await focused(page)).rows.find((r) => r.key === "m-003")?.cells.includes("Running"), tapeSteps).toBe(true);
    expect(await loaded("m-150")).toBe(false);
    const change = page.getByLabel("change shown");
    await page.keyboard.press("t");
    await expect(change).toContainText("job-003");
    await page.keyboard.press("ArrowLeft");
    await expect(change).toContainText("job-150");
    await expect.poll(() => loaded("m-150")).toBe(true);
    expect(await selected()).toBe(0);
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => loaded("m-003")).toBe(true);
    // a click on the name selects the row, so ⌥← knows which one is meant
    await page.keyboard.press("ArrowLeft");
    await page.getByRole("button", { name: "select job-150" }).click();
    await expect.poll(selected).toBe(150);
    expect((await inspect(page)).focus).toBe("table");
    await expect(page.locator("[data-row-change]")).toHaveCount(1);
  });

  test("⇧R stops recording; what was recorded stays until discarded or recorded anew", async ({ page }) => {
    await recorded(page);
    const record = page.getByRole("button", { name: "record changes" });
    const kept = page.getByLabel("kept recording");
    await page.keyboard.press("t");
    await expect(timeline(page)).toContainText("3 changes");
    // stopped in the past: it stays there
    await page.keyboard.press("Shift+R");
    await expect(record).toHaveAttribute("aria-pressed", "false");
    await expect(kept).toHaveText(/^recorded \d\d:\d\d:\d\d–\d\d:\d\d:\d\d$/);
    await expect(timeline(page)).toContainText("stopped");
    const live = () => expect.poll(async () => (await focused(page)).status?.at ?? "").toBe("");
    await page.keyboard.press("Escape");
    await live();
    // into it again: the same recording, no new one
    await page.keyboard.press("t");
    await expect(timeline(page)).toContainText("3 changes");
    await page.keyboard.press("ArrowLeft");
    await expect(page.getByLabel("change shown")).toContainText("spec.replicas: 2 → 3");
    await expect(record).toHaveAttribute("aria-pressed", "false");
    await page.keyboard.press("Escape");
    await live();
    // recording anew starts from here
    await page.keyboard.press("Shift+R");
    await expect(page.getByLabel("message")).toContainText("it replaces the last one");
    await expect(kept).toHaveCount(0);
    await page.keyboard.press("t");
    await expect(timeline(page)).toContainText("0 changes");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Shift+R");
    await page.getByRole("button", { name: "discard recording" }).click();
    await expect(kept).toHaveCount(0);
    expect((await inspect(page)).focus).toBe("table");
  });

  // a table of e2e-long with its two changes recorded, and its log (⇧C) in the pane below, focused
  const entriesOf = (page: Page) => page.getByRole("region", { name: "change log" }).getByRole("option");
  async function withLog(page: Page) {
    await openTravel(page, true, "e2e-long", 160);
    await page.keyboard.press("Shift+C");
    await expect(entriesOf(page)).toHaveCount(2, { timeout: 15_000 });
    expect((await inspect(page)).focus).toBe("changelog");
  }
  const paneOf = async (page: Page, id: string) => (await inspect(page)).panes[id]!;

  test("⇧C: the change log in a pane below; ⏎ takes the table there, the row selected", async ({ page }) => {
    await withLog(page);
    const focus = async () => (await inspect(page)).focus;
    const log = (await inspect(page)).focusedPane;
    const table = "v1";
    const selected = async () => (await paneOf(page, table)).selected;
    const entries = entriesOf(page);
    await expect(entries.nth(0)).toContainText(/job-003\s*status\.phase: "Pending" → "Running"/);
    await expect(entries.nth(1)).toContainText("job-150");
    await page.keyboard.press("j");
    await expect(entries.nth(1)).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Enter");
    await expect(page.getByLabel("change shown")).toContainText("job-150");
    await expect.poll(selected).toBe(150);
    await expect.poll(async () => (await paneOf(page, table)).rows.some((r) => r.key === "m-150")).toBe(true);
    await expect(entries.nth(1)).toHaveAttribute("aria-current", "true");
    expect(await focus()).toBe("changelog");
    // the arrows move the table in time, the log goes along
    await page.keyboard.press("ArrowRight");
    await expect(entries.nth(0)).toHaveAttribute("aria-current", "true");
    await expect(entries.nth(0)).toHaveAttribute("aria-selected", "true");
    // only this object
    await page.keyboard.press("o");
    await expect(entries).toHaveCount(1);
    await expect(page.getByRole("button", { name: "all rows" })).toContainText("only job-003");
    await page.keyboard.press("o");
    await expect(entries).toHaveCount(2);
    // a click goes there too; t is back to live
    await entries.nth(1).click();
    await expect(page.getByLabel("change shown")).toContainText("job-150");
    await page.mouse.move(5, 300); // off the entry: its hover card would take the esc
    await page.keyboard.press("t");
    await expect(timeline(page)).toHaveCount(0);
    // ⇧C goes to the table and back, as the pane keys do; no second log
    await page.keyboard.press("Shift+C");
    expect((await inspect(page)).focusedPane).toBe(table);
    await page.keyboard.press("Shift+C");
    expect((await inspect(page)).focusedPane).toBe(log);
    expect(Object.keys((await inspect(page)).panes)).toHaveLength(2);
    // an object open over the table goes for the moment
    await page.keyboard.press("ControlOrMeta+[");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("region", { name: "object detail" })).toBeVisible();
    await page.keyboard.press("ControlOrMeta+Alt+ArrowDown");
    expect(await focus()).toBe("changelog");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("region", { name: "object detail" })).toHaveCount(0);
    await expect(timeline(page)).toBeVisible();
    expect(await focus()).toBe("changelog");
    // recording is the table's: stopped here, it's stopped there
    await page.keyboard.press("Shift+R");
    await expect(page.getByLabel("kept recording")).toHaveCount(2);
    // the table's filter is the log's
    await page.keyboard.press("t");
    await page.keyboard.press("Shift+C");
    await page.keyboard.press("/");
    await page.keyboard.type("job-15");
    await page.keyboard.press("Enter");
    await expect(entries).toHaveCount(1);
    await expect(entries.nth(0)).toContainText("job-150");
    // esc in the log closes it, the table has the keys
    await page.keyboard.press("Shift+C");
    await page.keyboard.press("Escape");
    await expect(entries).toHaveCount(0);
    const s = await inspect(page);
    expect([s.focus, s.focusedPane, Object.keys(s.panes).length]).toEqual(["table", table, 1]);
  });

  test("icons beside a recording, running or stopped, go into the past and open the change log", async ({ page }) => {
    await openTravel(page, false, "e2e-long", 160);
    const past = page.getByRole("button", { name: "into the past" });
    const live = page.getByRole("button", { name: "back to live" });
    const openLog = page.getByRole("button", { name: "open change log" });
    await expect(page.getByRole("button", { name: "record changes" })).toBeVisible();
    await expect(past).toHaveCount(0);
    await expect(openLog).toHaveCount(0);
    await page.keyboard.press("Shift+R");
    await past.click();
    await expect(timeline(page)).toBeVisible();
    expect((await inspect(page)).focus).toBe("table"); // the icons don't take the focus
    await live.click();
    await expect(timeline(page)).toHaveCount(0);
    await expect(openLog).not.toHaveClass(/text-accent/);
    await openLog.click();
    await expect(page.getByRole("region", { name: "change log" })).toBeVisible();
    await expect(openLog).toHaveClass(/text-accent/); // lit while it's open
    expect((await inspect(page)).focus).toBe("changelog");
    // the log has the clock too, for its table, but no icon for itself
    await expect(openLog).toHaveCount(1);
    const status = page.getByLabel("change log status");
    await status.getByRole("button", { name: "into the past" }).click();
    await expect(timeline(page)).toBeVisible();
    await status.getByRole("button", { name: "back to live" }).click();
    await expect(timeline(page)).toHaveCount(0);
    // again: the same log gets the keys, no second one
    await openLog.click();
    expect(Object.keys((await inspect(page)).panes)).toHaveLength(2);
    // stopped, they stay (the log's clock too) and work on what was recorded
    await page.keyboard.press("Shift+R");
    await expect(page.getByLabel("kept recording")).toHaveCount(2);
    await expect(past).toHaveCount(2);
    await past.first().click();
    await expect(timeline(page)).toBeVisible();
    await expect(page.getByRole("button", { name: "record changes" }).first()).toHaveAttribute("aria-pressed", "false");
    await live.first().click();
    await expect(timeline(page)).toHaveCount(0);
    await openLog.click();
    expect((await inspect(page)).focus).toBe("changelog");
    // dropped, they go
    await page.keyboard.press("Control+Shift+R");
    await expect(past).toHaveCount(0);
    await expect(openLog).toHaveCount(0);
  });

  test("⏎ in the change log shows the row in full, though the timeline then takes room from the table", async ({ page }) => {
    // the frames come after the calls' answers, as on a busy cluster (they're throttled): the row is known before the table shrinks
    await page.routeWebSocket(/\/kw-ws$/, (ws) => {
      const server = ws.connectToServer();
      server.onMessage((m) => {
        const frame = JSON.parse(String(m)).event === "kw:frame";
        if (frame) setTimeout(() => ws.send(m), 150);
        else ws.send(m);
      });
      // the dev build mounts the timeline twice, which loads it again and scrolls once more: not before this looked
      ws.onMessage((m) => {
        if (JSON.parse(String(m)).method === "Timeline") setTimeout(() => server.send(m), 2000);
        else server.send(m);
      });
    });
    await withLog(page);
    await page.keyboard.press("j");
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await paneOf(page, "v1")).rows.some((r) => r.key === "m-150")).toBe(true);
    await page.waitForTimeout(500); // the layout has settled
    expect(await paneOf(page, "v1")).toMatchObject({ selected: 150, selectedInView: true });
  });

  test("the change log's table shows something else, or closes: the list stays, and says so", async ({ page }) => {
    await withLog(page);
    const entries = entriesOf(page);
    await page.keyboard.press("Shift+C");
    await page.keyboard.press("ControlOrMeta+O");
    await page.getByRole("combobox", { name: "resource" }).fill("e2e-static");
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await paneOf(page, "v1")).total).toBeGreaterThan(1);
    await page.keyboard.press("ControlOrMeta+Alt+ArrowDown");
    await page.keyboard.press("Enter");
    await expect(page.getByLabel("message")).toContainText("shows something else now");
    // back there, it works again
    await page.keyboard.press("ControlOrMeta+Alt+ArrowUp");
    await page.keyboard.press("ControlOrMeta+ArrowLeft");
    await expect.poll(async () => (await paneOf(page, "v1")).spec.resource).toBe("e2e-long");
    await page.keyboard.press("ControlOrMeta+Alt+ArrowDown");
    await page.keyboard.press("Enter");
    await expect(timeline(page)).toBeVisible();
    await page.keyboard.press("ControlOrMeta+Alt+ArrowUp");
    await page.keyboard.press("ControlOrMeta+W"); // asks: the tab has two panes
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+D");
    await expect(page.getByLabel("change log status")).toContainText("its table was closed");
    await expect(entries).toHaveCount(2);
    await page.keyboard.press("Enter");
    await expect(page.getByLabel("message")).toContainText("its table was closed");
  });

  test("the change log works from a window of its own", async ({ page }) => {
    type Kw = { __kw: { windowName: string; detachPane(id: string, at?: { x: number; y: number }): Promise<void> } };
    await withLog(page);
    const log = (await inspect(page)).focusedPane;
    const popup = page.waitForEvent("popup");
    await page.evaluate((id) => (window as unknown as Kw).__kw.detachPane(id, { x: 40, y: 40 }), log);
    const w = await popup;
    const entries = entriesOf(w);
    await expect(entries).toHaveCount(2, { timeout: 15_000 });
    await expect.poll(async () => Object.keys((await inspect(page)).panes)).toEqual(["v1"]);
    // ⏎ there moves the table here
    await w.keyboard.press("j");
    await w.keyboard.press("Enter");
    await expect(page.getByLabel("change shown")).toContainText("job-150");
    await expect.poll(async () => (await paneOf(page, "v1")).selected).toBe(150);
    await expect(entries.nth(1)).toHaveAttribute("aria-current", "true");
    await w.keyboard.press("ArrowRight");
    await expect(page.getByLabel("change shown")).toContainText("job-003");
    await expect(entries.nth(0)).toHaveAttribute("aria-current", "true");
    // the table moving on its own is followed too
    await page.keyboard.press("ArrowLeft");
    await expect(entries.nth(1)).toHaveAttribute("aria-current", "true");
    await w.keyboard.press("t");
    await expect(timeline(page)).toHaveCount(0);
    await w.keyboard.press("Shift+R");
    await expect(page.getByLabel("kept recording")).toBeVisible();
    await expect(w.getByLabel("kept recording")).toBeVisible();
    // closing the log's window leaves the table as it is
    const closed = w.waitForEvent("close");
    await w.keyboard.press("Escape").catch(() => {});
    await closed;
    await page.keyboard.press("t");
    await expect(page.getByLabel("change shown")).toContainText("job-003");
    expect((await paneOf(page, "v1")).total).toBe(160);
  });

  test("the CHANGES column is there while something is recorded; c hides it, ⌃⇧R drops the recording", async ({ page }) => {
    await openTravel(page);
    const cell = async () => {
      const p = await focused(page);
      const i = p.columns.indexOf("CHANGES");
      return i < 0 ? undefined : { n: p.rows[0]?.cells[i], tip: p.rows[0]?.tooltips?.[i], bars: p.rows[0]?.activity?.length ?? 0 };
    };
    const record = page.getByRole("button", { name: "record changes" });
    const saved = async () => (await focused(page)).view;
    expect(await cell()).toBeUndefined();
    await page.keyboard.press("c"); // nothing recorded: that starts, and shows it
    await expect(record).toHaveAttribute("aria-pressed", "true");
    await expect.poll(async () => (await cell())?.n).toBe("0");
    await expect.poll(async () => (await focused(page)).columns).toEqual(["NAME", "CHANGES", "READY", "AGE"]);
    await expect.poll(async () => (await cell())?.n, tapeSteps).toBe("3");
    await expect.poll(async () => (await cell())?.tip).toMatch(/^3 changes since .*\n(tallest bar: \d in \ds\n)?2× spec\.replicas\n1× spec\.template\.spec\.containers\[name=app\]\.image$/);
    expect((await cell())?.bars).toBe(10);
    // the type's columns stay the defaults: nothing saved
    expect(await saved()).toBeUndefined();
    // hidden, the recording goes on
    await page.keyboard.press("c");
    await expect.poll(cell).toBeUndefined();
    await expect(record).toHaveAttribute("aria-pressed", "true");
    // stopped and started anew: it is back
    await page.keyboard.press("Shift+R");
    await expect(record).toHaveAttribute("aria-pressed", "false");
    await page.keyboard.press("Shift+R");
    await expect.poll(async () => (await cell())?.n).toBe("0");
    expect(await saved()).toBeUndefined();
    // dragged to the right of READY, its place is saved, not a list of columns
    const canvas = (await page.locator('[data-pane="v1"] .kw-panel canvas').first().boundingBox())!;
    const right = canvas.x + canvas.width; // AGE 70, READY 120, CHANGES 112 wide at the right edge
    await page.mouse.move(right - 250, canvas.y + 10);
    await page.mouse.down();
    await page.mouse.move(right - 200, canvas.y + 10, { steps: 5 });
    await page.mouse.move(right - 90, canvas.y + 10, { steps: 5 });
    await page.mouse.up();
    await expect.poll(async () => (await focused(page)).columns).toEqual(["NAME", "READY", "CHANGES", "AGE"]);
    await expect.poll(async () => (await saved()) as unknown).toEqual({ changes: { after: "READY" } });
    // it keeps its place when the column before it moves away
    await page.mouse.move(right - 250, canvas.y + 10); // READY
    await page.mouse.down();
    await page.mouse.move(right - 200, canvas.y + 10, { steps: 5 });
    await page.mouse.move(right - 30, canvas.y + 10, { steps: 5 });
    await page.mouse.up();
    await expect.poll(async () => (await focused(page)).columns).toEqual(["NAME", "CHANGES", "AGE", "READY"]);
    await expect.poll(async () => (await saved()) as unknown).toEqual({ columns: [{ name: "NAME" }, { name: "AGE" }, { name: "READY" }] });
    // dropped, it goes; the dialog lists it all the same, to be moved and renamed
    await page.keyboard.press("Control+Shift+R");
    await expect(page.getByLabel("message")).toContainText("recording dropped");
    await expect(record).toHaveAttribute("aria-pressed", "false");
    await expect.poll(cell).toBeUndefined();
    await page.keyboard.press("o");
    const dialog = page.getByRole("dialog", { name: "columns" });
    const options = dialog.getByRole("listbox", { name: "columns" }).getByRole("option");
    await expect(options).toHaveText([/NAME/, /CHANGES\s*while recording/, /AGE/, /READY/]);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Alt+ArrowDown");
    await page.keyboard.press("F2");
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.type("Churn");
    await page.keyboard.press("Enter");
    await expect(options).toHaveText([/NAME/, /AGE/, /Churn\s*while recording/, /READY/]);
    await page.keyboard.press("Enter");
    await expect(dialog).toHaveCount(0);
    expect((await saved()) as unknown).toMatchObject({ changes: { after: "AGE" }, titles: { CHANGES: "Churn" } });
    expect((await focused(page)).columns).toEqual(["NAME", "AGE", "READY"]);
    // the palette drops a recording too, also from the past
    await page.keyboard.press("t");
    await expect(timeline(page)).toBeVisible();
    await expect.poll(async () => (await focused(page)).columns).toEqual(["NAME", "AGE", "CHANGES", "READY"]);
    await page.keyboard.press("ControlOrMeta+P");
    await page.keyboard.type("drop the rec");
    await page.keyboard.press("Enter");
    await expect(timeline(page)).toHaveCount(0);
    await expect.poll(cell).toBeUndefined();
  });

  test("t without recording starts it; a click on the timeline goes there", async ({ page }) => {
    await openTravel(page);
    await page.keyboard.press("t"); // starts recording: the timeline begins now
    // the timeline replaces the status line, with its own record button and the messages
    await expect(timeline(page)).toBeVisible();
    await expect(page.getByRole("button", { name: "record changes" })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByLabel("message")).toContainText("recording history from now on");
    await page.keyboard.press("Escape");
    await expect.poll(async () => (await focused(page)).rows[0]?.cells.join(" "), tapeSteps).toContain("3/3");
    await page.keyboard.press("t");
    // the bar has its span and ticks before the click maps onto it
    await expect(timeline(page)).toContainText("3 changes");
    const slider = page.getByRole("slider", { name: "moment" });
    const box = (await slider.boundingBox())!;
    await page.mouse.click(box.x + 1, box.y + box.height / 2); // the far left: the start
    await expect.poll(() => readyCell(page)).toBe("1/1");
    expect((await inspect(page)).focus).toBe("table"); // the bar doesn't take the focus
    // the header badge goes back to live
    await page.getByRole("button", { name: "time-travel" }).click();
    await expect.poll(async () => (await focused(page)).status?.at ?? "").toBe("");
  });

  test("⇧H in the YAML: the field's values over time, ⏎ takes the table there", async ({ page }) => {
    await recorded(page);
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("region", { name: "object detail" });
    await expect(dialog.locator(".view-lines")).toContainText("replicas: 3");
    // the cursor onto the replicas line
    await dialog.locator(".view-line", { hasText: "replicas: 3" }).click();
    await page.keyboard.press("Shift+H");
    const field = page.getByRole("dialog", { name: "field history" });
    const values = field.getByRole("menuitem");
    await expect(values).toHaveCount(3);
    await expect(field).toContainText("spec.replicas");
    await expectResizable(page, field);
    await expect(values.nth(0)).toContainText("1");
    await expect(values.nth(2)).toContainText("3");
    // esc: back to the YAML
    await page.keyboard.press("Escape");
    await expect(field).toHaveCount(0);
    await expect(dialog).toBeVisible();
    // the header says what ⇧H does; the editor's right-click menu has it too (on the line clicked)
    await expect(dialog).toContainText("⇧H: field at cursor over time");
    await dialog.locator(".view-line", { hasText: "replicas: 3" }).click({ button: "right" });
    await expect(page.locator(".monaco-menu .action-item", { hasText: "history of this field" })).toBeVisible();
    // the entries: Copy, then ours; the keyboard runs it as a user would
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(values).toHaveCount(3);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Shift+H");
    await expect(values).toHaveCount(3); // loaded: the keys go to the list now
    await page.keyboard.press("k"); // the change to 2
    await expect(values.nth(1)).toHaveAttribute("aria-current", "true");
    await page.keyboard.press("Enter");
    await expect(field).toHaveCount(0);
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => readyCell(page)).toBe("2/2");
    await expect(timeline(page)).toBeVisible();
  });
});

// Object actions on the static tape: web-1 (2 containers, ports 8080/9090), web-3 (1 container),
// web-4 (init, sidecar, crash-looping and running containers), cfg (a ConfigMap).
test.describe("object actions", () => {
  /** context false: in the focused pane, the page as it is (e.g. a new tab), not reloaded. */
  async function openStatic(page: Page, context: string | false = "") {
    if (context !== false) await ready(page);
    await page.keyboard.press("ControlOrMeta+O");
    if (context) await pickContext(page, context);
    await page.getByRole("combobox", { name: "resource" }).fill("e2e-static");
    await page.keyboard.press("Enter");
    await expect.poll(async () => {
      const p = await focused(page);
      return p.spec.resource === "e2e-static" && p.status?.synced && p.rows.some((r) => r.key === "s-web-1");
    }).toBe(true);
  }
  async function select(page: Page, key: string) {
    const rows = (await focused(page)).rows;
    await page.keyboard.press("g");
    for (let i = 0; i < rows.findIndex((r) => r.key === key); i++) await page.keyboard.press("j");
  }
  const termText = terminalText;

  // web-3 is the tape's only healthy pod; the config maps aren't pods and stay
  test("h hides healthy pods, the header checkbox shows and toggles it", async ({ page }) => {
    await openStatic(page);
    const box = page.getByRole("checkbox", { name: "hide healthy" });
    const keys = async () => (await focused(page)).rows.map((r) => r.key);
    await expect(box).not.toBeChecked();
    expect(await keys()).toContain("s-web-3");
    await page.keyboard.press("h");
    await expect(box).toBeChecked();
    await expect.poll(keys).not.toContain("s-web-3");
    expect(await keys()).toEqual(expect.arrayContaining(["s-web-1", "s-web-4", "s-cfg"]));
    await box.click();
    await expect.poll(keys).toContain("s-web-3");
    // the click leaves the keys with the table
    expect((await inspect(page)).focus).toBe("table");
    await page.keyboard.press("h");
    await expect(box).toBeChecked();
  });

  // e2e-deploys: api's rollout is complete, web is mid-rollout, worker has an unavailable replica
  test("h hides deployments whose rollout is complete; kinds without a health rule get no checkbox", async ({ page }) => {
    await openTape(page, "e2e-deploys");
    const box = page.getByRole("checkbox", { name: "hide healthy" });
    await expect(page.locator("label", { has: box })).toHaveAttribute("title", /deployments whose replicas/);
    await page.keyboard.press("h");
    await expect.poll(async () => (await focused(page)).rows.map((r) => r.key)).toEqual(["d-web", "d-worker"]);
    await page.keyboard.press("ControlOrMeta+O");
    await page.getByRole("combobox", { name: "resource" }).fill("rel-configmaps");
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await focused(page)).status?.synced).toBe(true);
    await expect(box).toHaveCount(0);
    // the toggle carried over with the spec turns off; turning it on again is refused here
    await page.keyboard.press("h");
    expect((await focused(page)).spec).not.toMatchObject({ hideHealthy: true });
    await page.keyboard.press("h");
    await expect(page.getByLabel("message")).toContainText("no health rule for configmaps");
  });

  // e2e-managedresources: kube-proxy is healthy; coredns is progressing, vpn-shoot's apply failed, metrics-server isn't reconciled yet
  test("h hides managed resources applied, healthy and not progressing (a rule of conditions)", async ({ page }) => {
    await openTape(page, "e2e-managedresources", 4);
    const box = page.getByRole("checkbox", { name: "hide healthy" });
    await expect(page.locator("label", { has: box })).toHaveAttribute("title", "hide managed resources applied, healthy and not progressing (h)");
    await page.keyboard.press("h");
    await expect.poll(async () => (await focused(page)).rows.map((r) => r.key).sort()).toEqual(["mr-failed", "mr-new", "mr-progressing"]);
  });

  // nodes: n-2 is cordoned, n-3 isn't Ready, so only n-1 is healthy
  test("h hides nodes that are Ready and not cordoned", async ({ page }) => {
    await openTape(page, "nodes", 3);
    await expect(page.locator("label", { has: page.getByRole("checkbox", { name: "hide healthy" }) })).toHaveAttribute("title", /nodes that are Ready and not cordoned/);
    await page.keyboard.press("h");
    await expect.poll(async () => (await focused(page)).rows.map((r) => r.key)).toEqual(["n-2", "n-3"]);
  });

  test("describe uses consistent colors for field and entry keys, healthy values and resource quantities", async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1400, height: 1000 });
    await openTape(page, "e2e-describe", 2);
    await select(page, "describe-colors");
    await page.keyboard.press("d");
    const dialog = page.getByRole("region", { name: "object detail" });
    const lines = dialog.locator(".view-lines");
    const colors = await page.evaluate(() => {
      const probe = document.createElement("span");
      document.body.append(probe);
      const values = Object.fromEntries(["describe-key", "describe-string", "describe-number", "describe-ok", "fg", "warn", "bad"].map((name) => {
        probe.style.color = "var(--color-" + name + ")";
        return [name, getComputedStyle(probe).color];
      }));
      probe.remove();
      return values;
    });
    expect(colors["describe-key"]).not.toBe(colors.fg);
    expect(colors["describe-ok"]).not.toBe(colors.fg);
    expect(colors["describe-number"]).not.toBe(colors["describe-string"]);
    await expect(lines.getByText("Name", { exact: true })).toHaveCSS("color", colors["describe-key"]!);
    await page.screenshot({ path: testInfo.outputPath("describe.png") });
    // Neutral entry keys can share a span with the field's colon and padding.
    await expect(lines.getByText(/result=$/)).toHaveCSS("color", colors.fg!);
    await expect(lines.getByText(/app=$/)).toHaveCSS("color", colors.fg!);
    await expect(lines.getByText(/example\.com\/team:\s*$/)).toHaveCSS("color", colors.fg!);
    await expect(lines.getByText("MODE:", { exact: true })).toHaveCSS("color", colors.fg!);
    for (const value of ["Failed", "web", "platform", "production"]) {
      await expect(lines.getByText(value, { exact: true })).toHaveCSS("color", colors["describe-string"]!);
    }
    await expect(lines.getByText("Containers", { exact: true })).toHaveCSS("font-weight", "700");
    const running = lines.getByText("Running", { exact: true });
    await expect(running).toHaveCount(2);
    for (const span of await running.all()) await expect(span).toHaveCSS("color", colors["describe-ok"]!);
    const ready = lines.getByText("True", { exact: true });
    await expect(ready).toHaveCount(2);
    for (const span of await ready.all()) await expect(span).toHaveCSS("color", colors["describe-ok"]!);
    await expect(lines.getByText("true", { exact: true })).toHaveCSS("color", colors["describe-ok"]!);
    await expect(lines.getByText("Waiting", { exact: true })).toHaveCSS("color", colors.warn!);
    await expect(lines.getByText("CrashLoopBackOff", { exact: true })).toHaveCSS("color", colors.bad!);
    await expect(lines.getByText("OOMKilled", { exact: true })).toHaveCSS("color", colors.bad!);
    await expect(lines.getByText("137", { exact: true })).toHaveCSS("color", colors.bad!);
    await expect(lines.getByText("Warning", { exact: true })).toHaveCSS("color", colors.warn!);
    await expect(lines.getByText("BackOff", { exact: true })).toHaveCSS("color", colors.bad!);
    for (const value of ["1", "128Mi", "250m", "64Mi"]) {
      await expect(lines.getByText(value, { exact: true })).toHaveCSS("color", colors["describe-number"]!);
    }
    await page.keyboard.press("Escape");
    await select(page, "describe-node");
    await page.keyboard.press("d");
    const condition = dialog.locator(".view-line").filter({ hasText: "DiskPressure" });
    await expect(condition.getByText("False", { exact: true })).toHaveCSS("color", colors["describe-ok"]!);
    await expect(lines.getByText("True", { exact: true })).toHaveCSS("color", colors["describe-ok"]!);
    for (const value of ["8", "32Gi", "7800m", "30Gi", "250m", "1", "128Mi", "1Gi", "12%", "0%"]) {
      await expect(lines.getByText(value, { exact: true })).toHaveCSS("color", colors["describe-number"]!);
    }
    await page.screenshot({ path: testInfo.outputPath("describe-node.png") });
  });

  test("d describes in Monaco; y back to yaml", async ({ page }) => {
    await openStatic(page);
    await select(page, "s-web-1");
    await page.keyboard.press("d");
    const dialog = page.getByRole("region", { name: "object detail" });
    await expect(dialog).toContainText("describe");
    await expect(dialog.locator(".view-lines")).toContainText("Name:         web-1");
    await expect(dialog.locator(".view-lines")).toContainText("app=web");
    await page.keyboard.press("y");
    await expect(dialog.locator(".view-lines")).toContainText("apiVersion: v1");
    await page.keyboard.press("Escape");
    expect((await inspect(page)).overlays).toEqual([]);
  });

  test("⇧D describes in a split to the right; ⇧⏎ on the menu's describe and edit entries does too", async ({ page }) => {
    await openStatic(page);
    await select(page, "s-web-1");
    const table = (await inspect(page)).focusedPane;
    await page.keyboard.press("Shift+D");
    let s = await inspect(page);
    const split = s.focusedPane;
    expect(split).not.toBe(table);
    expect(s.objects[split]).toMatchObject({ split: true, from: table, view: "describe" });
    await expect(page.locator(`section[data-pane="${split}"]`).getByRole("region", { name: "object detail" }).locator(".view-lines")).toContainText("Name:         web-1");
    await page.keyboard.press("Escape");
    await expect.poll(async () => (await inspect(page)).focusedPane).toBe(table);
    // the row menu: ⇧⏎ on describe (its entries come in async: wait for the first one)
    const active = page.getByRole("menu").locator("[data-active]");
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(active).toContainText("view YAML");
    await page.keyboard.press("j");
    await page.keyboard.press("j");
    await expect(active).toContainText("describe");
    await page.keyboard.press("Shift+Enter");
    s = await inspect(page);
    expect(s.focusedPane).not.toBe(table);
    expect(s.objects[s.focusedPane]).toMatchObject({ split: true, view: "describe" });
    await page.keyboard.press("Escape");
    await expect.poll(async () => (await inspect(page)).focusedPane).toBe(table);
    // ⇧⏎ on edit YAML: the editor in a split
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(active).toContainText("view YAML");
    await page.keyboard.press("j");
    await expect(active).toContainText("edit YAML");
    await page.keyboard.press("Shift+Enter");
    await expect.poll(async () => (await inspect(page)).focus).toBe("edit");
    s = await inspect(page);
    expect(s.objects[s.focusedPane]).toMatchObject({ split: true, editing: true, from: table });
  });

  test("describe diff: d compares with the previous look (times ignored), r takes a new look", async ({ page }) => {
    await openStatic(page);
    await select(page, "s-web-1");
    const dialog = page.getByRole("region", { name: "object detail" });
    // the look counter of the tape's fake "Looked" event, from the loaded describe (not the virtualized DOM)
    const count = async () =>
      Number(((await page.evaluate(() => (window as any).__kw.inspect().describe?.text)) ?? "").match(/\(x(\d+) over/)?.[1] ?? 0);
    await page.keyboard.press("d");
    await expect.poll(count).toBeGreaterThan(0);
    const n = await count();
    // d toggles to the diff without taking a new look
    await page.keyboard.press("d");
    if (n === 1) await expect(dialog).toContainText("nothing to compare yet"); // first look this session
    await page.keyboard.press("d");
    expect(await count()).toBe(n); // still the same look
    // r: a new look; its diff against the previous one shows the count change only
    await page.keyboard.press("r");
    await expect.poll(count).toBe(n + 1);
    await page.keyboard.press("d");
    const diff = dialog.locator('[data-viewer="diff"]');
    await expect(diff.locator(".monaco-diff-editor")).toBeVisible();
    await expect(dialog).toContainText(/describe diff \(look \d+s ago → now, times ignored\)/);
    await expect(diff.locator(".editor.original .view-lines")).toContainText(`(x${n})`);
    await expect(diff.locator(".editor.modified .view-lines")).toContainText(`(x${n + 1})`);
    for (const side of ["original", "modified"]) {
      const lines = diff.locator(".editor." + side + " .view-lines");
      // The dedicated tokenizer is active in both models, including normalized tables.
      await expect(lines.getByText("Name", { exact: true })).toBeVisible();
      await expect(lines.getByText("Type", { exact: true })).toHaveCSS("font-weight", "700");
    }
    // ages are blanked on both sides: no "7s"/"14s" anywhere
    await expect(diff.locator(".view-lines").first()).not.toContainText(/\d+s \(x/);
    // exactly one changed line pair (the event row)
    await expect.poll(() => diff.locator(".line-insert, .char-insert").count()).toBeGreaterThan(0);
    await page.keyboard.press("d");
    await page.waitForTimeout(200);
    expect(await count()).toBe(n + 1); // toggling back didn't take another look
    await page.keyboard.press("Escape");
  });

  // web-3 has a single container: e goes straight to its shell
  test("x opens a terminal pane below; keys go to the shell; ⌘W is still the tab's", async ({ page }) => {
    await openStatic(page);
    await select(page, "s-web-3");
    await page.keyboard.press("x");
    await expect.poll(async () => (await inspect(page)).focus).toBe("terminal");
    const s = await inspect(page);
    const termPane = s.panes[s.focusedPane] as unknown as { term?: { session: string; pod: string; container: string } };
    expect(termPane.term).toMatchObject({ pod: "web-3", container: "app" });
    await expect(page.locator("section[data-pane] header").filter({ hasText: "exec" })).toContainText("web-3/app");
    await expect.poll(() => termText(page)).toContain("web-3:app$");
    // j and / are table keys; in a terminal they are just typed
    await page.keyboard.type("echo j/k");
    await page.keyboard.press("Enter");
    await expect.poll(() => termText(page)).toContain("echo j/k\necho j/k");
    expect((await inspect(page)).overlays).toEqual([]);
    expect((await focused(page)).selected).toBe(0); // the table selection didn't move
    // ⌘ chords still reach the app: ⌘W closes the tab, as in a table pane (two panes, so it asks)
    await page.keyboard.press("ControlOrMeta+W");
    expect((await inspect(page)).overlays).toEqual(["closeTab"]);
    await page.keyboard.press("Escape");
    expect((await inspect(page)).focus).toBe("terminal");
    await page.keyboard.press("ControlOrMeta+W");
    await page.keyboard.press("Enter");
    const after = await inspect(page);
    expect(after.tabs).toHaveLength(1);
    expect(Object.values(after.panes).some((p) => (p as { term?: unknown }).term)).toBe(false);
  });

  test("a terminal pane dragged into a new tab keeps its shell and screen; keys still go to it", async ({ page }) => {
    await openStatic(page);
    await select(page, "s-web-3");
    await page.keyboard.press("x");
    await expect.poll(() => termText(page)).toContain("web-3:app$");
    await page.keyboard.type("echo before");
    await page.keyboard.press("Enter");
    await expect.poll(() => termText(page)).toContain("echo before\necho before");
    const id = (await inspect(page)).focusedPane;
    const session = (await focused(page) as unknown as { term: { session: string } }).term.session;
    const pane = (await page.locator(`section[data-pane="${id}"]`).boundingBox())!;
    await page.mouse.move(pane.x + pane.width / 2, pane.y + pane.height / 2);
    await page.mouse.move(pane.x + pane.width / 2 + 5, pane.y + pane.height / 2);
    const g = (await page.locator(`section[data-pane="${id}"]`).getByRole("button", { name: "move pane" }).boundingBox())!;
    const plus = (await page.getByRole("button", { name: "new tab" }).boundingBox())!;
    await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
    await page.mouse.down();
    await page.mouse.move(plus.x + plus.width / 2, plus.y + plus.height / 2, { steps: 8 });
    await page.mouse.up();
    const s = await inspect(page);
    expect(s.tabs).toHaveLength(2);
    expect(s.tabs[1]!.layout).toEqual({ type: "pane", id });
    expect(s.focus).toBe("terminal");
    expect((await focused(page) as unknown as { term: { session: string } }).term.session).toBe(session);
    await expect(page.locator("[data-terminal]")).toHaveCount(1);
    // the screen is replayed in its new place, and the shell is the same one
    await expect.poll(() => termText(page)).toContain("echo before\necho before");
    await page.keyboard.type("echo after");
    await page.keyboard.press("Enter");
    await expect.poll(() => termText(page)).toContain("echo after\necho after");
  });

  test.describe("panes in windows of their own", () => {
    type Kw = { __kw: { windowName: string; sendPane(id: string, to: string, at: unknown): Promise<void>; detachPane(id: string, at?: { x: number; y: number }): Promise<void>; bridge(): { windows(): Promise<{ name: string }[]> } } };
    /** The grip dropped outside every window (a browser can't drag there: the drop's own call). */
    const detach = async (page: Page, id: string) => {
      const popup = page.waitForEvent("popup");
      await page.evaluate((id) => (window as unknown as Kw).__kw.detachPane(id, { x: 40, y: 40 }), id);
      const w = await popup;
      await expect.poll(() => w.evaluate(() => !!(window as unknown as Partial<Kw>).__kw && (window as unknown as Kw).__kw.windowName)).toMatch(/^w\d+$/);
      return w;
    };

    for (const first of ["original", "detached"] as const) {
      test(`closing the ${first} window's last tab closes it; the last remaining window opens the cluster picker`, async ({ page, baseURL }) => {
        // Chromium only lets script-opened windows close themselves. The blank
        // fixture page launches the original app window, just as Go does natively.
        const popup = page.waitForEvent("popup");
        await page.evaluate((url) => { window.open(url, "_blank", "popup"); }, baseURL!);
        const original = await popup;
        await openStatic(original);
        await original.keyboard.press("ControlOrMeta+Shift+D");
        const w = await detach(original, "v2");
        await expect.poll(async () => !!(await focused(w)).serverId).toBe(true);
        const closing = first === "original" ? original : w;
        const remaining = first === "original" ? w : original;
        const serverId = (await focused(remaining)).serverId;
        const closed = closing.waitForEvent("close");
        if (first === "original") await closing.keyboard.press("ControlOrMeta+W");
        else {
          await closing.getByRole("tab").hover();
          await closing.getByRole("button", { name: /^close tab / }).click();
        }
        await closed;
        await expect.poll(() => remaining.evaluate(() => (window as unknown as Kw).__kw.bridge().windows().then((l) => l.length))).toBe(1);
        expect((await focused(remaining)).serverId).toBe(serverId);
        await remaining.keyboard.press("ControlOrMeta+W");
        await expect(remaining.getByRole("dialog", { name: "open cluster" })).toBeVisible();
        expect(remaining.isClosed()).toBe(false);
        expect((await focused(remaining)).spec.resource).toBe("");
        expect((await focused(remaining)).serverId).toBeUndefined();
        await remaining.keyboard.press("Escape");
        await openStatic(remaining, false);
        await remaining.keyboard.press("Control+D");
        await expect(remaining.getByRole("dialog", { name: "open cluster" })).toBeVisible();
        expect((await focused(remaining)).serverId).toBeUndefined();
      });
    }

    test("⌘N opens a new window with a tab showing what the focused pane shows, on its own watch", async ({ page }) => {
      await openStatic(page);
      const before = await inspect(page);
      const from = await focused(page);
      const popup = page.waitForEvent("popup");
      await page.keyboard.press("ControlOrMeta+N");
      const w = await popup;
      await expect.poll(() => w.evaluate(() => !!(window as unknown as Partial<Kw>).__kw && (window as unknown as Kw).__kw.windowName)).toMatch(/^w\d+$/);
      await expect.poll(async () => (await inspect(w)).tabs.length).toBe(1);
      await expect.poll(async () => (await focused(w)).rows.some((r) => r.key === "s-web-1")).toBe(true);
      const there = await focused(w);
      expect(there.spec).toEqual(from.spec);
      expect(there.serverId).toBeTruthy();
      expect(there.serverId).not.toBe(from.serverId);
      // this window keeps its tab and watch
      const after = await inspect(page);
      expect(after.tabs).toEqual(before.tabs);
      expect((await focused(page)).serverId).toBe(from.serverId);
    });

    test("navigation history keeps its tables when a pane moves to another window", async ({ page }) => {
      await openStatic(page);
      const original = (await focused(page)).serverId;
      await page.keyboard.press("ControlOrMeta+O");
      await page.getByRole("combobox", { name: "resource" }).fill("rel-pods");
      await page.keyboard.press("Enter");
      await expect.poll(async () => {
        const p = await focused(page);
        return p.spec.resource === "rel-pods" && p.status?.synced ? p.total : -1;
      }).toBe(6);
      const next = (await focused(page)).serverId;
      const w = await detach(page, (await inspect(page)).focusedPane);
      await expect.poll(async () => (await focused(w)).serverId).toBe(next);
      await w.keyboard.press("ControlOrMeta+ArrowLeft");
      await expect.poll(async () => (await focused(w)).serverId).toBe(original);
      await expect.poll(async () => (await focused(w)).rows.some((r) => r.key === "s-web-1")).toBe(true);
      await w.keyboard.press("ControlOrMeta+ArrowRight");
      await expect.poll(async () => (await focused(w)).serverId).toBe(next);
      await expect.poll(async () => (await focused(w)).total).toBe(6);
    });

    test("a grip dropped outside the window detaches the pane into a window of its own: the same watch, its rows there, gone here", async ({ page }) => {
      await openStatic(page);
      await page.keyboard.press("ControlOrMeta+Shift+D"); // v1 | v2, the same listing
      // dragged and dropped within the window with no target: nothing happens, no window opens
      const only = (await page.locator('section[data-pane="v1"]').boundingBox())!;
      await page.mouse.move(only.x + only.width / 2, only.y + only.height / 2);
      await page.mouse.move(only.x + only.width / 2 + 5, only.y + only.height / 2);
      const g = (await page.locator('section[data-pane="v1"]').getByRole("button", { name: "move pane" }).boundingBox())!;
      await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
      await page.mouse.down();
      await page.mouse.move(only.x + only.width / 2, only.y + only.height / 2, { steps: 8 });
      await page.mouse.up();
      expect(page.context().pages()).toHaveLength(1);
      await expect.poll(async () => !!(await inspect(page)).panes.v2?.serverId).toBe(true);
      const serverId = (await inspect(page)).panes.v2!.serverId;
      const w = await detach(page, "v2");
      await expect.poll(async () => (await focused(w)).serverId).toBe(serverId);
      await expect.poll(async () => (await focused(w)).rows.some((r) => r.key === "s-web-1")).toBe(true);
      const s = await inspect(page);
      expect(Object.keys(s.panes)).toEqual(["v1"]);
      expect(s.tabs).toHaveLength(1);
      // the detached window's only pane is already a window of its own, but can move back (there's another window)
      await expect(w.getByRole("button", { name: "move pane" })).toHaveCount(1);
      await w.evaluate(() => (window as unknown as Kw).__kw.detachPane("v1"));
      expect(page.context().pages()).toHaveLength(2); // no third window
    });

    test("a shell moves to another window and back with its screen; the last pane leaving closes that window", async ({ page }) => {
      await openStatic(page);
      await select(page, "s-web-3");
      await page.keyboard.press("x");
      await expect.poll(() => termText(page)).toContain("web-3:app$");
      await page.keyboard.type("echo before");
      await page.keyboard.press("Enter");
      await expect.poll(() => termText(page)).toContain("echo before\necho before");
      const id = (await inspect(page)).focusedPane;
      const session = ((await focused(page)) as unknown as { term: { session: string } }).term.session;
      const w = await detach(page, id);
      const name = await w.evaluate(() => (window as unknown as Kw).__kw.windowName);
      // there: the same shell, its screen, and keys go to it
      await expect.poll(async () => ((await focused(w)) as unknown as { term?: { session: string } }).term?.session).toBe(session);
      await expect.poll(() => termText(w)).toContain("echo before\necho before");
      await w.locator("[data-terminal]").click();
      await w.keyboard.type("echo there");
      await w.keyboard.press("Enter");
      await expect.poll(() => termText(w)).toContain("echo there\necho there");
      await expect(page.locator("[data-terminal]")).toHaveCount(0);
      // back, as a drop below the table would: the screen comes along, the window it leaves closes
      const closed = w.waitForEvent("close");
      await w.evaluate(() => {
        const kw = (window as unknown as Kw).__kw;
        const s = (window as unknown as { __kw: { inspect(): { focusedPane: string } } }).__kw.inspect();
        return kw.sendPane(s.focusedPane, "main", { tab: "t1", pane: "v1", side: "bottom" });
      });
      await closed;
      await expect.poll(async () => ((await focused(page)) as unknown as { term?: { session: string } }).term?.session).toBe(session);
      const s = await inspect(page);
      expect(s.tabs[0]!.layout).toEqual({ type: "split", dir: "column", children: [{ type: "pane", id: "v1" }, { type: "pane", id: s.focusedPane }] });
      await expect.poll(() => termText(page)).toContain("echo there\necho there");
      await page.keyboard.type("echo back");
      await page.keyboard.press("Enter");
      await expect.poll(() => termText(page)).toContain("echo back\necho back");
      await expect.poll(() => page.evaluate(() => (window as unknown as Kw).__kw.bridge().windows().then((l) => l.map((x) => x.name)))).not.toContain(name);
    });

    test("another window's drag over this one shows where the pane would go here, and the drop tells it", async ({ page }) => {
      await openStatic(page);
      await page.keyboard.press("ControlOrMeta+Shift+D"); // v1 | v2
      const w = await detach(page, "v2"); // the drag comes from there
      // what the dragging window sends: the pointer over the bottom of v1, in this window's page
      const v1 = (await page.locator('section[data-pane="v1"]').boundingBox())!;
      const answers: unknown[] = [];
      await w.exposeFunction("kwAnswer", (m: unknown) => void answers.push(m));
      await w.evaluate(() => {
        const kw = (window as unknown as { __kw: { bridge(): { onWindow(cb: (m: { kind: string; data: unknown }) => void): void } } }).__kw;
        kw.bridge().onWindow((m) => m.kind === "dragtarget" && (window as unknown as { kwAnswer(d: unknown): void }).kwAnswer(m.data));
      });
      type Send = { __kw: { bridge(): { sendWindow(to: string, kind: string, data: unknown): Promise<void> } } };
      const send = (kind: string, data: unknown) => w.evaluate(([k, d]) => (window as unknown as Send).__kw.bridge().sendWindow("main", k, d), [kind, data] as const);
      await send("dragover", { title: "moving", x: v1.x + v1.width / 2, y: v1.y + v1.height * 0.9 });
      await expect(page.getByLabel("drop target")).toBeVisible();
      await expect(page.getByLabel("moving pane")).toHaveText("moving");
      await expect.poll(() => answers.at(-1)).toEqual({ target: { tab: "t1", pane: "v1", side: "bottom" }, drop: false });
      // released: the final target, and the preview goes
      await send("dragdrop", {});
      await expect.poll(() => answers.at(-1)).toEqual({ target: { tab: "t1", pane: "v1", side: "bottom" }, drop: true });
      await expect(page.getByLabel("drop target")).toBeHidden();
      // left without a drop: the preview goes too
      await send("dragover", { title: "moving", x: v1.x + 10, y: v1.y + v1.height / 2 });
      await expect(page.getByLabel("drop target")).toBeVisible();
      await send("dragleave", {});
      await expect(page.getByLabel("drop target")).toBeHidden();
    });

    test("closing a detached window ends the shell it shows", async ({ page }) => {
      await openStatic(page);
      await select(page, "s-web-3");
      await page.keyboard.press("x");
      await expect.poll(() => termText(page)).toContain("web-3:app$");
      const id = (await inspect(page)).focusedPane;
      const w = await detach(page, id);
      await expect.poll(() => termText(w)).toContain("web-3:app$");
      const name = await w.evaluate(() => (window as unknown as Kw).__kw.windowName);
      await w.close();
      await expect.poll(() => page.evaluate(() => (window as unknown as Kw).__kw.bridge().windows().then((l) => l.map((x) => x.name)))).not.toContain(name);
      // the pane of a closed window is gone everywhere
      expect(Object.keys((await inspect(page)).panes)).toEqual(["v1"]);
    });

    type KwTab = { __kw: { windowName: string; sendTab(id: string, to: string, at: number): Promise<void>; detachTab(id: string, at?: { x: number; y: number }): Promise<void>; inspect(): Inspect & { focusedPane: string } } };

    test("a tab dragged out of the window gets a window of its own with all its panes, and moves back into a place in the tab bar", async ({ page }) => {
      await openStatic(page);
      // t1: the listing; t3: a listing and a shell below it
      await page.keyboard.press("ControlOrMeta+T");
      await expect.poll(async () => (await inspect(page)).tabs.length).toBe(2);
      await openStatic(page, false);
      await select(page, "s-web-3");
      await page.keyboard.press("x");
      await expect.poll(() => termText(page)).toContain("web-3:app$");
      await page.keyboard.type("echo before");
      await page.keyboard.press("Enter");
      await expect.poll(() => termText(page)).toContain("echo before\necho before");
      const s0 = await inspect(page);
      const tab = s0.tabs[1]!;
      const [table, shell] = (tab.layout as { children: { id: string }[] }).children.map((c) => c.id);
      const serverId = s0.panes[table!]!.serverId;
      const session = ((await focused(page)) as unknown as { term: { session: string } }).term.session;
      const popup = page.waitForEvent("popup");
      await page.evaluate((id) => (window as unknown as KwTab).__kw.detachTab(id, { x: 40, y: 40 }), tab.id);
      const w = await popup;
      await expect.poll(() => w.evaluate(() => !!(window as unknown as Partial<KwTab>).__kw && (window as unknown as KwTab).__kw.windowName)).toMatch(/^w\d+$/);
      // there: the same table watch and shell, laid out as they were, the shell focused
      await expect.poll(async () => (await inspect(w)).tabs.length).toBe(1);
      const s1 = await inspect(w);
      expect(s1.tabs[0]!.layout).toMatchObject({ type: "split", dir: "column", children: [{ type: "pane" }, { type: "pane" }] });
      const [t2, sh2] = (s1.tabs[0]!.layout as { children: { id: string }[] }).children.map((c) => c.id);
      await expect.poll(async () => (await inspect(w)).panes[t2!]?.serverId).toBe(serverId);
      await expect.poll(async () => (await inspect(w)).panes[t2!]?.rows.some((r) => r.key === "s-web-1")).toBe(true);
      expect(s1.focusedPane).toBe(sh2);
      await expect.poll(async () => ((await focused(w)) as unknown as { term?: { session: string } }).term?.session).toBe(session);
      await expect.poll(() => termText(w)).toContain("echo before\necho before");
      await w.locator("[data-terminal]").click();
      await w.keyboard.type("echo there");
      await w.keyboard.press("Enter");
      await expect.poll(() => termText(w)).toContain("echo there\necho there");
      // gone here, with both its panes
      const s2 = await inspect(page);
      expect(s2.tabs.map((t) => t.id)).toEqual(["t1"]);
      expect(Object.keys(s2.panes)).not.toContain(table);
      expect(Object.keys(s2.panes)).not.toContain(shell);
      // back, before the first tab: the window it leaves closes
      const closed = w.waitForEvent("close");
      await w.evaluate(() => {
        const kw = (window as unknown as KwTab).__kw;
        return kw.sendTab(kw.inspect().tabs[0]!.id, "main", 0);
      });
      await closed;
      await expect.poll(async () => (await inspect(page)).tabs.length).toBe(2);
      const s3 = await inspect(page);
      expect(s3.activeTab).toBe(0);
      expect(s3.tabs[1]!.id).toBe("t1");
      await expect.poll(async () => ((await focused(page)) as unknown as { term?: { session: string } }).term?.session).toBe(session);
      await expect.poll(() => termText(page)).toContain("echo there\necho there");
      await page.keyboard.type("echo back");
      await page.keyboard.press("Enter");
      await expect.poll(() => termText(page)).toContain("echo back\necho back");
    });

    test("another window's tab drag over this one marks its place in the tab bar, and the drop tells it", async ({ page }) => {
      await openStatic(page);
      await page.keyboard.press("ControlOrMeta+T"); // t1, t3
      await expect.poll(async () => (await inspect(page)).tabs.length).toBe(2);
      const w = await detach(page, "v1");
      const answers: unknown[] = [];
      await w.exposeFunction("kwAnswer", (m: unknown) => void answers.push(m));
      await w.evaluate(() => {
        const kw = (window as unknown as { __kw: { bridge(): { onWindow(cb: (m: { kind: string; data: unknown }) => void): void } } }).__kw;
        kw.bridge().onWindow((m) => m.kind === "dragtarget" && (window as unknown as { kwAnswer(d: unknown): void }).kwAnswer(m.data));
      });
      type Send = { __kw: { bridge(): { sendWindow(to: string, kind: string, data: unknown): Promise<void> } } };
      const send = (kind: string, data: unknown) => w.evaluate(([k, d]) => (window as unknown as Send).__kw.bridge().sendWindow("main", k, d), [kind, data] as const);
      // over the left half of the only tab: before it
      const first = (await page.getByRole("tab").first().boundingBox())!;
      await send("dragover", { what: "tab", title: "moving", x: first.x + 4, y: first.y + first.height / 2 });
      await expect(page.getByLabel("drop target")).toBeVisible();
      await expect(page.getByLabel("moving tab")).toHaveText("moving");
      await expect.poll(() => answers.at(-1)).toEqual({ target: { at: 0 }, drop: false });
      // over the panes: after the last tab
      const main = (await page.locator("main").boundingBox())!;
      await send("dragover", { what: "tab", title: "moving", x: main.x + main.width / 2, y: main.y + main.height / 2 });
      await expect.poll(() => answers.at(-1)).toEqual({ target: { at: 1 }, drop: false });
      await send("dragdrop", {});
      await expect.poll(() => answers.at(-1)).toEqual({ target: { at: 1 }, drop: true });
      await expect(page.getByLabel("drop target")).toBeHidden();
    });

    test("a split object view moving with its table's tab keeps the table's watch and follows it there", async ({ page }) => {
      await openStatic(page);
      await page.keyboard.press("ControlOrMeta+T");
      await expect.poll(async () => (await inspect(page)).tabs.length).toBe(2);
      await openStatic(page, false);
      await select(page, "s-web-1");
      await page.keyboard.press("Shift+Enter");
      await expect.poll(async () => (await inspect(page)).objects[(await inspect(page)).focusedPane]?.split).toBe(true);
      await page.locator(`section[data-pane="${(await inspect(page)).focusedPane}"]`).getByRole("checkbox", { name: "follow selection" }).check();
      await expect.poll(async () => (await inspect(page)).objects[(await inspect(page)).focusedPane]?.follow).toBe(true);
      const s0 = await inspect(page);
      const serverId = s0.panes[(s0.tabs[1]!.layout as { children: { id: string }[] }).children[0]!.id]!.serverId;
      const popup = page.waitForEvent("popup");
      await page.evaluate((id) => (window as unknown as KwTab).__kw.detachTab(id), s0.tabs[1]!.id);
      const w = await popup;
      await expect.poll(async () => (await inspect(w).catch(() => undefined))?.tabs.length).toBe(1);
      const s1 = await inspect(w);
      const [table, view] = (s1.tabs[0]!.layout as { children: { id: string }[] }).children.map((c) => c.id);
      // the same watch, shared: no second one opened
      await expect.poll(async () => (await inspect(w)).panes[view!]?.serverId).toBe(serverId);
      expect(s1.panes[table!]!.serverId).toBe(serverId);
      expect(s1.objects[view!]).toMatchObject({ split: true, from: table, follow: true });
    });

    test("a group dragged out of the window gets a window of its own with its tabs, and comes back as a group", async ({ page }) => {
      type Grouped = { tabs: { id: string; group?: string }[]; groups: Record<string, { name?: string }> };
      type KwGroup = { __kw: { windowName: string; sendGroup(g: string, to: string, at: number): Promise<void>; detachGroup(g: string, at?: { x: number; y: number }): Promise<void>; inspect(): Grouped } };
      const state = async (p: Page) => (await inspect(p)) as unknown as Grouped;
      await openStatic(page);
      const first = (await state(page)).tabs[0]!.id;
      await page.keyboard.press("ControlOrMeta+T");
      await page.keyboard.press("Alt+ControlOrMeta+G");
      await page.keyboard.type("incident");
      await page.keyboard.press("Enter");
      await page.keyboard.press("ControlOrMeta+T");
      await expect.poll(async () => (await state(page)).tabs.map((t) => !!t.group)).toEqual([false, true, true]);
      const g = (await state(page)).tabs[1]!.group!;
      const popup = page.waitForEvent("popup");
      await page.evaluate((g) => (window as unknown as KwGroup).__kw.detachGroup(g, { x: 40, y: 40 }), g);
      const w = await popup;
      await expect.poll(() => w.evaluate(() => !!(window as unknown as Partial<KwGroup>).__kw && (window as unknown as KwGroup).__kw.windowName)).toMatch(/^w\d+$/);
      // there: both tabs, a group of that window's with its name
      await expect.poll(async () => (await state(w)).tabs.length).toBe(2);
      const there = await state(w);
      const g1 = there.tabs[0]!.group!;
      expect(there.tabs[1]!.group).toBe(g1);
      expect(there.groups[g1]).toMatchObject({ name: "incident" });
      await expect(w.getByRole("button", { name: /^group incident/ })).toBeVisible();
      // gone here
      expect((await state(page)).tabs.map((t) => t.id)).toEqual([first]);
      expect((await state(page)).groups).toEqual({});
      // back, first: the window it leaves closes
      const closed = w.waitForEvent("close");
      await w.evaluate(() => {
        const kw = (window as unknown as KwGroup).__kw;
        return kw.sendGroup(kw.inspect().tabs[0]!.group!, "main", 0);
      });
      await closed;
      await expect.poll(async () => (await state(page)).tabs.map((t) => !!t.group)).toEqual([true, true, false]);
      expect(Object.values((await state(page)).groups)).toMatchObject([{ name: "incident" }]);
    });
  });

  test("the terminal keeps terminal.scrollback lines (config.yaml: 20000), more than the old 5000", async ({ page }) => {
    await openStatic(page);
    await select(page, "s-web-3");
    await page.keyboard.press("x");
    await expect.poll(() => termText(page)).toContain("$");
    await page.keyboard.type("seq 12000");
    await page.keyboard.press("Enter");
    const term = async () => {
      const s = await inspect(page);
      const id = (s.panes[s.focusedPane] as unknown as { term: { session: string } }).term.session;
      return (s as unknown as { terminals: Record<string, { scrollback: number; lines: number; first?: string }> }).terminals[id]!;
    };
    await expect.poll(async () => (await term()).lines).toBeGreaterThan(12000);
    const t = await term();
    expect(t.scrollback).toBe(20000);
    expect(t.first).toBe("tape shell in shop/web-3"); // nothing dropped yet: the first line is still there
    await page.keyboard.press("Control+D");
    await expect.poll(async () => (await inspect(page)).focus).toBe("table");
  });

  test("terminal.copyOnSelect: off by default, on it copies a mouse selection when released", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
    await openStatic(page);
    await select(page, "s-web-3");
    await page.keyboard.press("x");
    await expect.poll(() => termText(page)).toContain("$");
    await page.evaluate(() => navigator.clipboard.writeText("before"));
    // off: selecting copies nothing
    await dragFirstRow(page, "[data-terminal]");
    await page.waitForTimeout(200);
    expect(await clipboard()).toBe("before");
    // on (a reloaded config applies to the open terminal)
    await setCopyOnSelect(page, true);
    await dragFirstRow(page, "[data-terminal]");
    await expect.poll(clipboard).toBe("tape shell in shop/web-3");
    // the shell still has the keyboard
    await page.keyboard.type("echo still here");
    await page.keyboard.press("Enter");
    await expect.poll(() => termText(page)).toContain("echo still here\necho still here");
    await setCopyOnSelect(page, false);
  });

  test("⌘F finds in the terminal (as Monaco's find): live, ⏎ / ⇧⏎ / ⌘G step, options, esc back to the shell", async ({ page }) => {
    await openStatic(page);
    await select(page, "s-web-3");
    await page.keyboard.press("x");
    await expect.poll(() => termText(page)).toContain("$");
    await page.keyboard.type("seq 300");
    await page.keyboard.press("Enter");
    await expect.poll(() => termText(page)).toContain("300");
    await page.keyboard.press("ControlOrMeta+F");
    const bar = page.getByRole("search", { name: "find in terminal" });
    const field = bar.getByRole("textbox", { name: "find" });
    await expect(field).toBeFocused();
    expect((await inspect(page)).focus).toBe("termfind");
    // live: lines containing 25 — 25, 125, 225, 250 … 259
    await page.keyboard.type("25");
    await expect(bar.getByLabel("matches")).toHaveText(/^\d+ of 13$/);
    const at = async () => Number((await bar.getByLabel("matches").innerText()).split(" ")[0]);
    const first = await at();
    await page.keyboard.press("Enter"); // ⏎: next, not typed into the field and not sent to the shell
    await expect.poll(at).toBe((first % 13) + 1);
    await expect(field).toHaveValue("25");
    await page.keyboard.press("Shift+Enter");
    await expect.poll(at).toBe(first);
    await page.keyboard.press("ControlOrMeta+G");
    await expect.poll(at).toBe((first % 13) + 1);
    // whole word: only the line "25" itself
    await bar.getByRole("button", { name: /whole word/ }).click();
    await expect(bar.getByLabel("matches")).toHaveText("1 of 1");
    await expect(field).toBeFocused(); // toggles keep the focus in the field
    await bar.getByRole("button", { name: /whole word/ }).click();
    // a click into the terminal: the bar stays, but ⏎ is the shell's again
    await page.locator("[data-terminal] canvas").click();
    await expect.poll(async () => (await inspect(page)).focus).toBe("terminal");
    await expect(bar).toBeVisible();
    await page.keyboard.type("echo hi");
    await page.keyboard.press("Enter");
    await expect.poll(() => termText(page)).toContain("$ echo hi\necho hi"); // not a find step
    await field.click();
    expect((await inspect(page)).focus).toBe("termfind");
    // regex (⌥⌘R): lines that are exactly 2 digits starting with 9 — 90 … 99
    await field.fill("^9\\d$");
    await page.keyboard.press("Alt+Meta+R");
    await expect(bar.getByRole("button", { name: /regular expression/ })).toHaveAttribute("aria-pressed", "true");
    await expect(bar.getByLabel("matches")).toHaveText(/ of 10$/);
    await field.fill("no such text");
    await expect(bar.getByLabel("matches")).toHaveText("no results");
    // Esc: bar closed, the shell has the keys again
    await page.keyboard.press("Escape");
    await expect(bar).toHaveCount(0);
    expect((await inspect(page)).focus).toBe("terminal");
    await page.keyboard.type("echo back");
    await page.keyboard.press("Enter");
    await expect.poll(() => termText(page)).toContain("$ echo back\necho back"); // the tape shell echoes the line
    // ⌘F again: the last query and options are still there
    await page.keyboard.press("ControlOrMeta+F");
    await expect(field).toHaveValue("no such text");
    await expect(bar.getByRole("button", { name: /regular expression/ })).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+D");
    await expect.poll(async () => (await inspect(page)).focus).toBe("table");
  });

  test("⌃D in the shell ends the session and closes the pane", async ({ page }) => {
    await openStatic(page);
    await select(page, "s-web-3");
    await page.keyboard.press("x");
    await expect.poll(() => termText(page)).toContain("$");
    // the tape's shell ends on EOF, like a real one
    await page.keyboard.press("Control+D");
    await expect.poll(async () => Object.values((await inspect(page)).panes).some((p) => (p as { term?: unknown }).term)).toBe(false);
    const s = await inspect(page);
    expect(s.focus).toBe("table");
    expect(Object.keys(s.panes)).toHaveLength(1);
  });

  test("⌃D in one of two shells hands the keys to the other: ⌃D ends that one too", async ({ page }) => {
    const shells = async () => Object.values((await inspect(page)).panes).filter((p) => (p as { term?: unknown }).term).length;
    await openStatic(page);
    await select(page, "s-web-3");
    await page.keyboard.press("x");
    await expect.poll(() => termText(page)).toContain("$");
    // back to the table for a second shell: it opens right below it, above the first
    await page.keyboard.press("ControlOrMeta+BracketLeft");
    await expect.poll(async () => (await inspect(page)).focus).toBe("table");
    await page.keyboard.press("x");
    await expect.poll(shells).toBe(2);
    await expect.poll(async () => (await terminalScreens(page)).filter((t) => t.includes("$")).length).toBe(2);
    // the bottom shell ends: the one above it gets the focus, and its pane moves in the DOM
    await page.keyboard.press("ControlOrMeta+BracketRight");
    await page.keyboard.press("Control+D");
    await expect.poll(shells).toBe(1);
    expect((await inspect(page)).focus).toBe("terminal");
    await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest("[data-terminal]"))).toBe(true);
    await page.keyboard.press("Control+D");
    await expect.poll(shells).toBe(0);
    expect((await inspect(page)).focus).toBe("table");
  });

  test("⌃⇧D closes the shell pane even when the shell ignores ⌃D", async ({ page }) => {
    await openStatic(page);
    await select(page, "s-web-3");
    await page.keyboard.press("x");
    await expect.poll(() => termText(page)).toContain("$");
    await page.keyboard.type("x"); // the tape shell ignores ⌃D on a non-empty line, like a busy one
    await page.keyboard.press("Control+D");
    expect(Object.values((await inspect(page)).panes).some((p) => (p as { term?: unknown }).term)).toBe(true);
    await page.keyboard.press("Control+Shift+D");
    await expect.poll(async () => Object.values((await inspect(page)).panes).some((p) => (p as { term?: unknown }).term)).toBe(false);
    const s = await inspect(page);
    expect(s.focus).toBe("table");
    expect(s.tabs).toHaveLength(1);
  });

  test("exit in the shell closes the pane too", async ({ page }) => {
    await openStatic(page);
    await select(page, "s-web-3");
    await page.keyboard.press("x");
    await expect.poll(() => termText(page)).toContain("$");
    await page.keyboard.type("exit 2");
    await page.keyboard.press("Enter");
    await expect.poll(async () => Object.values((await inspect(page)).panes).some((p) => (p as { term?: unknown }).term)).toBe(false);
    expect((await inspect(page)).focus).toBe("table");
  });
  test("x on a pod with several containers asks which one; the default is highlighted", async ({ page }) => {
    await openStatic(page);
    await select(page, "s-web-4");
    await page.keyboard.press("x");
    const picker = page.getByRole("menu", { name: "exec into web-4" });
    await expect(picker).toMatchAriaSnapshot(`
      - menu "exec into web-4":
        - text: exec into web-4
        - menuitem "app running · default"
        - menuitem "worker CrashLoopBackOff" [disabled]
        - menuitem "setup init · Completed" [disabled]
        - menuitem "proxy sidecar · running"
        - text: ⏎ exec · esc cancel
    `);
    expect((await inspect(page)).focus).toBe("menu");
    await expect(picker.locator("[data-active]")).toContainText("app");
    // j skips the containers that aren't running; at the end it stays
    await page.keyboard.press("j");
    await expect(picker.locator("[data-active]")).toContainText("proxy");
    await page.keyboard.press("j");
    await expect(picker.locator("[data-active]")).toContainText("proxy");
    await page.keyboard.press("Enter");
    await expect(picker).toHaveCount(0);
    await expect.poll(async () => (await inspect(page)).focus).toBe("terminal");
    const s = await inspect(page);
    expect((s.panes[s.focusedPane] as unknown as { term?: { container: string } }).term).toMatchObject({ container: "proxy" });
    await expect.poll(() => termText(page)).toContain("web-4:proxy$");
    await page.keyboard.press("Control+D");
    await expect.poll(async () => (await inspect(page)).focus).toBe("table");
  });

  test("container picker: x ⏎ enters the default; esc cancels without a session", async ({ page }) => {
    await openStatic(page);
    await select(page, "s-web-4");
    const sel = (await focused(page)).selected;
    await page.keyboard.press("x");
    const picker = page.getByRole("menu", { name: "exec into web-4" });
    await expect(picker).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(picker).toHaveCount(0);
    expect((await inspect(page)).focus).toBe("table");
    expect((await focused(page)).selected).toBe(sel);
    expect(Object.values((await inspect(page)).panes).some((p) => (p as { term?: unknown }).term)).toBe(false);
    // the same key twice: the highlighted default
    await page.keyboard.press("x");
    await expect(picker).toBeVisible();
    await page.keyboard.press("Enter");
    await expect.poll(() => termText(page)).toContain("web-4:app$");
    await page.keyboard.press("Control+D");
    await expect.poll(async () => (await inspect(page)).focus).toBe("table");
  });

  test("container picker, then the confirmation naming the container (dev context)", async ({ page }) => {
    await openStatic(page, "tape-dev");
    await select(page, "s-web-1");
    await page.keyboard.press("x");
    const picker = page.getByRole("menu", { name: "exec into web-1" });
    await picker.getByRole("menuitem", { name: /sidecar/ }).click();
    const confirm = page.getByRole("alertdialog", { name: "confirm exec" });
    await expect(confirm).toContainText("exec e2e-static/web-1 -n shop on tape-dev (container sidecar)");
    await page.keyboard.press("Enter");
    await expect.poll(() => termText(page)).toContain("web-1:sidecar$");
    await page.keyboard.press("Control+D");
    await expect.poll(async () => (await inspect(page)).focus).toBe("table");
  });

  // b and n share an image history, and n remembers the last ops pod's settings: in order, on one backend
  test.describe(() => {
    test.describe.configure({ mode: "default" });

    // b: debug container. The tape fake runs the echo shell in it (prompt pod:debugger-xxxxx) and fails images "fail/…".
    test("b asks for the image (prefilled from config.yaml), target and profile; the shell opens below", async ({ page }) => {
      await openStatic(page);
      await select(page, "s-web-1"); // never deleted (web-0 is, by an earlier test)
      await page.keyboard.press("b");
      const dialog = page.getByRole("dialog", { name: "debug container" });
      const image = dialog.getByRole("combobox", { name: "image" });
      await expect(image).toHaveValue("nicolaka/netshoot");
      await expect(image).toBeFocused();
      // focusing doesn't open the suggestions; typing or ↓ does
      await expect(image).toHaveAttribute("aria-expanded", "false");
      await expect(dialog.getByRole("listbox", { name: "image suggestions" })).toHaveCount(0);
      expect((await inspect(page)).focus).toBe("dialog");
      await image.fill("busybox:1.36");
      // target and profile are completion fields too: the pod's default container is preselected
      const target = dialog.getByRole("combobox", { name: "target" });
      await expect(target).toHaveValue("app");
      await page.keyboard.press("Tab"); // the image list is open from typing: ⇥ accepts there and stays
      await target.focus();
      await page.keyboard.press("ArrowDown"); // every container, with kind, state and the default
      await expect(dialog.getByRole("listbox", { name: "target suggestions" }).getByRole("option")).toHaveText(["appdefault", "sidecar"]); // web-1 reports no state
      await target.pressSequentially("sid");
      await page.keyboard.press("Tab"); // completes to the match
      await expect(target).toHaveValue("sidecar");
      const profile = dialog.getByRole("combobox", { name: "profile" });
      await expect(profile).toHaveValue("general");
      await profile.focus();
      await page.keyboard.press("ArrowDown");
      const profiles = dialog.getByRole("listbox", { name: "profile suggestions" });
      await expect(profiles.getByRole("option")).toHaveCount(5);
      // a narrow field: every name stays readable (the long hints give way), no sideways scrolling
      for (const name of await profiles.locator("li > span:first-child").all()) {
        expect(await name.evaluate((el) => el.scrollWidth <= el.clientWidth && el.clientWidth > 0)).toBe(true);
      }
      expect(await profiles.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await profile.pressSequentially("net");
      await expect(dialog).not.toContainText("SYS_PTRACE"); // a half-typed name has no hint
      // ⏎ on the highlighted suggestion only takes it; the dialog stays
      await page.keyboard.press("Enter");
      await expect(profile).toHaveValue("netadmin");
      await expect(dialog.getByRole("listbox", { name: "profile suggestions" })).toHaveCount(0);
      await expect(dialog).toContainText("NET_ADMIN + NET_RAW");
      // the next ⏎ starts (from any field)
      await page.keyboard.press("Enter");
      await expect(dialog).toHaveCount(0);
      await expect.poll(async () => (await inspect(page)).focus).toBe("terminal");
      const s = await inspect(page);
      const term = (s.panes[s.focusedPane] as unknown as { term: { container: string; debug?: { image: string; target?: string } } }).term;
      expect(term.container).toMatch(/^debugger-[a-z0-9]{5}$/);
      expect(term.debug).toEqual({ image: "busybox:1.36", target: "sidecar" });
      const header = page.locator("section[data-pane] header").filter({ hasText: "debug" });
      await expect(header).toContainText(`web-1/${term.container}`);
      await expect(header).toContainText("busybox:1.36 · target sidecar");
      await expect.poll(() => termText(page)).toContain(`web-1:${term.container}$`);
      // what the kubelet reports until the container runs (image pull …)
      expect(await termText(page)).toContain('Pulling: Pulling image "busybox:1.36"');
      expect(await termText(page)).toContain('profile netadmin, target "sidecar"');
      await page.keyboard.press("Control+D");
      await expect.poll(async () => (await inspect(page)).focus).toBe("table");
    });

    test("debug volumes: the target's mounts at their paths (mirrored), every pod volume under /volumes (organized)", async ({ page }) => {
      await openStatic(page);
      await select(page, "s-web-1"); // app mounts data, and conf with a subPath; nothing mounts cache
      await page.keyboard.press("b");
      let dialog = page.getByRole("dialog", { name: "debug container" });
      let volumes = dialog.getByRole("radiogroup", { name: "mount volumes" });
      // radios, each with what it mounts; the default: mirrored, the target's mounts
      await expect(volumes.getByRole("radio")).toHaveCount(3);
      await expect(volumes.getByRole("radio", { name: "mirrored" })).toBeChecked();
      await expect(volumes.getByRole("radio", { name: "organized" })).not.toBeChecked();
      await expect(volumes.getByRole("radio", { name: "none" })).not.toBeChecked();
      await expect(volumes.locator("label")).toHaveText(["mirroredapp's mounts, at their paths", "organizedevery pod volume, under /volumes/<name>", "noneno volumes (as kubectl debug)"]);
      // the descriptions are shown whole, not cut off
      for (const d of await volumes.locator("label > span:last-child").all()) {
        expect(await d.evaluate((el) => el.scrollWidth <= el.clientWidth && el.clientWidth > 0)).toBe(true);
      }
      await page.keyboard.press("Enter");
      await expect(dialog).toHaveCount(0);
      // a subPath mount can't be copied: its volume whole, under /volumes
      await expect.poll(() => termText(page)).toContain("mounting data → /data, conf → /volumes/conf (ro)");
      expect(await termText(page)).toContain("conf is a subPath mount in app: mounted whole at /volumes/conf");
      await expect.poll(() => termText(page)).toContain('target "app", mounts data:/data conf:/volumes/conf)');
      await page.keyboard.press("Control+D");
      await expect.poll(async () => (await inspect(page)).focus).toBe("table");

      await page.keyboard.press("b");
      dialog = page.getByRole("dialog", { name: "debug container" });
      volumes = dialog.getByRole("radiogroup", { name: "mount volumes" });
      await volumes.getByRole("radio", { name: "mirrored" }).focus();
      await page.keyboard.press("ArrowDown"); // the next radio
      await expect(volumes.getByRole("radio", { name: "organized" })).toBeChecked();
      await page.keyboard.press("Enter"); // starts, from the radio too
      await expect(dialog).toHaveCount(0);
      await expect.poll(() => termText(page)).toContain("mounting data → /volumes/data, conf → /volumes/conf, cache → /volumes/cache");
      await page.keyboard.press("Control+D");
      await expect.poll(async () => (await inspect(page)).focus).toBe("table");
    });

    test("debug: images that started are offered next time (history); esc cancels", async ({ page }) => {
      await openStatic(page);
      await select(page, "s-web-3");
      await page.keyboard.press("b");
      const dialog = page.getByRole("dialog", { name: "debug container" });
      const image = dialog.getByRole("combobox", { name: "image" });
      await image.fill("alpine:3.20");
      await image.press("Enter");
      await expect.poll(() => termText(page)).toContain("$");
      await page.keyboard.press("Control+D");
      await expect.poll(async () => (await inspect(page)).focus).toBe("table");
      // a failed image isn't remembered
      await page.keyboard.press("b");
      await image.fill("fail/nope");
      await image.press("Enter");
      await expect(page.getByLabel("session ended")).toContainText("ImagePullBackOff");
      await page.keyboard.press("Control+D"); // the pane stays with the reason until closed
      await expect.poll(async () => (await inspect(page)).focus).toBe("table");
      await page.keyboard.press("b");
      await expect(image).toHaveValue("nicolaka/netshoot"); // the configured default still wins
      await expect(dialog.getByRole("listbox", { name: "image suggestions" })).toHaveCount(0);
      await page.keyboard.press("ArrowDown"); // ↓ browses them
      const offered = await dialog.getByRole("listbox", { name: "image suggestions" }).getByRole("option").allInnerTexts();
      expect(offered[0]).toContain("nicolaka/netshoot");
      expect(offered[0]).toContain("config.yaml");
      expect(offered.some((o) => o.includes("alpine:3.20"))).toBe(true);
      expect(offered.some((o) => o.includes("fail/nope"))).toBe(false);
      // history entries have a ✕ (mouse only: keys are typing here); the configured image belongs to config.yaml
      const list = dialog.getByRole("listbox", { name: "image suggestions" });
      await expect(list.getByRole("button", { name: "remove nicolaka/netshoot" })).toHaveCount(0);
      await expect(list.getByRole("button", { name: "remove alpine:3.20" })).toBeVisible();
      // ✕ removes it at once; the list stays open, the field keeps focus and its text
      await list.getByRole("button", { name: "remove busybox:1.36" }).click(); // from the first debug test
      await expect(list).not.toContainText("busybox:1.36");
      await expect(list).toContainText("alpine:3.20");
      await expect(image).toBeFocused();
      await expect(image).toHaveValue("nicolaka/netshoot");
      // gone for good: the next dialog doesn't offer it either
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await page.keyboard.press("b");
      await expect(image).toBeFocused(); // b opens the dialog after a round trip: ↓ before that would go to the table
      await page.keyboard.press("ArrowDown");
      await expect(list).toContainText("alpine:3.20");
      await expect(list).not.toContainText("busybox:1.36");
      await page.keyboard.press("Escape");
      await expect(dialog).toBeVisible();
      // ⏎ on a suggestion takes it into the field and closes the list; nothing starts yet
      await image.fill("nicolaka");
      await expect(list.getByRole("option", { selected: true })).toContainText("nicolaka/netshoot");
      await page.keyboard.press("Enter");
      await expect(image).toHaveValue("nicolaka/netshoot");
      await expect(dialog.getByRole("listbox", { name: "image suggestions" })).toHaveCount(0);
      await expect(dialog).toBeVisible();
      // an empty image is refused in the dialog
      await image.fill(" ");
      await image.press("Enter");
      await expect(dialog.getByRole("alert")).toHaveText("an image is needed, e.g. busybox");
      // as in ⌘O: an open suggestion list closes first, the next Esc closes the dialog
      await page.keyboard.press("Escape");
      await expect(dialog.getByRole("listbox", { name: "image suggestions" })).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      expect((await inspect(page)).focus).toBe("table");
      expect(Object.values((await inspect(page)).panes).some((p) => (p as { term?: unknown }).term)).toBe(false);
    });

    test("debug on a dev context: the confirmation names image, profile, target and volumes", async ({ page }) => {
      await openStatic(page, "tape-dev");
      await select(page, "s-web-1");
      await page.keyboard.press("b");
      const dialog = page.getByRole("dialog", { name: "debug container" });
      // a typo is refused in the dialog; an empty target is none
      const target = dialog.getByRole("combobox", { name: "target" });
      await target.fill("nope");
      await target.press("Enter");
      await expect(dialog.getByRole("alert")).toContainText('no container "nope" to target (app, sidecar; empty = none)');
      await target.fill("");
      // no target, no mounts to mirror
      const volumes = dialog.getByRole("radiogroup", { name: "mount volumes" });
      await expect(volumes.getByRole("radio", { name: "mirrored" })).toBeChecked();
      await expect(volumes).toContainText("the target's mounts, at their paths (needs a target)");
      await target.press("Enter");
      await expect(dialog.getByRole("alert")).toContainText("volumes mirrored needs a target (without one: organized or none)");
      await volumes.getByRole("radio", { name: "organized" }).check();
      await page.keyboard.press("Enter");
      const confirm = page.getByRole("alertdialog", { name: "confirm debug" });
      await expect(confirm).toContainText("debug e2e-static/web-1 -n shop on tape-dev (image nicolaka/netshoot, profile general, volumes organized)");
      await page.keyboard.press("Enter");
      await expect.poll(() => termText(page)).toContain('target ""');
      await page.keyboard.press("Control+D");
      await expect.poll(async () => (await inspect(page)).focus).toBe("table");
    });

    test("debug is refused on read-only contexts and non-pods, without a dialog", async ({ page }) => {
      await openStatic(page, "tape-prod");
      await select(page, "s-web-1");
      await page.keyboard.press("b");
      await expect(page.getByLabel("message")).toContainText("read-only context");
      await expect(page.getByRole("dialog", { name: "debug container" })).toHaveCount(0);
      await page.keyboard.press("ControlOrMeta+O");
      await pickContext(page, "tape-dev");
      await page.getByRole("combobox", { name: "resource" }).fill("e2e-static");
      await page.keyboard.press("Enter");
      await expect.poll(async () => (await focused(page)).rows.some((r) => r.key === "s-cfg")).toBe(true);
      await select(page, "s-cfg");
      await page.keyboard.press("b");
      await expect(page.getByLabel("message")).toContainText("debug needs a pod, not configmap");
    });

    // n: ops pod on a node. Nodes complete from the nodes tape (Go's shared nodes watch); the tape
    // fake runs the echo shell (prompt node:ops-pod-…), names the shell command and fails images "fail/…".
    test("n on a pod: its node is prefilled, ↓ lists nodes, checkboxes set the pod; the shell opens below", async ({ page }) => {
      await openStatic(page);
      await select(page, "s-web-3"); // runs on ip-10-0-2-22 (nodes.yaml)
      await page.keyboard.press("n");
      const dialog = page.getByRole("dialog", { name: "node shell" });
      const node = dialog.getByRole("combobox", { name: "node" });
      await expect(node).toHaveValue("ip-10-0-2-22.ec2.internal");
      await expect(node).toBeFocused();
      expect((await inspect(page)).focus).toBe("dialog");
      // the list isn't open at first (⏎ takes the prefilled one); ↓ lists the nodes with pool, zone and state
      const list = dialog.getByRole("listbox", { name: "node suggestions" });
      await expect(list).toHaveCount(0);
      await page.keyboard.press("ArrowDown");
      await expect(list.getByRole("option")).toHaveCount(3);
      await expect(list).toContainText("worker-a · eu-1b · cordoned");
      await expect(list).toContainText("not ready (unknown) · etcd · eu-1c");
      await expect(list.getByRole("option", { selected: true })).toHaveText(/ip-10-0-1-11/);
      // highlighting the prefilled node and pressing ⏎ only takes it (closes the list), doesn't launch
      await node.fill("ip-10-0-2-22.ec2.internal"); // back to the prefilled one; it's the highlighted option
      await page.keyboard.press("ArrowDown");
      await expect(list.getByRole("option", { selected: true })).toContainText("ip-10-0-2-22.ec2.internal");
      await page.keyboard.press("Enter");
      await expect(dialog.getByRole("listbox", { name: "node suggestions" })).toHaveCount(0); // list closed
      await expect(dialog).toBeVisible(); // not launched
      expect((await inspect(page)).focus).toBe("dialog");
      await expect(node).toHaveValue("ip-10-0-2-22.ec2.internal");
      // config.yaml's image; nothing ran yet: host root and host network prechecked, in this order
      await expect(dialog.getByRole("combobox", { name: "image" })).toHaveValue("europe-docker.pkg.dev/gardener-project/releases/gardener/ops-toolbelt:latest");
      await expect(dialog.getByRole("group", { name: "host access" }).locator("label")).toHaveText(["chroot into /host", "host root at /host", "host network"]);
      await expect(dialog.getByRole("checkbox", { name: "chroot into /host" })).not.toBeChecked();
      await expect(dialog.getByRole("checkbox", { name: "host root at /host" })).toBeChecked();
      await expect(dialog.getByRole("checkbox", { name: "host network" })).toBeChecked();
      await node.fill("33");
      await page.keyboard.press("Tab"); // completes to the match
      await expect(node).toHaveValue("ip-10-0-3-33.ec2.internal");
      // chroot needs the mount: unchecking host root unchecks chroot, checking chroot checks it
      await dialog.getByRole("checkbox", { name: "chroot into /host" }).check();
      await expect(dialog).toContainText("shell chrooted into it");
      await dialog.getByRole("checkbox", { name: "host root at /host" }).uncheck();
      await expect(dialog.getByRole("checkbox", { name: "chroot into /host" })).not.toBeChecked();
      await dialog.getByRole("checkbox", { name: "chroot into /host" }).check();
      await expect(dialog.getByRole("checkbox", { name: "host root at /host" })).toBeChecked();
      await dialog.getByRole("checkbox", { name: "host network" }).uncheck();
      // the namespace completes from the context's namespaces
      const ns = dialog.getByRole("combobox", { name: "namespace" });
      await ns.fill("kube-s");
      await page.keyboard.press("Tab");
      await expect(ns).toHaveValue("kube-system");
      await dialog.getByRole("combobox", { name: "image" }).fill("busybox:ops");
      // nothing highlighted in the image's list: ⏎ starts (a second one would reach the table once the dialog is gone)
      await page.keyboard.press("Enter");
      await expect(dialog).toHaveCount(0);
      await expect.poll(async () => (await inspect(page)).focus).toBe("terminal");
      const header = page.locator("section[data-pane] header").filter({ hasText: "node shell" });
      await expect(header).toContainText("ip-10-0-3-33.ec2.internal");
      await expect(header).toContainText("busybox:ops · chroot · kube-system/ops-pod-kubewing-e2e-");
      await expect(header).not.toContainText("host network");
      await expect(header).toContainText("kube-system/ops-pod-kubewing-e2e-"); // the user (headless tapes: e2e)
      await expect.poll(() => termText(page)).toContain("ip-10-0-3-33.ec2.internal:ops-pod-kubewing-e2e-");
      expect(await termText(page)).toContain('Pulling: Pulling image "busybox:ops"');
      expect(await termText(page)).toContain('runs "chroot /host sh -c');
      await page.keyboard.press("Control+D");
      await expect.poll(async () => (await inspect(page)).focus).toBe("table");
      // the next dialog starts with what ran: namespace and checkboxes (history.yaml, so also after a restart)
      await page.keyboard.press("n");
      await expect(ns).toHaveValue("kube-system");
      await expect(dialog.getByRole("checkbox", { name: "chroot into /host" })).toBeChecked();
      await expect(dialog.getByRole("checkbox", { name: "host root at /host" })).toBeChecked();
      await expect(dialog.getByRole("checkbox", { name: "host network" })).not.toBeChecked();
      await ns.focus();
      await page.keyboard.press("ArrowDown");
      await expect(dialog.getByRole("listbox", { name: "namespace suggestions" }).getByRole("option").first()).toContainText("kube-systemlast used");
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
    });

    test("n on a row without a node (a config map): an empty node; unknown nodes and empty images are refused in the dialog", async ({ page }) => {
      await openStatic(page);
      await select(page, "s-cfg");
      await page.keyboard.press("n");
      const dialog = page.getByRole("dialog", { name: "node shell" });
      const node = dialog.getByRole("combobox", { name: "node" });
      await expect(node).toHaveValue("");
      await node.press("ArrowDown");
      await expect(dialog.getByRole("listbox", { name: "node suggestions" }).getByRole("option")).toHaveCount(3);
      await node.press("Escape");
      // checked in the dialog once the nodes are listed (before that Go refuses it: "no node … on tape")
      await expect(dialog.getByRole("status", { name: "node completion status" })).toHaveCount(0);
      await node.fill("nope");
      await node.press("Enter");
      await expect(dialog.getByRole("alert")).toHaveText('no node "nope" (↓ lists them)');
      await node.fill("ip-10-0-1-11.ec2.internal");
      await dialog.getByRole("combobox", { name: "image" }).fill(" ");
      await node.press("Enter");
      await expect(dialog.getByRole("alert")).toHaveText("an image is needed, e.g. the ops-toolbelt");
      // one image history with debug containers: an earlier debug's image and the last ops pod's are offered
      await dialog.getByRole("combobox", { name: "image" }).focus();
      await page.keyboard.press("ArrowDown");
      await expect(dialog.getByRole("listbox", { name: "image suggestions" })).toContainText("alpine:3.20");
      await expect(dialog.getByRole("listbox", { name: "image suggestions" })).toContainText("busybox:ops");
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      expect((await inspect(page)).focus).toBe("table");
      // n is only the table's: in a shell it's typed
      await select(page, "s-web-3");
      await page.keyboard.press("x"); // one container: straight to its shell
      await expect.poll(async () => (await inspect(page)).focus).toBe("terminal");
      await page.keyboard.press("n");
      await expect.poll(() => termText(page)).toContain("$ n"); // typed into the shell
      await expect(dialog).toHaveCount(0);
      await page.keyboard.press("Backspace"); // ⌃D ends the shell on an empty line only
      await page.keyboard.press("Control+D");
    });

    test("ops pod on a node row of a dev context: confirmed with its settings; a failed image keeps the pane", async ({ page }) => {
      const menu = (p: Page) => p.getByRole("menu");
      await ready(page);
      await page.keyboard.press("ControlOrMeta+O");
      await pickContext(page, "tape-dev");
      await page.getByRole("combobox", { name: "resource" }).fill("nodes");
      await page.keyboard.press("Enter");
      await expect.poll(async () => (await focused(page)).rows.length).toBe(3);
      await select(page, "n-1");
      // the context menu offers it on node rows
      await page.keyboard.press("ControlOrMeta+Enter");
      await expect(menu(page).getByRole("menuitem", { name: "node shell… n" })).toBeEnabled();
      await expect(menu(page).getByRole("menuitem", { name: /exec shell/ })).toHaveCount(0);
      await menu(page).getByRole("menuitem", { name: "node shell… n" }).click();
      const dialog = page.getByRole("dialog", { name: "node shell" });
      await expect(dialog).toContainText("of tape-dev");
      await expect(dialog.getByRole("combobox", { name: "node" })).toHaveValue("ip-10-0-1-11.ec2.internal");
      await dialog.getByRole("combobox", { name: "image" }).fill("fail/nope");
      await dialog.getByRole("combobox", { name: "image" }).press("Enter");
      const confirm = page.getByRole("alertdialog", { name: "confirm opspod" });
      // the remembered settings of the first ops pod test
      await expect(confirm).toContainText("node shell on node ip-10-0-1-11.ec2.internal on tape-dev (image fail/nope, namespace kube-system, chroot /host)");
      await page.keyboard.press("Enter");
      await expect(page.getByLabel("session ended")).toContainText("ImagePullBackOff");
      await expect.poll(() => termText(page)).toContain("deleting kube-system/ops-pod-kubewing-e2e-");
      await page.keyboard.press("Control+D");
      await expect.poll(async () => (await inspect(page)).focus).toBe("table");
    });

    test("ops pod with a persistent volume: bound ones complete, the claim's namespace is taken", async ({ page }) => {
      await openStatic(page);
      await select(page, "s-web-3");
      await page.keyboard.press("n");
      const dialog = page.getByRole("dialog", { name: "node shell" });
      const pv = dialog.getByRole("combobox", { name: "persistent volume" });
      await pv.focus();
      await page.keyboard.press("ArrowDown");
      const list = dialog.getByRole("listbox", { name: "persistent volume suggestions" });
      await expect(list.getByRole("option")).toHaveCount(3);
      await expect(list.getByRole("option", { name: /pv-etcd-main/ })).toContainText("garden/main-etcd-0 · 25Gi · gp3 · RWO");
      // not bound: listed with the reason, not pickable
      await expect(list.getByRole("option", { name: /pv-spare/ })).toHaveAttribute("aria-disabled", "true");
      await expect(list.getByRole("option", { name: /pv-spare/ })).toContainText("available, no claim to mount through");
      await pv.fill("spare");
      await page.keyboard.press("Tab");
      await expect(pv).toHaveValue("spare"); // ⇥ doesn't complete to it
      await pv.fill("etcd");
      await page.keyboard.press("Tab");
      await expect(pv).toHaveValue("pv-etcd-main");
      const ns = dialog.getByRole("combobox", { name: "namespace" });
      // a namespace set before (or remembered) must NOT be clobbered when a PV is selected,
      // and a conflict with the claim's namespace is flagged, not silently overwritten
      await ns.fill("kube-system");
      await expect(ns).toHaveValue("kube-system");
      await expect(dialog).toContainText("the volume mounts only in its claim's namespace garden");
      // empty → the pod lands in the claim's namespace (shown as the placeholder/hint, not forced in)
      await ns.fill("");
      await expect(dialog).toContainText("empty → the volume's claim namespace garden");
      await page.keyboard.press("Escape"); // close the namespace suggestion list before clicking below it
      await dialog.getByRole("checkbox", { name: "read-only" }).check();
      // an empty mount path uses the shown /pv
      await expect(dialog).toContainText("pv-etcd-main at /pv (read-only)");
      await dialog.getByRole("combobox", { name: "image" }).fill("busybox:pv");
      // ⏎ in the mount path field starts (empty = /pv)
      const mountPath = dialog.getByRole("textbox", { name: "mount path" });
      await mountPath.focus();
      await page.keyboard.press("Enter");
      await expect.poll(async () => (await inspect(page)).focus).toBe("terminal");
      const header = page.locator("section[data-pane] header").filter({ hasText: "node shell" });
      await expect(header).toContainText("garden/ops-pod-kubewing-e2e-");
      await expect(header).toContainText("pv-etcd-main at /pv (ro)");
      await page.keyboard.press("Control+D");
      await expect.poll(async () => (await inspect(page)).focus).toBe("table");
    });

    test("node shell resizes while its YAML shows, the editor taking the room; the form alone doesn't", async ({ page }) => {
      await openStatic(page);
      await select(page, "s-web-3");
      await page.keyboard.press("n");
      const dialog = page.getByRole("dialog", { name: "node shell" });
      await expect(dialog.locator("[data-grip]")).toHaveCount(0);
      await dialog.getByRole("button", { name: "show YAML…" }).click();
      const editor = dialog.locator("[data-editor=yaml]");
      await expect(editor.locator(".view-lines")).toContainText("kind: Pod");
      await expectResizable(page, dialog, -100, editor);
    });

    test("show YAML renders the pod; edited, it's what starts; edits that break the ops pod are refused", async ({ page }) => {
      // the YAML dialog nearly fills the config's 800px: nodeName would sit just below the editor's
      // rendered lines, and the resize below would hit the window's bottom edge
      await page.setViewportSize({ width: 1400, height: 1000 });
      await openStatic(page);
      await select(page, "s-web-3");
      await page.keyboard.press("n");
      const dialog = page.getByRole("dialog", { name: "node shell" });
      await dialog.getByRole("combobox", { name: "image" }).fill("busybox:yaml");
      await dialog.getByRole("combobox", { name: "namespace" }).fill("ops");
      await dialog.getByRole("button", { name: "show YAML…" }).click();
      const editor = dialog.locator("[data-editor=yaml] .view-lines");
      // the editor wraps as the YAML view does, ⌃W toggles it in a dialog's editor too
      await expect(dialog.locator("[data-editor=yaml]")).toHaveAttribute("data-wrap", "true");
      await dialog.getByRole("textbox", { name: "pod YAML" }).focus();
      await page.keyboard.press("Control+W");
      await expect(dialog.locator("[data-editor=yaml]")).toHaveAttribute("data-wrap", "false");
      await expect(editor).toContainText("nodeName: ip-10-0-2-22.ec2.internal");
      await expect(editor).toContainText("image: busybox:yaml");
      await expect(editor).toContainText("namespace: ops");
      // (the commented priorityClassName line is asserted precisely in the Go bridge test)
      // the form is locked while the YAML is what starts
      await expect(dialog.getByRole("combobox", { name: "image" })).toBeDisabled();
      await expect(dialog).toContainText("this is what starts");
      await expectResizable(page, dialog);
      // Esc in the find widget closes it, not the YAML
      const textarea = dialog.getByRole("textbox", { name: "pod YAML" });
      await textarea.focus();
      await page.keyboard.press("ControlOrMeta+F");
      await expect(dialog.locator(".find-widget.visible")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(editor).toBeVisible();
      await expect(dialog).not.toContainText("esc again drops");
      // edit: a spec-level field at the end of the YAML. Select-all then ArrowRight
      // collapses the cursor to the document end deterministically (⌘End can land
      // elsewhere after the find widget closed); insertText skips Monaco's auto-indent.
      const append = async (line: string) => {
        await textarea.focus();
        await page.keyboard.press("ControlOrMeta+A");
        await page.keyboard.press("ArrowRight");
        await page.keyboard.insertText("\n" + line);
      };
      await append("  priorityClassName: system-cluster-critical");
      await expect(dialog).toContainText("edited: this is what starts");
      // Esc on edits asks first; typing again takes the question back
      await page.keyboard.press("Escape");
      await expect(dialog).toContainText("esc again drops the YAML edits");
      await page.keyboard.type(" ");
      await page.keyboard.press("Backspace");
      await expect(dialog).not.toContainText("esc again drops");
      await page.keyboard.press("ControlOrMeta+Enter");
      await expect.poll(async () => (await inspect(page)).focus).toBe("terminal");
      const header = page.locator("section[data-pane] header").filter({ hasText: "node shell" });
      await expect(header).toContainText("busybox:yaml · ");
      await expect(header).toContainText("edited YAML");
      await expect(header).toContainText("ops/ops-pod-kubewing-e2e-");
      await page.keyboard.press("Control+D");
      await expect.poll(async () => (await inspect(page)).focus).toBe("table");

      // a broken edit: refused with the reason, the dialog and the YAML stay
      await page.keyboard.press("n");
      await dialog.getByRole("button", { name: "show YAML…" }).click();
      await expect(editor).toContainText("nodeName: ip-10-0-2-22.ec2.internal");
      await append("  bogusField: 1");
      await expect(editor).toContainText("bogusField"); // the edit landed before we submit
      await textarea.focus();
      await page.keyboard.press("ControlOrMeta+Enter");
      await expect(dialog.getByRole("alert")).toContainText("unknown field");
      // Esc twice drops the edits, back to the (unlocked) form; a third closes the dialog
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await expect(editor).toHaveCount(0);
      await expect(dialog.getByRole("combobox", { name: "image" })).toBeEnabled();
      await dialog.getByRole("combobox", { name: "image" }).focus();
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
    });
  });

  test("ops pods are refused on read-only contexts, in the dialog", async ({ page }) => {
    await openStatic(page, "tape-prod");
    await select(page, "s-web-3");
    await page.keyboard.press("n");
    const dialog = page.getByRole("dialog", { name: "node shell" });
    await expect(dialog.getByRole("combobox", { name: "node" })).toHaveValue("ip-10-0-2-22.ec2.internal");
    await page.keyboard.press("Enter");
    await expect(dialog.getByRole("alert")).toContainText("read-only context");
    await expect(dialog).toBeVisible();
  });

  test("f forwards the pod's ports; ⌥⌘P lists them, ⌫ stops", async ({ page }) => {
    await openStatic(page);
    await select(page, "s-web-1");
    await page.keyboard.press("f");
    const dialog = page.getByRole("dialog", { name: "port-forward" });
    const ports = dialog.getByRole("combobox", { name: "ports" });
    // several declared ports: nothing prefilled, a list to pick from instead
    await expect(ports).toHaveValue("");
    const declared = dialog.getByRole("listbox", { name: "declared ports" });
    await expect(declared.getByRole("option")).toHaveText(["8080http · TCP · app", "9090metrics · TCP · app", "5353dns · UDP · sidecar · can't forward"]);
    // the UDP-only port is listed but can't be picked: the highlight skips it
    await expect(declared.getByRole("option", { name: /5353/ })).toHaveAttribute("aria-disabled", "true");
    await page.keyboard.press("ArrowUp"); // wraps from the first to the last forwardable one
    await expect(declared.getByRole("option", { selected: true })).toContainText("9090");
    // typing a name filters; ⏎ picks, and a picked port isn't offered again
    await page.keyboard.type("met");
    await expect(declared.getByRole("option")).toHaveCount(1);
    await page.keyboard.press("Enter");
    await expect(ports).toHaveValue("9090:9090 ");
    await expect(declared.getByRole("option")).toHaveText(["8080http · TCP · app", "5353dns · UDP · sidecar · can't forward"]);
    // after a pick nothing is highlighted, and the hint says ⏎ forwards now; ↓ picks another
    await expect(declared.getByRole("option", { selected: true })).toHaveCount(0);
    await expect(dialog).toContainText("↓ pick a port · ⏎ forward on 127.0.0.1");
    await page.keyboard.press("ArrowDown");
    await expect(declared.getByRole("option", { selected: true })).toContainText("8080");
    await expect(dialog).toContainText("⏎ add the highlighted port");
    await page.keyboard.press("ArrowUp"); // wraps (the UDP port is skipped): still 8080, the only one left
    await expect(declared.getByRole("option", { selected: true })).toContainText("8080");
    await page.keyboard.press("Escape"); // an open list closes first, the dialog stays
    await expect(declared).toHaveCount(0);
    await expect(dialog).toBeVisible();
    // a typed spec still works as before
    await ports.fill("18080:8080");
    await page.keyboard.press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect(page.getByLabel("message")).toContainText("127.0.0.1:18080 → 8080");
    await expect(page.getByLabel("active port-forwards")).toHaveText("⇄ 1");
    await page.keyboard.press("ControlOrMeta+Alt+P");
    const list = page.getByRole("listbox", { name: "active port-forwards" });
    await expect(list.getByRole("option")).toHaveCount(1);
    await expect(list.getByRole("option").first()).toContainText("shop/web-1");
    expect((await inspect(page)).focus).toBe("forwards");
    await page.keyboard.press("x");
    await expect(list).toHaveCount(0);
    await expect(page.getByLabel("active port-forwards")).toHaveCount(0);
    await page.keyboard.press("Escape");
    expect((await inspect(page)).focus).toBe("table");
  });

  test("f again shows the pod's running forwards (✕ stops) and doesn't offer their ports; the ⇄ badge opens the list", async ({ page }) => {
    await openStatic(page);
    await select(page, "s-web-1");
    await page.keyboard.press("f");
    const dialog = page.getByRole("dialog", { name: "port-forward" });
    await dialog.getByRole("combobox", { name: "ports" }).fill("9090");
    await page.keyboard.press("Enter");
    await expect(dialog).toHaveCount(0);
    // reopened: the running forward is listed, 9090 is no longer offered
    await page.keyboard.press("f");
    const running = dialog.getByRole("listbox", { name: "running port-forwards" });
    await expect(running).toContainText("→ 9090");
    const declared = dialog.getByRole("listbox", { name: "declared ports" });
    await expect(declared.getByRole("option")).toHaveText(["8080http · TCP · app", "5353dns · UDP · sidecar · can't forward"]);
    await dialog.getByRole("button", { name: /^stop 127\.0\.0\.1:\d+ → 9090$/ }).click();
    await expect(running).toHaveCount(0);
    await expect(dialog.getByRole("combobox", { name: "ports" })).toBeFocused(); // ✕ doesn't take the focus
    await expect(page.getByLabel("active port-forwards")).toHaveCount(0);
    // keyboard: ⇧⇥ from the ports field into the running forwards, ↑/↓ pick, ⌫ stops, esc back
    const ports = dialog.getByRole("combobox", { name: "ports" });
    for (const p of ["8080", "9090"]) {
      await ports.fill(p);
      await page.keyboard.press("Enter");
      await expect(dialog).toHaveCount(0);
      await page.keyboard.press("f");
    }
    await expect(running.getByRole("option")).toHaveCount(2);
    await page.keyboard.press("Shift+Tab");
    await expect(running).toBeFocused();
    await expect(running.getByRole("option", { selected: true })).toContainText("→ 8080");
    await page.keyboard.press("j"); // arrows only: j does nothing
    await expect(running.getByRole("option", { selected: true })).toContainText("→ 8080");
    await page.keyboard.press("ArrowDown");
    await expect(running.getByRole("option", { selected: true })).toContainText("→ 9090");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Backspace"); // stops 8080
    await expect(running.getByRole("option")).toHaveCount(1);
    await expect(running.getByRole("option", { selected: true })).toContainText("→ 9090");
    await page.keyboard.press("Escape"); // back to the field, the dialog stays
    await expect(ports).toBeFocused();
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Control+D"); // not a stop key any more: nothing happens, the pane stays
    await expect(running.getByRole("option")).toHaveCount(1);
    await page.keyboard.press("x"); // in the list x stops; typed in the field it would be text
    await expect(running).toHaveCount(0);
    await expect(ports).toBeFocused(); // the last one gone: back in the field
    await expect(ports).toHaveValue(""); // the x didn't land in the field
    expect(Object.keys((await inspect(page)).panes)).toHaveLength(1);
    // the badge: a button that opens the list of all forwards, ✕ stops there too
    await dialog.getByRole("combobox", { name: "ports" }).fill("8080");
    await page.keyboard.press("Enter");
    const badge = page.getByRole("button", { name: "active port-forwards" });
    await expect(badge).toHaveText("⇄ 1");
    await expect(badge).toHaveAttribute("title", "port-forwards (⌥⌘P)"); // the live key, in macOS modifier order
    await badge.click();
    const list = page.getByRole("dialog", { name: "port-forwards" });
    await expect(list).toContainText("shop/web-1");
    await list.getByRole("button", { name: /^stop .* → 8080$/ }).click();
    await expect(list).toContainText("none");
    await expect(badge).toHaveCount(0);
  });

  test("⌘⌥P opens the list as macOS delivers it (⌥ turns P into π)", async ({ page }) => {
    await ready(page);
    // Playwright's press() sends key "p"; WebKit/Chrome on macOS send the ⌥ character
    await page.evaluate(() =>
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "π", code: "KeyP", metaKey: true, altKey: true, bubbles: true })),
    );
    await expect(page.getByRole("dialog", { name: "port-forwards" })).toBeVisible();
    expect((await inspect(page)).focus).toBe("forwards");
  });

  test("invalid ports are rejected in the dialog", async ({ page }) => {
    await openStatic(page);
    await select(page, "s-web-1");
    await page.keyboard.press("f");
    const dialog = page.getByRole("dialog", { name: "port-forward" });
    await dialog.getByRole("combobox", { name: "ports" }).fill("80:abc");
    await page.keyboard.press("Enter");
    await expect(dialog.getByRole("alert")).toContainText('invalid port "80:abc"');
  });

  test("a pod with a single declared port gets it prefilled, without a list; a low port gets a local one above 8000", async ({ page }) => {
    await openStatic(page);
    await select(page, "s-web-3");
    await page.keyboard.press("f");
    const dialog = page.getByRole("dialog", { name: "port-forward" });
    const ports = dialog.getByRole("combobox", { name: "ports" });
    await expect(ports).toHaveValue("8443:443"); // 443 needs root locally
    await expect(dialog.getByRole("listbox", { name: "declared ports" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  });

  test("one port: ⏎ picks it, ⏎ again forwards; two: ⏎, ↓ ⏎, then ⏎ forwards both", async ({ page }) => {
    await openStatic(page);
    await select(page, "s-web-1");
    const dialog = page.getByRole("dialog", { name: "port-forward" });
    const ports = dialog.getByRole("combobox", { name: "ports" });
    // the ports arrive asynchronously: wait for the list before pressing keys
    const highlighted = dialog.getByRole("listbox", { name: "declared ports" }).getByRole("option", { selected: true });
    // one: the first port is highlighted when the dialog opens
    await page.keyboard.press("f");
    await expect(highlighted).toContainText("8080");
    await page.keyboard.press("Enter");
    await expect(ports).toHaveValue("8080:8080 ");
    await page.keyboard.press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect(page.getByLabel("message")).toContainText("→ 8080");
    // two: stop the first forward so both ports are offered again
    const stop = async () => {
      await page.getByRole("button", { name: "active port-forwards" }).click();
      const list = page.getByRole("dialog", { name: "port-forwards" });
      while ((await list.getByRole("option").count()) > 0) await page.keyboard.press("x");
      await page.keyboard.press("Escape");
    };
    await stop();
    await page.keyboard.press("f");
    await expect(highlighted).toContainText("8080");
    await page.keyboard.press("Enter"); // 8080
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter"); // 9090
    await expect(ports).toHaveValue("8080:8080 9090:9090 ");
    await page.keyboard.press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect(page.getByLabel("message")).toContainText("→ 8080, 127.0.0.1:9090 → 9090");
    // each port is its own forward: listed and stopped on its own, in both dialogs
    await expect(page.getByRole("button", { name: "active port-forwards" })).toHaveText("⇄ 2");
    await page.keyboard.press("f");
    const running = dialog.getByRole("listbox", { name: "running port-forwards" });
    await expect(running.getByRole("option")).toHaveText([/→ 8080✕$/, /→ 9090✕$/]);
    await page.keyboard.press("Escape");
    await stop();
  });

  test("ports picked together that partly fail: the good ones start, the failed ones stay with the error", async ({ page }) => {
    await openStatic(page);
    await select(page, "s-web-1");
    await page.keyboard.press("f");
    const dialog = page.getByRole("dialog", { name: "port-forward" });
    const ports = dialog.getByRole("combobox", { name: "ports" });
    await ports.fill("9090 80:8080"); // 80 locally needs root
    await page.keyboard.press("Enter");
    await expect(dialog.getByRole("alert")).toHaveText(/^80:8080: .*permission denied/);
    await expect(ports).toHaveValue("80:8080 "); // only the failed one is left to fix
    await expect(dialog.getByRole("listbox", { name: "running port-forwards" }).getByRole("option")).toHaveText([/→ 9090✕$/]);
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("x");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  });

  test("a forward that fails shows its error with the port list closed", async ({ page }) => {
    await openStatic(page);
    await select(page, "s-web-1"); // several ports: the list is open while typing
    await page.keyboard.press("f");
    const dialog = page.getByRole("dialog", { name: "port-forward" });
    const declared = dialog.getByRole("listbox", { name: "declared ports" });
    // the list is open while picking; a typed local port below 1024 can't be bound
    await expect(declared).toBeVisible();
    await dialog.getByRole("combobox", { name: "ports" }).fill("80:8080"); // a local:remote spec matches no entry: ⏎ submits
    await page.keyboard.press("Enter");
    await expect(dialog.getByRole("alert")).toContainText("permission denied");
    await expect(declared).toHaveCount(0); // closed: the error isn't covered
    await dialog.getByRole("combobox", { name: "ports" }).fill(""); // typing again opens it
    await expect(declared).toBeVisible();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  });

  test("not a pod: exec and port-forward are refused", async ({ page }) => {
    await openStatic(page);
    await select(page, "s-cfg");
    await page.keyboard.press("x");
    await expect(page.getByLabel("message")).toContainText("exec needs a pod, not configmap");
    expect((await inspect(page)).focus).toBe("table");
  });

  test("⌃T / ⌃⇧T: a local terminal on the pane's context and namespace, below / to the right", async ({ page }) => {
    await openStatic(page);
    const table = (await inspect(page)).focusedPane;
    await page.keyboard.press("Control+T");
    await expect.poll(async () => (await inspect(page)).focus).toBe("terminal");
    let s = await inspect(page);
    const below = s.focusedPane;
    expect((s.panes[below] as unknown as { term?: unknown }).term).toMatchObject({ context: "tape", local: {} });
    expect(s.tabs[0]!.layout).toMatchObject({ type: "split", dir: "column", children: [{ id: table }, { id: below }] });
    // the header leads with a neutral local terminal label (not the accent of a resource type)
    const label = page.locator(`section[data-pane="${below}"] header`).getByLabel("local terminal");
    await expect(label).toHaveText("💻 local terminal");
    expect(await page.locator(`section[data-pane="${below}"] header > *`).first().getAttribute("aria-label")).toBe("local terminal");
    await expect(page.locator(`section[data-pane="${below}"] header`)).toContainText("tape");
    // the tape's shell says what a real shell's kubeconfig would hold
    await expect.poll(() => termText(page)).toContain('local terminal: context tape, namespace ""');
    await expect.poll(() => termText(page)).toContain("local:tape$");
    // ⌃T is the shell's in a running terminal (transpose): typed, no new pane
    await page.keyboard.press("Control+T");
    await page.waitForTimeout(200);
    expect(Object.keys((await inspect(page)).panes)).toHaveLength(2);
    // from the table, ⌃⇧T: to its right, in the table's namespace
    await page.keyboard.press("Alt+ControlOrMeta+ArrowUp");
    await expect.poll(async () => (await inspect(page)).focus).toBe("table");
    await page.keyboard.press("ControlOrMeta+O");
    await page.getByRole("combobox", { name: "namespace" }).fill("shop");
    await page.getByRole("combobox", { name: "resource" }).fill("e2e-static");
    await page.keyboard.press("Enter");
    await expect.poll(async () => ((await focused(page)) as unknown as { pipeline: string }).pipeline).toContain(`"namespace":"shop"`);
    await page.keyboard.press("Control+Shift+T");
    await expect.poll(async () => Object.keys((await inspect(page)).panes).length).toBe(3);
    s = await inspect(page);
    expect(s.tabs[0]!.layout).toMatchObject({ type: "split", dir: "column", children: [{ type: "split", dir: "row", children: [{ id: table }, { id: s.focusedPane }] }, { id: below }] });
    await expect.poll(() => terminalText(page, s.focusedPane)).toContain('local terminal: context tape, namespace "shop"');
    // exit closes it, as an exec's does
    await page.keyboard.type("exit");
    await page.keyboard.press("Enter");
    await expect.poll(async () => Object.keys((await inspect(page)).panes).length).toBe(2);
  });

  test("⌘D / ⌘⇧D in a local terminal: another local terminal on the same context and namespace", async ({ page }) => {
    await openStatic(page);
    await page.keyboard.press("ControlOrMeta+O");
    await page.getByRole("combobox", { name: "namespace" }).fill("shop");
    await page.getByRole("combobox", { name: "resource" }).fill("e2e-static");
    await page.keyboard.press("Enter");
    await expect.poll(async () => ((await focused(page)) as unknown as { pipeline: string }).pipeline).toContain(`"namespace":"shop"`);
    await page.keyboard.press("Control+T");
    await expect.poll(async () => (await inspect(page)).focus).toBe("terminal");
    const first = (await inspect(page)).focusedPane;
    const text = (id: string) => terminalText(page, id);
    await expect.poll(() => text(first)).toContain("local:tape$");
    // ⌘D: a clone below, a new shell (not the table it was opened from)
    await page.keyboard.press("ControlOrMeta+D");
    await expect.poll(async () => Object.keys((await inspect(page)).panes).length).toBe(3);
    let s = await inspect(page);
    const below = s.focusedPane;
    expect(below).not.toBe(first);
    expect(s.focus).toBe("terminal");
    const t = (s.panes[below] as unknown as { term?: { session: string } }).term;
    expect(t).toMatchObject({ context: "tape", local: { namespace: "shop" } });
    expect(t!.session).not.toBe((s.panes[first] as unknown as { term: { session: string } }).term.session);
    const box = async (id: string) => (await page.locator(`section[data-pane="${id}"]`).boundingBox())!;
    await expect.poll(async () => (await box(below)).y > (await box(first)).y && (await box(below)).x === (await box(first)).x).toBe(true);
    await expect.poll(() => text(below)).toContain('local terminal: context tape, namespace "shop"');
    // ⌘⇧D: to its right
    await page.keyboard.press("ControlOrMeta+Shift+D");
    await expect.poll(async () => Object.keys((await inspect(page)).panes).length).toBe(4);
    s = await inspect(page);
    await expect.poll(async () => (await box(s.focusedPane)).x > (await box(below)).x && (await box(s.focusedPane)).y === (await box(below)).y).toBe(true);
    expect((s.panes[s.focusedPane] as unknown as { term?: unknown }).term).toMatchObject({ context: "tape", local: { namespace: "shop" } });
    await expect.poll(() => text(s.focusedPane)).toContain('local terminal: context tape, namespace "shop"');
    // each exit closes its own pane (clicked into first: where the focus goes after a close isn't this test's)
    const terms = [first, below, s.focusedPane];
    for (const [i, id] of terms.entries()) {
      await page.locator(`section[data-pane="${id}"] [data-terminal]`).click();
      await expect.poll(async () => (await inspect(page)).focusedPane).toBe(id);
      await page.keyboard.type("exit");
      await page.keyboard.press("Enter");
      await expect.poll(async () => Object.keys((await inspect(page)).panes).length).toBe(3 - i);
    }
  });

  test("terminal.pasteOnRightClick: off by default, on a right-click pastes the clipboard into the shell", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await openStatic(page);
    await page.keyboard.press("Control+T");
    await expect.poll(async () => (await inspect(page)).focus).toBe("terminal");
    await expect.poll(() => termText(page)).toContain("local:tape$");
    await page.evaluate(() => navigator.clipboard.writeText("echo pasted"));
    const rows = page.locator("[data-terminal] canvas");
    // off: a right-click pastes nothing
    await rows.click({ button: "right" });
    await page.waitForTimeout(200);
    expect(await termText(page)).not.toContain("echo pasted");
    // on (a reloaded config applies to the open terminal)
    await setTerminalOption(page, "pasteOnRightClick", true);
    await rows.click({ button: "right" });
    await expect.poll(() => termText(page)).toContain("echo pasted");
    await page.keyboard.press("Enter");
    await expect.poll(() => termText(page)).toContain("echo pasted\necho pasted"); // the echo shell echoes the line
    await setTerminalOption(page, "pasteOnRightClick", false);
    await page.keyboard.type("exit");
    await page.keyboard.press("Enter");
    await expect.poll(async () => Object.keys((await inspect(page)).panes).length).toBe(1);
  });

  test("local terminal: refused on a read-only context, confirmed where the rule asks", async ({ page }) => {
    await openStatic(page, "tape-prod");
    await page.keyboard.press("Control+T");
    await expect(page.getByLabel("message")).toContainText("read-only context");
    expect(Object.keys((await inspect(page)).panes)).toHaveLength(1);
    await page.keyboard.press("ControlOrMeta+O");
    await pickContext(page, "tape-dev");
    await page.getByRole("combobox", { name: "resource" }).fill("e2e-static");
    await page.keyboard.press("Enter");
    await expect(page.locator("section[data-pane] header").first()).toContainText("DEV");
    await expect.poll(async () => (await focused(page)).status?.synced).toBe(true);
    await page.keyboard.press("Control+Shift+T");
    const confirm = page.getByRole("alertdialog", { name: "confirm terminal" });
    await expect(confirm).toContainText("local terminal on tape-dev");
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await inspect(page)).focus).toBe("terminal");
    expect((await inspect(page)).tabs[0]!.layout).toMatchObject({ type: "split", dir: "row" });
  });

  test.describe("label, annotate, scale", () => {
    // in order on one backend: the recent labels and restart build on the labels set first
    test.describe.configure({ mode: "default" });
    // e2e-meta: api (labels app, tier; annotation owner) is labeled and annotated, web (3 replicas) is scaled
    async function openMeta(page: Page, context = "") {
      await ready(page);
      await page.keyboard.press("ControlOrMeta+O");
      if (context) await pickContext(page, context);
      await page.getByRole("combobox", { name: "resource" }).fill("e2e-meta");
      await page.keyboard.press("Enter");
      await expect.poll(async () => {
        const p = await focused(page);
        return p.spec.resource === "e2e-meta" && p.status?.synced && p.rows.length === 2;
      }).toBe(true);
    }
    const yamlOf = async (page: Page, key: string) => {
      await select(page, key);
      await page.keyboard.press("y");
      const text = await page.getByRole("region", { name: "object detail" }).locator(".view-lines").innerText();
      await page.keyboard.press("Escape");
      return text.replace(/\u00a0/g, " ");
    };

    test("⇧L lists the labels and previews the typed changes; ⏎ applies them, a bad value stays in the dialog", async ({ page }) => {
      await openMeta(page);
      await select(page, "m-api");
      await page.keyboard.press("Shift+L");
      const dialog = page.getByRole("dialog", { name: "label" });
      const list = dialog.getByRole("list", { name: "labels" });
      await expect(list).toContainText("app=api");
      await expect(list).toContainText("tier=back");
      const input = dialog.getByRole("combobox", { name: "changes" });
      await expect(input).toBeFocused();
      // a label value can't have spaces: Go refuses it, the text stays
      await input.fill(`env="two words"`);
      await input.press("Enter");
      await expect(dialog.getByRole("alert")).toContainText(`label value "two words"`);
      await expect(input).toHaveValue(`env="two words"`);
      await input.fill("env=prod tier=front app- ");
      await expect(list.locator("[data-op=add]")).toHaveText(/env=prod/);
      await expect(list.locator("[data-op=change]")).toHaveText(/tier=back front/);
      await expect(list.locator("[data-op=remove]")).toHaveText(/app=api/);
      await input.press("Enter");
      await expect(dialog).toHaveCount(0);
      await expect(page.getByLabel("message")).toHaveText("labeled e2e-meta/api");
      expect((await inspect(page)).focus).toBe("table");
      await expect.poll(async () => {
        const y = await yamlOf(page, "m-api");
        return y.includes("env: prod") && y.includes("tier: front") && !y.includes("app: api");
      }).toBe(true);
    });

    test("⇧A annotates; a click on a key takes it into the field; it resizes; esc cancels", async ({ page }) => {
      await openMeta(page);
      await select(page, "m-api");
      await page.keyboard.press("Shift+A");
      const dialog = page.getByRole("dialog", { name: "annotate" });
      await dialog.getByRole("list", { name: "annotations" }).getByText("owner").click();
      const input = dialog.getByRole("combobox", { name: "changes" });
      await expect(input).toHaveValue("owner=team-a");
      await input.fill(`owner=team-b note="drained, back at 14:00"`);
      await input.press("Enter");
      await expect(page.getByLabel("message")).toHaveText("annotated e2e-meta/api");
      await expect.poll(async () => {
        const y = await yamlOf(page, "m-api");
        return y.includes("owner: team-b") && y.includes("note: drained, back at 14:00");
      }).toBe(true);
      await page.keyboard.press("Shift+A");
      await expect(dialog).toBeVisible();
      // its corner resizes it, the list taking the room
      await expectResizable(page, dialog, 60, dialog.getByRole("list", { name: "annotations" }));
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      expect((await inspect(page)).focus).toBe("table");
    });

    test("a long key stays on one line with its value; one too long for that is cut off, shown in full on hover", async ({ page }) => {
      await openMeta(page);
      await select(page, "m-web");
      await page.keyboard.press("Shift+A");
      const dialog = page.getByRole("dialog", { name: "annotate", exact: true });
      const list = dialog.getByRole("list", { name: "annotations" });
      const input = dialog.getByRole("combobox", { name: "changes" });
      const cut = (text: string) => list.getByText(text, { exact: true }).evaluate((e) => e.scrollWidth > e.clientWidth);
      const overflow = () => list.evaluate((e) => [e.scrollWidth - e.clientWidth, e.scrollHeight - e.clientHeight]);
      const key = "eviction-requirements.autoscaling.gardener.cloud/downscale-restriction";
      await input.fill("a=1");
      await expect(list.getByRole("listitem")).toHaveCount(1);
      const line = (await list.getByRole("listitem").boundingBox())!.height;
      await input.fill(`${key}=never`);
      await expect(list).toContainText(`${key}=never`);
      expect([await cut(key), await cut("never")]).toEqual([false, false]);
      expect((await list.getByRole("listitem").boundingBox())!.height).toBe(line);
      const long = `${"long-prefix.".repeat(12)}example.com/name`;
      await input.fill(`${long}=never last=1`);
      await expect(list.getByRole("listitem")).toHaveCount(2);
      expect([await cut(long), await cut("never")]).toEqual([true, false]);
      expect((await list.getByRole("listitem").first().boundingBox())!.height).toBe(line);
      expect(await overflow()).toEqual([0, 0]);
      await list.getByText(long, { exact: true }).hover();
      await expect(page.locator("[data-hover-card]")).toContainText(long);
      await page.mouse.move(0, 0);
      await expect(page.locator("[data-hover-card]")).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
    });

    test("↓ in the label dialog lists the labels set lately; ⏎ takes one for the word at the caret, ✕ forgets one", async ({ page }) => {
      // the first test set env=prod and tier=front on api; web takes them from the history
      await openMeta(page);
      await select(page, "m-web");
      await page.keyboard.press("Shift+L");
      const dialog = page.getByRole("dialog", { name: "label" });
      const input = dialog.getByRole("combobox", { name: "changes" });
      const recent = dialog.getByRole("listbox", { name: "recent labels" });
      await expect(recent).toHaveCount(0); // not on focus
      await input.press("ArrowDown");
      await expect(recent.getByRole("option")).toHaveText([/^env=prod/, /^tier=front/]);
      // typing ranks them; the best match stays selected as it becomes nonconsecutive
      await page.keyboard.type("ti");
      await expect(recent.getByRole("option", { selected: true })).toHaveText(/^tier=front/);
      await page.keyboard.type("fr");
      await expect(recent.getByRole("option", { selected: true })).toHaveText(/^tier=front/);
      await input.press("Enter");
      await expect(input).toHaveValue("tier=front ");
      await expect(recent).toHaveCount(0);
      // a key already in the text isn't offered again
      await input.press("ArrowDown");
      await expect(recent.getByRole("option")).toHaveText([/^env=prod/]);
      await input.press("Enter");
      await expect(input).toHaveValue("tier=front env=prod ");
      await input.press("Enter");
      await expect(page.getByLabel("message")).toHaveText("labeled e2e-meta/web");
      await expect.poll(async () => {
        const y = await yamlOf(page, "m-web");
        return y.includes("env: prod") && y.includes("tier: front");
      }).toBe(true);

      // again: what web has now is said; ✕ forgets one, Esc closes the list before the dialog
      await page.keyboard.press("Shift+L");
      await input.press("ArrowDown");
      await expect(recent.getByRole("option", { name: /^env=prod/ })).toContainText("already set");
      await recent.getByRole("button", { name: "remove tier=front" }).click();
      await expect(recent.getByRole("option")).toHaveText([/^env=prod/]);
      await expect(input).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(recent).toHaveCount(0);
      await expect(dialog).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
    });

    test("s scales from the row menu's count; the dev context confirms with from and to", async ({ page }) => {
      await openMeta(page, "tape-dev");
      await select(page, "m-web");
      await page.keyboard.press("ControlOrMeta+Enter");
      await page.getByRole("menuitem", { name: /scale… \(3\)/ }).click();
      const dialog = page.getByRole("dialog", { name: "scale" });
      const input = dialog.getByRole("textbox", { name: "replicas" });
      await expect(input).toHaveValue("3");
      await page.keyboard.type("x"); // the prefilled count is selected: typing replaces it
      await input.press("Enter");
      await expect(dialog.getByRole("alert")).toHaveText(`"x" isn't a number of replicas (0 or more)`);
      await input.fill("0");
      await input.press("Enter");
      const confirm = page.getByRole("alertdialog", { name: "confirm scale" });
      await expect(confirm).toContainText("scale e2e-meta/web -n meta on tape-dev to 0 (from 3)");
      await page.keyboard.press("Enter");
      await expect(page.getByLabel("message")).toHaveText("scaled e2e-meta/web to 0");
      await expect.poll(async () => (await yamlOf(page, "m-web")).includes("replicas: 0")).toBe(true);
    });

    test("r restarts after a confirmation (always, as delete); a config-less context too", async ({ page }) => {
      // restart only patches the pod template: api's labels and annotations (the tests above) are untouched
      await openMeta(page);
      await select(page, "m-api");
      await page.keyboard.press("r");
      const confirm = page.getByRole("alertdialog", { name: "confirm restart" });
      await expect(confirm).toContainText("restart e2e-meta/api -n meta on tape");
      await page.keyboard.press("Enter");
      await expect(page.getByLabel("message")).toHaveText("restarted e2e-meta/api");
      await expect.poll(async () => (await yamlOf(page, "m-api")).includes("kubectl.kubernetes.io/restartedAt:")).toBe(true);
      // esc on the confirmation restarts nothing
      await page.keyboard.press("r");
      await expect(confirm).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(confirm).toHaveCount(0);
      expect((await inspect(page)).focus).toBe("table");
    });

    test("read-only context refuses all three without a dialog; the row menu says why", async ({ page }) => {
      await openMeta(page, "tape-prod");
      await select(page, "m-web");
      for (const key of ["Shift+L", "Shift+A", "s", "r"]) {
        await page.keyboard.press(key);
        await expect(page.getByLabel("message")).toContainText("read-only context");
        expect((await inspect(page)).overlays).toEqual([]);
      }
      await page.keyboard.press("ControlOrMeta+Enter");
      await expect(page.getByRole("menuitem", { name: /^label…/ })).toHaveAttribute("aria-disabled", "true");
      await expect(page.getByRole("menuitem", { name: /^scale…/ })).toContainText("read-only context");
      await expect(page.getByRole("menuitem", { name: /^rollout restart…/ })).toContainText("read-only context");
    });
  });

  test.describe("cordon, uncordon, drain", () => {
    // e2e-drain: drain-a has no pods; drain-b a pod that takes a second to go, one with an emptyDir and a
    // DaemonSet's; drain-c one without a controller; drain-d is cordoned, without pods (e2e-drain-pods)
    async function openNodes(page: Page, context = "") {
      await ready(page);
      await page.keyboard.press("ControlOrMeta+O");
      if (context) await pickContext(page, context);
      await page.getByRole("combobox", { name: "resource" }).fill("e2e-drain");
      await page.keyboard.press("Enter");
      await expect.poll(async () => {
        const p = await focused(page);
        return p.spec.resource === "e2e-drain" && p.status?.synced && p.rows.length === 4;
      }).toBe(true);
    }
    const yamlOf = async (page: Page, key: string) => {
      await select(page, key);
      await page.keyboard.press("y");
      const text = await page.getByRole("region", { name: "object detail" }).locator(".view-lines").innerText();
      await page.keyboard.press("Escape");
      return text.replace(/\u00a0/g, " ");
    };
    const dialog = (page: Page) => page.getByRole("dialog", { name: "drain" });
    // prepared (Go said yes), then open: ⏎ starts from its first field
    const openDrain = async (page: Page) => {
      await page.keyboard.press("ControlOrMeta+Enter");
      await page.getByRole("menuitem", { name: /^drain…/ }).click();
      await expect(dialog(page).getByRole("checkbox", { name: "ignore DaemonSets" })).toBeFocused();
    };

    test("the row menu cordons a schedulable node and uncordons a cordoned one", async ({ page }) => {
      await openNodes(page);
      await select(page, "dn-a");
      await page.keyboard.press("ControlOrMeta+Enter");
      await expect(page.getByRole("menuitem", { name: /^uncordon/ })).toHaveCount(0);
      await page.getByRole("menuitem", { name: /^cordon/ }).click();
      await expect(page.getByLabel("message")).toHaveText("cordoned e2e-drain/drain-a");
      await expect.poll(async () => (await yamlOf(page, "dn-a")).includes("unschedulable: true")).toBe(true);
      await page.keyboard.press("ControlOrMeta+Enter");
      await expect(page.getByRole("menuitem", { name: /^cordon/ })).toHaveCount(0);
      await page.getByRole("menuitem", { name: /^uncordon/ }).click();
      await expect(page.getByLabel("message")).toHaveText("uncordoned e2e-drain/drain-a");
      await expect.poll(async () => (await yamlOf(page, "dn-a")).includes("unschedulable")).toBe(false);
    });

    test("drain… has --ignore-daemonsets and --delete-emptydir-data on; its lines show; esc hides it, the end is said in the status line", async ({ page }) => {
      await openNodes(page);
      await select(page, "dn-b");
      await openDrain(page);
      const ignore = dialog(page).getByRole("checkbox", { name: "ignore DaemonSets" });
      await expect(ignore).toBeFocused();
      await expect(ignore).toBeChecked();
      await expect(dialog(page).getByRole("checkbox", { name: "delete emptyDir data" })).toBeChecked();
      await expect(dialog(page).getByRole("checkbox", { name: "force" })).not.toBeChecked();
      await expect(dialog(page).getByRole("checkbox", { name: "disable eviction" })).not.toBeChecked();
      await page.keyboard.press("Enter");
      const out = dialog(page).getByLabel("drain output");
      await expect(out).toContainText("node/drain-b cordoned");
      await expect(out).toContainText("Warning: deleting Pods with local storage: drain/cache-1; ignoring DaemonSet-managed Pods: drain/agent-b");
      await expect(out).toContainText("evicting pod drain/web-1");
      await expect(dialog(page).getByRole("button", { name: "stop" })).toBeFocused();
      // web-1 takes a second: hidden meanwhile, the drain goes on
      await page.keyboard.press("Escape");
      await expect(dialog(page)).toHaveCount(0);
      expect((await inspect(page)).focus).toBe("table");
      await expect(page.getByLabel("message")).toHaveText("drained e2e-drain/drain-b");
      await expect.poll(async () => (await yamlOf(page, "dn-b")).includes("unschedulable: true")).toBe(true);
    });

    test("a pod that may not go fails the drain, the dialog says why; force drains it", async ({ page }) => {
      await openNodes(page);
      await select(page, "dn-c");
      await openDrain(page);
      await page.keyboard.press("Enter");
      await expect(dialog(page).getByRole("alert")).toHaveText(`unable to drain node "drain-c": cannot delete Pods that declare no controller (use --force to override): drain/bare`);
      await expect(dialog(page).getByLabel("drain output")).toContainText("node/drain-c cordoned");
      // its corner resizes it, the output taking the room; a double-click: the default size
      const before = (await dialog(page).boundingBox())!;
      const outBefore = (await dialog(page).getByLabel("drain output").boundingBox())!;
      const grip = (await dialog(page).locator("[data-grip=se]").boundingBox())!;
      await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
      await page.mouse.down();
      await page.mouse.move(grip.x + grip.width / 2 + 100, grip.y + grip.height / 2 + 200, { steps: 2 });
      await page.mouse.up();
      const after = (await dialog(page).boundingBox())!;
      expect(after.x).toBeCloseTo(before.x, 0);
      expect(after.width).toBeCloseTo(before.width + 100, 0);
      expect(after.height).toBeCloseTo(before.height + 200, 0);
      expect((await dialog(page).getByLabel("drain output").boundingBox())!.height).toBeCloseTo(outBefore.height + 200, 0);
      await dialog(page).locator("[data-grip=se]").dblclick();
      expect(await dialog(page).boundingBox()).toEqual(before);
      await page.keyboard.press("Escape");
      await expect(dialog(page)).toHaveCount(0);

      await openDrain(page);
      await dialog(page).getByRole("checkbox", { name: "force" }).check();
      const grace = dialog(page).getByRole("textbox", { name: "grace period" });
      await grace.fill("soon");
      await grace.press("Enter");
      await expect(dialog(page).getByRole("alert")).toHaveText(`grace period: whole seconds (0 or more), not "soon"`);
      await grace.fill("0");
      await grace.press("Enter");
      await expect(page.getByLabel("message")).toHaveText("drained e2e-drain/drain-c");
      await expect(dialog(page)).toHaveCount(0);
    });

    test("the dev context confirms a drain with its flags; a read-only one refuses the node actions", async ({ page }) => {
      await openNodes(page, "tape-dev");
      await select(page, "dn-d");
      await openDrain(page);
      await page.keyboard.press("Enter");
      const confirm = page.getByRole("alertdialog", { name: "confirm drain" });
      await expect(confirm).toContainText("drain e2e-drain/drain-d on tape-dev (--ignore-daemonsets --delete-emptydir-data)");
      await page.keyboard.press("Enter");
      await expect(page.getByLabel("message")).toHaveText("drained e2e-drain/drain-d");

      await openNodes(page, "tape-prod");
      await select(page, "dn-a");
      await page.keyboard.press("ControlOrMeta+Enter");
      await expect(page.getByRole("menuitem", { name: /^cordon/ })).toContainText("read-only context");
      await expect(page.getByRole("menuitem", { name: /^drain…/ })).toContainText("read-only context");
    });
  });

  test("read-only context: exec refused; describe still works", async ({ page }) => {
    await openStatic(page, "tape-prod");
    await select(page, "s-web-1");
    await page.keyboard.press("x");
    await expect(page.getByLabel("message")).toContainText("read-only context");
    expect(Object.values((await inspect(page)).panes).some((p) => (p as { term?: unknown }).term)).toBe(false);
    await page.keyboard.press("d");
    await expect(page.getByRole("region", { name: "object detail" }).locator(".view-lines")).toContainText("Name:         web-1");
  });
  test.describe("edit", () => {
    const dialog = (page: Page) => page.getByRole("region", { name: "edit object" });
    /**
     * Changes one value in the editor by typing: find it (⌘F), close the find
     * widget (the match stays selected) and type over it. Typed, not pasted:
     * the editor's keys are text, and Monaco's auto-indent stays out of it.
     */
    async function retype(page: Page, from: string, to: string) {
      await expect(dialog(page).locator("[data-editor=yaml] .view-lines")).toContainText(from);
      await dialog(page).getByRole("textbox", { name: "edit YAML" }).focus();
      await page.keyboard.press("ControlOrMeta+F");
      await page.keyboard.insertText(from);
      await page.keyboard.press("Escape");
      await expect(dialog(page).locator(".find-widget.visible")).toHaveCount(0);
      await page.keyboard.type(to);
      await expect(dialog(page).locator("[data-editor=yaml] .view-lines")).toContainText(to);
    }

    test("e opens the object; ⌘S previews the server's dry run; ⏎ writes it and the table shows it", async ({ page }) => {
      await openStatic(page);
      await select(page, "s-settings");
      await page.keyboard.press("e");
      await expect(dialog(page)).toContainText("ConfigMap settings");
      expect((await inspect(page)).focus).toBe("edit");
      // keys are text in the editor: typing "green" (r: refresh, e: edit, n …) only edits
      await retype(page, "blue", "green");
      // in the pane, over its table: no dialog, the pane marked as having unsaved changes
      expect((await inspect(page)).overlays).toEqual([]);
      expect(Object.values((await inspect(page)).objects)).toEqual([expect.objectContaining({ editing: true, split: false })]);
      await expect(page.getByLabel("unsaved changes")).toBeVisible();
      await expect(dialog(page)).toContainText("edit (changed)");
      await page.keyboard.press("ControlOrMeta+S");
      await expect(dialog(page)).toContainText("preview (server dry run");
      expect((await inspect(page)).focus).toBe("editpreview");
      await expect(dialog(page).getByRole("status", { name: "change position" })).toHaveText("1 / 1");
      const diff = dialog(page).locator('[data-viewer="diff"]');
      await expect(diff).toContainText("mode: blue");
      await expect(diff).toContainText("mode: green");
      // esc goes back to editing, with the text kept; ⌘S again previews it
      await page.keyboard.press("Escape");
      expect((await inspect(page)).focus).toBe("edit");
      await expect(dialog(page).locator("[data-editor=yaml] .view-lines")).toContainText("mode: green");
      await page.keyboard.press("ControlOrMeta+S");
      await expect(dialog(page)).toContainText("preview (server dry run");
      await page.keyboard.press("Enter");
      await expect(dialog(page)).toHaveCount(0);
      await expect(page.getByLabel("message")).toHaveText("edited e2e-static/settings");
      expect((await inspect(page)).focus).toBe("table");
      // the watch delivers the new version: the YAML view shows it
      await page.keyboard.press("Enter");
      await expect(page.getByRole("region", { name: "object detail" }).locator(".view-lines")).toContainText("mode: green");
      // e from the YAML view edits the version just written
      await page.keyboard.press("e");
      await expect(dialog(page).locator("[data-editor=yaml] .view-lines")).toContainText("mode: green");
      await expect(dialog(page).locator("[data-editor=yaml] .view-lines")).toContainText('resourceVersion: "8"');
      // nothing changed: esc closes at once, back to the YAML it was opened from
      await page.keyboard.press("Escape");
      await expect(dialog(page)).toHaveCount(0);
      expect(await viewing(page)).toBe(true);
      await page.keyboard.press("Escape");
      expect((await inspect(page)).objects).toEqual({});
    });

    test("e from the YAML keeps the cursor's line, at the same height; back from the preview, the editor is where it was", async ({ page }) => {
      await openStatic(page);
      await select(page, "s-settings");
      await page.keyboard.press("Enter");
      const yaml = page.getByRole("region", { name: "object detail" });
      await yaml.locator(".view-line", { hasText: "stage:" }).click();
      const line = (await inspect(page)).cursor;
      expect(line).toBeGreaterThan(0);
      const shown = yaml.locator(".view-line", { hasText: "stage:" });
      await expect(shown).toBeVisible();
      const y = (await shown.boundingBox())!.y;
      await page.keyboard.press("e");
      const editor = dialog(page).locator("[data-editor=yaml]");
      await expect(editor.locator(".view-lines")).toContainText("stage:");
      await expect.poll(async () => (await inspect(page)).editCursor).toBe(line);
      // polled: Monaco re-renders its lines while revealing the cursor's, a line between two renders has no box (null)
      const stage = editor.locator(".view-line", { hasText: "stage:" });
      await expect.poll(async () => Math.abs(((await stage.boundingBox())?.y ?? Infinity) - y)).toBeLessThan(4);
      // typed on another line, previewed (not written: replicas is never sent, see below), back: the cursor is on that line still
      await retype(page, 'replicas: "3"', 'replicas: "5"');
      const typed = (await inspect(page)).editCursor;
      expect(typed).not.toBe(line);
      await page.keyboard.press("ControlOrMeta+S");
      await expect(dialog(page)).toContainText("preview (server dry run");
      await page.keyboard.press("Escape");
      await expect(editor.locator(".view-lines")).toContainText('replicas: "5"');
      await expect.poll(async () => (await inspect(page)).editCursor).toBe(typed);
    });

    test("last-applied folding follows the object between viewer, editor and preview", async ({ page }) => {
      await openStatic(page);
      await select(page, "s-settings");
      await page.keyboard.press("Enter");
      const viewer = page.getByRole("region", { name: "object detail" });
      const editor = dialog(page).locator("[data-editor=yaml]");
      const payload = '{"apiVersion":"v1","kind":"ConfigMap"}';
      const annotation = "kubectl.kubernetes.io/last-applied-configuration:";
      // Wait for Monaco's asynchronous folding calculation, not the initially unfolded text.
      const folded = async (view: Locator, collapsed: boolean) => {
        await view.locator(".view-line", { hasText: annotation }).click();
        const s = await inspect(page);
        const line = (s.focus === "edit" ? s.editCursor : s.cursor) + 1;
        const gutter = view.locator(".line-numbers").filter({ hasText: new RegExp(`^${line}$`) }).locator("..");
        await expect(gutter.locator(collapsed ? ".codicon-folding-collapsed" : ".codicon-folding-expanded")).toHaveCount(1);
      };
      await expect(viewer.locator(".view-lines")).toContainText(annotation);
      await folded(viewer, true);
      await expect(viewer.locator(".view-lines")).not.toContainText(payload);
      await page.keyboard.press("e");
      await expect(editor.locator(".view-lines")).toContainText(annotation);
      await folded(editor, true);
      await expect(editor.locator(".view-lines")).not.toContainText(payload);
      await editor.locator(".view-line", { hasText: annotation }).click();
      await page.keyboard.press("Control+ArrowRight");
      await expect(editor.locator(".view-lines")).toContainText(payload);

      // A new edit session keeps the choice made in the previous one; so does the viewer in between.
      await page.keyboard.press("Escape");
      await folded(viewer, false);
      await expect(viewer.locator(".view-lines")).toContainText(payload);
      await page.keyboard.press("e");
      await folded(editor, false);
      await expect(editor.locator(".view-lines")).toContainText(payload);
      await retype(page, 'replicas: "3"', 'replicas: "5"');
      await page.keyboard.press("ControlOrMeta+S");
      await expect(dialog(page)).toContainText("preview (server dry run");
      await page.keyboard.press("Escape");
      await folded(editor, false);
      await expect(editor.locator(".view-lines")).toContainText(payload);

      // Folding it again is remembered too, even when the draft is discarded.
      await editor.locator(".view-line", { hasText: annotation }).click();
      await page.keyboard.press("Control+ArrowLeft");
      await expect(editor.locator(".view-lines")).not.toContainText(payload);
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await expect(viewer.locator(".view-lines")).toContainText(annotation);
      await folded(viewer, true);
      await expect(viewer.locator(".view-lines")).not.toContainText(payload);
      await page.keyboard.press("e");
      await expect(editor.locator(".view-lines")).toContainText(annotation);
      await folded(editor, true);
      await expect(editor.locator(".view-lines")).not.toContainText(payload);
    });

    test("⇧E edits in a split to the right; the table stays; esc closes it", async ({ page }) => {
      await openStatic(page);
      await select(page, "s-settings");
      const table = (await inspect(page)).focusedPane;
      await page.keyboard.press("Shift+E");
      await expect(dialog(page)).toContainText("ConfigMap settings");
      const s = await inspect(page);
      expect(s.focusedPane).not.toBe(table);
      expect(s.focus).toBe("edit");
      expect(s.objects[s.focusedPane]).toMatchObject({ split: true, editing: true, from: table });
      expect(s.objects[table]).toBeUndefined();
      // nothing changed: esc closes the split at once (as e's editor goes back to the table), not to its YAML
      await page.keyboard.press("Escape");
      await expect.poll(async () => (await inspect(page)).focusedPane).toBe(table);
      expect((await inspect(page)).objects).toEqual({});
    });

    test("an unsaved edit asks before its pane or tab closes", async ({ page }) => {
      await openStatic(page);
      await select(page, "s-settings");
      await page.keyboard.press("Shift+Enter");
      await page.keyboard.press("e");
      // replicas: no other test writes it (one backend serves the whole run), and it's never sent
      await retype(page, 'replicas: "3"', 'replicas: "4"');
      const split = (await inspect(page)).focusedPane;
      // left behind (the table focused, ⌘⌥←: the editor is modal, ⌘W there is nothing), the pane says it holds changes
      await page.keyboard.press("ControlOrMeta+Alt+ArrowLeft");
      await expect.poll(async () => (await inspect(page)).focus).toBe("table");
      await expect(page.locator(`section[data-pane="${split}"]`).getByLabel("unsaved changes")).toBeVisible();
      // ⌘W on the tab asks, for the edit in a pane not in use
      await page.keyboard.press("ControlOrMeta+W");
      const tab = page.getByRole("alertdialog", { name: "confirm close tab" });
      await expect(tab).toContainText("An edit not applied yet would be lost.");
      await page.keyboard.press("Escape");
      await expect(tab).toHaveCount(0);
      await page.keyboard.press("ControlOrMeta+Alt+ArrowRight");
      await expect.poll(async () => (await inspect(page)).focus).toBe("edit");
      // closing just the pane (the native menu's Close Pane: the editor keeps ⌃D as text) asks
      await page.evaluate(() => (window as unknown as { __kw: { dispatch(c: string): void } }).__kw.dispatch("pane.close"));
      const pane = page.getByRole("alertdialog", { name: "confirm close pane" });
      await expect(pane).toContainText("Its edit isn't applied yet");
      await page.keyboard.press("Escape");
      expect((await inspect(page)).objects[split]).toMatchObject({ editing: true });
      await page.evaluate(() => (window as unknown as { __kw: { dispatch(c: string): void } }).__kw.dispatch("pane.close"));
      await page.keyboard.press("Enter");
      await expect.poll(async () => (await inspect(page)).objects[split]).toBeUndefined();
    });

    test("the editor is modal: ⌥↓ moves a line, ⌘D deletes it (no split behind it), ⌘S still previews", async ({ page }) => {
      await openStatic(page);
      await select(page, "s-settings");
      await page.keyboard.press("e");
      const lines = dialog(page).locator("[data-editor=yaml] .view-lines");
      await expect(lines).toContainText('replicas: "3"');
      const panes = Object.keys((await inspect(page)).panes).length;
      // the find leaves the cursor on the line of the match
      await dialog(page).getByRole("textbox", { name: "edit YAML" }).focus();
      await page.keyboard.press("ControlOrMeta+F");
      await page.keyboard.insertText('replicas: "3"');
      await page.keyboard.press("Escape");
      // ⌥↓/⌥↑: the line swaps with the next one and back (Monaco's line elements aren't in document order: by position)
      const order = () =>
        lines.locator(".view-line").evaluateAll((els) =>
          els
            .map((el) => ({ top: parseFloat((el as HTMLElement).style.top), text: (el.textContent ?? "").replace(/\s+/g, " ").trim() }))
            .sort((a, b) => a.top - b.top)
            .map((l) => l.text),
        );
      const at = (await order()).indexOf('replicas: "3"');
      expect(at).toBeGreaterThan(-1);
      await page.keyboard.press("Alt+ArrowDown");
      await expect.poll(async () => (await order()).indexOf('replicas: "3"')).toBe(at + 1);
      await page.keyboard.press("Alt+ArrowUp");
      await expect.poll(async () => (await order()).indexOf('replicas: "3"')).toBe(at);
      await page.keyboard.press("Meta+D");
      await expect(lines).not.toContainText("replicas");
      expect(Object.keys((await inspect(page)).panes)).toHaveLength(panes);
      expect((await inspect(page)).focus).toBe("edit");
      await page.keyboard.press("ControlOrMeta+S");
      await expect(dialog(page)).toContainText("preview (server dry run");
      await expect(dialog(page).locator('[data-viewer="diff"]')).toContainText('replicas: "3"');
      expect((await inspect(page)).focus).toBe("editpreview");
      // the preview too: no split behind it
      await page.keyboard.press("Meta+D");
      expect(Object.keys((await inspect(page)).panes)).toHaveLength(panes);
      expect((await inspect(page)).focus).toBe("editpreview");
    });

    test("changes ask before esc discards them; nothing changed is refused in the editor", async ({ page }) => {
      await openStatic(page);
      await select(page, "s-settings");
      await page.keyboard.press("e");
      await expect(dialog(page).locator("[data-editor=yaml] .view-lines")).toContainText("apiVersion"); // read from the server first
      await page.keyboard.press("ControlOrMeta+S");
      await expect(dialog(page).getByRole("alert")).toHaveText("no changes");
      await retype(page, "settings", "settingsx"); // the name: changed, but never sent
      await page.keyboard.press("Escape");
      await expect(dialog(page).getByRole("status")).toHaveText("unsaved changes: esc again discards them");
      await page.keyboard.press("Escape");
      await expect(dialog(page)).toHaveCount(0);
      expect((await inspect(page)).focus).toBe("table");
    });

    test("a refused edit (admission webhook, renamed object) stays in the editor with the reason", async ({ page }) => {
      await openStatic(page);
      await select(page, "s-locked");
      await page.keyboard.press("e");
      await retype(page, "blue", "red");
      await page.keyboard.press("ControlOrMeta+S");
      await expect(dialog(page).getByRole("alert")).toContainText("denied the request: locked by policy");
      expect((await inspect(page)).focus).toBe("edit");
      await retype(page, "name: locked", "name: unlocked");
      await page.keyboard.press("ControlOrMeta+S");
      await expect(dialog(page).getByRole("alert")).toContainText("name and namespace must stay shop/locked");
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await expect(dialog(page)).toHaveCount(0);
    });

    test("a context that confirms edits asks after the preview; esc there goes back to it", async ({ page }) => {
      await openStatic(page, "tape-dev");
      await select(page, "s-settings");
      await page.keyboard.press("e");
      await retype(page, "dev-before", "dev-after");
      await page.keyboard.press("ControlOrMeta+S");
      await expect(dialog(page)).toContainText("preview (server dry run");
      // the context's label in the pane's header, its color around the pane
      await expect(page.locator(`section[data-pane="${(await inspect(page)).focusedPane}"] header:visible`).getByLabel("context label")).toHaveText("DEV");
      await page.keyboard.press("Enter");
      const confirm = page.getByRole("alertdialog", { name: "confirm edit" });
      await expect(confirm).toContainText("edit e2e-static/settings -n shop on tape-dev");
      await page.keyboard.press("Escape");
      await expect(confirm).toHaveCount(0);
      expect((await inspect(page)).focus).toBe("editpreview");
      await page.keyboard.press("Enter");
      await confirm.getByRole("button").first().click();
      await expect(page.getByLabel("message")).toHaveText("edited e2e-static/settings");
    });

    test("read-only context: the menu entry is disabled and e is refused", async ({ page }) => {
      await openStatic(page, "tape-prod");
      await select(page, "s-settings");
      await page.keyboard.press("e");
      await expect(page.getByLabel("message")).toContainText("read-only context");
      await expect(dialog(page)).toHaveCount(0);
      await page.keyboard.press("ControlOrMeta+Enter");
      await expect(page.getByRole("menu").getByRole("menuitem", { name: /edit YAML/ })).toContainText("read-only context");
      await page.keyboard.press("Escape");
    });
  });

  // applies persist for the backend's lifetime: each test applies objects of its own (the tape: e2e-apply.yaml)
  test.describe("apply", () => {
    const region = (page: Page) => page.getByRole("region", { name: "apply YAML" });
    type Apply = { namespace: string; yaml: string; applied: string; force?: boolean; error?: string; preview?: { objects: { op?: string; name: string; namespace?: string; error?: string; conflict?: boolean }[] } };
    const applyOf = async (page: Page) => ((await focused(page)) as unknown as { apply?: Apply }).apply;
    /** A file's content for setInputFiles: Node's Buffer, untyped here (the project has no Node types). */
    const fileBuffer = (text: string) => (globalThis as unknown as { Buffer: { from(s: string): never } }).Buffer.from(text);
    /** The NAME cells of a pane's rows. */
    const rowNames = async (page: Page, pane: string) => {
      const p = (await inspect(page)).panes[pane]!;
      return p.rows.map((r) => r.cells[p.columns.indexOf("NAME")]);
    };
    async function openApplyTape(page: Page, context = "") {
      await ready(page);
      await page.keyboard.press("ControlOrMeta+O");
      if (context) await pickContext(page, context);
      await page.getByRole("combobox", { name: "resource" }).fill("e2e-apply");
      await page.keyboard.press("Enter");
      await expect.poll(async () => {
        const p = await focused(page);
        return p.spec.resource === "e2e-apply" && p.status?.synced && p.rows.some((r) => r.key === "ap-existing");
      }).toBe(true);
    }
    /** The editor's whole text replaced by pasting (typed, Monaco would indent each line as the one before it). */
    async function setText(page: Page, text: string) {
      const area = region(page).getByRole("textbox", { name: "apply YAML" });
      await area.focus();
      await page.keyboard.press("ControlOrMeta+A");
      await area.evaluate((el, t) => {
        const d = new DataTransfer();
        d.setData("text/plain", t);
        el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: d, bubbles: true, cancelable: true }));
      }, text);
      await expect.poll(async () => (await applyOf(page))?.yaml).toBe(text);
    }
    const setting = (name: string, value: string, namespace = "settings") =>
      `apiVersion: e2e.kubewing/v1\nkind: Setting\nmetadata:\n  name: ${name}\n${namespace ? `  namespace: ${namespace}\n` : ""}spec:\n  value: ${value}\n`;

    test("a opens an apply pane on the pane's cluster; files are read in; ⌘S previews each object, ⏎ applies them and the table shows them", async ({ page }) => {
      await openApplyTape(page);
      const table = (await inspect(page)).focusedPane;
      await page.keyboard.press("a");
      await expect(region(page)).toBeVisible();
      const s = await inspect(page);
      expect(s.focusedPane).not.toBe(table);
      expect(s.focus).toBe("edit");
      // the pane lists all namespaces: objects naming none go to the context's, else default
      expect(await applyOf(page)).toMatchObject({ namespace: "default", yaml: "", applied: "" });
      await expect(region(page)).toContainText("paste or type YAML");
      await expect(page.getByRole("tab", { selected: true })).toContainText("apply · default");
      // open files…: a file read into the text; a second one dropped on the pane goes after it
      const first = setting("existing", "two") + "---\n" + setting("e2e-created-a", "new");
      await region(page).getByLabel("open files").setInputFiles({ name: "settings.yaml", mimeType: "text/yaml", buffer: fileBuffer(first) });
      await expect.poll(async () => (await applyOf(page))?.yaml).toBe(first);
      const second = setting("e2e-created-b", "elsewhere", "");
      const drop = await page.evaluateHandle((text) => {
        const d = new DataTransfer();
        d.items.add(new File([text], "more.yaml", { type: "text/yaml" }));
        return d;
      }, second);
      await region(page).dispatchEvent("drop", { dataTransfer: drop });
      await expect.poll(async () => (await applyOf(page))?.yaml).toBe(`${first}---\n${second}`);
      await expect(region(page).locator("[data-editor=yaml] .view-lines")).toContainText("e2e-created-b");
      await expect(region(page)).toContainText("not applied yet");
      await expect(page.getByLabel("unsaved changes")).toBeVisible();

      await page.keyboard.press("ControlOrMeta+S");
      await expect(region(page).getByLabel("apply summary")).toHaveText("2 to create · 1 to configure");
      expect((await inspect(page)).focus).toBe("editpreview");
      const objects = region(page).getByRole("list", { name: "objects" }).getByRole("listitem");
      await expect(objects).toHaveCount(3);
      await expect(objects.nth(0)).toContainText("configure");
      await expect(objects.nth(0)).toContainText("settings/existing");
      await expect(objects.nth(1)).toContainText("settings/e2e-created-a");
      await expect(objects.nth(2)).toContainText("create");
      await expect(objects.nth(2)).toContainText("default/e2e-created-b");
      const diff = region(page).locator('[data-viewer="diff"]');
      await expect(diff).toContainText("value: one");
      await expect(diff).toContainText("value: two");
      await expect(region(page).getByRole("status", { name: "change position" })).not.toHaveText("no changes");
      // nothing written yet
      expect(await rowNames(page, table)).not.toContain("e2e-created-a");
      // esc goes back to the text, ⌘S previews it again
      await page.keyboard.press("Escape");
      expect((await inspect(page)).focus).toBe("edit");
      await page.keyboard.press("ControlOrMeta+S");
      await expect(region(page).getByLabel("apply summary")).toHaveText("2 to create · 1 to configure");
      await page.keyboard.press("Enter");
      await expect(page.getByLabel("message")).toHaveText("applied: 2 created, 1 configured");
      expect((await inspect(page)).focus).toBe("edit");
      await expect(region(page)).toContainText("applied");
      await expect(page.getByLabel("unsaved changes")).toHaveCount(0);
      // the table's watch shows them
      await expect.poll(async () => await rowNames(page, table)).toEqual(expect.arrayContaining(["existing", "e2e-created-a", "e2e-created-b"]));
      // applied as it is again: unchanged
      await page.keyboard.press("ControlOrMeta+S");
      await expect(region(page).getByLabel("apply summary")).toHaveText("3 unchanged");
      await page.keyboard.press("Escape");
      // nothing left to apply: esc closes the pane, back to the table
      await page.keyboard.press("Escape");
      await expect(region(page)).toHaveCount(0);
      await expect.poll(async () => (await inspect(page)).focusedPane).toBe(table);
      expect((await inspect(page)).focus).toBe("table");
    });

    test("text that doesn't parse stays in the editor with its line; a failing object is listed and the others apply; esc asks before discarding", async ({ page }) => {
      await openApplyTape(page);
      await page.keyboard.press("a");
      await setText(page, "apiVersion: e2e.kubewing/v1\nkind: [\n");
      await page.keyboard.press("ControlOrMeta+S");
      await expect(region(page).getByRole("alert")).toContainText("yaml: line");
      expect((await inspect(page)).focus).toBe("edit");
      await setText(page, setting("locked", "open") + "---\n" + setting("e2e-created-c", "c"));
      await page.keyboard.press("ControlOrMeta+S");
      await expect(region(page).getByLabel("apply summary")).toHaveText("1 to create · 1 fails");
      const objects = region(page).getByRole("list", { name: "objects" }).getByRole("listitem");
      await expect(objects.nth(0)).toContainText("fails");
      await expect(objects.nth(0)).toContainText("denied the request: locked by policy");
      await page.keyboard.press("Enter");
      await expect(page.getByLabel("message")).toHaveText("applied: 1 created; 1 failed");
      await expect(region(page).getByRole("alert")).toContainText("Setting settings/locked: admission webhook");
      // not applied in full: still unsaved, esc asks first
      await expect(page.getByLabel("unsaved changes")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(region(page).getByRole("status").first()).toHaveText("not applied: esc again discards it");
      await page.keyboard.press("Escape");
      await expect(region(page)).toHaveCount(0);
    });

    test("a field another manager owns is a conflict; f forces it; a context that confirms applies asks first", async ({ page }) => {
      await openApplyTape(page, "tape-dev");
      await page.keyboard.press("a");
      // the context's label in the apply pane's header too
      await expect(page.locator(`section[data-pane="${(await inspect(page)).focusedPane}"] header:visible`).getByLabel("context label")).toHaveText("DEV");
      await setText(page, setting("owned", "mine"));
      await page.keyboard.press("ControlOrMeta+S");
      const objects = region(page).getByRole("list", { name: "objects" }).getByRole("listitem");
      await expect(objects.nth(0)).toContainText("conflict");
      await expect(objects.nth(0)).toContainText('conflict with "kubectl-client-side-apply"');
      await page.keyboard.press("f");
      await expect(region(page).getByLabel("force")).toBeVisible();
      await expect(objects.nth(0)).toContainText("configure");
      expect(await applyOf(page)).toMatchObject({ force: true });
      await page.keyboard.press("Enter");
      const confirm = page.getByRole("alertdialog", { name: "confirm apply" });
      await expect(confirm).toContainText("apply e2e-apply/owned -n settings on tape-dev");
      // esc: back to the preview, forced still
      await page.keyboard.press("Escape");
      await expect(confirm).toHaveCount(0);
      expect((await inspect(page)).focus).toBe("editpreview");
      await page.keyboard.press("Enter");
      await confirm.getByRole("button").first().click();
      await expect(page.getByLabel("message")).toHaveText("applied: 1 configured");
    });

    test("an object's error opens in full below its line, to read, select and copy; so do the errors of an apply", async ({ page, context }) => {
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
      const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
      await openApplyTape(page);
      await page.keyboard.press("a");
      const shared = "apiVersion: e2e.kubewing/v1\nkind: Setting\nmetadata:\n  name: shared\n  namespace: settings\nspec:\n  value: mine\n  size: 2\n";
      await setText(page, [shared, setting("locked", "open"), setting("e2e-created-d", "d")].join("---\n"));
      await page.keyboard.press("ControlOrMeta+S");
      await expect(region(page).getByLabel("apply summary")).toHaveText("1 to create · 2 fail");
      const conflict = 'Apply failed with 2 conflicts: conflicts with "gardener-controller-manager" using e2e.kubewing/v1:\n- .spec.value\n- .spec.size';
      const entries = region(page).getByRole("list", { name: "objects" }).getByRole("button", { name: "apply error" });
      const pop = page.getByRole("dialog", { name: "error detail" });
      await expect(entries).toHaveCount(2);
      await expect(entries.nth(0)).toHaveText(conflict.split("\n")[0]!);
      await entries.nth(0).click();
      await expect(pop.getByLabel("error text")).toHaveText(conflict);
      await expect(entries.nth(0)).toHaveAttribute("aria-expanded", "true");
      await expect(entries.nth(1)).toHaveAttribute("aria-expanded", "false");
      // near the top of the window: below its line, all of it in view
      const [p, e] = [(await pop.boundingBox())!, (await entries.nth(0).boundingBox())!];
      expect(p.y).toBeGreaterThanOrEqual(e.y + e.height);
      expect(p.y + p.height).toBeLessThanOrEqual(page.viewportSize()!.height);
      expect(await pop.getByLabel("error text").evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true);
      await pop.getByLabel("error text").selectText();
      await page.keyboard.press("ControlOrMeta+C");
      await expect.poll(clipboard).toContain("- .spec.size");
      await pop.getByRole("button", { name: "copy all" }).click();
      await expect.poll(clipboard).toBe(conflict);
      // esc closes it, back in the preview (not in the editor)
      await page.keyboard.press("Escape");
      await expect(pop).toHaveCount(0);
      expect((await inspect(page)).focus).toBe("editpreview");
      // each object has its own
      await entries.nth(1).click();
      await expect(pop.getByLabel("error text")).toContainText("denied the request: locked by policy");
      await expect(entries.nth(0)).toHaveAttribute("aria-expanded", "false");
      await page.keyboard.press("Escape");
      await expect(pop).toHaveCount(0);
      // a narrow pane: the error goes below its object's name instead of being squeezed out
      await page.setViewportSize({ width: 800, height: 600 });
      await expect.poll(async () => (await entries.nth(0).boundingBox())!.width).toBeGreaterThan(200);
      // applied: what failed is below the editor, its details to copy too
      await page.keyboard.press("Enter");
      const alert = region(page).getByRole("alert");
      await expect(alert).toContainText("not applied: Setting settings/shared: Apply failed");
      await expect(alert).toContainText("- .spec.size");
      await alert.getByRole("button", { name: "apply error" }).click();
      await expect(pop.getByLabel("error text")).toContainText("Setting settings/locked: admission webhook");
      await pop.getByRole("button", { name: "copy all" }).click();
      await expect.poll(clipboard).toContain("- .spec.value\n- .spec.size");
      await page.keyboard.press("Escape");
      await expect(pop).toHaveCount(0);
      expect((await inspect(page)).focus).toBe("edit");
    });

    test("read-only context: a is refused before the pane opens", async ({ page }) => {
      await openApplyTape(page, "tape-prod");
      await page.keyboard.press("a");
      await expect(page.getByLabel("message")).toContainText('apply: read-only context "tape-prod"');
      await expect(region(page)).toHaveCount(0);
    });
  });

  test("long lines wrap by default; w toggles it for the session, also in describe", async ({ page }) => {
    await openStatic(page);
    await select(page, "s-cfg");
    await page.keyboard.press("Enter");
    const viewer = page.locator('[data-viewer="single"]');
    await expect(viewer.locator(".view-lines")).toContainText("replicas");
    // wrapped: the long data line fits, the horizontal slider fills its track; unwrapped the view scrolls
    const overflow = () =>
      viewer.evaluate((el) => {
        const track = el.querySelector(".scrollbar.horizontal") as HTMLElement, slider = track.querySelector(".slider") as HTMLElement;
        return slider.offsetWidth < track.offsetWidth - 1;
      });
    await expect(viewer).toHaveAttribute("data-wrap", "true");
    await expect.poll(overflow).toBe(false);
    await page.keyboard.press("w");
    await expect(viewer).toHaveAttribute("data-wrap", "false");
    await expect.poll(overflow).toBe(true);
    // the choice holds for describe and for the next object
    await page.keyboard.press("Shift+D");
    await expect(page.locator('[data-viewer="single"]')).toHaveAttribute("data-wrap", "false");
    await page.keyboard.press("w");
    await expect(page.locator('[data-viewer="single"]')).toHaveAttribute("data-wrap", "true");
    await page.keyboard.press("Escape");
  });

  test("editor.copyOnSelect: off by default, on a mouse selection in the YAML copies when released, a gutter click doesn't", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
    const setEditorCopyOnSelect = (on: boolean) =>
      page.evaluate((on) => {
        const c = (window as unknown as { __kw: { config: { setState(f: (s: { config?: { config: { editor?: object } } }) => object): void } } }).__kw.config;
        c.setState((s) => ({ config: { ...s.config!, config: { ...s.config!.config, editor: { ...s.config!.config.editor, copyOnSelect: on } } } }));
      }, on);
    await openStatic(page);
    await select(page, "s-cfg");
    await page.keyboard.press("Enter");
    const viewer = page.locator('[data-viewer="single"]');
    const line = viewer.locator(".view-line", { hasText: "namespace: shop" }).first();
    await expect(line).toBeVisible();
    await page.evaluate(() => navigator.clipboard.writeText("before"));
    // off: selecting copies nothing
    await line.click({ clickCount: 3 });
    await page.waitForTimeout(200);
    expect(await clipboard()).toBe("before");
    // on (a reloaded config applies to the open view): a triple-click copies the line
    await setEditorCopyOnSelect(true);
    await line.click({ clickCount: 3 });
    await expect.poll(clipboard).toMatch(/^\s*namespace: shop\n?$/);
    // a line-number click selects the line in Monaco but doesn't copy
    await page.evaluate(() => navigator.clipboard.writeText("before"));
    await viewer.locator(".line-numbers").first().click();
    await page.waitForTimeout(200);
    expect(await clipboard()).toBe("before");
    // the view keeps its keys
    expect((await inspect(page)).focus).toBe("detail");
    await setEditorCopyOnSelect(false);
  });
});

test.describe("blame (b)", () => {
  test("jump menu hover cards show full names after 250 ms and support copying without jumping", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await openTape(page, "e2e-manager", 1);
    await page.keyboard.press("Enter");
    await page.keyboard.press("b");
    await page.locator('[data-viewer="single"] .line-numbers').filter({ hasText: /^web$/ }).click();
    const menu = page.getByRole("menu", { name: "jump from web", exact: true });
    const entry = menu.getByRole("menuitem", { name: /deployment shop\/web/ });
    await expect(entry).toBeVisible();
    await page.mouse.move(0, 0);
    const box = (await entry.boundingBox())!;
    const now = new Date();
    await page.clock.install({ time: now });
    await page.clock.pauseAt(now);
    await page.mouse.move(box.x + 20, box.y + box.height / 2);
    const tip = page.getByRole("dialog", { name: "jump details" });
    await page.clock.runFor(249);
    await expect(tip).toHaveCount(0);
    await page.clock.runFor(1);
    await expect(tip).toBeVisible();
    await page.clock.resume();
    const text = 'deployment shop/web\nname matches "web"';
    await expect(tip.locator(".select-text")).toHaveText(text);
    expect(await entry.getAttribute("title")).toBeNull();
    await tip.hover();
    await tip.getByRole("button", { name: "Copy all" }).focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(text);
    await expect(menu).toBeVisible();
    expect((await focused(page)).spec.resource).toBe("e2e-manager");
    await page.keyboard.press("Escape");
    await expect(tip).toBeHidden();
    await expect(menu).toBeVisible();
    await menu.getByText("jump from", { exact: false }).first().hover();
    await expect(tip.locator(".select-text")).toHaveText("manager web");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(tip).toBeHidden();
  });

  test("manager jumps find candidate controllers and pods, keep edits, and explain missing matches", async ({ page }) => {
    await openTape(page, "e2e-manager", 1);
    await page.keyboard.press("Enter");
    await page.keyboard.press("b");
    const yaml = page.locator('[data-viewer="single"]');
    const web = yaml.locator(".line-numbers").filter({ hasText: /^web$/ });
    await expect(web).toHaveCount(1);
    await web.click();
    const menu = page.getByRole("menu", { name: "jump from web", exact: true });
    await expect(menu).toContainText("A manager name does not identify the writer");
    await expect(menu.getByRole("menuitem", { name: /deployment shop\/web/ })).toContainText('name matches "web"');
    await expect(menu.getByRole("menuitem", { name: /pod lab\/web-other/ })).toBeVisible();
    await menu.getByRole("menuitem", { name: /pod shop\/web-7d9f-a/ }).click();
    await expect.poll(async () => (await focused(page)).rows.map((r) => r.key)).toEqual(["rp-web-a"]);
    expect((await focused(page)).spec.resource).toBe("rel-pods");
    await page.keyboard.press("ControlOrMeta+ArrowLeft");
    await expect.poll(async () => (await focused(page)).spec.resource).toBe("e2e-manager");
    await page.keyboard.press("Enter");
    await expect(web).toBeVisible();

    // Keyboard access reads managers at the cursor but only searches on request.
    await yaml.locator(".view-line", { hasText: "replicas: 3" }).click();
    await page.keyboard.press("ControlOrMeta+J");
    await page.getByRole("menuitem", { name: "find controller / pods for web…" }).click();
    await expect(menu.getByRole("menuitem", { name: /deployment shop\/web/ })).toBeVisible();
    await page.keyboard.press("Escape");

    // A client outside this cluster has no guessed target.
    await yaml.locator(".line-numbers").filter({ hasText: /^kubectl-client-side-apply$/ }).click();
    const missing = page.getByRole("menu", { name: "jump from kubectl-client-side-apply", exact: true });
    await expect(missing.getByRole("menuitem", { name: /no matching pods or workloads/ })).toHaveAttribute("aria-disabled", "true");
    await page.keyboard.press("Escape");

    // Editing always opens the candidate in a split, preserving the draft.
    await page.keyboard.press("d"); // editing from the diff also offers manager jumps
    await page.keyboard.press("e");
    const originalPane = (await inspect(page)).focusedPane;
    const edit = page.getByRole("region", { name: "edit object" });
    await edit.locator(".view-line", { hasText: "replicas: 3" }).click();
    await page.keyboard.press("End");
    await page.keyboard.press("Backspace");
    await page.keyboard.type("4");
    await expect(edit.locator(".line-numbers").filter({ hasText: /^web$/ })).toBeVisible();
    await page.keyboard.press("ControlOrMeta+J");
    await page.getByRole("menuitem", { name: "find controller / pods for web…" }).click();
    await menu.getByRole("menuitem", { name: /deployment shop\/web/ }).click();
    await expect.poll(async () => (await focused(page)).rows.map((r) => r.key)).toEqual(["rd-web"]);
    expect((await inspect(page)).objects[originalPane]?.editing).toBe(true);
    await expect(edit).toContainText("replicas: 4");
  });

  async function openBlame(page: Page) {
    await openTape(page, "e2e-blame", 2);
  }
  async function select(page: Page, key: string) {
    const rows = (await focused(page)).rows;
    await page.keyboard.press("g");
    for (let i = 0; i < rows.findIndex((r) => r.key === key); i++) await page.keyboard.press("j");
  }
  /** The gutter's label of the line with text (the line numbers' column, in the same order as the lines). */
  async function labelOf(page: Page, scope: string, text: string) {
    return page.locator(scope).evaluate((el, t) => {
      const lines = [...el.querySelectorAll(".view-line")] as HTMLElement[];
      const nums = [...el.querySelectorAll(".margin-view-overlays .line-numbers")] as HTMLElement[];
      const top = (e: HTMLElement) => parseFloat(e.parentElement!.style.top || e.style.top || "0");
      const line = lines.find((l) => l.textContent?.replace(/\u00a0/g, " ").trim() === t);
      if (!line) return undefined;
      return nums.find((n) => top(n) === top(line))?.textContent ?? "";
    }, text);
  }

  test("b names each line's field manager beside the YAML, for this opening only; ⌘B in the editor follows the text as typed", async ({ page }) => {
    await openBlame(page);
    await select(page, "b-web");
    await page.keyboard.press("Enter");
    const yaml = '[data-viewer="single"]';
    await expect(page.locator(yaml).locator(".view-lines")).toContainText("replicas: 3");
    // off: line numbers
    await expect.poll(() => labelOf(page, yaml, "replicas: 3")).toMatch(/^\d+$/);
    await page.keyboard.press("b");
    await expect(page.getByRole("status", { name: "blame" })).toHaveText("blame");
    await expect.poll(() => labelOf(page, yaml, "replicas: 3")).toMatch(/^autoscaler \d+d$/);
    expect(await labelOf(page, yaml, "name: proxy")).toMatch(/^sidecar-injector /);
    expect(await labelOf(page, yaml, "readyReplicas: 3")).toMatch(/^kube-controller-manager /);
    // a line nobody owns as a whole: blank
    expect(await labelOf(page, yaml, "spec:")).toBe("");
    // the gutter is read-only: dimmed, not text
    await expect(page.locator(yaml).locator(".monaco-editor.kw-blame")).toHaveCount(1);

    // the editor of the same opening: still on
    await page.keyboard.press("e");
    const ed = "[data-editor=yaml]";
    await expect(page.getByRole("region", { name: "edit object" }).getByRole("status", { name: "blame" })).toBeVisible();
    await expect.poll(() => labelOf(page, ed, "replicas: 3")).toMatch(/^autoscaler /);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("region", { name: "edit object" })).toHaveCount(0);

    // this opening's only: off for the next object (and the same one opened again)
    await page.keyboard.press("Escape");
    await select(page, "b-bare");
    await page.keyboard.press("Enter");
    await expect(page.locator(yaml).locator(".view-lines")).toContainText("name: bare");
    await expect(page.getByRole("status", { name: "blame" })).toHaveCount(0);
    // an object without managedFields says so
    await page.keyboard.press("b");
    await expect(page.getByRole("status", { name: "blame" })).toHaveText("blame: no managedFields on this object");
    await page.keyboard.press("Escape");
    await select(page, "b-web");
    await page.keyboard.press("Enter");
    await expect(page.locator(yaml).locator(".view-lines")).toContainText("replicas: 3");
    await expect(page.getByRole("status", { name: "blame" })).toHaveCount(0);
    await expect.poll(() => labelOf(page, yaml, "replicas: 3")).toMatch(/^\d+$/);
    await page.keyboard.press("Escape");

    // the editor: ⌘B (b is text); an edited value keeps its owner until applied, a new line has none
    await select(page, "b-web");
    await page.keyboard.press("e");
    await expect(page.locator(ed).locator(".view-lines")).toContainText("replicas: 3");
    await expect(page.getByRole("region", { name: "edit object" }).getByRole("status", { name: "blame" })).toHaveCount(0);
    await expect.poll(() => labelOf(page, ed, "replicas: 3")).toMatch(/^\d+$/);
    await page.keyboard.press("ControlOrMeta+B");
    await expect.poll(() => labelOf(page, ed, "replicas: 3")).toMatch(/^autoscaler /);
    // typing a line moves the owners below it with their lines: a new line after spec.replicas
    // (the first: hasText is case-blind, status.readyReplicas matches too)
    await page.locator(ed).locator(".view-line", { hasText: "replicas: 3" }).first().click();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("paused: true");
    await expect(page.locator(ed).locator(".view-lines")).toContainText("paused: true");
    await expect.poll(() => labelOf(page, ed, "paused: true")).toBe("");
    await expect.poll(() => labelOf(page, ed, "replicas: 3")).toMatch(/^autoscaler /);
    // YAML that doesn't parse (mid-typing): no owners rather than ones on the wrong lines, and why
    const note = page.getByRole("region", { name: "edit object" }).getByRole("status", { name: "blame" });
    await page.keyboard.type(": x");
    await expect(note).toContainText("blame: yaml:");
    await expect.poll(() => labelOf(page, ed, "replicas: 3")).toBe("");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Backspace");
    await expect(note).toHaveText("blame");
    await expect.poll(() => labelOf(page, ed, "replicas: 3")).toMatch(/^autoscaler /);
    // applied: the field is kubewing's
    await page.keyboard.press("ControlOrMeta+S");
    await expect(page.getByRole("region", { name: "edit object" })).toContainText("preview (server dry run");
    await page.keyboard.press("Enter");
    await expect(page.getByLabel("message")).toHaveText("edited e2e-blame/web");
    await page.keyboard.press("Enter");
    await expect(page.locator(yaml).locator(".view-lines")).toContainText("paused: true");
    // opened anew: off until b
    await expect(page.getByRole("status", { name: "blame" })).toHaveCount(0);
    await page.keyboard.press("b");
    await expect.poll(() => labelOf(page, yaml, "paused: true")).toMatch(/^kubewing \d+s$/);
  });
});

test.describe("context menu (⌘⏎, right-click)", () => {
  async function openStatic(page: Page, context = "") {
    await ready(page);
    await page.keyboard.press("ControlOrMeta+O");
    if (context) await pickContext(page, context);
    await page.getByRole("combobox", { name: "resource" }).fill("e2e-static");
    await page.keyboard.press("Enter");
    await expect.poll(async () => {
      const p = await focused(page);
      return p.spec.resource === "e2e-static" && p.status?.synced && p.rows.some((r) => r.key === "s-web-1");
    }).toBe(true);
  }
  async function select(page: Page, key: string) {
    const rows = (await focused(page)).rows;
    await page.keyboard.press("g");
    for (let i = 0; i < rows.findIndex((r) => r.key === key); i++) await page.keyboard.press("j");
  }
  const menu = (page: Page) => page.getByRole("menu");

  test("⌘⏎ lists the row's actions with their shortcuts; ⏎ runs the highlighted one", async ({ page }) => {
    await openStatic(page);
    await select(page, "s-web-1");
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(menu(page)).toMatchAriaSnapshot(`
      - menu "actions for web-1":
        - text: web-1 · pod · shop
        - menuitem "view YAML ⏎ · ⇧⏎ split"
        - menuitem "edit YAML e · ⇧E split"
        - menuitem "describe d · ⇧D split"
        - menuitem "events v · ⇧V split"
        - menuitem "diff last change · no change seen yet" [disabled]
        - menuitem "copy name"
        - menuitem "copy cell(s)… ⌘⇧C"
        - separator
        - menuitem "relationship tree…"
        - menuitem "RBAC permissions…"
        - menuitem "check access…"
        - menuitem "jump to… ⌘J"
        - separator
        - menuitem "exec shell x"
        - menuitem "debug container… b"
        - menuitem "node shell… n"
        - menuitem "port-forward… f"
        - menuitem /^logs…/
        - separator
        - menuitem "label… ⇧L"
        - menuitem "annotate… ⇧A"
        - separator
        - menuitem "delete… ⌘⌫"
    `);
    expect((await inspect(page)).focus).toBe("menu");
    // j/k skip the disabled diff entry: edit YAML → describe → events → copy name → events → describe
    await page.keyboard.press("j");
    await expect(menu(page).locator("[data-active]")).toContainText("edit YAML");
    await page.keyboard.press("j");
    await expect(menu(page).locator("[data-active]")).toContainText("describe");
    await page.keyboard.press("j");
    await expect(menu(page).locator("[data-active]")).toContainText("events");
    await page.keyboard.press("j");
    await expect(menu(page).locator("[data-active]")).toContainText("copy name");
    await page.keyboard.press("k");
    await expect(menu(page).locator("[data-active]")).toContainText("events");
    await page.keyboard.press("k");
    await expect(menu(page).locator("[data-active]")).toContainText("describe");
    // the highlight wraps around: ↑ from the first entry to the last, ↓ from there to the first
    for (let i = 0; i < 2; i++) await page.keyboard.press("k");
    await expect(menu(page).locator("[data-active]")).toContainText("view YAML");
    await page.keyboard.press("ArrowUp");
    await expect(menu(page).locator("[data-active]")).toContainText("delete…");
    await page.keyboard.press("ArrowDown");
    await expect(menu(page).locator("[data-active]")).toContainText("view YAML");
    for (let i = 0; i < 2; i++) await page.keyboard.press("j");
    await expect(menu(page).locator("[data-active]")).toContainText("describe");
    await page.keyboard.press("Enter");
    await expect(menu(page)).toHaveCount(0);
    await expect(page.getByRole("region", { name: "object detail" }).locator(".view-lines")).toContainText("Name:         web-1");
    await page.keyboard.press("Escape");
    expect((await inspect(page)).focus).toBe("table");
  });

  // layout tests use e2e-pods: no test deletes from it, so its rows are stable once
  // its scripted steps (restart at 2s, recreate at 3s) are done
  async function openSettled(page: Page) {
    await openTape(page);
    await afterTapeSteps(page);
  }

  test("⌘⏎ anchors the menu to the selected row (below it, flush with the row)", async ({ page }) => {
    await openSettled(page);
    const grid = (await page.locator("section[data-pane] canvas").first().boundingBox())!;
    const rowBottom = (i: number) => grid.y + 24 + (i + 1) * 22; // header 24px, rows 22px (no scrolling: 4 rows)
    const tops: number[] = [];
    for (const i of [0, 2]) {
      await page.keyboard.press("g");
      for (let n = 0; n < i; n++) await page.keyboard.press("j");
      await expect.poll(async () => (await focused(page)).selected).toBe(i);
      await page.keyboard.press("ControlOrMeta+Enter");
      await expect(menu(page)).toHaveAttribute("data-placement", "below");
      const m = (await menu(page).boundingBox())!;
      expect(Math.abs(m.y - rowBottom(i))).toBeLessThan(3);
      expect(Math.abs(m.x - grid.x)).toBeLessThan(3);
      tops.push(m.y);
      await page.keyboard.press("Escape");
    }
    expect(tops[1]! - tops[0]!).toBeCloseTo(44, -1); // it follows the selection: two rows down
  });

  test("a menu opening under a resting pointer keeps the first entry; moving the mouse still highlights", async ({ page }) => {
    await openSettled(page);
    const active = () => menu(page).locator("[data-active]").innerText();
    // find where "edit YAML" (2nd entry) appears, then park the pointer there
    await page.keyboard.press("ControlOrMeta+Enter");
    const item = (await menu(page).getByRole("menuitem").nth(1).boundingBox())!;
    await page.keyboard.press("Escape");
    await page.mouse.move(item.x + 40, item.y + item.height / 2);
    for (let i = 0; i < 3; i++) {
      await page.keyboard.press("ControlOrMeta+Enter");
      await expect(menu(page)).toBeVisible();
      await page.waitForTimeout(100); // let any hover events fire
      expect(await active()).toContain("view YAML");
      await page.keyboard.press("Escape");
    }
    // real movement inside the open menu highlights what's under the pointer
    await page.keyboard.press("ControlOrMeta+Enter");
    await page.mouse.move(item.x + 60, item.y + item.height / 2, { steps: 4 });
    await expect.poll(active).toContain("edit YAML");
  });

  test("⌘⏎ flips the menu above the row when there's no room below", async ({ page }) => {
    await openSettled(page);
    // stack a split below so the table's last row sits low in the window, with room above it (for the whole menu)
    await page.setViewportSize({ width: 1400, height: 1000 });
    await page.keyboard.press("ControlOrMeta+D"); // split: the new (bottom) pane is focused
    // the split's fresh relist has no tombstone for the recreated pod, so it may have one row less
    await expect.poll(async () => (await focused(page)).status?.synced).toBe(true);
    const last = (await focused(page)).total - 1;
    await page.keyboard.press("Shift+G"); // its last row, near the window bottom
    await expect.poll(async () => (await focused(page)).selected).toBe(last);
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(menu(page)).toHaveAttribute("data-placement", "above");
    const m = (await menu(page).boundingBox())!;
    const pane = (await page.locator(`section[data-pane="${(await inspect(page)).focusedPane}"] canvas`).first().boundingBox())!;
    const rowTop = pane.y + 24 + last * 22;
    expect(Math.abs(m.y + m.height - rowTop)).toBeLessThan(3); // its bottom edge meets the row's top
    expect(m.y).toBeGreaterThanOrEqual(0);
  });

  test("esc closes and restores focus and selection; j/k don't move the table meanwhile", async ({ page }) => {
    await openStatic(page);
    await select(page, "s-web-1");
    const sel = (await focused(page)).selected;
    await page.keyboard.press("ControlOrMeta+Enter");
    await page.keyboard.press("j");
    await page.keyboard.press("j");
    await page.keyboard.press("Escape");
    await expect(menu(page)).toHaveCount(0);
    expect((await inspect(page)).focus).toBe("table");
    expect((await focused(page)).selected).toBe(sel);
  });

  test("entries the kind doesn't have are left out; read-only contexts disable with the reason", async ({ page }) => {
    await openStatic(page, "tape-prod");
    await select(page, "s-cfg");
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(menu(page).getByRole("menuitem", { name: /describe/ })).toBeVisible();
    await expect(menu(page).getByRole("menuitem", { name: /exec shell|port-forward|scale|cordon/ })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await select(page, "s-web-1");
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(menu(page).getByRole("menuitem", { name: /delete/ })).toContainText("read-only context");
    await expect(menu(page).getByRole("menuitem", { name: /exec shell/ })).toContainText("read-only context");
    await expect(menu(page).getByRole("menuitem", { name: /port-forward/ })).not.toHaveAttribute("aria-disabled");
    await menu(page).getByRole("menuitem", { name: "check access…", exact: true }).click();
    await expect(page.getByText("Kubewing context is read-only; mutations remain disabled.", { exact: true })).toBeVisible();
    await expect(page.getByRole("table", { name: "Kubernetes authorization", exact: true }).getByRole("row", { name: "Read object ✓ Allowed", exact: true })).toBeVisible();
  });

  test("menu actions go through the same paths: exec opens a terminal, delete still confirms", async ({ page }) => {
    await openStatic(page);
    await select(page, "s-web-1");
    await page.keyboard.press("ControlOrMeta+Enter");
    await menu(page).getByRole("menuitem", { name: /exec shell/ }).click();
    // web-1 has two containers: the same picker as e
    await page.getByRole("menu", { name: "exec into web-1" }).waitFor();
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await inspect(page)).focus).toBe("terminal");
    await expect.poll(() => terminalText(page)).toContain("$");
    // the rows fit the host's content box: none is clipped at the bottom (the prompt line)
    const overflow = await page.locator("[data-terminal]").evaluate((host) => {
      const screen = host.querySelector("canvas")!.getBoundingClientRect();
      return screen.bottom - (host.getBoundingClientRect().bottom - parseFloat(getComputedStyle(host).paddingBottom));
    });
    expect(overflow).toBeLessThanOrEqual(0.5);
    await page.keyboard.press("Control+D"); // ends the shell, the pane goes with it
    await expect.poll(async () => (await inspect(page)).focus).toBe("table");
    await page.keyboard.press("ControlOrMeta+Enter");
    await menu(page).getByRole("menuitem", { name: /delete/ }).click();
    const confirm = page.getByRole("alertdialog", { name: "confirm delete" });
    await expect(confirm).toContainText("e2e-staticweb-1");
    await page.keyboard.press("Escape"); // web-1 must survive: other tests use it
    await expect(confirm).toHaveCount(0);
  });

  test("right-click selects the row and opens the menu at the pointer; click runs", async ({ page }) => {
    await openStatic(page);
    const rows = (await focused(page)).rows;
    const idx = rows.findIndex((r) => r.key === "s-web-1");
    const grid = page.locator("section[data-pane] canvas").first();
    const box = (await grid.boundingBox())!;
    // header 24px, rows 22px
    const y = box.y + 24 + idx * 22 + 11;
    await page.mouse.click(box.x + 60, y, { button: "right" });
    await expect(menu(page)).toBeVisible();
    expect((await focused(page)).selected).toBe(idx);
    const mb = (await menu(page).boundingBox())!;
    expect(Math.abs(mb.x - (box.x + 60))).toBeLessThan(4);
    await menu(page).getByRole("menuitem", { name: /view YAML/ }).click();
    await expect(page.getByRole("region", { name: "object detail" }).locator(".view-lines")).toContainText("name: web-1");
  });

  test("a press outside the menu closes it and goes on to what's under it; so for the copy-cell picker in its place", async ({ page }) => {
    await openStatic(page);
    const idx = (await focused(page)).rows.findIndex((r) => r.key === "s-web-1");
    const other = idx === 0 ? 1 : 0;
    const box = (await page.locator("section[data-pane] canvas").first().boundingBox())!;
    // the far right of a row: never under the menu
    const rowAt = (i: number) => ({ x: box.x + box.width - 20, y: box.y + 24 + i * 22 + 11 });
    await page.mouse.click(box.x + 60, rowAt(idx).y, { button: "right" });
    await expect(menu(page)).toBeVisible();
    await page.mouse.click(rowAt(other).x, rowAt(other).y);
    await expect(menu(page)).toHaveCount(0);
    expect((await inspect(page)).focus).toBe("table");
    expect((await focused(page)).selected).toBe(other);
    await page.keyboard.press("ControlOrMeta+Enter");
    await menu(page).getByRole("menuitem", { name: /copy cell/ }).click();
    const picker = page.getByRole("menu", { name: "copy cells" });
    await expect(picker).toBeVisible();
    await page.mouse.click(rowAt(idx).x, rowAt(idx).y);
    await expect(picker).toHaveCount(0);
    expect((await inspect(page)).focus).toBe("table");
    expect((await focused(page)).selected).toBe(idx);
  });

  test("⌘⇧C copies a cell of the row; right-click highlights the cell clicked; the whole row (first) is tab-separated; j/k wrap around", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
    await openStatic(page);
    await select(page, "s-web-1");
    const { columns: cols, rows } = await focused(page);
    const idx = rows.findIndex((r) => r.key === "s-web-1");
    const name = cols.indexOf("NAME");
    await page.keyboard.press("ControlOrMeta+Shift+C");
    const picker = page.getByRole("menu", { name: "copy cells" });
    await expect(picker).toContainText("copy cell(s)");
    await expect(picker.getByRole("menuitem")).toHaveText([/^whole row\s*tab-separated/, ...cols.map((c) => new RegExp(`^${c}`))]);
    expect((await inspect(page)).focus).toBe("menu");
    // nothing copied last: the whole row
    await expect(picker.locator("[data-active]")).toContainText("whole row");
    for (let i = 0; i <= name; i++) await page.keyboard.press("j");
    await expect(picker.locator("[data-active]")).toContainText("web-1");
    await page.keyboard.press("Enter");
    await expect(picker).toHaveCount(0);
    await expect.poll(clipboard).toBe("web-1");
    await expect(page.getByRole("status", { name: "pane status" })).toContainText("copied NAME web-1");
    expect((await inspect(page)).focus).toBe("table");

    // the column copied last is highlighted again: ⌘⇧C ⏎ on the next row copies its name
    await page.keyboard.press("j");
    await page.keyboard.press("ControlOrMeta+Shift+C");
    await expect(picker.locator("[data-active]")).toContainText(rows[idx + 1]!.cells[name]!);
    await page.keyboard.press("Escape");
    await expect(picker).toHaveCount(0);
    expect((await inspect(page)).focus).toBe("table");

    // right-click on the first cell (NAMESPACE): "copy cell(s)…" in the menu highlights it, at the menu's place
    const box = (await page.locator("section[data-pane] canvas").first().boundingBox())!;
    await page.mouse.click(box.x + 30, box.y + 24 + idx * 22 + 11, { button: "right" });
    await menu(page).getByRole("menuitem", { name: /copy cell/ }).click();
    await expect(page.getByRole("menu")).toHaveCount(1); // the picker replaced the menu
    await expect(picker.locator("[data-active]")).toContainText(cols[0]!);
    const pb = (await picker.boundingBox())!;
    expect(Math.abs(pb.x - (box.x + 30))).toBeLessThan(4);

    // up from the top entry wraps to the last column, down from there back to the top
    await page.keyboard.press("k");
    await expect(picker.locator("[data-active]")).toContainText("whole row");
    await page.keyboard.press("k");
    await expect(picker.locator("[data-active]")).toContainText(cols[cols.length - 1]!);
    await page.keyboard.press("j");
    await expect(picker.locator("[data-active]")).toContainText("whole row");

    // the whole row: every cell, tab-separated
    await page.keyboard.press("Enter");
    await expect.poll(clipboard).toBe(rows[idx]!.cells.join("\t"));
    await expect(page.getByRole("status", { name: "pane status" })).toContainText("copied the whole row");
  });
});

test.describe("jump to (⌘J)", () => {
  const jump = (page: Page) => page.getByRole("menu", { name: /^jump from/ });
  async function openRel(page: Page, resource: string, objects: number) {
    await openTape(page, resource, objects);
  }
  async function select(page: Page, key: string) {
    const rows = (await focused(page)).rows;
    await page.keyboard.press("g");
    for (let i = 0; i < rows.findIndex((r) => r.key === key); i++) await page.keyboard.press("j");
    await expect.poll(async () => (await focused(page)).rows[(await focused(page)).selected]?.key).toBe(key);
  }

  // the header's ← / → buttons (of the focused pane by default): where each leads (their title), or greyed out
  const nav = async (page: Page, dir: "back" | "forward", pane?: string) =>
    page.locator(`section[data-pane="${pane ?? (await inspect(page)).focusedPane}"]`).getByRole("button", { name: dir, exact: true });
  async function leads(page: Page, dir: "back" | "forward", to: string | null, pane?: string) {
    const b = await nav(page, dir, pane);
    if (to === null) return expect(b).toBeDisabled();
    await expect(b).toBeEnabled();
    await expect(b).toHaveAttribute("title", new RegExp(`^${dir} to ${to.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} `));
  }

  test("pod → ⌘J → owner chain; ⏎ jumps in place, ⌘← goes back to the same pod row, ⌘→ redoes the jump", async ({ page }) => {
    await openRel(page, "rel-pods", 6);
    await select(page, "rp-web-b");
    const startRow = (await focused(page)).selected;
    const podsServer = (await focused(page)).serverId;
    await page.keyboard.press("ControlOrMeta+J");
    await expect(jump(page)).toMatchAriaSnapshot(`
      - menu "jump from web-7d9f-b":
        - text: jump from pod web-7d9f-b · shop ⏎ here · ⇧⏎ split · ⌘⏎ tab
        - separator "namespace"
        - menuitem "rel-pods in shop"
        - menuitem "namespace object shop"
        - menuitem "everything in shop"
        - separator "owners"
        - menuitem "replicaset web-7d9f controller"
        - menuitem "↑ deployment web controller"
        - separator "owned"
        - menuitem "scan for owned… in shop"
        - separator "references"
        - menuitem "node node-2"
        - separator "events"
        - menuitem "events 2"
        - separator "explore"
        - menuitem "Relationship tree…"
    `);
    // each entry's resource type stands out from its name (like the resource in a pane's header)
    await expect(jump(page).locator('[data-part="type"]')).toHaveText(["rel-pods", "namespace", "everything", "replicaset", "deployment", "node", "events"]);
    await expect(jump(page).locator('[data-part="type"]').first()).toHaveClass(/text-accent/);
    expect((await inspect(page)).focus).toBe("menu");
    // the highlight starts on the direct owner; j steps up the chain
    await expect(jump(page).locator("[data-active]")).toContainText("replicaset web-7d9f");
    await page.keyboard.press("j");
    await expect(jump(page).locator("[data-active]")).toContainText("deployment web");
    // it wraps around: past the last entry to the first, and back up
    for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowDown");
    await expect(jump(page).locator("[data-active]")).toContainText("events");
    await page.keyboard.press("ArrowDown");
    await expect(jump(page).locator("[data-active]")).toContainText("Relationship tree…");
    await page.keyboard.press("ArrowDown");
    await expect(jump(page).locator("[data-active]")).toContainText("rel-pods in shop");
    await page.keyboard.press("ArrowUp");
    await expect(jump(page).locator("[data-active]")).toContainText("Relationship tree…");
    await page.keyboard.press("ArrowUp");
    await expect(jump(page).locator("[data-active]")).toContainText("events");
    for (let i = 0; i < 3; i++) await page.keyboard.press("k");
    await expect(jump(page).locator("[data-active]")).toContainText("deployment web");
    await page.keyboard.press("Enter");
    await expect(jump(page)).toHaveCount(0);
    // the pane shows the deployment, filtered by name: the filter bar says why
    await expect.poll(async () => {
      const p = await focused(page);
      return p.status?.synced ? `${p.spec.resource} ${(p.spec as { namespace?: string }).namespace} ${p.spec.filter} ${p.rows.map((r) => r.key)}` : "";
    }).toBe('rel-deployments shop o.metadata.name == "web" rd-web');
    await expect(page.getByLabel("cel")).toHaveValue('o.metadata.name == "web"');
    const deploymentServer = (await focused(page)).serverId;
    await leads(page, "back", "rel-pods");
    await leads(page, "forward", null);
    // esc no longer goes back (it's for overlays and fields only)
    await page.keyboard.press("Escape");
    expect((await focused(page)).spec.resource).toBe("rel-deployments");
    // ⌘←: back on the pods, the same row selected again; the deployment is forward now
    await page.keyboard.press("ControlOrMeta+ArrowLeft");
    const pods = async () => {
      const p = await focused(page);
      return p.spec.resource === "rel-pods" && p.status?.synced ? p.rows[p.selected]?.key : "";
    };
    await expect.poll(pods).toBe("rp-web-b");
    expect((await focused(page)).serverId).toBe(podsServer);
    expect((await focused(page)).selected).toBe(startRow);
    // behind it only the launch view, which ⌘O (openTape) left
    await leads(page, "back", "pods");
    await leads(page, "forward", "rel-deployments");
    // ⌘→ redoes the jump, filter and all
    await page.keyboard.press("ControlOrMeta+ArrowRight");
    await expect.poll(async () => {
      const p = await focused(page);
      return p.status?.synced ? `${p.spec.resource} ${p.spec.filter} ${p.rows.map((r) => r.key)}` : "";
    }).toBe('rel-deployments o.metadata.name == "web" rd-web');
    await leads(page, "back", "rel-pods");
    await leads(page, "forward", null);
    expect((await focused(page)).serverId).toBe(deploymentServer);
    // and back again
    await page.keyboard.press("ControlOrMeta+ArrowLeft");
    await expect.poll(pods).toBe("rp-web-b");
    expect((await focused(page)).serverId).toBe(podsServer);
  });

  test("v shows the row's events in place (by kind + name, its namespace only); ⌘← back to the row; also from the jump menu and for a node", async ({ page }) => {
    await openRel(page, "rel-pods", 6);
    await select(page, "rp-web-b");
    const startRow = (await focused(page)).selected;
    await page.keyboard.press("v");
    // not the other pod's event, not lab's namesake
    const shown = async () => {
      const p = await focused(page);
      return p.status?.synced ? `${p.spec.resource} ${(p.spec as { namespace?: string }).namespace} ${p.rows.map((r) => r.key).sort()}` : "";
    };
    await expect.poll(shown).toBe("rel-events shop re-1,re-2");
    await expect(page.getByLabel("field selector")).toHaveText("involvedObject.kind=Pod,involvedObject.name=web-7d9f-b");
    // events start by Last Seen, the latest first: the pane's own sort
    expect((await focused(page)).spec.sort).toBe("LAST SEEN");
    await leads(page, "back", "rel-pods");
    // an event has no events of its own
    await page.keyboard.press("v");
    await expect(page.getByLabel("message")).toContainText("an event has no events of its own");
    expect((await focused(page)).spec.resource).toBe("rel-events");
    const backOnPod = async () => {
      const p = await focused(page);
      return p.spec.resource === "rel-pods" && p.status?.synced ? p.rows[p.selected]?.key : "";
    };
    await page.keyboard.press("ControlOrMeta+ArrowLeft");
    await expect.poll(backOnPod).toBe("rp-web-b");
    expect((await focused(page)).selected).toBe(startRow);
    await expect(page.getByLabel("field selector")).toHaveCount(0);

    // from the object view, and the jump menu's events entry: the same jump
    await page.keyboard.press("Enter");
    await expect(page.getByRole("region", { name: "object detail" })).toBeVisible();
    await page.keyboard.press("v");
    await expect(page.getByRole("region", { name: "object detail" })).toHaveCount(0);
    await expect.poll(shown).toBe("rel-events shop re-1,re-2");
    // as in a browser: ⌘← goes back to the object the jump started from, Esc there to the table (⌘← is the line's start in the YAML)
    await leads(page, "back", "rel-pods");
    await page.keyboard.press("ControlOrMeta+ArrowLeft");
    await expect(page.getByRole("region", { name: "object detail" })).toBeVisible();
    await expect(page.getByRole("region", { name: "object detail" }).locator(".view-lines")).toContainText("name: web-7d9f-b");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("region", { name: "object detail" })).toHaveCount(0);
    await expect.poll(backOnPod).toBe("rp-web-b");
    await page.keyboard.press("ControlOrMeta+J");
    await jump(page).getByRole("menuitem", { name: "events 2" }).click();
    await expect.poll(shown).toBe("rel-events shop re-1,re-2");
    // ⇧⏎: in a split below, the pods stay
    await page.keyboard.press("ControlOrMeta+ArrowLeft");
    await expect.poll(backOnPod).toBe("rp-web-b");
    await page.keyboard.press("ControlOrMeta+J");
    await jump(page).getByRole("menuitem", { name: "events 2" }).hover();
    await expect(jump(page).locator("[data-active]")).toContainText("events");
    await page.keyboard.press("Shift+Enter");
    await expect.poll(shown).toBe("rel-events shop re-1,re-2");
    expect(Object.keys((await inspect(page)).panes)).toHaveLength(2);
    // ⇧V: in a split to the right, like ⇧⏎ / ⇧E / ⇧D (the pods pane keeps its row)
    await page.keyboard.press("Control+D");
    await expect.poll(async () => Object.keys((await inspect(page)).panes)).toHaveLength(1);
    await expect.poll(backOnPod).toBe("rp-web-b");
    const podsPane = (await inspect(page)).focusedPane;
    await page.keyboard.press("Shift+V");
    await expect.poll(shown).toBe("rel-events shop re-1,re-2");
    const s = await inspect(page);
    expect(s.tabs[s.activeTab]!.layout).toMatchObject({ type: "split", dir: "row", children: [{ id: podsPane }, { id: s.focusedPane }] });

    // cluster-scoped: a node's events are found in any namespace
    await openRel(page, "rel-nodes", 2);
    await select(page, "rnd-1");
    await page.keyboard.press("v");
    await expect.poll(async () => {
      const p = await focused(page);
      return p.status?.synced ? `${p.spec.resource} ${(p.spec as { namespace?: string }).namespace ?? ""} ${p.rows.map((r) => r.key)}` : "";
    }).toBe("rel-events  re-6");
  });

  test("⌘O to a new source is a step in the history as a jump is; the same source or a filter edit isn't", async ({ page }) => {
    await openRel(page, "rel-pods", 6);
    await leads(page, "back", "pods"); // the launch view
    await select(page, "rp-web-b");
    const reopen = async (resource: string, namespace?: string) => {
      await page.keyboard.press("ControlOrMeta+O");
      await page.getByRole("combobox", { name: "resource" }).fill(resource);
      if (namespace !== undefined) await page.getByRole("combobox", { name: "namespace" }).fill(namespace);
      await page.getByRole("combobox", { name: "resource" }).press("Enter");
    };
    await reopen("rel-deployments");
    await expect.poll(async () => (await focused(page)).spec.resource).toBe("rel-deployments");
    await leads(page, "back", "rel-pods");
    // ⌘←: the pods again, with the row that was selected
    await page.keyboard.press("ControlOrMeta+ArrowLeft");
    await expect.poll(async () => {
      const p = await focused(page);
      return p.spec.resource === "rel-pods" && p.status?.synced ? p.rows[p.selected]?.key : "";
    }).toBe("rp-web-b");
    await leads(page, "forward", "rel-deployments");
    // the same source again, or a grep: no step (the forward history stays)
    await reopen("rel-pods");
    await page.keyboard.press("/");
    await page.keyboard.type("web");
    await expect.poll(async () => (await focused(page)).spec.grep).toBe("web");
    await page.keyboard.press("Enter");
    await leads(page, "back", "pods");
    await leads(page, "forward", "rel-deployments");
    // only the namespace changes: a step, and as a new navigation it drops the forward history
    await reopen("rel-pods", "shop");
    await expect.poll(async () => ((await focused(page)).spec as { namespace?: string }).namespace).toBe("shop");
    await leads(page, "back", "rel-pods");
    await leads(page, "forward", null);
    // back to all namespaces, the grep still there (filters belong to the view)
    await page.keyboard.press("ControlOrMeta+ArrowLeft");
    await expect.poll(async () => {
      const p = await focused(page);
      return `${p.spec.resource} ${(p.spec as { namespace?: string }).namespace ?? ""} ${p.spec.grep}`;
    }).toBe("rel-pods  web");
  });

  test("← / → buttons as in a browser: greyed out with nowhere to go, a click is one step, holding lists the history", async ({ page }) => {
    await openRel(page, "rel-pods", 6);
    await select(page, "rp-web-b");
    await page.keyboard.press("ControlOrMeta+J");
    await jump(page).getByRole("menuitem", { name: /replicaset web-7d9f/ }).click();
    await expect.poll(async () => {
      const p = await focused(page);
      return p.status?.synced ? `${p.spec.resource} ${p.rows.map((r) => r.key)}` : "";
    }).toBe("rel-replicasets rr-web-7d9f");
    await page.keyboard.press("ControlOrMeta+J");
    await jump(page).getByRole("menuitem", { name: /deployment web/ }).click();
    await expect.poll(async () => (await focused(page)).spec.resource).toBe("rel-deployments");
    await leads(page, "forward", null);

    // a click: one step back, the row selected again; focus stays on the table
    await (await nav(page, "back")).click();
    await expect.poll(async () => {
      const p = await focused(page);
      return p.spec.resource === "rel-replicasets" && p.status?.synced ? p.rows[p.selected]?.key : "";
    }).toBe("rr-web-7d9f");
    expect((await inspect(page)).focus).toBe("table");
    await leads(page, "forward", "rel-deployments");
    await (await nav(page, "forward")).click();
    await expect.poll(async () => (await focused(page)).spec.resource).toBe("rel-deployments");

    // holding ←: the back history below it, nearest first; nothing moved yet
    const list = page.getByRole("menu", { name: "back history" });
    const back = await nav(page, "back");
    await back.hover();
    await page.mouse.down();
    await expect(list).toBeVisible();
    await page.mouse.up();
    await expect(list).toBeVisible(); // the release ends the hold, not the list
    expect((await focused(page)).spec.resource).toBe("rel-deployments");
    await expect(list.getByRole("menuitem")).toHaveText([/^rel-replicasets -n shop/, /^rel-pods -A/, /^pods /]);
    await expect(list.locator("[data-active]")).toContainText("rel-replicasets");
    expect((await inspect(page)).focus).toBe("menu");
    // keys as in any menu: j moves, esc closes, nothing happened
    await page.keyboard.press("j");
    await expect(list.locator("[data-active]")).toContainText("rel-pods");
    await page.keyboard.press("Escape");
    await expect(list).toHaveCount(0);
    expect((await inspect(page)).focus).toBe("table");
    expect((await focused(page)).spec.resource).toBe("rel-deployments");

    // right-click opens it too; a click elsewhere closes it
    await back.click({ button: "right" });
    await expect(list).toBeVisible();
    await page.locator("section[data-pane] header").getByLabel("cel", { exact: true }).click(); // the jump's filter
    await expect(list).toHaveCount(0);
    expect((await focused(page)).spec.resource).toBe("rel-deployments");

    // picking an entry two steps back goes there at once; what it passed over is forward now
    await back.click({ button: "right" });
    await list.getByRole("menuitem", { name: /^rel-pods/ }).click();
    await expect(list).toHaveCount(0);
    await expect.poll(async () => {
      const p = await focused(page);
      return p.spec.resource === "rel-pods" && p.status?.synced ? p.rows[p.selected]?.key : "";
    }).toBe("rp-web-b");
    await leads(page, "back", "pods");
    await leads(page, "forward", "rel-replicasets");
    const fwd = page.getByRole("menu", { name: "forward history" });
    await (await nav(page, "forward")).click({ button: "right" });
    await expect(fwd.getByRole("menuitem")).toHaveText([/^rel-replicasets/, /^rel-deployments/]);
    // ⏎ on the highlight (j stops at the last one)
    await page.keyboard.press("j");
    await page.keyboard.press("j");
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await focused(page)).spec.resource).toBe("rel-deployments");
    await leads(page, "forward", null);
    await expect(await nav(page, "forward")).toBeDisabled();
  });

  test("rollout history (row menu, after events; ⇧-click: in a split): the workload's revisions, the newest first, [ / ] diff them; from a pod too", async ({ page }) => {
    await openRel(page, "rel-rollout-deployments", 1);
    await select(page, "ro-front");
    const menu = page.getByRole("menu");
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(menu.locator("[data-active]")).toContainText("view YAML");
    const entries = (await menu.getByRole("menuitem").allTextContents()).map((t) => t.split(/\s{2,}|[⇧⌘⏎]/)[0]!.trim());
    const at = entries.findIndex((t) => t.startsWith("events"));
    expect(entries[at + 1]).toMatch(/^rollout history/);
    await menu.getByRole("menuitem", { name: /rollout history/ }).click();
    // in kubectl's terms the replica sets of the deployment, by revision (4, 2, 1: an undo renumbered 3), the newest first
    const shown = async () => {
      const p = await focused(page);
      return p.status?.synced ? `${p.spec.resource} ${(p.spec as { namespace?: string }).namespace} ${p.rows.map((r) => r.key)}` : "";
    };
    await expect.poll(shown).toBe("rel-replicasets lab rr-front-7f,rr-front-6e,rr-front-5d");
    expect((await focused(page)).spec).toMatchObject({ sort: "-REVISION", revisions: true });
    // named for what it is: the workload, not "replicasets" (the filter has only its UID)
    await expect(page.locator(`section[data-pane="${(await inspect(page)).focusedPane}"]`).getByLabel("resource")).toHaveText("rollout history: deployment front");
    await expect(page.getByRole("tab", { selected: true })).toContainText("rollout history: front");
    await leads(page, "back", "rel-rollout-deployments");

    // d on the newest: its pod template against revision 2's
    await page.keyboard.press("g");
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("region", { name: "object detail" });
    const versions = dialog.getByRole("status", { name: "diff versions" });
    const changed = dialog.getByRole("list", { name: "changed fields" });
    await page.keyboard.press("d");
    await expect(versions).toHaveText(/^rev 2 \(.+ ago\) → rev 4 \(.+ ago\) · newest$/);
    await expect(dialog.getByText("pod template diff")).toBeVisible();
    await expect(changed).toContainText('spec.template.spec.containers[name=app].image: "front:2" → "front:3"');
    const diff = dialog.locator('[data-viewer="diff"]');
    await expect(diff.locator(".editor.original .view-lines")).toContainText("image: front:2");
    await expect(diff.locator(".editor.modified .view-lines")).toContainText("image: front:3");
    // [ steps to the revision before (another replica set), down to the oldest kept
    await page.keyboard.press("[");
    await expect(versions).toHaveText(/^rev 1 \(.+\) → rev 2 \(.+\) · 1 newer$/);
    await expect(changed).toContainText('"front:1" → "front:2"');
    await page.keyboard.press("[");
    await expect(versions).toHaveText(/^rev 1 \(.+\) · 2 newer$/);
    await expect(dialog).toContainText("revision 1 is the oldest kept");
    await expect(dialog.getByRole("button", { name: "older revision" })).toBeDisabled();
    // ] back up to the newest, which stays put
    await page.keyboard.press("]");
    await page.keyboard.press("]");
    await expect(versions).toContainText("rev 4");
    await expect(versions).toContainText("newest");
    await expect(dialog.getByRole("button", { name: "newer revision" })).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);

    // two marked revisions: diff those two, the older against the newer; [ steps on from the newer
    await page.keyboard.press("g");
    await page.keyboard.press("Space");
    await page.keyboard.press("j");
    await page.keyboard.press("j");
    await page.keyboard.press("Space");
    // ⌘⏎ right away: the menu waits for the second mark, still on its way (regression: it offered 1 marked)
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(menu.locator("[data-active]")).toContainText("view YAML");
    await menu.getByRole("menuitem", { name: /diff the 2 marked revisions/ }).click();
    await expect(versions).toHaveText(/^rev 1 \(.+\) → rev 4 \(.+\) · newest$/);
    await expect(changed).toContainText('"front:1" → "front:3"');
    await page.keyboard.press("[");
    await expect(versions).toHaveText(/^rev 1 \(.+\) → rev 2 \(.+\) · 1 newer$/);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await page.keyboard.press("Escape"); // the marks

    // ⇧-click on the entry, from a daemon set's pod: the daemon set's controller revisions in a split, the pods stay
    await openRel(page, "rel-rollout-pods", 4);
    await select(page, "rop-agent");
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(menu.locator("[data-active]")).toContainText("view YAML");
    await menu.getByRole("menuitem", { name: /rollout history/ }).click({ modifiers: ["Shift"] });
    await expect.poll(shown).toBe("rel-controllerrevisions lab rcr-agent-3,rcr-agent-2,rcr-agent-1");
    expect(Object.keys((await inspect(page)).panes)).toHaveLength(2);
    await page.keyboard.press("Control+D");
    await expect.poll(async () => Object.keys((await inspect(page)).panes)).toHaveLength(1);
    await expect.poll(async () => {
      const p = await focused(page);
      return p.spec.resource === "rel-rollout-pods" && p.status?.synced ? p.rows[p.selected]?.key : "";
    }).toBe("rop-agent");
    // a pod nothing rolls out: no entry
    await select(page, "rop-lone");
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(menu.locator("[data-active]")).toContainText("view YAML");
    await expect(menu.getByRole("menuitem", { name: /rollout history/ })).toHaveCount(0);
    await page.keyboard.press("Escape");
  });

  test("⌘O after a jump to events: the field selector stays behind (no field for it in the dialog)", async ({ page }) => {
    await openRel(page, "rel-pods", 6);
    await select(page, "rp-web-b");
    await page.keyboard.press("v");
    await expect(page.getByLabel("field selector")).toHaveText("involvedObject.kind=Pod,involvedObject.name=web-7d9f-b");
    await page.keyboard.press("ControlOrMeta+O");
    await page.getByRole("combobox", { name: "resource" }).fill("rel-pods");
    await page.keyboard.press("Enter");
    await expect.poll(async () => {
      const p = await focused(page);
      const spec = p.spec as { namespace?: string; fieldSelector?: string };
      return p.spec.resource === "rel-pods" && p.status?.synced ? `${spec.namespace}|${spec.fieldSelector ?? ""}|${p.rows.map((r) => r.key).sort()}` : "";
    }).toBe("shop||rp-gizmo-0,rp-orphan-0,rp-web-a,rp-web-b,rp-web-stray"); // the events' namespace kept, every pod in it
    await expect(page.getByLabel("field selector")).toHaveCount(0);
    // the events view is a step back, with its selector
    await page.keyboard.press("ControlOrMeta+ArrowLeft");
    await expect(page.getByLabel("field selector")).toHaveText("involvedObject.kind=Pod,involvedObject.name=web-7d9f-b");
  });

  test("⌘O after a jump to an owner: the jump's CEL filter stays behind, one typed since stays", async ({ page }) => {
    await openRel(page, "rel-pods", 6);
    const toOwner = async () => {
      await select(page, "rp-web-b");
      await page.keyboard.press("ControlOrMeta+J");
      await expect(jump(page).locator("[data-active]")).toContainText("replicaset web-7d9f");
      await page.keyboard.press("j");
      await expect(jump(page).locator("[data-active]")).toContainText("deployment web");
      await page.keyboard.press("Enter");
      await expect(page.getByLabel("cel")).toHaveValue('o.metadata.name == "web"');
    };
    const shown = async () => {
      const p = await focused(page);
      return p.spec.resource === "rel-deployments" && p.status?.synced ? `${p.spec.filter}|${p.rows.map((r) => r.key).sort()}` : "";
    };
    const reopen = async () => {
      await page.keyboard.press("ControlOrMeta+O");
      await expect(page.getByRole("combobox", { name: "resource" })).toHaveValue("rel-deployments");
      await page.keyboard.press("Enter");
      await expect(page.getByRole("dialog", { name: "open source" })).toHaveCount(0);
    };
    // ⌘O ⏎ on the same resource: every deployment, the filter field empty
    await toOwner();
    await reopen();
    await expect.poll(shown).toBe("|rd-api,rd-web");
    await expect(page.getByLabel("cel", { exact: true })).toHaveCount(0);
    // a filter typed over the jump's is the user's: ⌘O keeps it
    await page.keyboard.press("ControlOrMeta+ArrowLeft"); // the same source again wasn't a navigation: back on the pods
    // with the row it had selected restored (else that lands amid select's keys)
    await expect.poll(async () => {
      const p = await focused(page);
      return p.spec.resource === "rel-pods" && p.status?.synced ? p.rows[p.selected]?.key : "";
    }).toBe("rp-web-b");
    await toOwner();
    await page.getByLabel("cel").fill('o.metadata.name == "api"');
    await page.keyboard.press("Enter");
    await expect.poll(shown).toBe('o.metadata.name == "api"|rd-api');
    await expect.poll(async () => (await inspect(page)).focus).toBe("table");
    await reopen();
    await expect.poll(shown).toBe('o.metadata.name == "api"|rd-api');
  });

  test("a new jump after going back drops the forward history", async ({ page }) => {
    await openRel(page, "rel-pods", 6);
    await select(page, "rp-web-a");
    await page.keyboard.press("ControlOrMeta+J");
    await jump(page).getByRole("menuitem", { name: /replicaset web-7d9f/ }).click();
    await expect.poll(async () => (await focused(page)).spec.resource).toBe("rel-replicasets");
    await page.keyboard.press("ControlOrMeta+ArrowLeft");
    await leads(page, "forward", "rel-replicasets");
    await expect.poll(async () => (await focused(page)).rows.length).toBe(6);
    await select(page, "rp-web-a");
    await page.keyboard.press("ControlOrMeta+J");
    await jump(page).getByRole("menuitem", { name: /deployment web/ }).click();
    await expect.poll(async () => (await focused(page)).spec.resource).toBe("rel-deployments");
    await leads(page, "forward", null);
    await page.keyboard.press("ControlOrMeta+ArrowRight");
    await expect(page.getByLabel("message")).toContainText("nothing to go forward to");
  });

  test("deployment → owned replica sets and pods (counted); ⇧⏎ opens a split below", async ({ page }) => {
    await openRel(page, "rel-deployments", 2);
    await select(page, "rd-web");
    await page.keyboard.press("ControlOrMeta+J");
    await expect(jump(page).getByRole("menuitem", { name: "rel-replicasets 1" })).toBeVisible();
    // the stray pod matches the selector (counted), lab's doesn't
    await expect(jump(page).getByRole("menuitem", { name: "rel-pods 3" })).toBeVisible();
    await expect(jump(page).getByRole("menuitem", { name: /no owner/ })).toBeDisabled();
    await expect(jump(page).locator("[data-active]")).toContainText("rel-replicasets");
    await page.keyboard.press("Shift+Enter");
    await expect.poll(async () => (await inspect(page)).tabs[(await inspect(page)).activeTab]!.focused).not.toBe("v1");
    await expect.poll(async () => {
      const p = await focused(page);
      return p.status?.synced ? `${p.spec.resource} ${p.spec.filter} ${p.rows.map((r) => r.key)}` : "";
    }).toBe('rel-replicasets o.metadata.ownerReferences.exists(r, r.uid == "rd-web") rr-web-7d9f');
    // a split has no back stack of its own (the pane it came from has the launch view behind it)
    const split = (await inspect(page)).focusedPane;
    await leads(page, "back", null, split);
    await leads(page, "back", "pods", "v1");
  });

  test("gone owners are listed disabled with why; a custom resource's owned scan finds config maps", async ({ page }) => {
    await openRel(page, "rel-pods", 6);
    await select(page, "rp-orphan-0");
    await page.keyboard.press("ControlOrMeta+J");
    await expect(jump(page).getByRole("menuitem", { name: /replicaset old-5c4b/ })).toBeDisabled();
    await expect(jump(page).getByRole("menuitem", { name: /replicaset old-5c4b/ })).toContainText("deleted");
    await page.keyboard.press("Escape");
    expect((await inspect(page)).focus).toBe("table");

    await openRel(page, "rel-widgets", 1);
    await page.keyboard.press("ControlOrMeta+J");
    // the CRD's scale subresource: the pods its selector matches
    await expect(jump(page).getByRole("menuitem", { name: "rel-pods 1" })).toBeVisible();
    await jump(page).getByRole("menuitem", { name: /scan for owned/ }).click();
    // tape resource names; the pods are already listed above (same kind), so not repeated
    await expect(jump(page).getByRole("menuitem", { name: "rel-configmaps 2" })).toBeVisible();
    await expect(jump(page).getByRole("menuitem", { name: /^rel-pods/ })).toHaveCount(1); // the known entry only
    await expect(jump(page).getByRole("menuitem", { name: /scan done/ })).toContainText("scanned 17 types");
    await jump(page).getByRole("menuitem", { name: "rel-configmaps 2" }).click();
    await expect.poll(async () => {
      const p = await focused(page);
      return p.status?.synced ? p.rows.map((r) => r.key).join(" ") : "";
    }).toBe("rc-gizmo-config rc-gizmo-scripts");
  });

  test("a namespace jumps to its pods; a claim to its volume and attachments, a volume to its attachments", async ({ page }) => {
    const shown = async () => {
      const p = await focused(page);
      return p.status?.synced ? `${p.spec.resource} ${(p.spec as { namespace?: string }).namespace ?? ""} ${p.rows.map((r) => r.key).sort()}` : "";
    };
    await openRel(page, "rel-namespaces", 2);
    await select(page, "rn-shop");
    await page.keyboard.press("ControlOrMeta+J");
    await jump(page).getByRole("menuitem", { name: "rel-pods 5" }).click();
    await expect.poll(shown).toBe("rel-pods shop rp-gizmo-0,rp-orphan-0,rp-web-a,rp-web-b,rp-web-stray");

    await openRel(page, "rel-pvcs", 7);
    await select(page, "rpvc-data-0");
    await page.keyboard.press("ControlOrMeta+J");
    await expect(jump(page)).toMatchAriaSnapshot(`
      - menu "jump from data-0":
        - text: jump from persistentvolumeclaim data-0 · shop ⏎ here · ⇧⏎ split · ⌘⏎ tab
        - separator "namespace"
        - menuitem "rel-pvcs in shop"
        - menuitem "namespace object shop"
        - menuitem "everything in shop"
        - separator "owners"
        - menuitem "no owner · no ownerReferences" [disabled]
        - separator "owned"
        - menuitem "scan for owned… in shop"
        - separator "references"
        - menuitem "persistentvolume pv-data-0"
        - menuitem "rel-volumeattachments 2"
        - separator "events"
        - menuitem "events 0"
    `);
    // straight to the attachments, by the volume's name (CEL: no field selector for it)
    await jump(page).getByRole("menuitem", { name: "rel-volumeattachments 2" }).click();
    await expect.poll(shown).toBe("rel-volumeattachments  rva-a,rva-b");
    await expect(page.getByLabel("cel")).toHaveValue('o.spec.source.persistentVolumeName == "pv-data-0"');
    await page.keyboard.press("ControlOrMeta+ArrowLeft");
    await expect.poll(async () => (await focused(page)).rows[(await focused(page)).selected]?.key).toBe("rpvc-data-0");

    // via the volume: from there, its attachments
    await page.keyboard.press("ControlOrMeta+J");
    await jump(page).getByRole("menuitem", { name: "persistentvolume pv-data-0" }).click();
    await expect.poll(shown).toBe("rel-pvs  rpv-data-0");
    await page.keyboard.press("ControlOrMeta+J");
    await expect(jump(page).getByRole("menuitem", { name: "persistentvolumeclaim data-0" })).toBeVisible();
    await jump(page).getByRole("menuitem", { name: "rel-volumeattachments 2" }).click();
    await expect.poll(shown).toBe("rel-volumeattachments  rva-a,rva-b");

    // a pending claim has no volume yet
    await openRel(page, "rel-pvcs", 7);
    await select(page, "rpvc-pending");
    await page.keyboard.press("ControlOrMeta+J");
    await expect(jump(page).getByRole("menuitem", { name: /^persistentvolume/ })).toContainText("not bound");
    await expect(jump(page).getByRole("menuitem", { name: /^persistentvolume/ })).toBeDisabled();
  });

  test("a pod jumps to its claims, their volumes and the volumes' attachments", async ({ page }) => {
    await openRel(page, "rel-pods", 6);
    await select(page, "rp-gizmo-0");
    await page.keyboard.press("ControlOrMeta+J");
    // in volume order (the ephemeral volume's claim too), each claim followed by its volume; then what the field
    // rules find (in the YAML's order: env, node, service account, volumes), each object once, a missing one disabled
    await expect(jump(page)).toMatchAriaSnapshot(`
      - menu "jump from gizmo-0":
        - text: jump from pod gizmo-0 · shop ⏎ here · ⇧⏎ split · ⌘⏎ tab
        - separator "namespace"
        - menuitem "rel-pods in shop"
        - menuitem "namespace object shop"
        - menuitem "everything in shop"
        - separator "owners"
        - menuitem "widget gizmo controller"
        - separator "owned"
        - menuitem "scan for owned… in shop"
        - separator "references"
        - menuitem "persistentvolumeclaim data-0"
        - menuitem "persistentvolume pv-data-0"
        - menuitem "persistentvolumeclaim gizmo-0-scratch"
        - menuitem "persistentvolume pv-scratch"
        - menuitem "persistentvolumeclaim cache · missing" [disabled]
        - menuitem "rel-volumeattachments 3"
        - menuitem "secret db 2×"
        - menuitem "secret gizmo-token · missing" [disabled]
        - menuitem "node node-2"
        - menuitem "serviceaccount gizmo"
        - menuitem "configmap gizmo-config"
        - menuitem "secret gizmo-tls"
        - separator "events"
        - menuitem "events 0"
    `);
    const shown = async () => {
      const p = await focused(page);
      return p.status?.synced ? `${p.spec.resource} ${(p.spec as { namespace?: string }).namespace ?? ""} ${p.rows.map((r) => r.key).sort()}` : "";
    };
    await jump(page).getByRole("menuitem", { name: "rel-volumeattachments 3" }).click();
    await expect.poll(shown).toBe("rel-volumeattachments  rva-a,rva-b,rva-scratch");
    await page.keyboard.press("ControlOrMeta+ArrowLeft");
    await expect.poll(async () => (await focused(page)).rows[(await focused(page)).selected]?.key).toBe("rp-gizmo-0");
    await page.keyboard.press("ControlOrMeta+J");
    await jump(page).getByRole("menuitem", { name: "persistentvolumeclaim gizmo-0-scratch" }).click();
    await expect.poll(shown).toBe("rel-pvcs shop rpvc-scratch");
  });

  test("from a pod's YAML: ⌘J lists the references at the cursor first; ⌘-click jumps; the editor jumps into a split", async ({ page }) => {
    // Monaco renders the lines on screen only: tall enough for the whole pod
    await page.setViewportSize({ width: 1400, height: 1400 });
    await openRel(page, "rel-pods", 6);
    await select(page, "rp-gizmo-0");
    await page.keyboard.press("Enter");
    const yaml = page.getByRole("region", { name: "object detail" });
    await expect(yaml.locator(".view-lines")).toContainText("secretName: gizmo-tls");
    // the reference values are marked
    await expect(yaml.locator(".kw-ref", { hasText: "gizmo-tls" })).toBeVisible();
    await expect(yaml.locator(".kw-ref", { hasText: "gizmo-config" })).toBeVisible();

    // on the value: that secret, highlighted, above the rest of the menu
    await yaml.locator(".view-line", { hasText: "secretName: gizmo-tls" }).click();
    await page.keyboard.press("ControlOrMeta+J");
    await expect(jump(page).getByRole("separator").first()).toHaveAccessibleName("at the cursor");
    // anchored at the cursor: just below its line, or (no room below) just above it
    const atCursor = async (line: { y: number; height: number }) => {
      const m = (await jump(page).boundingBox())!;
      return Math.min(Math.abs(m.y - (line.y + line.height)), Math.abs(m.y + m.height - (line.y + line.height))) < 4;
    };
    expect(await atCursor((await yaml.locator(".view-line", { hasText: "secretName: gizmo-tls" }).boundingBox())!)).toBe(true);
    await expect(jump(page).locator("[data-active]")).toContainText("secret gizmo-tls");
    await page.keyboard.press("Escape");

    // on the container: its env's secrets (db once, for two fields; the missing one disabled)
    await yaml.locator(".view-line", { hasText: "- env:" }).click();
    await page.keyboard.press("ControlOrMeta+J");
    // (the menu's references section has them too, further down: the field section is first)
    await expect(jump(page).getByRole("menuitem", { name: "secret db 2×" }).first()).toHaveAttribute("data-active", "true");
    await expect(jump(page).getByRole("menuitem", { name: /^secret gizmo-token/ }).first()).toBeDisabled();
    await expect(jump(page).locator("[data-active]")).toContainText("secret db");
    // ⏎: the secret in place; ⌘← back to the pod's YAML
    await page.keyboard.press("Enter");
    const shown = async () => {
      const p = await focused(page);
      return p.status?.synced ? `${p.spec.resource} ${(p.spec as { namespace?: string }).namespace ?? ""} ${p.rows.map((r) => r.key).sort()}` : "";
    };
    await expect.poll(shown).toBe("rel-secrets shop rs-db");
    await expect(page.getByLabel("cel")).toHaveValue('o.metadata.name == "db"');
    await page.keyboard.press("ControlOrMeta+ArrowLeft");
    await expect(yaml.locator(".view-lines")).toContainText("secretName: gizmo-tls");

    // ⌘-click on a marked value goes straight there; ⇧⌘-click into a split
    await yaml.locator(".view-line", { hasText: "serviceAccountName: gizmo" }).locator(".kw-ref").click({ modifiers: ["ControlOrMeta"] });
    await expect.poll(shown).toBe("rel-serviceaccounts shop rsa-gizmo");
    await page.keyboard.press("ControlOrMeta+ArrowLeft");
    await expect(yaml.locator(".kw-ref", { hasText: "node-2" })).toBeVisible();
    const panes = page.locator("section[data-pane]");
    await expect(panes).toHaveCount(1);
    await yaml.locator(".kw-ref", { hasText: "node-2" }).click({ modifiers: ["ControlOrMeta", "Shift"] });
    await expect.poll(shown).toBe("rel-nodes  rnd-2");
    await expect(panes).toHaveCount(2);
    await page.keyboard.press("Control+D"); // closes the split (⌘W would ask: the tab has two panes)
    await expect(panes).toHaveCount(1);

    // in the editor, on the text as typed: ⌘J's entries open in a split (the edit stays)
    await expect(yaml.locator(".view-lines")).toContainText("secretName: gizmo-tls");
    await page.keyboard.press("e");
    const editor = page.getByRole("region", { name: "edit object" });
    await expect(editor.locator(".view-lines")).toContainText("secretName: gizmo-tls");
    await editor.locator(".view-line", { hasText: "configMap:" }).click();
    await page.keyboard.press("ControlOrMeta+J");
    // in the editor too
    expect(await atCursor((await editor.locator(".view-line", { hasText: "configMap:" }).boundingBox())!)).toBe(true);
    await expect(jump(page).locator("[data-active]")).toContainText("configmap gizmo-config");
    await page.keyboard.press("Enter");
    await expect.poll(shown).toBe("rel-configmaps shop rc-gizmo-config");
    // the editor is still there, the split to its right
    await expect(panes).toHaveCount(2);
    await expect(editor).toBeVisible();
    const [left, right] = [(await panes.nth(0).boundingBox())!, (await panes.nth(1).boundingBox())!];
    expect(right.x).toBeGreaterThan(left.x);
    expect(Math.abs(right.y - left.y)).toBeLessThan(2);
  });

  test("a stateful set jumps to its claims, their volumes and attachments, each as one counted entry", async ({ page }) => {
    await openRel(page, "rel-statefulsets", 3);
    await select(page, "rss-db");
    await page.keyboard.press("ControlOrMeta+J");
    // db's claims by the controller's names (not dbx's namesakes)
    await expect(jump(page)).toMatchAriaSnapshot(`
      - menu "jump from db":
        - text: jump from statefulset db · shop ⏎ here · ⇧⏎ split · ⌘⏎ tab
        - separator "namespace"
        - menuitem "rel-statefulsets in shop"
        - menuitem "namespace object shop"
        - menuitem "everything in shop"
        - separator "owners"
        - menuitem "no owner · no ownerReferences" [disabled]
        - separator "owned"
        - menuitem "rel-pods · none 0" [disabled]
        - menuitem "scan for owned… in shop"
        - separator "references"
        - menuitem "rel-pvcs 2"
        - menuitem "rel-pvs 2"
        - menuitem "rel-volumeattachments 1"
        - separator "events"
        - menuitem "events 0"
    `);
    const shown = async () => {
      const p = await focused(page);
      return p.status?.synced ? `${p.spec.resource} ${(p.spec as { namespace?: string }).namespace ?? ""} ${p.rows.map((r) => r.key).sort()}` : "";
    };
    await jump(page).getByRole("menuitem", { name: "rel-pvcs 2" }).click();
    await expect.poll(shown).toBe("rel-pvcs shop rpvc-db-0,rpvc-db-1");
    await expect(page.getByLabel("cel")).toHaveValue('o.metadata.name.matches("^(data)-db-[0-9]+$")');
    await page.keyboard.press("ControlOrMeta+ArrowLeft");
    await expect.poll(async () => (await focused(page)).rows[(await focused(page)).selected]?.key).toBe("rss-db");
    await page.keyboard.press("ControlOrMeta+J");
    await jump(page).getByRole("menuitem", { name: "rel-pvs 2" }).click();
    await expect.poll(shown).toBe("rel-pvs  rpv-db-0,rpv-db-1");
    await page.keyboard.press("ControlOrMeta+ArrowLeft");
    await expect.poll(async () => (await focused(page)).rows[(await focused(page)).selected]?.key).toBe("rss-db");
    await page.keyboard.press("ControlOrMeta+J");
    await jump(page).getByRole("menuitem", { name: "rel-volumeattachments 1" }).click();
    await expect.poll(shown).toBe("rel-volumeattachments  rva-db-1");
  });

  test("Esc closes a dialog whose fields lost focus (a click on its padding or beside it)", async ({ page }) => {
    await ready(page);
    await page.keyboard.press("ControlOrMeta+O");
    const dialog = page.getByRole("dialog", { name: "open source" });
    await dialog.click({ position: { x: 2, y: 2 } });
    await expect.poll(() => page.evaluate(() => document.activeElement === document.body)).toBe(true);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    // beside the dialog: the table behind it takes the focus, the dialog stays modal
    await page.keyboard.press("ControlOrMeta+O");
    await page.mouse.click(20, 300);
    await expect(dialog).toBeVisible();
    await expect.poll(() => page.evaluate(() => !document.activeElement?.closest('[role="dialog"]'))).toBe(true);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  });

  test("everything in a namespace: ⌘O all (needs a namespace), rows of every type with their own actions, ⌘R lists again", async ({ page }) => {
    await ready(page);
    await page.keyboard.press("ControlOrMeta+O");
    const dialog = page.getByRole("dialog", { name: "open source" });
    await page.getByRole("combobox", { name: "resource" }).fill("all");
    await expect(page.getByRole("listbox", { name: "resource suggestions" }).getByRole("option").first()).toContainText("every namespaced type");
    await page.getByRole("combobox", { name: "namespace" }).fill("");
    await page.getByRole("combobox", { name: "resource" }).focus();
    await page.keyboard.press("Enter");
    // all namespaces would be every type cluster-wide: refused, the dialog stays
    await expect(dialog).toContainText("namespace (required");
    await page.getByRole("combobox", { name: "namespace" }).fill("shop");
    await page.keyboard.press("Enter");
    await expect(dialog).toHaveCount(0);
    // the relation tapes in shop, events left out
    await expect.poll(async () => {
      const p = await focused(page);
      return p.spec.resource === "all" && p.status?.synced ? p.total : -1;
    }).toBe(32);
    const p = await focused(page);
    expect(p.columns).toEqual(["KIND", "NAME", "OWNER", "AGE", "DELETING", "FINALIZERS"]);
    expect(p.spec.sort).toBe("KIND");
    const gizmo = p.rows.find((r) => r.cells[0] === "Pod" && r.cells[1] === "gizmo-0")!;
    expect(gizmo.cells[2]).toBe("Widget/gizmo");
    expect(p.rows.filter((r) => r.cells[0] === "Event")).toEqual([]);
    const status = page.getByRole("status", { name: "pane status" });
    await expect(status.getByRole("button", { name: "refresh listing" })).toContainText(/listed \d+s ago/);
    await expect(status.getByRole("button", { name: "auto refresh" })).toHaveText("auto refresh off");

    // a pod row is a pod: its jump menu has its references (from its spec, read in full)
    await select(page, gizmo.key);
    await page.keyboard.press("ControlOrMeta+J");
    await expect(jump(page).getByRole("menuitem", { name: "secret db 2×" })).toBeVisible();
    await expect(jump(page).getByRole("menuitem", { name: "everything in shop" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    // its YAML is the whole object, not the listed metadata
    await page.keyboard.press("Enter");
    await expect(page.locator(".monaco-editor").first()).toContainText("secretKeyRef");
    await page.keyboard.press("Escape");

    // ⌘R lists again
    await page.keyboard.press("ControlOrMeta+R");
    await expect(status.getByRole("button", { name: "refresh listing" })).toContainText(/listed [0-2]s ago/);
    expect((await focused(page)).total).toBe(32);
    // a live pane says it needs none
    await openRel(page, "rel-pods", 6);
    await page.keyboard.press("ControlOrMeta+R");
    await expect(status.getByLabel("message")).toContainText("this pane is live");
  });

  test("a namespace, and any row in one, jump to everything in it", async ({ page }) => {
    await openRel(page, "rel-namespaces", 2);
    await select(page, "rn-shop");
    await page.keyboard.press("ControlOrMeta+J");
    await jump(page).getByRole("menuitem", { name: "everything in shop" }).click();
    await expect.poll(async () => {
      const p = await focused(page);
      return p.status?.synced ? `${p.spec.resource} ${(p.spec as { namespace?: string }).namespace} ${p.total}` : "";
    }).toBe("all shop 32");
    await page.keyboard.press("ControlOrMeta+ArrowLeft");
    await expect.poll(async () => (await focused(page)).spec.resource).toBe("rel-namespaces");
  });

  test("the ⌘⏎ menu's jump to… opens the jump menu in its place", async ({ page }) => {
    await openRel(page, "rel-pods", 6);
    await select(page, "rp-web-a");
    await page.keyboard.press("ControlOrMeta+Enter");
    await page.getByRole("menu").getByRole("menuitem", { name: "jump to… ⌘J" }).click();
    await expect(jump(page)).toBeVisible();
    await expect(page.getByRole("menu")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    expect((await inspect(page)).focus).toBe("table");
  });
});

// Multi-pod log tail (l): the e2e-pod-logs tape has pods api-0, api-1, worker-0
// (worker excluded by app=api), a later api-2 and a deleted api-1. Each pod's
// lines carry its name; a selector pane filters pods, the live filter filters
// lines.
test.describe("port-forward to a service", () => {
  async function select(page: Page, key: string) {
    const rows = (await focused(page)).rows;
    await page.keyboard.press("g");
    for (let i = 0; i < rows.findIndex((r) => r.key === key); i++) await page.keyboard.press("j");
    await expect.poll(async () => (await focused(page)).rows[(await focused(page)).selected]?.key).toBe(key);
  }

  test("f on a service offers its ports with their targets, forwards to its ready pod; refused without a selector", async ({ page }) => {
    await openTape(page, "rel-services", 4);
    await select(page, "rs-web");
    await page.keyboard.press("f");
    const dialog = page.getByRole("dialog", { name: "port-forward" });
    await expect(dialog).toContainText("port-forward svc/web");
    await expect(dialog).toContainText("service ports");
    const declared = dialog.getByRole("listbox", { name: "declared ports" });
    // service ports; 80 goes to the pods' named port http
    await expect(declared.getByRole("option")).toHaveText(["80http · TCP · → http", "9090metrics · TCP"]);
    await page.keyboard.press("Enter"); // 80, a local port above 8000
    await expect(dialog.getByRole("combobox", { name: "ports" })).toHaveValue("8080:80 ");
    await page.keyboard.press("Enter");
    await expect(dialog).toHaveCount(0);
    // the ready pod of the selector (web-7d9f-a, not web-7d9f-b), on its container port
    await expect(page.getByLabel("message")).toContainText("127.0.0.1:8080 → svc 80 → 8080");
    await page.keyboard.press("ControlOrMeta+Alt+P");
    const list = page.getByRole("listbox", { name: "active port-forwards" });
    await expect(list.getByRole("option")).toHaveCount(1);
    await expect(list.getByRole("option").first()).toContainText("shop/svc/web → web-7d9f-a");
    await page.keyboard.press("Escape");

    // f again: the running forward is the service's, 80 isn't offered any more
    await page.keyboard.press("f");
    const running = dialog.getByRole("listbox", { name: "running port-forwards" });
    await expect(running.getByRole("option")).toHaveText([/^127\.0\.0\.1:8080 → svc 80 → 8080pod web-7d9f-a✕$/]);
    await expect(dialog.getByRole("combobox", { name: "ports" })).toHaveValue("9090:9090"); // the one left: prefilled
    await page.keyboard.press("Escape");

    // no selector: no pods to forward to, said in the dialog
    await select(page, "rs-external");
    await page.keyboard.press("f");
    await expect(dialog.getByRole("combobox", { name: "ports" })).toHaveValue("8443:443");
    await page.keyboard.press("Enter");
    await expect(dialog.getByRole("alert")).toContainText("service external has no selector");
    await page.keyboard.press("Escape");

    await page.keyboard.press("ControlOrMeta+Alt+P");
    await page.keyboard.press("x");
    await expect(page.getByLabel("active port-forwards")).toHaveCount(0);
  });
});

// A forward that loses its connection: its pod deleted (the tape fake ends
// the pod's forwards then, and can't forward to it any more). The test
// applies a pod of its own for it: deletes last for the backend's lifetime.
test.describe("port-forward losing its connection", () => {
  test("a lost forward shows in the ⇄ badge and its row, keeps reconnecting; r and ↻ try at once, x stops", async ({ page }) => {
    await openTape(page, "rel-pods", 6);
    const table = (await inspect(page)).focusedPane;
    await page.keyboard.press("a");
    const region = page.getByRole("region", { name: "apply YAML" });
    const area = region.getByRole("textbox", { name: "apply YAML" });
    await area.focus();
    const yaml = "apiVersion: v1\nkind: Pod\nmetadata:\n  name: e2e-relay\n  namespace: lab\nspec:\n  containers:\n  - name: app\n    image: relay:1\n";
    // pasted: typed, Monaco would indent each line as the one before it
    await area.evaluate((el, t) => {
      const d = new DataTransfer();
      d.setData("text/plain", t);
      el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: d, bubbles: true, cancelable: true }));
    }, yaml);
    await page.keyboard.press("ControlOrMeta+S");
    await expect(region.getByLabel("apply summary")).toHaveText("1 to create");
    await page.keyboard.press("Enter");
    await expect(page.getByLabel("message")).toHaveText("applied: 1 created");
    await page.keyboard.press("Escape");
    await expect(region).toHaveCount(0);
    await expect.poll(async () => (await inspect(page)).focusedPane).toBe(table);
    await expect.poll(async () => (await focused(page)).rows.some((r) => r.cells.includes("e2e-relay"))).toBe(true);
    const rows = (await focused(page)).rows;
    await page.keyboard.press("g");
    for (let i = 0; i < rows.findIndex((r) => r.cells.includes("e2e-relay")); i++) await page.keyboard.press("j");
    await expect.poll(async () => (await focused(page)).rows[(await focused(page)).selected]?.cells.includes("e2e-relay")).toBe(true);

    // no declared ports: typed
    await page.keyboard.press("f");
    const dialog = page.getByRole("dialog", { name: "port-forward" });
    await dialog.getByRole("combobox", { name: "ports" }).fill("18181:8080");
    await page.keyboard.press("Enter");
    await expect(dialog).toHaveCount(0);
    const badge = page.getByRole("button", { name: "active port-forwards" });
    await expect(badge).toHaveText("⇄ 1");
    await expect(badge).toHaveClass(/text-fg-muted/);

    // the pod goes: the forward is lost, and tried again (on its own after a second)
    await page.keyboard.press("ControlOrMeta+Backspace");
    await page.getByRole("alertdialog", { name: "confirm delete" }).waitFor();
    await page.keyboard.press("Enter");
    await expect(badge).toHaveText("⇄ 1 · 1 lost");
    await expect(badge).toHaveClass(/text-warn/);
    await expect(badge).toHaveAttribute("title", "port-forwards: 1 lost its connection, reconnecting (⌥⌘P)");
    await page.keyboard.press("ControlOrMeta+Alt+P");
    const list = page.getByRole("listbox", { name: "active port-forwards" });
    const row = list.getByRole("option").first();
    await expect(row).toContainText("127.0.0.1:18181 → 8080");
    await expect(row).toContainText('reconnecting (attempt 2) · pods "e2e-relay" not found');
    await expect(row.getByRole("button", { name: "reconnect 127.0.0.1:18181 → 8080" })).toBeVisible();
    // r tries at once (the next one on its own is seconds away), ↻ too
    await page.keyboard.press("r");
    await expect(row).toContainText("reconnecting (attempt 3)");
    await row.getByRole("button", { name: "reconnect 127.0.0.1:18181 → 8080" }).click();
    await expect(row).toContainText(/reconnecting \(attempt [4-9]\)/);
    await expect(page.getByRole("dialog", { name: "port-forwards" })).toContainText("r reconnect");
    await page.keyboard.press("x");
    await expect(page.getByLabel("active port-forwards")).toHaveCount(0);
  });
});

/** Drags over the first rendered row of a terminal (a terminal's or a log pane's), left edge to right. */
async function dragFirstRow(page: Page, host: string) {
  const canvas = page.locator(host + " canvas").first();
  const b = (await canvas.boundingBox())!;
  const height = await canvas.evaluate((el) => el.clientHeight);
  const s = await inspect(page);
  const rows = host.includes("logview") ? Object.values(s.logs!)[0]!.rows : Object.values(s.terminals)[0]!.rows;
  b.height = height / rows;
  await page.mouse.move(b.x + 1, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width - 2, b.y + b.height / 2, { steps: 5 });
  await page.mouse.up();
}

/** Sets a config.yaml terminal option in the loaded config, as a settings reload would. */
const setTerminalOption = (page: Page, option: "copyOnSelect" | "pasteOnRightClick", on: boolean) =>
  page.evaluate(([option, on]) => {
    const c = (window as unknown as { __kw: { config: { setState(f: (s: { config?: { config: { terminal?: object } } }) => object): void } } }).__kw.config;
    c.setState((s) => ({ config: { ...s.config!, config: { ...s.config!.config, terminal: { ...s.config!.config.terminal, [option as string]: on } } } }));
  }, [option, on] as const);
const setCopyOnSelect = (page: Page, on: boolean) => setTerminalOption(page, "copyOnSelect", on);

test.describe("logs", () => {
  async function openLogs(page: Page, labelSelector = "") {
    await ready(page);
    await page.keyboard.press("ControlOrMeta+O");
    await page.getByRole("combobox", { name: "resource" }).fill("e2e-pod-logs");
    await page.keyboard.press("Enter");
    await expect.poll(async () => {
      const p = await focused(page);
      return p.spec.resource === "e2e-pod-logs" && !!p.serverId && !!p.status?.synced;
    }).toBe(true);
    if (labelSelector) {
      await searchMode(page, "labels");
      await page.keyboard.type(labelSelector);
      await page.keyboard.press("Enter");
      await expect.poll(async () => (await focused(page)).spec.labelSelector).toBe(labelSelector);
      // ⏎ went back to the table, so table keys (⌥L) resolve
      await expect.poll(async () => (await inspect(page)).focus).toBe("table");
    }
  }
  async function select(page: Page, key: string) {
    const rows = (await focused(page)).rows;
    await page.keyboard.press("g");
    for (let i = 0; i < rows.findIndex((r) => r.key === key); i++) await page.keyboard.press("j");
  }
  // l / ⌥L open the log dialog; ⏎ starts with its defaults once it has listed the pods
  async function tail(page: Page, key = "l") {
    await page.keyboard.press(key);
    const dialog = page.getByRole("dialog", { name: "logs" });
    await expect(dialog.getByRole("textbox", { name: "history" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(dialog).toBeHidden();
  }
  // the log pane's rendered screen, by its session id
  async function screen(page: Page) {
    const s = await inspect(page);
    const pane = Object.values(s.panes).find((p) => p.logs);
    const session = pane?.logs?.session;
    return session ? (s.logs?.[session]?.screen ?? "") : "";
  }

  test("l on a pod row tails just that pod", async ({ page }) => {
    await openLogs(page);
    await select(page, "lg-api-0");
    await tail(page);
    await expect.poll(() => inspect(page).then((s) => s.focus)).toBe("logs");
    const pane = async () => Object.values((await inspect(page)).panes).find((p) => p.logs);
    await expect.poll(async () => (await pane())?.logs?.title).toBe("api-0");
    await expect.poll(() => screen(page)).toContain("api-0 app serving request /healthz");
    // only api-0's lines, not api-1's
    expect(await screen(page)).not.toContain("api-1");
    // one pod, one container: no pod/container prefix, the lines start with their text
    expect((await screen(page)).split("\n")[0]).toBe("api-0 app starting");
  });

  test("terminal.copyOnSelect copies a mouse selection in a log pane too", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await openLogs(page);
    await select(page, "lg-api-0");
    await tail(page);
    await expect.poll(() => screen(page)).toContain("api-0 app starting");
    await setCopyOnSelect(page, true);
    await page.evaluate(() => navigator.clipboard.writeText(""));
    await dragFirstRow(page, "[data-logview]");
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("api-0 app starting");
    // the pane keeps its keys
    expect((await inspect(page)).focus).toBe("logs");
    await setCopyOnSelect(page, false);
  });

  test("⌘A selects every line of a log pane; with copy on select it's copied too", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await openLogs(page);
    await select(page, "lg-api-0");
    await tail(page);
    await expect.poll(() => screen(page)).toContain("api-0 app serving request /healthz");
    const selection = async () => {
      const s = await inspect(page);
      return s.logs?.[Object.values(s.panes).find((p) => p.logs)!.logs!.session]?.selection ?? "";
    };
    await page.evaluate(() => navigator.clipboard.writeText("untouched"));
    await page.keyboard.press("Meta+A");
    await expect.poll(selection).toMatch(/^api-0 app starting\n[^]*api-0 app serving request \/healthz/);
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("untouched");
    await setCopyOnSelect(page, true);
    await page.keyboard.press("Meta+A");
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(await selection());
    expect((await inspect(page)).focus).toBe("logs");
    await setCopyOnSelect(page, false);
  });

  test("Ghostty finds a wrapped log message after it scrolls into history", async ({ page }) => {
    await openLogs(page);
    await select(page, "lg-api-0");
    await tail(page);
    await expect.poll(() => screen(page)).toContain("api-0 app starting");
    const session = Object.values((await inspect(page)).panes).find((p) => p.logs)!.logs!.session;
    const text = "wrapped log message " + "with spaces 界 é ".repeat(30) + "connection-refused";
    await page.evaluate(({ session, text }) => {
      const buffers = (window as unknown as { __kw: { logBuffers: {
        get(id: string): { streams: { id: string }[] };
        pushLines(id: string, lines: { stream: string; text: string }[]): void;
      } } }).__kw.logBuffers;
      const stream = buffers.get(session).streams[0]!.id;
      buffers.pushLines(session, [text, "hard boundary", ...Array.from({ length: 200 }, (_, i) => "filler " + i)].map((text) => ({ stream, text })));
    }, { session, text });
    await expect.poll(() => screen(page)).toContain("filler 199");
    await page.keyboard.press("Meta+f");
    const find = page.getByRole("search", { name: "find in terminal" });
    await find.getByRole("textbox", { name: "find" }).fill(text);
    await expect(find.getByLabel("matches")).toHaveText("1 of 1");
    await expect(page.locator("[data-logview] .kw-terminal-match.active").first()).toBeVisible();
    await find.getByRole("textbox", { name: "find" }).fill("connection-refusedhard boundary");
    await expect(find.getByLabel("matches")).toHaveText("no results");
  });

  test("closing logs then opening a debug shell starts with a clean screen and history", async ({ page }) => {
    await openLogs(page);
    await select(page, "lg-api-0");
    for (let attempt = 0; attempt < 3; attempt++) {
      await tail(page);
      await expect.poll(() => screen(page)).toContain("api-0 app starting");
      const s = await inspect(page);
      const session = s.panes[s.focusedPane]!.logs!.session;
      await page.evaluate((id) => {
        const buffers = (window as unknown as { __kw: { logBuffers: {
          get(id: string): { streams: { id: string }[] };
          pushLines(id: string, lines: { stream: string; text: string }[]): void;
        } } }).__kw.logBuffers;
        const stream = buffers.get(id).streams[0]!.id;
        buffers.pushLines(id, Array.from({ length: 2000 }, (_, i) => ({ stream, text: "OLD LOG ONLY " + i })));
      }, session);
      await expect.poll(() => screen(page)).toContain("OLD LOG ONLY 1999");
      await page.keyboard.press("Control+Shift+D");
      await expect(page.locator("[data-logview]")).toHaveCount(0);
      await expect.poll(async () => (await inspect(page)).focus).toBe("table");
      await page.keyboard.press("b");
      const dialog = page.getByRole("dialog", { name: "debug container" });
      await expect(dialog.getByRole("combobox", { name: "image" })).toBeFocused();
      await page.keyboard.press("Enter");
      await expect.poll(() => terminalText(page)).toContain("api-0:debugger-");
      const history = () => page.evaluate(() => {
        const terms = (window as unknown as { __kw: { terminals: Map<string, { text(): string }> } }).__kw.terminals;
        return [...terms.values()].map((t) => t.text()).join("\n");
      });
      expect(await history()).not.toContain("OLD LOG ONLY");
      expect(await history()).not.toContain("api-0 app starting");
      await expect(page.locator(".kw-terminal")).toHaveCount(1);
      // A clear on open alone is insufficient: resizing allocates more WASM pages.
      for (const width of [1000, 1600, 1400]) {
        const cols = Object.values((await inspect(page)).terminals)[0]!.cols;
        await page.setViewportSize({ width, height: 800 });
        await expect.poll(async () => Object.values((await inspect(page)).terminals)[0]!.cols).not.toBe(cols);
        expect(await history()).not.toContain("OLD LOG ONLY");
        expect(await history()).toContain("tape shell in shop/api-0");
      }
      await page.keyboard.type("echo fresh shell");
      await page.keyboard.press("Enter");
      await expect.poll(() => terminalText(page)).toContain("echo fresh shell\necho fresh shell");
      await page.keyboard.press("Control+Shift+D");
      await expect(page.locator("[data-terminal]")).toHaveCount(0);
      await expect.poll(async () => (await inspect(page)).focus).toBe("table");
    }
  });

  test("⌥L tails every pod the pane shows; a label selector narrows it", async ({ page }) => {
    await openLogs(page, "app=api");
    await tail(page, "Alt+l");
    await expect.poll(() => inspect(page).then((s) => s.focus)).toBe("logs");
    // api pods are followed, worker is not (filtered out by app=api)
    await expect.poll(() => screen(page)).toContain("api-0 app ready");
    await expect.poll(() => screen(page)).toContain("api-2 app ready");
    expect(await screen(page)).not.toContain("worker-0");
  });

  test("l with rows marked tails the marked pods together", async ({ page }) => {
    await openLogs(page);
    await select(page, "lg-api-0");
    await page.keyboard.press("Space");
    await select(page, "lg-worker-0");
    await page.keyboard.press("Space");
    await expect.poll(async () => (await focused(page)).status?.marked).toBe(2);
    // the cursor on api-1, which isn't marked: the marks win
    await select(page, "lg-api-1");
    await page.keyboard.press("l");
    await expect(page.getByRole("dialog", { name: "logs" })).toContainText("logs of api-0, worker-0");
    await page.keyboard.press("Escape");
    await tail(page);
    const pane = async () => Object.values((await inspect(page)).panes).find((p) => p.logs);
    await expect.poll(async () => (await pane())?.logs?.title).toBe("api-0, worker-0");
    await expect.poll(() => screen(page)).toContain("api-0 app ready");
    await expect.poll(() => screen(page)).toContain("worker-0 app processing job 1");
    expect(await screen(page)).not.toContain("api-1");
  });

  test("a pane per pod: below the pane, or in a new tab", async ({ page }) => {
    await openLogs(page);
    await select(page, "lg-api-0");
    await page.keyboard.press("Space");
    await select(page, "lg-worker-0");
    await page.keyboard.press("Space");
    await expect.poll(async () => (await focused(page)).status?.marked).toBe(2);
    const dialog = page.getByRole("dialog", { name: "logs" });
    const perPod = dialog.getByRole("checkbox", { name: "a pane per pod" });
    const newTab = dialog.getByRole("checkbox", { name: "in a new tab" });
    const logPanes = async () => Object.values((await inspect(page)).panes).filter((p) => p.logs).map((p) => p.logs!.title).sort();

    // below: one pane per pod, stacked under the table
    await page.keyboard.press("l");
    await expect(perPod).toBeEnabled();
    await expect(newTab).toBeDisabled(); // only with a pane per pod
    await perPod.check();
    await expect(newTab).toBeEnabled();
    await page.keyboard.press("Enter");
    await expect(dialog).toBeHidden();
    await expect.poll(logPanes).toEqual(["api-0", "worker-0"]);
    let s = await inspect(page);
    expect(s.tabs).toHaveLength(1);
    expect(s.tabs[0]!.layout).toMatchObject({ type: "split", dir: "column" });
    await expect.poll(() => inspect(page).then((x) => x.focus)).toBe("logs");

    // a new tab: logs ×2, the panes stacked
    // ⌥⌘↑ from the first log pane: back to the table, its marks still there
    await page.keyboard.press("Alt+ControlOrMeta+ArrowUp");
    await expect.poll(() => inspect(page).then((x) => x.focus)).toBe("table");
    await page.keyboard.press("l");
    await perPod.check();
    await newTab.check();
    await page.keyboard.press("Enter");
    await expect(dialog).toBeHidden();
    await expect.poll(async () => (await inspect(page)).tabs.length).toBe(2);
    s = await inspect(page);
    expect(s.activeTab).toBe(1);
    const tab = s.tabs[1]!;
    expect(tab.layout).toMatchObject({ type: "split", dir: "column", children: [{ type: "pane" }, { type: "pane" }] });
  });

  test("the live filter hides non-matching lines and ! excludes", async ({ page }) => {
    await openLogs(page);
    await select(page, "lg-api-1");
    await tail(page);
    await expect.poll(() => screen(page)).toContain("api-1 app warning disk space low");
    // focus the grep field (the log pane's, now focused) and type a term
    await page.keyboard.press("/");
    await expect.poll(() => inspect(page).then((s) => s.focus)).toBe("logsfilter");
    const grep = page.locator("input:focus");
    await grep.fill("warning");
    await expect.poll(() => screen(page)).toContain("warning disk space low");
    await expect.poll(() => screen(page)).not.toContain("api-1 app ready");
    // exclude instead
    await grep.fill("!warning");
    await expect.poll(() => screen(page)).toContain("ready");
    await expect.poll(() => screen(page)).not.toContain("disk space low");
    // back to the view and `/` again: the filter's text comes selected, typing replaces it
    await page.keyboard.press("Enter");
    await expect.poll(() => inspect(page).then((s) => s.focus)).toBe("logs");
    await page.keyboard.press("/");
    await expect.poll(() => inspect(page).then((s) => s.focus)).toBe("logsfilter");
    const field = page.getByRole("textbox", { name: "grep" });
    await expect(field).toBeFocused();
    expect(await field.evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd])).toEqual([0, 8]);
    await page.keyboard.type("warning");
    await expect(field).toHaveValue("warning");
    // a click into another pane while typing hands the focus to that pane (its keys, focus follows mouse work again)
    const table = page.locator("main > div:not([hidden]) section[data-pane]").filter({ has: page.getByRole("button", { name: "search", exact: true }) });
    await table.locator("header").click({ position: { x: 5, y: 5 } });
    await expect(field).not.toBeFocused();
    await expect.poll(async () => (await focused(page)).logs).toBeUndefined();
    await expect.poll(() => inspect(page).then((s) => s.focus)).toBe("table");
  });

  test("arrows, page up/down and home/end scroll the view; ⏎ jumps to the latest line", async ({ page }) => {
    await openLogs(page);
    await select(page, "lg-api-0");
    await tail(page);
    await expect.poll(() => inspect(page).then((s) => s.focus)).toBe("logs");
    await expect.poll(() => screen(page)).toContain("api-0 app serving request /healthz");
    // the tape has a handful of lines; push enough to scroll
    const session = Object.values((await inspect(page)).panes).find((p) => p.logs)!.logs!.session;
    const push = (from: number, n: number) =>
      page.evaluate(
        ([id, from, n]) => {
          const kw = (window as unknown as { __kw: { logBuffers: { get(id: string): { streams: { id: string }[] }; pushLines(id: string, lines: { stream: string; text: string }[]): void } } }).__kw;
          const stream = kw.logBuffers.get(id).streams[0]?.id ?? "";
          kw.logBuffers.pushLines(id, Array.from({ length: n }, (_, i) => ({ stream, text: `filler line ${from + i}` })));
        },
        [session, from, n] as const,
      );
    await push(0, 500);
    const view = async () => (await inspect(page)).logs![session]!;
    const atBottom = async () => {
      const v = await view();
      return v.viewportY + v.rows >= v.length;
    };
    await expect.poll(() => screen(page)).toContain("filler line 499");
    await expect.poll(atBottom).toBe(true); // follows the tail
    await page.keyboard.press("Home");
    await expect.poll(async () => (await view()).viewportY).toBe(0);
    await page.keyboard.press("ArrowDown");
    await expect.poll(async () => (await view()).viewportY).toBe(1);
    await page.keyboard.press("ArrowUp");
    await expect.poll(async () => (await view()).viewportY).toBe(0);
    await page.keyboard.press("PageDown");
    const rows = (await view()).rows;
    await expect.poll(async () => (await view()).viewportY).toBe(rows - 1);
    await page.keyboard.press("PageUp");
    await expect.poll(async () => (await view()).viewportY).toBe(0);
    // scrolled up, new lines don't yank the view
    await push(500, 50);
    await expect.poll(() => screen(page)).toContain("filler line 549");
    expect((await view()).viewportY).toBe(0);
    // A theme reload rebuilds the canvas without losing the scrolled position.
    await page.evaluate(() => {
      const kw = (window as unknown as { __kw: { config: { getState(): { config: { theme: object } } }; applyConfig(c: object): void } }).__kw;
      const c = kw.config.getState().config;
      kw.applyConfig({ ...c, theme: { ...c.theme, bg: "#182430" } });
    });
    await expect(page.locator("[data-logview] .kw-terminal")).toHaveCSS("background-color", "rgb(24, 36, 48)");
    await expect.poll(async () => (await view()).viewportY).toBe(0);
    await page.keyboard.press("End");
    await expect.poll(atBottom).toBe(true);
    await page.keyboard.press("Home");
    await expect.poll(async () => (await view()).viewportY).toBe(0);
    // ⏎ is End: back to the latest line, and following again
    await page.keyboard.press("Enter");
    await expect.poll(atBottom).toBe(true);
    await push(550, 50);
    await expect.poll(() => screen(page)).toContain("filler line 599");
    await expect.poll(atBottom).toBe(true);
    expect((await inspect(page)).focus).toBe("logs");
  });

  test("growing logs append without losing selection; queued batches, find and clear stay consistent", async ({ page }) => {
    await openLogs(page);
    await select(page, "lg-api-0");
    await tail(page);
    await expect.poll(() => screen(page)).toContain("api-0 app serving request /healthz");
    const session = Object.values((await inspect(page)).panes).find((p) => p.logs)!.logs!.session;
    const push = (batches: string[][], clearBetween = false) => page.evaluate(({ session, batches, clearBetween }) => {
      const buffers = (window as unknown as { __kw: { logBuffers: {
        get(id: string): { streams: { id: string }[] };
        pushLines(id: string, lines: { stream: string; text: string }[]): void;
        clear(id: string): void;
      } } }).__kw.logBuffers;
      const stream = buffers.get(session).streams[0]!.id;
      for (let i = 0; i < batches.length; i++) {
        if (clearBetween && i > 0) buffers.clear(session);
        buffers.pushLines(session, batches[i]!.map((text) => ({ stream, text })));
      }
    }, { session, batches, clearBetween });

    // Several batches in one JS task: the first write callback has not run
    // when the others arrive. The next draw must append them exactly once.
    await push([Array.from({ length: 2000 }, (_, i) => "backlog " + i), ["queued one"], ["queued two"]]);
    await expect.poll(() => screen(page)).toContain("queued two");
    const lines = (await screen(page)).split("\n");
    expect(lines.filter((s) => s.startsWith("backlog "))).toHaveLength(2000);
    expect(lines.filter((s) => s.startsWith("queued "))).toEqual(["queued one", "queued two"]);

    await page.keyboard.press("Home");
    await expect.poll(async () => (await inspect(page)).logs![session]!.viewportY).toBe(0);
    await dragFirstRow(page, "[data-logview]");
    const selection = page.locator("[data-logview] .kw-terminal-selection").first();
    await expect(selection).toBeVisible();
    await push([["live needle one"], ["live needle two"]]);
    await expect.poll(() => screen(page)).toContain("live needle two");
    // A full clear/rewrite would discard the mouse selection.
    await expect(selection).toBeVisible();
    expect((await inspect(page)).logs![session]!.viewportY).toBe(0);

    await page.keyboard.press("ControlOrMeta+F");
    const find = page.getByRole("search", { name: "find in terminal" });
    await find.getByRole("textbox", { name: "find" }).fill("live needle");
    await expect(find.getByLabel("matches")).toHaveText(/ of 2$/);
    await push([["live needle three"]]);
    await expect(find.getByLabel("matches")).toHaveText(/ of 3$/);
    await page.keyboard.press("Escape");

    // A clear during a pending append must wait for the old write, then
    // replace it. None of the old backlog may reappear afterward.
    await push([["about to be cleared"], ["fresh after clear"]], true);
    await expect.poll(() => screen(page)).toBe("fresh after clear");
    await push([["fresh appended"]]);
    await expect.poll(() => screen(page)).toBe("fresh after clear\nfresh appended");

    // Changing a filter still rebuilds history; subsequent batches use it.
    await page.keyboard.press("/");
    await page.locator("input:focus").fill("!hidden");
    await page.keyboard.press("Enter");
    await push([["hidden new line"], ["visible new line"]]);
    await expect.poll(() => screen(page)).toBe("fresh after clear\nfresh appended\nvisible new line");
    await page.keyboard.press("/");
    await page.locator("input:focus").fill("");
    await expect.poll(() => screen(page)).toContain("hidden new line");
  });

  test("log history grows to twice its target, compacts together with the display, then appends again", async ({ page }) => {
    await openLogs(page);
    await select(page, "lg-api-0");
    await tail(page);
    await expect.poll(() => screen(page)).toContain("api-0 app serving request /healthz");
    const session = Object.values((await inspect(page)).panes).find((p) => p.logs)!.logs!.session;
    await page.evaluate((id) => {
      const b = (window as unknown as { __kw: { logBuffers: { setTarget(n: number): void; clear(id: string): void } } }).__kw.logBuffers;
      b.setTarget(1000);
      b.clear(id);
    }, session);
    const push = (from: number, count: number) => page.evaluate(({ session, from, count }) => {
      const b = (window as unknown as { __kw: { logBuffers: {
        get(id: string): { streams: { id: string }[] };
        pushLines(id: string, lines: { stream: string; text: string }[]): void;
      } } }).__kw.logBuffers;
      const stream = b.get(session).streams[0]!.id;
      b.pushLines(session, Array.from({ length: count }, (_, i) => ({ stream, text: from + i === 0 ? "oldest sentinel" : "retained " + (from + i) })));
    }, { session, from, count });

    await push(0, 1000);
    await expect.poll(() => screen(page)).toContain("retained 999");
    await push(1000, 999);
    await expect.poll(() => screen(page)).toContain("retained 1998");
    expect((await inspect(page)).logs![session]!.lines).toBe(1999);
    expect((await screen(page)).split("\n")).toHaveLength(1999);

    // Rebuilding for a filter must keep the extra history, not silently cut
    // back to the target while the raw buffer still contains those lines.
    await page.keyboard.press("/");
    await page.locator("input:focus").fill("oldest sentinel");
    await expect.poll(() => screen(page)).toBe("oldest sentinel");
    await page.locator("input:focus").fill("");
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await screen(page)).split("\n").length).toBe(1999);
    await page.keyboard.press("ControlOrMeta+F");
    const find = page.getByRole("search", { name: "find in terminal" });
    await find.getByRole("textbox", { name: "find" }).fill("oldest sentinel");
    await expect(find.getByLabel("matches")).toHaveText("1 of 1");

    await push(1999, 1); // exactly twice the target: one compaction
    await expect.poll(async () => (await inspect(page)).logs![session]!.lines).toBe(1000);
    await expect.poll(async () => (await screen(page)).split("\n")[0]).toBe("retained 1000");
    expect((await screen(page)).split("\n")).toHaveLength(1000);
    await expect(find.getByLabel("matches")).toHaveText("no results");
    await page.keyboard.press("Escape");
    await page.keyboard.press("End");
    await push(2000, 1);
    await expect.poll(() => screen(page)).toContain("retained 2000");
    const view = (await inspect(page)).logs![session]!;
    expect(view.lines).toBe(1001);
    expect(view.viewportY + view.rows).toBeGreaterThanOrEqual(view.length);
    expect(view.dropped).toBe(0);
    expect(view.screen.split("\n")[0]).toBe("retained 1000");
    expect(view.screen.split("\n")).toHaveLength(1001);
  });

  test("l asks first: containers, history, follow and timestamps; esc cancels", async ({ page }) => {
    await openLogs(page);
    await select(page, "lg-api-0");
    await page.keyboard.press("l");
    const dialog = page.getByRole("dialog", { name: "logs" });
    await expect(dialog).toContainText("logs of api-0");
    // the defaults: every container, the configured tail, following, no timestamps
    await expect(dialog.getByRole("checkbox", { name: "app" })).toBeChecked();
    await expect(dialog.getByRole("textbox", { name: "history" })).toHaveValue("100");
    await expect(dialog.getByRole("checkbox", { name: "follow" })).toBeChecked();
    await expect(dialog.getByRole("checkbox", { name: "timestamps" })).not.toBeChecked();
    expect((await inspect(page)).focus).toBe("dialog");
    // esc: nothing starts, back to the table
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect.poll(() => inspect(page).then((s) => s.focus)).toBe("table");
    expect(Object.values((await inspect(page)).panes).some((p) => p.logs)).toBe(false);
    // a bad history is refused in the dialog
    await page.keyboard.press("l");
    const history = dialog.getByRole("textbox", { name: "history" });
    await expect(history).toBeFocused();
    await history.fill("ten minutes");
    await page.keyboard.press("Enter");
    await expect(dialog.getByRole("alert")).toContainText("a duration");
    // the last line only, timestamps on, not following: read once, the footer says so
    await history.fill("1");
    await dialog.getByRole("checkbox", { name: "follow" }).uncheck();
    await dialog.getByRole("checkbox", { name: "timestamps" }).check();
    await history.focus();
    await page.keyboard.press("Enter");
    await expect(dialog).toBeHidden();
    await expect.poll(() => inspect(page).then((s) => s.focus)).toBe("logs");
    await expect.poll(() => screen(page)).toContain("api-0 app serving request /healthz");
    expect(await screen(page)).not.toContain("api-0 app ready");
    const pane = Object.values((await inspect(page)).panes).find((p) => p.logs)!;
    expect(pane.logs).toMatchObject({ timestamps: true, follow: false });
    const status = page.getByRole("status", { name: "logs status" });
    await expect(status).toContainText("not following");
    // the read is over: the session ends on its own
    await expect.poll(async () => Object.values((await inspect(page)).panes).find((p) => p.logs)?.logs?.exited).toBe("ended");
  });

  test("the status bar hints the t key for timestamps, and t toggles them", async ({ page }) => {
    await openLogs(page);
    await select(page, "lg-api-0");
    await tail(page);
    await expect.poll(() => inspect(page).then((s) => s.focus)).toBe("logs");
    const status = page.getByRole("status", { name: "logs status" });
    // off by default: the hint names the key that turns them on
    await expect(status).toContainText("timestamps off (t)");
    const pane = async () => Object.values((await inspect(page)).panes).find((p) => p.logs)!;
    expect((await pane()).logs!.timestamps).toBe(false);
    // t turns them on
    await page.keyboard.press("t");
    await expect(status).toContainText("timestamps on (t)");
    expect((await pane()).logs!.timestamps).toBe(true);
    // and off again
    await page.keyboard.press("t");
    await expect(status).toContainText("timestamps off (t)");
    expect((await pane()).logs!.timestamps).toBe(false);
  });

  test("⌘P in the dialog reads the previous instance's logs, read once", async ({ page }) => {
    await openLogs(page);
    await select(page, "lg-api-0");
    await page.keyboard.press("l");
    const dialog = page.getByRole("dialog", { name: "logs" });
    const history = dialog.getByRole("textbox", { name: "history" });
    await expect(history).toBeFocused();
    const previous = dialog.getByRole("checkbox", { name: "previous" });
    const follow = dialog.getByRole("checkbox", { name: "follow" });
    // off by default; ⌘P toggles it from the history field (nothing typed there), and follow goes off
    await expect(previous).not.toBeChecked();
    await page.keyboard.press("Meta+p");
    await expect(previous).toBeChecked();
    await expect(follow).not.toBeChecked();
    await expect(follow).toBeDisabled();
    await expect(history).toHaveValue("100");
    await page.keyboard.press("Meta+p");
    await expect(previous).not.toBeChecked();
    await expect(follow).toBeChecked();
    await page.keyboard.press("Meta+p");
    await page.keyboard.press("Enter");
    await expect(dialog).toBeHidden();
    await expect.poll(() => screen(page)).toContain("api-0 app out of memory");
    expect(await screen(page)).not.toContain("serving request");
    const pane = Object.values((await inspect(page)).panes).find((p) => p.logs)!;
    expect(pane.logs).toMatchObject({ follow: false, previous: true });
    await expect(page.getByRole("checkbox", { name: "follow", exact: true })).toBeDisabled();
    await expect(page.getByRole("status", { name: "logs status" })).toContainText("previous instance");
    await expect.poll(async () => Object.values((await inspect(page)).panes).find((p) => p.logs)?.logs?.exited).toBe("ended");
    // ended: the hint names the key that closes the log pane (⌃D), not ⌘W (that closes the tab)
    await expect(page.getByText("ended · ⌃D closes")).toBeVisible();
  });

  test("a followed tail shows following in its footer", async ({ page }) => {
    await openLogs(page);
    await select(page, "lg-api-0");
    await tail(page);
    await expect.poll(() => screen(page)).toContain("api-0 app ready");
    const status = page.getByRole("status", { name: "logs status" });
    await expect(status).toContainText("following");
    await expect(status).not.toContainText("not following");
    // the footer counts the followed stream (it once kept the count from before the stream set arrived)
    await expect(status).toContainText("1 container in 1 pod");
  });

  for (const initiallyFollowing of [true, false]) {
    test(`the log viewer toggles follow while preserving history (initial follow ${initiallyFollowing})`, async ({ page }) => {
      await openLogs(page);
      await select(page, "lg-api-0");
      await page.keyboard.press("l");
      const dialog = page.getByRole("dialog", { name: "logs" });
      await expect(dialog.getByRole("textbox", { name: "history" })).toBeFocused();
      if (!initiallyFollowing) await dialog.getByRole("checkbox", { name: "follow" }).uncheck();
      await dialog.getByRole("button", { name: "start", exact: true }).click();
      await expect(dialog).toBeHidden();
      await expect.poll(() => screen(page)).toContain("serving request /healthz");
      const pane = async () => Object.values((await inspect(page)).panes).find((p) => p.logs)!;
      if (!initiallyFollowing) await expect.poll(async () => (await pane()).logs!.exited).toBe("ended");
      const session = (await pane()).logs!.session;
      const history = await screen(page);
      const follow = page.getByRole("checkbox", { name: "follow", exact: true });
      const status = page.getByRole("status", { name: "logs status" });
      await expect(follow).toBeChecked({ checked: initiallyFollowing });
      for (const enabled of [!initiallyFollowing, initiallyFollowing, !initiallyFollowing]) {
        await follow.setChecked(enabled);
        await expect(follow).toBeEnabled();
        await expect.poll(async () => (await pane()).logs!.follow).toBe(enabled);
        await expect(status).toContainText(enabled ? "1 container in 1 pod" : "not following");
        if (enabled) await expect(status).not.toContainText("not following");
        expect((await pane()).logs!.exited).toBeUndefined();
        expect((await pane()).logs!.session).toBe(session);
        await expect.poll(() => screen(page)).toBe(history);
      }
    });
  }

  test("f toggles log follow, while grep, find and other fields keep it as text", async ({ page }) => {
    await openLogs(page);
    await select(page, "lg-api-0");
    await tail(page);
    await expect.poll(() => screen(page)).toContain("serving request /healthz");
    const follow = page.getByRole("checkbox", { name: "follow", exact: true });
    const status = page.getByRole("status", { name: "logs status" });
    await page.keyboard.press("f");
    await expect(follow).not.toBeChecked();
    await expect(follow).toBeEnabled();
    await expect(status).toContainText("0 containers");
    await page.keyboard.press("f");
    await expect(follow).toBeChecked();
    await expect(follow).toBeEnabled();
    await expect(status).toContainText("1 container in 1 pod");

    await page.keyboard.press("/");
    const grep = page.getByRole("textbox", { name: "grep", exact: true }).last();
    await expect(grep).toBeFocused();
    await page.keyboard.press("f");
    await expect(grep).toHaveValue("f");
    await expect(follow).toBeChecked();
    await grep.fill("");
    await page.keyboard.press("Escape");

    await page.keyboard.press("Meta+f");
    const find = page.getByRole("textbox", { name: "find", exact: true });
    await expect(find).toBeFocused();
    await page.keyboard.press("f");
    await expect(find).toHaveValue("f");
    await expect(follow).toBeChecked();
    await page.keyboard.press("Escape");

    await page.keyboard.press("Meta+i");
    const name = page.getByRole("textbox", { name: "pane name", exact: true });
    await expect(name).toBeFocused();
    await page.keyboard.press("f");
    await expect(name).toHaveValue("f");
    await expect(follow).toBeChecked();
    await page.keyboard.press("Escape");

    await page.keyboard.press("Alt+Meta+ArrowUp");
    await expect.poll(async () => (await inspect(page)).focus).toBe("table");
    await page.keyboard.press("f");
    await expect(page.getByRole("dialog", { name: "port-forward" })).toBeVisible();
    await expect(follow).toBeChecked();
  });

  test("c picks the containers of a running tail: one taken out hides and stops, one added joins; w cuts long lines", async ({ page }) => {
    await openTape(page, "e2e-sidecar-logs", 2);
    await select(page, "mc-0");
    await page.keyboard.press("l");
    const dialog = page.getByRole("dialog", { name: "logs" });
    await expect(dialog.getByRole("textbox", { name: "history" })).toBeFocused();
    await dialog.getByRole("checkbox", { name: "proxy" }).uncheck();
    await page.keyboard.press("Enter");
    await expect(dialog).toBeHidden();
    const pane = async () => Object.values((await inspect(page)).panes).find((p) => p.logs)!;
    await expect.poll(() => screen(page)).toContain("mc-0 app ready");
    expect(await screen(page)).not.toContain("proxy");
    expect((await pane()).logs!.containers).toEqual(["app"]);
    const session = (await pane()).logs!.session;
    const button = page.getByRole("button", { name: "containers" });
    await expect(button).toContainText("containers: app");

    // c: the tail's containers checked; proxy joins with its history
    await page.keyboard.press("c");
    const picker = page.getByRole("dialog", { name: "containers" });
    await expect(picker.getByRole("checkbox", { name: "all containers" })).toBeFocused();
    await expect(picker.getByRole("checkbox", { name: "app" })).toBeChecked();
    await expect(picker.getByRole("checkbox", { name: "proxy" })).not.toBeChecked();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expect(picker.getByRole("checkbox", { name: "proxy" })).toBeFocused();
    await page.keyboard.press("Space");
    await expect.poll(() => screen(page)).toContain("mc-0 proxy ready");
    expect((await pane()).logs!.containers).toBeUndefined();
    await expect(button).toContainText("containers: all");
    // one pod's two containers: their names tell the lines apart
    expect(await screen(page)).toMatch(/^app\s+mc-0 app starting/m);

    // app out: its lines hide at once, its stream stops
    await picker.getByRole("checkbox", { name: "app" }).uncheck();
    await expect.poll(() => screen(page)).not.toContain("mc-0 app");
    await expect.poll(async () => (await inspect(page)).logs![session]!.streams.find((s) => s.container === "app")?.state).toBe("excluded");
    await page.keyboard.press("Escape");
    await expect(picker).toBeHidden();
    await expect.poll(async () => (await inspect(page)).focus).toBe("logs");
    const status = page.getByRole("status", { name: "logs status" });
    await expect(status).toContainText("1 container in 1 pod");
    await expect(button).toContainText("containers: proxy");

    // w: long lines cut at the pane's edge with …, whole again on w
    const joined = async () => (await screen(page)).replace(/\n/g, "");
    await expect.poll(joined).toContain("ten END");
    await page.keyboard.press("w");
    await expect(status).toContainText("wrap off");
    await expect.poll(joined).not.toContain("END");
    const s = (await inspect(page)).logs![session]!;
    const long = s.screen.split("\n").find((l) => l.includes("long line"))!;
    expect(long.endsWith("…")).toBe(true);
    expect(long.length).toBeLessThanOrEqual(s.cols);
    // copy takes the whole line, not just the columns shown
    const canvas = page.locator("[data-logview] canvas").first();
    const box = (await canvas.boundingBox())!;
    const cell = (await canvas.evaluate((el) => el.clientHeight)) / s.rows;
    const row = s.screen.split("\n").indexOf(long);
    await page.mouse.click(box.x + 20, box.y + cell * (row + 0.5), { clickCount: 3 });
    await expect.poll(async () => (await inspect(page)).logs![session]!.selection).toMatch(/^mc-0 proxy long line: .* ten END$/);
    // so does find: a match past the edge scrolls into view
    const hbar = page.getByRole("scrollbar", { name: "scroll sideways" });
    await expect(hbar).toHaveAttribute("aria-valuenow", "0");
    await page.keyboard.press("Meta+f");
    const find = page.getByRole("search", { name: "find in terminal" });
    await find.getByRole("textbox", { name: "find" }).fill("ten END");
    await expect(find.getByLabel("matches")).toHaveText("1 of 1");
    await expect(hbar).not.toHaveAttribute("aria-valuenow", "0");
    await expect.poll(joined).toContain("ten END");
    await expect(page.locator("[data-logview] .kw-terminal-match.active").first()).toBeVisible();
    await page.keyboard.press("Escape");
    await expect.poll(async () => (await inspect(page)).focus).toBe("logs");
    for (let i = 0; i < 60; i++) await page.keyboard.press("ArrowLeft");
    await expect(hbar).toHaveAttribute("aria-valuenow", "0");
    // sideways: → shows the rest of the long lines, a scrollbar says where
    await expect(hbar).toBeVisible();
    for (let i = 0; i < 60; i++) await page.keyboard.press("ArrowRight");
    await expect.poll(async () => (await screen(page)).split("\n").find((l) => l.includes("END")) ?? "").toMatch(/^….*ten END$/);
    expect(Number(await hbar.getAttribute("aria-valuenow"))).toBe(Number(await hbar.getAttribute("aria-valuemax")));
    await page.keyboard.press("ArrowLeft");
    await expect.poll(joined).not.toContain("END");
    await page.keyboard.press("w");
    await expect(status).toContainText("wrap on");
    await expect.poll(joined).toContain("ten END");
    await expect(hbar).toBeHidden();
  });

  test("closing the pane ends the session", async ({ page }) => {
    await openLogs(page);
    await select(page, "lg-api-0");
    await tail(page);
    await expect.poll(() => inspect(page).then((s) => s.focus)).toBe("logs");
    const sessionId = async () => Object.values((await inspect(page)).panes).find((p) => p.logs)?.logs?.session;
    const id = await sessionId();
    expect(id).toBeTruthy();
    // ⌃⇧D closes the focused (log) pane; its session is dropped
    await page.keyboard.press("Control+Shift+D");
    await expect.poll(async () => {
      const s = await inspect(page);
      return !Object.values(s.panes).some((p) => p.logs?.session === id);
    }).toBe(true);
  });
});

test.describe("⌘⇧O: open a cluster", () => {
  const dialog = (page: Page) => page.getByRole("dialog", { name: "open cluster" });
  // the clusters, not the groups' headers
  const options = (page: Page) => dialog(page).locator('[role="option"]:not([data-header])');
  const headers = (page: Page) => dialog(page).locator('[role="option"][data-header]');
  // e2e-static's object count depends on the delete tests before: synced is enough
  async function openStatic(page: Page) {
    await ready(page);
    await page.keyboard.press("ControlOrMeta+O");
    await page.getByRole("combobox", { name: "resource" }).fill("e2e-static");
    await page.keyboard.press("Enter");
    await expect.poll(async () => {
      const p = await focused(page);
      return p.spec.resource === "e2e-static" && p.status?.synced && p.rows.length > 0;
    }).toBe(true);
  }

  test("plane switches keep slow progress and failures visible, allow retry and dismissal, and ignore superseded results", async ({ page }) => {
    // Hold the real resolver's reply so the UI must stay informative beyond
    // a flash's five seconds, in both directions and on a failed lookup.
    let answer: ((error?: string) => void) | undefined;
    let requests = 0;
    await page.routeWebSocket(/\/kw-ws$/, (ws) => {
      const server = ws.connectToServer();
      const switches = new Set<number>();
      ws.onMessage((m) => {
        const msg = JSON.parse(String(m));
        if (msg.method === "OtherPlane") {
          requests++;
          switches.add(msg.id);
        }
        server.send(m);
      });
      server.onMessage((m) => {
        const msg = JSON.parse(String(m));
        if (!switches.delete(msg.id)) return ws.send(m);
        answer = (error) => {
          answer = undefined;
          ws.send(error ? JSON.stringify({ id: msg.id, error }) : m);
        };
      });
    });
    await openStatic(page);
    await page.keyboard.press("ControlOrMeta+Shift+O");
    await page.getByRole("combobox", { name: "cluster" }).fill("tg/shoot--foo--baz");
    await expect(options(page)).toHaveCount(1);
    await page.keyboard.press("Enter");
    await page.getByRole("combobox", { name: "resource" }).fill("e2e-static");
    await page.keyboard.press("Enter");
    const pane = page.locator(`section[data-pane="${(await inspect(page)).focusedPane}"]`);
    const location = pane.locator("header").getByLabel("location");
    const message = pane.getByRole("status", { name: "pane status" }).getByLabel("message", { exact: true });
    const dismiss = pane.getByRole("button", { name: "dismiss switch error" });
    await expect(location).toHaveAttribute("data-plane", "shoot");
    await page.clock.install();
    const start = async () => {
      await page.keyboard.press("ControlOrMeta+Alt+O");
      await expect.poll(() => !!answer).toBe(true);
      await expect(message).toContainText("resolving the other plane");
    };
    for (const [from, to] of [["shoot", "controlPlane"], ["controlPlane", "shoot"]]) {
      await start();
      const n = requests;
      await page.keyboard.press("ControlOrMeta+Alt+O");
      await page.clock.fastForward(6000);
      await expect(message).toContainText("resolving the other plane");
      await expect(location).toHaveAttribute("data-plane", from!);
      expect(requests).toBe(n);
      answer!();
      await expect(location).toHaveAttribute("data-plane", to!);
      await expect(message).toHaveCount(0);
    }

    await start();
    answer!("garden lookup: context deadline exceeded");
    await expect(message).toContainText("switch failed: garden lookup: context deadline exceeded");
    await page.clock.fastForward(6000);
    await expect(message).toContainText("context deadline exceeded");
    await expect(location).toHaveAttribute("data-plane", "shoot");
    await message.click();
    await expect(page.getByRole("dialog", { name: "error detail" })).toContainText("garden lookup: context deadline exceeded");
    await page.keyboard.press("Escape");
    await dismiss.click();
    await expect(message).toHaveCount(0);

    await start();
    answer!("garden lookup failed again");
    await expect(dismiss).toBeVisible();
    await start(); // retry replaces the persistent failure
    await expect(dismiss).toHaveCount(0);
    answer!();
    await expect(location).toHaveAttribute("data-plane", "controlPlane");
    await expect(message).toHaveCount(0);

    await start();
    await location.getByRole("button", { name: "tape-garden", exact: true }).click();
    await expect(location).toHaveAttribute("data-plane", "garden");
    answer!();
    await page.clock.fastForward(6000);
    await expect(location).toHaveAttribute("data-plane", "garden");
    await expect(message).toHaveCount(0);
  });

  test("lists gardenctl's session targets and gardens; a dashboard URL resolves to its shoot, opened in the pane and remembered", async ({ page }) => {
    await openStatic(page);
    await page.keyboard.press("ControlOrMeta+Shift+O");
    await expect(dialog(page)).toBeVisible();
    expect((await inspect(page)).overlays).toEqual(["clusters"]);
    await expect(page.getByRole("combobox", { name: "cluster" })).toBeFocused();
    // empty: the clusters panes opened on (this one: kubewing's own kubeconfig) first, then the
    // gardenctl session's target (its predicted name gets the rule's label), then the gardens
    await expect(options(page).first()).toContainText("tape");
    await expect(options(page).first().getByLabel("used")).toHaveText("now");
    const old = options(page).filter({ has: page.getByText("old", { exact: true }) });
    await expect(old).toContainText("session");
    await expect(old).toContainText("foo @ tape-garden");
    await expect(old.getByLabel("context label")).toHaveText("GARDEN");
    await expect(options(page).filter({ hasText: "tape-missing" })).toHaveAttribute("aria-disabled", "true");
    // the label comes first: it starts at the same place on every line; the highlighted line's buttons
    // come after the rest, never over it, and the time stays in its column
    const labelled = options(page).getByLabel("context label");
    await expect.poll(() => labelled.count()).toBeGreaterThan(1);
    // polled: the list may still be filling in
    await expect.poll(() => labelled.evaluateAll((els) => new Set(els.map((el) => Math.round(el.getBoundingClientRect().left))).size)).toBe(1);
    const label = (await old.getByLabel("context label").boundingBox())!;
    await old.hover({ position: { x: 30, y: 5 } });
    await old.hover({ position: { x: 40, y: 5 } });
    await expect(old).toHaveAttribute("aria-selected", "true");
    const star = (await old.getByRole("button", { name: /^star / }).boundingBox())!;
    expect(star.x).toBeGreaterThanOrEqual(label.x + label.width);
    const used = (await old.getByLabel("used").boundingBox())!;
    expect(star.x + star.width).toBeLessThanOrEqual(used.x);

    await page.getByRole("combobox", { name: "cluster" }).fill("https://dashboard.tape.example/namespace/garden-foo/shoots/bar");
    // a shoot is one line: ⇥ cycles it to its control plane, its Shoot in the garden and back; ⇧⇥ the other way
    await expect(options(page)).toHaveCount(1);
    await expect(options(page).nth(0)).toContainText(/bar.*foo @ tape-garden/);
    await page.keyboard.press("Tab");
    await expect(options(page).nth(0)).toContainText("bar · control plane");
    await expect(dialog(page).getByRole("radio", { name: "control plane" })).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("Tab");
    await expect(options(page).nth(0)).toContainText(/bar · in the garden.*foo @ tape-garden/);
    await expect(dialog(page).getByRole("radio", { name: "garden" })).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("Shift+Tab");
    await expect(options(page).nth(0)).toContainText("bar · control plane");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect(dialog(page).getByRole("radio", { name: "shoot", exact: true })).toHaveAttribute("aria-checked", "true");
    await expect(options(page).nth(0)).toHaveAttribute("aria-selected", "true");
    // where it opens, by key as in the ⌘J menu: ⏎ here, ⇧⏎ a split, ⌘⏎ a new tab (no toggle)
    await expect(dialog(page).getByRole("radiogroup", { name: "open in" })).toHaveCount(0);
    await expect(dialog(page).getByLabel("keys")).toHaveText("⏎ here · ⇧⏎ split · ⌘⏎ tab · ⌘B star · esc close");
    await page.keyboard.press("Enter");
    await expect(dialog(page)).toHaveCount(0);
    // the pane on the shoot's cluster (named <garden>/<technical id>) lists nothing yet: ⌘O is open over it
    await expect.poll(async () => (await focused(page)).spec).toMatchObject({ resource: "", context: expect.stringMatching(/^@\d+\/tape-garden\/shoot--foo--bar$/) });
    expect((await inspect(page)).overlays).toEqual(["open"]);
    const pane = page.locator(`section[data-pane="${(await inspect(page)).focusedPane}"]`);
    await expect(pane).toHaveAttribute("data-context", "tape-garden/shoot--foo--bar");
    await expect(pane.getByLabel("context label")).toHaveText("GARDEN");
    // Esc leaves it empty; its button opens ⌘O again, which lists what's picked
    await page.keyboard.press("Escape");
    expect((await inspect(page)).focus).toBe("table");
    // nothing is watched: the status line says so, no syncing
    await expect(pane.getByRole("status", { name: "pane status" })).toHaveText("nothing listed");
    await pane.getByRole("button", { name: "pick what to list" }).click();
    await page.getByRole("combobox", { name: "resource" }).fill("e2e-static");
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await focused(page)).spec).toMatchObject({ resource: "e2e-static", context: expect.stringMatching(/tape-garden\/shoot--foo--bar$/) });
    // ⌥⌘O: its control plane, whose seed isn't in the test garden: the error shows in the pane, which stays
    await page.keyboard.press("ControlOrMeta+Alt+O");
    await expect(pane.getByRole("status", { name: "pane status" }).getByLabel("message")).toContainText("soil");
    await expect(pane).toHaveAttribute("data-context", "tape-garden/shoot--foo--bar");
    // ⌃T: the local terminal targets the shoot for gardenctl too (its own session)
    await page.keyboard.press("Control+T");
    await expect.poll(async () => (await inspect(page)).focus).toBe("terminal");
    await expect.poll(() => terminalText(page)).toContain("gardenctl target: garden: tape-garden project: foo shoot: bar");
    await page.keyboard.type("exit");
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await inspect(page)).focus).toBe("table");

    // remembered: first in the list next time, with a ✕ to forget it
    await page.keyboard.press("ControlOrMeta+Shift+O");
    await expect(options(page).first()).toContainText("bar");
    await expect(options(page).first().getByLabel("used")).toHaveText("now");
    await options(page).first().getByRole("button", { name: "forget bar" }).dispatchEvent("mousedown");
    await expect(options(page).filter({ has: page.getByText("bar", { exact: true }) })).toHaveCount(0);
    // typing ranks: a session target by its shoot's technical id
    await page.getByRole("combobox", { name: "cluster" }).fill("shoot--foo--old");
    await expect(options(page).first()).toContainText("old");
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    expect((await inspect(page)).focus).toBe("table");
  });

  test("favorites: ⌘B opens a form (nickname, namespace, resource) filled where the pane is; a nickname finds it first and opens it where the form says", async ({ page }) => {
    const field = () => page.getByRole("combobox", { name: "cluster" });
    const form = () => dialog(page).getByRole("group", { name: "favorite" });
    const input = (name: string) => form().getByRole("textbox", { name });
    const bar = options(page).filter({ has: page.getByText("bar", { exact: true }) });
    await ready(page);
    // what Go read from favorites.yaml: the starred lines (with their nicknames and starts)
    const starred = () =>
      page.evaluate(async () => {
        const l = await (window as unknown as { __kw: { bridge(): Transport } }).__kw.bridge().clusters();
        return [...l.recent, ...(l.favorites ?? []), ...l.gardens].filter((e) => e.favorite).map(({ garden, project, namespace, shoot, controlPlane, nickname, start }) => ({ garden, project, namespace, shoot, controlPlane, nickname, start }));
      });
    // the backend is shared: a failure mustn't leave a favorite to the tests after it
    try {
      await page.keyboard.press("ControlOrMeta+Shift+O");
      await field().fill("https://dashboard.tape.example/namespace/garden-foo/shoots/bar");
      await expect(options(page)).toHaveCount(1);
      await page.keyboard.press("Enter");
      await page.getByRole("combobox", { name: "resource" }).fill("e2e-static");
      await page.keyboard.press("Enter");
      await expect.poll(async () => (await focused(page)).spec).toMatchObject({ resource: "e2e-static", context: expect.stringMatching(/tape-garden\/shoot--foo--bar$/) });

      // ⌘B in the table: ⌘⇧O on its line with the form, filled with where the pane is (all namespaces: *)
      await page.keyboard.press("ControlOrMeta+B");
      await expect(form()).toBeVisible();
      await expect(form()).toContainText("bar");
      await expect(input("nickname")).toBeFocused();
      await expect(input("namespace")).toHaveValue("*");
      await expect(input("resource")).toHaveValue("e2e-static");
      // nothing starred until it's saved
      expect(await starred()).toEqual([]);
      await input("nickname").fill("fb");
      await page.keyboard.press("Enter");
      await expect(form()).toHaveCount(0);
      await expect(field()).toBeFocused();
      await expect(bar).toContainText("fb");
      await expect(bar.getByRole("button", { name: "unstar bar" })).toHaveAttribute("aria-pressed", "true");
      // the shoot's line (not a plane)
      expect(await starred()).toEqual([expect.objectContaining({ garden: "tape-garden", shoot: "bar", nickname: "fb", start: { namespace: "*", resource: "e2e-static" } })]);
      await page.keyboard.press("Escape");
      await expect(dialog(page)).toHaveCount(0);

      // its nickname, typed: first, even where other lines match the letters; ⌘⏎ lists e2e-static in a new tab, no ⌘O
      const tabs = (await inspect(page)).tabs.length;
      await page.keyboard.press("ControlOrMeta+Shift+O");
      await field().fill("f");
      await expect(options(page).first()).toContainText("bar");
      await expect(options(page).nth(1)).toBeVisible();
      await field().fill("fb");
      await expect(options(page).first()).toHaveAttribute("aria-selected", "true");
      await page.keyboard.press("ControlOrMeta+Enter");
      await expect(dialog(page)).toHaveCount(0);
      await expect.poll(async () => (await inspect(page)).tabs.length).toBe(tabs + 1);
      await expect.poll(async () => (await focused(page)).spec).toMatchObject({ resource: "e2e-static", namespace: "", context: expect.stringMatching(/tape-garden\/shoot--foo--bar$/) });
      expect((await inspect(page)).overlays).toEqual([]);

      // ⌘B in a pane of the starred cluster: its nickname, with where the pane is
      await page.keyboard.press("ControlOrMeta+O");
      await page.getByRole("combobox", { name: "namespace" }).fill("shop");
      await page.getByRole("combobox", { name: "resource" }).fill("e2e-static");
      await page.keyboard.press("Enter");
      await expect.poll(async () => (await focused(page)).spec).toMatchObject({ resource: "e2e-static", namespace: "shop" });
      await page.keyboard.press("ControlOrMeta+B");
      await expect(input("nickname")).toHaveValue("fb");
      await expect(input("namespace")).toHaveValue("shop");
      await expect(input("resource")).toHaveValue("e2e-static");
      await input("nickname").press("Escape");
      await expect(form()).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(dialog(page)).toHaveCount(0);
      expect(await starred()).toEqual([expect.objectContaining({ shoot: "bar", nickname: "fb", start: { namespace: "*", resource: "e2e-static" } })]);

      // ⌘B on the favorite: its form again, with its values; Esc in it leaves the dialog open
      await page.keyboard.press("ControlOrMeta+Shift+O");
      await field().fill("fb");
      await expect(options(page).first()).toContainText("bar");
      await page.keyboard.press("ControlOrMeta+B");
      await expect(input("nickname")).toHaveValue("fb");
      await expect(input("resource")).toHaveValue("e2e-static");
      await input("nickname").press("Escape");
      await expect(form()).toHaveCount(0);
      await expect(dialog(page)).toBeVisible();
      await expect(field()).toBeFocused();
      // a namespace without a resource: ⌘O opens over it, the namespace filled in, the resource field focused
      await page.keyboard.press("ControlOrMeta+B");
      await input("resource").fill("");
      await input("namespace").fill("shop");
      await page.keyboard.press("Enter");
      await expect(form()).toHaveCount(0);
      expect(await starred()).toEqual([expect.objectContaining({ shoot: "bar", nickname: "fb", start: { namespace: "shop" } })]);
      await expect(options(page).first()).toHaveAttribute("aria-selected", "true");
      await page.keyboard.press("Enter");
      await expect(dialog(page)).toHaveCount(0);
      await expect(page.getByRole("combobox", { name: "resource" })).toBeFocused();
      await expect(page.getByRole("combobox", { name: "namespace" })).toHaveValue("shop");
      await expect.poll(async () => (await focused(page)).spec).toMatchObject({ resource: "", namespace: "shop" });
      await page.keyboard.press("Escape");

      // ★ unstars (nickname and all); ⌘B on the line then opens an empty form, Esc leaves it unstarred
      await page.keyboard.press("ControlOrMeta+Shift+O");
      await bar.getByRole("button", { name: "unstar bar" }).dispatchEvent("mousedown");
      await expect(bar.getByRole("button", { name: "star bar" })).toHaveAttribute("aria-pressed", "false");
      await expect(bar).not.toContainText("fb");
      expect(await starred()).toEqual([]);
      await page.keyboard.press("ControlOrMeta+B");
      await expect(input("nickname")).toHaveValue("");
      await expect(input("resource")).toHaveValue("");
      await page.keyboard.press("Escape");
      await expect(form()).toHaveCount(0);
      expect(await starred()).toEqual([]);
      await bar.getByRole("button", { name: "forget bar" }).dispatchEvent("mousedown");
      await expect(bar).toHaveCount(0);
    } finally {
      await page.evaluate(async () => {
        const b = (window as unknown as { __kw: { bridge(): Transport } }).__kw.bridge();
        const l = await b.clusters();
        for (const e of [...l.recent, ...(l.favorites ?? []), ...l.gardens]) if (e.favorite) await b.unfavoriteCluster(e);
      });
    }
  });

  test("the empty field groups recent clusters and gardens under headers: ←/→, ⏎ or a click collapse and expand them", async ({ page }) => {
    const field = () => page.getByRole("combobox", { name: "cluster" });
    const header = (name: string) => headers(page).and(page.locator(`[data-header="${name}"]`));
    await openStatic(page);
    await page.keyboard.press("ControlOrMeta+Shift+O");
    await expect(headers(page)).toHaveText([/^▾\s*recent\s*\d+$/, /^▾\s*gardens\s*\d+$/]);
    const gardens = options(page).filter({ hasText: "tape-missing" });
    await expect(gardens).toHaveCount(1);
    const recent = await options(page).count();
    // the first cluster is highlighted, not a header
    await expect(options(page).first()).toHaveAttribute("aria-selected", "true");
    // ←: its group collapses, the highlight on its header; ↓ to the gardens' header, ⏎ collapses it too
    await page.keyboard.press("ArrowLeft");
    await expect(header("recent")).toHaveAttribute("aria-expanded", "false");
    await expect(header("recent")).toHaveAttribute("aria-selected", "true");
    await expect(header("recent")).toContainText("▸");
    await expect(options(page).first()).toContainText("tape-");
    await expect(options(page).filter({ hasText: "old" })).toHaveCount(0);
    await page.keyboard.press("ArrowDown");
    await expect(header("gardens")).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Enter");
    await expect(dialog(page)).toBeVisible();
    await expect(options(page)).toHaveCount(0);
    // typing lists every match, without headers
    await field().fill("tape-missing");
    await expect(headers(page)).toHaveCount(0);
    await expect(options(page)).toHaveCount(1);
    await field().fill("");
    await expect(options(page)).toHaveCount(0);
    // →: the highlighted header's group expands; a click on a header too
    await page.keyboard.press("ArrowRight");
    await expect(header("gardens")).toHaveAttribute("aria-expanded", "true");
    await expect(gardens).toHaveCount(1);
    await header("recent").dispatchEvent("mousedown");
    await expect(header("recent")).toHaveAttribute("aria-expanded", "true");
    await expect(options(page)).toHaveCount(recent);
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
  });

  test("a typed kubeconfig path opens that file at its current context", async ({ page }, info) => {
    await ready(page);
    // the test garden's kubeconfig, by its absolute path (the dialog takes /… and ~/… only)
    const kc = info.config.rootDir.replace(/\/frontend\/e2e$/, "") + "/testdata/garden/kubeconfig.yaml";
    await page.keyboard.press("ControlOrMeta+Shift+O");
    await page.getByRole("combobox", { name: "cluster" }).fill(kc);
    await expect(options(page)).toHaveCount(1);
    await page.keyboard.press("Enter");
    await expect(dialog(page)).toHaveCount(0);
    await expect.poll(async () => (await focused(page)).spec).toMatchObject({ resource: "", context: expect.stringMatching(/^@\d+\/virtual-garden$/) });
    // ⌘O shows only that file's context names, without the internal kubeconfig reference.
    const context = page.getByRole("combobox", { name: "context" });
    await expect(context).toHaveValue("virtual-garden");
    await context.press("ArrowDown");
    const contexts = page.getByRole("listbox", { name: "context suggestions" }).getByRole("option");
    await expect(contexts).toHaveText(["(current)virtual-garden", "virtual-garden"]);
    await context.fill("vrtgrd");
    await context.press("Tab");
    await expect(context).toHaveValue("virtual-garden");
    // Opening the file starts completion even though no resource is listed yet.
    await page.getByRole("combobox", { name: "resource" }).fill("po");
    await expect(page.getByRole("listbox", { name: "resource suggestions" }).getByRole("option", { name: /^pods/ })).toBeVisible();
    const namespace = page.getByRole("combobox", { name: "namespace" });
    const previousNamespace = await namespace.inputValue();
    await namespace.fill("kube-sys");
    await expect(page.getByRole("listbox", { name: "namespace suggestions" }).getByRole("option", { name: "kube-system", exact: true })).toBeVisible();
    await namespace.fill(previousNamespace);
    await page.getByRole("combobox", { name: "resource" }).fill("e2e-static");
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await focused(page)).spec).toMatchObject({ resource: "e2e-static", context: expect.stringMatching(/^@\d+\/virtual-garden$/) });
    // Its (current) entry must stay in that kubeconfig too.
    await page.keyboard.press("ControlOrMeta+O");
    await context.fill("current");
    await context.press("Enter");
    await expect.poll(async () => (await focused(page)).spec).toMatchObject({ context: expect.stringMatching(/^@\d+\/$/) });
  });

  test("↑ on the first entry of an overflowing list picks the last, even with the mouse resting over the list", async ({ page }) => {
    await ready(page);
    await page.setViewportSize({ width: 1400, height: 170 });
    await page.keyboard.press("ControlOrMeta+Shift+O");
    const list = dialog(page).getByRole("listbox", { name: "clusters" });
    // every line, the groups' headers too (the first line is one)
    const lines = list.getByRole("option");
    await expect.poll(() => list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    // the mouse really moves onto the first line: hover picks it
    const first = (await lines.first().boundingBox())!;
    await page.mouse.move(first.x + 20, first.y + first.height / 2);
    await page.mouse.move(first.x + 40, first.y + first.height / 2, { steps: 2 });
    await expect(lines.first()).toHaveAttribute("aria-selected", "true");
    // ↑ wraps to the last, scrolling the list under the resting mouse. WebKit then sends a
    // mousemove without movement (Chromium doesn't: sent by hand), which is no hover
    await page.keyboard.press("ArrowUp");
    const last = lines.last();
    await expect(last).toHaveAttribute("aria-selected", "true");
    await page.mouse.move(first.x + 40, first.y + first.height / 2);
    await page.waitForTimeout(200);
    await expect(last).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Escape");
  });

  test("safety.label: landscape puts the landscape's rule on the landscape crumb; safety.frame: false keeps the frame plain", async ({ page }) => {
    // config.yaml's safety block, as Go would send it
    await page.routeWebSocket(/\/kw-ws$/, (ws) => {
      const server = ws.connectToServer();
      const configs = new Set<number>();
      ws.onMessage((m) => {
        const msg = JSON.parse(String(m));
        if (msg.method === "Config") configs.add(msg.id);
        server.send(m);
      });
      server.onMessage((m) => {
        const msg = JSON.parse(String(m));
        if (configs.delete(msg.id) && msg.result) msg.result.config.safety = { label: "landscape", frame: false };
        ws.send(JSON.stringify(msg));
      });
    });
    await openStatic(page);
    await page.keyboard.press("ControlOrMeta+Shift+O");
    await page.getByRole("combobox", { name: "cluster" }).fill("tg/shoot--foo--bar");
    await expect(options(page)).toHaveCount(1);
    await page.keyboard.press("Enter");
    await expect(dialog(page)).toHaveCount(0);
    await page.keyboard.press("Escape");
    const pane = page.locator(`section[data-pane="${(await inspect(page)).focusedPane}"]`);
    const where = pane.locator("header").getByLabel("location");
    const locationTip = page.getByRole("dialog", { name: "location details" });
    // the landscape reads the rule's label (match: tape-garden), as a chip; no chip of its own before it
    await expect(where).toHaveAttribute("data-plane", "shoot");
    await expect(where.getByLabel("context label")).toHaveText("GARDEN");
    await where.getByLabel("context label").hover();
    await expect(locationTip).toContainText("landscape: garden tape-garden");
    await expect(locationTip).toContainText("open garden tape-garden");
    await page.keyboard.press("Escape");
    await expect(pane.locator("header").getByLabel("context label")).toHaveCount(1);
    await expect(where).toHaveText(/^GARDEN›seed soil›◉ SHOOTfoo\/bar$/);
    // the tab still leads with it; the frame isn't colored
    await expect(page.getByRole("tab", { selected: true })).toContainText("GARDEN · ◉");
    expect(await pane.evaluate((el) => el.style.borderColor)).toBe("");
    // a click on it still opens the garden
    await where.getByLabel("context label").click();
    await expect.poll(async () => (await focused(page)).spec).toMatchObject({ context: expect.stringMatching(/^@\d+\/tape-garden$/), namespace: "garden-foo" });

    // the managed seed's shoot, its note after the name (is seed loam), listing something: however narrow,
    // the header's items never overlap nor leave it; the crumb gives way (landscape and seed first, the name last)
    await page.keyboard.press("Escape");
    await page.keyboard.press("ControlOrMeta+Shift+O");
    // by its dashboard URL (the namespace names the project, which the test garden has no object of)
    await page.getByRole("combobox", { name: "cluster" }).fill("https://dashboard.tape.example/namespace/garden/shoots/loam");
    await expect(options(page)).toHaveCount(1);
    await page.keyboard.press("Enter");
    await page.getByRole("combobox", { name: "resource" }).fill("e2e-static");
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await focused(page)).spec).toMatchObject({ resource: "e2e-static", context: expect.stringMatching(/tape-garden\/shoot--garden--loam$/) });
    await expect(where).toContainText("is seed loam");
    // the header's items and the breadcrumb's parts: what each draws (its box, and its text where that's wider) mustn't
    // reach into the next one, nor out of the header
    const overlaps = () =>
      pane.locator("header").evaluate((h) => {
        const box = h.getBoundingClientRect();
        const drawn = (el: Element) => {
          const r = el.getBoundingClientRect();
          // a box narrower than its content draws past its right edge unless it clips (truncate)
          const clips = getComputedStyle(el).overflowX !== "visible";
          return { top: r.top, bottom: r.bottom, left: r.left, right: clips ? r.right : Math.max(r.right, r.left + el.scrollWidth) };
        };
        const visible = (el: Element) => getComputedStyle(el).visibility !== "hidden" && el.getBoundingClientRect().width > 0;
        const row = (parent: Element) => [...parent.children].filter((c) => visible(c) && getComputedStyle(c).position !== "absolute");
        const bad: string[] = [];
        const check = (items: Element[]) => {
          for (let i = 0; i < items.length; i++) {
            for (let j = i + 1; j < items.length; j++) {
              const [a, b] = [drawn(items[i]!), drawn(items[j]!)];
              if (a.right > b.left + 0.5 && b.right > a.left + 0.5 && a.bottom > b.top + 0.5 && b.bottom > a.top + 0.5) {
                bad.push(`${(items[i] as HTMLElement).innerText.trim() || items[i]!.tagName} × ${(items[j] as HTMLElement).innerText.trim() || items[j]!.tagName}`);
              }
            }
          }
          for (const el of items) {
            const d = drawn(el);
            if (d.left < box.left - 0.5 || d.right > box.right + 0.5) bad.push(`${(el as HTMLElement).innerText.trim() || el.tagName} leaves the header`);
          }
        };
        // The filter group moves below the other items in narrow panes; check both rows and their children.
        for (const parent of [h, ...h.querySelectorAll("div")]) {
          if (getComputedStyle(parent).display === "flex") check(row(parent));
        }
        const crumb = h.querySelector('[aria-label="location"]');
        if (crumb) {
          check(row(crumb));
          // every part inside its breadcrumb, which must hold them (what spills out lands on what follows it)
          const c = crumb.getBoundingClientRect();
          for (const part of crumb.querySelectorAll("*")) {
            const r = part.getBoundingClientRect();
            if (visible(part) && (r.right > c.right + 0.5 || r.left < c.left - 0.5)) bad.push(`${(part as HTMLElement).innerText.trim()} spills out of the breadcrumb`);
          }
        }
        return bad;
      });
    const size = page.viewportSize()!;
    // the filter bar open (/): its field narrows, then moves to row two
    await page.keyboard.press("/");
    const filter = pane.getByLabel("filter", { exact: true });
    await filter.evaluate((el) => Promise.all(document.getAnimations().filter((a) => (a.effect as KeyframeEffect | null)?.target?.contains(el)).map((a) => a.finished)));
    const fullWidth = (await filter.boundingBox())!.width;
    const shown = () => where.evaluate((el) => (el as HTMLElement).innerText.replace(/\s+/g, ""));
    const stages = new Set<string>();
    let wider = Infinity;
    for (const width of [1100, 1000, 900, 800, 780, 760, 640, 480, 440, 420, 400, 380, 360, 340]) {
      await page.setViewportSize({ width, height: size.height });
      await expect.poll(async () => (await pane.boundingBox())!.width).toBeLessThanOrEqual(width);
      await expect.poll(overlaps, { message: `at ${width}px` }).toEqual([]);
      // Shorten the fields before moving them to row two; the checkbox always stays above with the location.
      const [f, l, h] = await Promise.all([filter.boundingBox(), where.boundingBox(), pane.getByRole("checkbox", { name: "hide healthy" }).boundingBox()]);
      expect(f!.y > l!.y + l!.height, `filters on row two at ${width}px`).toBe(width < 768);
      expect(h!.y).toBeGreaterThanOrEqual(l!.y - 1);
      expect(h!.y).toBeLessThan(l!.y + l!.height);
      if (width >= 768) {
        expect(f!.width).toBeLessThanOrEqual(wider);
        wider = f!.width;
        if (width === 780) expect(f!.width).toBeLessThan(fullWidth * 0.6);
      }
      stages.add(await shown());
    }
    await page.keyboard.press("Escape");
    // Keep the landscape and seed before dropping the seed, and use dots only as the last resort.
    expect([...stages]).toEqual(expect.arrayContaining(["GARDEN›seedsoil›...", "GARDEN›...", "..."]));
    await expect(where).toHaveText("...", { useInnerText: true });
    await expect(where).not.toHaveAttribute("title");
    await where.hover();
    await expect(locationTip).toBeVisible({ timeout: 1000 });
    await expect(locationTip).toContainText("landscape: garden tape-garden");
    await expect(locationTip).toContainText("shoot: loam");
    await expect(locationTip).toContainText("seed: soil");
    await expect(locationTip).toContainText("context:");
    await locationTip.hover();
    await expect(locationTip.getByRole("button", { name: "Copy all" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(locationTip).toBeHidden();
    // Once the kind and namespace no longer fit, one shared ellipsis replaces the whole identity.
    const listing = pane.getByLabel("listing scope");
    for (const width of [300, 280, 260, 240]) {
      await page.setViewportSize({ width, height: size.height });
      await expect.poll(async () => (await pane.boundingBox())!.width).toBeLessThanOrEqual(width);
      await expect.poll(overlaps, { message: `resource and namespace at ${width}px` }).toEqual([]);
    }
    await expect(listing).toHaveText("...", { useInnerText: true });
    await expect(where).toBeHidden();
    await expect(pane.locator("header").getByText("...", { exact: true }).filter({ visible: true })).toHaveCount(1);
    await listing.hover();
    const listingTip = page.getByRole("dialog", { name: "listing details" });
    await expect(listingTip).toBeVisible({ timeout: 1000 });
    await expect(listingTip).toContainText("landscape: garden tape-garden");
    await expect(listingTip).toContainText("shoot: loam");
    await expect(listingTip).toContainText("seed: soil");
    await expect(listingTip).toContainText("context:");
    await expect(listingTip).toContainText("resource: e2e-static");
    await expect(listingTip).toContainText("namespace: all namespaces");
    await page.keyboard.press("Escape");
    await expect(listingTip).toBeHidden();
    // A larger UI font must also collapse safely and recover when the pane becomes wide again.
    await page.setViewportSize({ width: 640, height: size.height });
    await page.evaluate(() => document.documentElement.style.setProperty("--kw-font-size", "20px"));
    await expect.poll(overlaps).toEqual([]);
    await expect.poll(shown).toMatch(/^GARDEN›.*\.\.\.$/);
    await page.evaluate(() => document.documentElement.style.removeProperty("--kw-font-size"));
    await page.setViewportSize(size);
    await expect(where.getByRole("button", { name: "plane shoot" })).toBeVisible();
    await expect(listing.getByLabel("resource")).toBeVisible();
    await expect(listing.getByText("-A", { exact: true })).toBeVisible();
  });

  test("safety.chip: false shows the landscape's label as its text in the rule's color, without a chip, in the header and the clusters dialog", async ({ page }) => {
    await page.routeWebSocket(/\/kw-ws$/, (ws) => {
      const server = ws.connectToServer();
      const configs = new Set<number>();
      ws.onMessage((m) => {
        const msg = JSON.parse(String(m));
        if (msg.method === "Config") configs.add(msg.id);
        server.send(m);
      });
      server.onMessage((m) => {
        const msg = JSON.parse(String(m));
        if (configs.delete(msg.id) && msg.result) msg.result.config.safety = { label: "landscape", chip: false };
        ws.send(JSON.stringify(msg));
      });
    });
    await openStatic(page);
    await page.keyboard.press("ControlOrMeta+Shift+O");
    await page.getByRole("combobox", { name: "cluster" }).fill("tg/shoot--foo--bar");
    await expect(options(page)).toHaveCount(1);
    await page.keyboard.press("Enter");
    await expect(dialog(page)).toHaveCount(0);
    await page.keyboard.press("Escape");
    const pane = page.locator(`section[data-pane="${(await inspect(page)).focusedPane}"]`);
    // the rule's color (changed) on the text, no border, no tint
    const plain = async (label: Locator) => {
      await expect(label).toHaveText("GARDEN");
      // polled: the dialog's list may still re-render under it
      await expect
        .poll(() =>
          label.evaluate((el) => {
            const s = getComputedStyle(el);
            const probe = document.createElement("span");
            probe.style.color = "var(--color-changed)";
            el.after(probe);
            const changed = getComputedStyle(probe).color;
            probe.remove();
            return { border: s.borderTopWidth, background: s.backgroundColor, inColor: !!changed && s.color === changed };
          }),
        )
        .toEqual({ border: "0px", background: "rgba(0, 0, 0, 0)", inColor: true });
    };
    await plain(pane.locator("header").getByLabel("location").getByLabel("context label"));
    // the clusters dialog alike: the remembered shoot and its landscape's garden
    await page.keyboard.press("ControlOrMeta+Shift+O");
    for (const name of ["tg/shoot--foo--bar", "tape-garden"]) {
      await page.getByRole("combobox", { name: "cluster" }).fill(name);
      await plain(options(page).first().getByLabel("context label"));
    }
    await page.keyboard.press("Escape");
    // a click on it: the garden, whose header reads the label on its landscape alike, no chip in front
    await pane.locator("header").getByLabel("location").getByLabel("context label").click();
    await expect.poll(async () => (await focused(page)).spec).toMatchObject({ context: expect.stringMatching(/^@\d+\/tape-garden$/) });
    await page.keyboard.press("Escape");
    await expect(pane.locator("header").getByLabel("location")).toHaveAttribute("data-plane", "garden");
    await expect(pane.locator("header").getByLabel("context label")).toHaveCount(1);
    await plain(pane.locator("header").getByLabel("location").getByLabel("context label"));
  });

  test("⌘⏎ a new tab, ⇧⏎ a split; errors stay in the dialog; ⌥⌘O only on what ⌘⇧O opened", async ({ page }) => {
    await openStatic(page);
    await page.keyboard.press("ControlOrMeta+Shift+O");
    const field = page.getByRole("combobox", { name: "cluster" });
    // the control plane's seed isn't in the test garden: the error shows, the dialog stays
    await field.fill("tg/shoot--foo--bar");
    await expect(options(page)).toHaveCount(1);
    await dialog(page).getByRole("radio", { name: "control plane" }).dispatchEvent("mousedown");
    await page.keyboard.press("Enter");
    await expect(dialog(page).getByRole("status", { name: "cluster status" })).toContainText("soil");
    await expect(dialog(page)).toBeVisible();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(dialog(page)).toHaveCount(0);
    let s = await inspect(page);
    expect(s.tabs).toHaveLength(2);
    expect(s.activeTab).toBe(1);
    expect(s.overlays).toEqual(["open"]);
    await expect.poll(async () => (await focused(page)).spec).toMatchObject({ resource: "", context: expect.stringMatching(/tape-garden\/shoot--foo--bar$/) });
    await page.keyboard.press("Escape");

    // back in the first tab: ⌥⌘O on a cluster ⌘⇧O didn't open says so
    await page.keyboard.press("ControlOrMeta+1");
    const from = (await inspect(page)).focusedPane;
    await page.keyboard.press("ControlOrMeta+Alt+O");
    await expect(page.locator(`section[data-pane="${from}"]`).getByLabel("message")).toContainText("⌘⇧O");
    // ⇧⏎: a split below the focused pane
    await page.keyboard.press("ControlOrMeta+Shift+O");
    await field.fill("tg/shoot--foo--bar");
    await expect(options(page)).toHaveCount(1);
    await page.keyboard.press("Shift+Enter");
    await expect(dialog(page)).toHaveCount(0);
    s = await inspect(page);
    expect(s.tabs).toHaveLength(2);
    expect(s.focusedPane).not.toBe(from);
    expect(s.overlays).toEqual(["open"]);
    await expect.poll(async () => (await focused(page)).spec).toMatchObject({ resource: "", context: expect.stringMatching(/tape-garden\/shoot--foo--bar$/) });
    await page.keyboard.press("Escape");
  });

  test("a line's hover card: on any hover, everything about the cluster as key: value lines; over its buttons their hints instead", async ({ page }) => {
    await openStatic(page);
    await page.keyboard.press("ControlOrMeta+Shift+O");
    await page.getByRole("combobox", { name: "cluster" }).fill("tg/shoot--foo--bar");
    await expect(options(page)).toHaveCount(1);
    const line = options(page).first();
    await expect(line).not.toHaveAttribute("title");
    const name = line.locator('[data-clip="label"]');
    const card = page.getByRole("dialog", { name: "cluster details" });
    // nothing cut off, still a card: label, type, context, garden, project, source, nickname, when opened
    await name.hover();
    for (const kv of [/label:\s+GARDEN/, /type:\s+shoot/, /context:\s+tape-garden\/shoot--foo--bar/, /garden:\s+tape-garden/, /project:\s+foo/, /shoot:\s+bar/, /source:\s+gardenctl/, /nickname:\s+—/, /opened:\s+/]) await expect(card).toContainText(kv);
    // the line's marks and label have no native titles of their own: the card shows over them too
    const mark = line.getByRole("img", { name: "shoot" });
    await expect(mark).not.toHaveAttribute("title");
    await expect(line.getByLabel("context label")).not.toHaveAttribute("title");
    await page.mouse.move(0, 0);
    await expect(card).toHaveCount(0);
    await mark.hover();
    await expect(card).toContainText(/type:\s+shoot/);
    // the buttons: no native titles, a hint instead (the card without header or Copy all), no line card
    await page.mouse.move(0, 0);
    await expect(card).toHaveCount(0);
    const hint = page.getByRole("tooltip", { name: "hint" });
    const star = line.getByRole("button", { name: /^star / });
    await expect(star).not.toHaveAttribute("title");
    await star.hover();
    await expect(hint).toHaveText(/^star…/);
    await expect(hint.getByRole("button")).toHaveCount(0);
    await expect(card).toHaveCount(0);
    await page.mouse.move(0, 0);
    await expect(hint).toHaveCount(0);
    const clip = dialog(page).getByRole("button", { name: "from clipboard" });
    await expect(clip).not.toHaveAttribute("title");
    await clip.hover();
    await expect(hint).toHaveText("use kubeconfig from clipboard");
    await page.mouse.move(0, 0);
    await expect(hint).toHaveCount(0);
    // a kubeconfig file: its path as the source
    await page.getByRole("combobox", { name: "cluster" }).fill("~/.kube/other");
    await options(page).first().hover({ position: { x: 40, y: 5 } });
    await expect(card).toContainText(/type:\s+kubeconfig context/);
    await expect(card).toContainText(/source:\s+~\/\.kube\/other/);
    await page.mouse.move(0, 0);
    await expect(card).toHaveCount(0);
    // the footer's keys: a card only while cut off, a fraction of a pixel too (whole-pixel widths can't tell)
    const keys = dialog(page).getByLabel("keys");
    const unseen = await keys.evaluate((el) => {
      const r = document.createRange();
      r.selectNodeContents(el);
      const w = r.getBoundingClientRect().width;
      el.style.flex = "none";
      for (const d of [0.05, 0.1, 0.2, 0.3, 0.4]) {
        el.style.width = `${w - d}px`;
        if (el.scrollWidth === el.clientWidth) return true;
      }
      return false;
    });
    expect(unseen).toBe(true);
    await keys.hover();
    await expect(card).toContainText((await keys.textContent())!);
  });

  test("the viewer's header starts as its table's: labels, name, where (the location), resource, namespace; resource.chip and landscape.chip apply live to both", async ({ page }) => {
    await ready(page);
    await page.keyboard.press("ControlOrMeta+Shift+O");
    await page.getByRole("combobox", { name: "cluster" }).fill("tape-garden");
    await options(page).filter({ has: page.locator('[data-clip="label"]').filter({ hasText: /^tape-garden$/ }) }).first().click();
    await page.getByRole("combobox", { name: "resource" }).fill("shoots");
    await page.keyboard.press("Enter");
    await expect.poll(async () => { const p = await focused(page); return p.spec.resource === "shoots" && p.status?.synced ? p.total : -1; }).toBe(3);
    const table = (await inspect(page)).focusedPane;
    // over a table, the viewer's header is the one shown (the table's stays mounted under it)
    const header = (pane: string) => page.locator(`section[data-pane="${pane}"] header:visible`);
    // what the table's header says before its own items (the filter fields)
    const where = (pane: string) =>
      header(pane).evaluate((h) => ["context label", "location", "resource"].map((l) => h.querySelector<HTMLElement>(`[aria-label="${l}"]`)?.innerText ?? null));
    await expect(header(table).getByLabel("location")).toHaveAttribute("data-plane", "garden");
    const want = await where(table);
    expect(want).toEqual(["GARDEN", expect.stringContaining("GARDEN"), expect.stringContaining("shoots")]);
    const resource = (pane: string) => header(pane).getByLabel("resource");
    const color = await resource(table).evaluate((el) => getComputedStyle(el).color);
    await expect(resource(table)).toHaveCSS("border-top-width", "1px");
    const landscape = (pane: string) => header(pane).getByLabel("location").getByText("tape-garden", { exact: true });
    const landscapeColor = await landscape(table).evaluate((el) => getComputedStyle(el).color);
    await expect(landscape(table)).toHaveCSS("border-top-width", "1px");
    const scope = await header(table).getByText(/^(-A|-n .+)$/).innerText();
    // ⏎: the viewer over the table, the same start, then the object's path
    await page.keyboard.press("Enter");
    await expect(header(table).getByRole("navigation", { name: "object path" })).toBeVisible();
    await expect.poll(() => where(table)).toEqual(want);
    await expect(header(table).getByText(scope, { exact: true })).toBeVisible();
    await expect(header(table).getByLabel("location")).toHaveAttribute("data-plane", "garden");
    // ⇧⏎ from the table: a split viewer, alike
    await page.keyboard.press("Escape");
    await expect(header(table).getByRole("navigation", { name: "object path" })).toHaveCount(0);
    await page.keyboard.press("Shift+Enter");
    await expect.poll(async () => (await inspect(page)).focusedPane).not.toBe(table);
    const split = (await inspect(page)).focusedPane;
    await expect(header(split).getByRole("navigation", { name: "object path" })).toBeVisible();
    await expect.poll(() => where(split)).toEqual(want);
    await expect(header(split).getByText(scope, { exact: true })).toBeVisible();
    // Applying settings updates both open headers; omitting resource restores the default chip.
    for (const chip of [false, true, undefined]) {
      await page.evaluate((chip) => {
        const kw = (window as unknown as { __kw: { config: { getState(): { config: Config } }; applyConfig(c: Config): void } }).__kw;
        const c = kw.config.getState().config;
        kw.applyConfig({ ...c, config: { ...c.config, resource: chip === undefined ? undefined : { chip } } });
      }, chip);
      for (const pane of [table, split]) {
        await expect(resource(pane)).toHaveCSS("border-top-width", chip === false ? "0px" : "1px");
        await expect(resource(pane)).toHaveCSS("color", color);
        if (chip === false) await expect(resource(pane)).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
        else await expect(resource(pane)).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
        await expect.poll(() => where(pane)).toEqual(want);
      }
    }
    // The landscape name has its own setting, including in a non-clickable garden header.
    for (const chip of [false, true, false, undefined]) {
      await page.evaluate((chip) => {
        const kw = (window as unknown as { __kw: { config: { getState(): { config: Config } }; applyConfig(c: Config): void } }).__kw;
        const c = kw.config.getState().config;
        kw.applyConfig({ ...c, config: { ...c.config, landscape: chip === undefined ? undefined : { chip } } });
      }, chip);
      for (const pane of [table, split]) {
        await expect(landscape(pane)).toHaveCSS("border-top-width", chip === false ? "0px" : "1px");
        await expect(landscape(pane)).toHaveCSS("color", landscapeColor);
        if (chip === false) await expect(landscape(pane)).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
        else await expect(landscape(pane)).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
        await expect(resource(pane)).toHaveCSS("border-top-width", "1px");
        await expect.poll(() => where(pane)).toEqual(want);
      }
    }
  });

  test("⌘J on a garden's shoot and seed rows: its clusters, opened here, in a split or (⌘⏎) a new tab; errors stay in the menu; plane.chip preserves switching", async ({ page }) => {
    const jump = page.getByRole("menu", { name: /^jump from/ });
    const list = async (resource: string, n: number) => {
      await page.keyboard.press("ControlOrMeta+O");
      await page.getByRole("combobox", { name: "resource" }).fill(resource);
      await page.keyboard.press("Enter");
      await expect.poll(async () => { const p = await focused(page); return p.spec.resource === resource && p.status?.synced ? p.total : -1; }).toBe(n);
    };
    const select = async (key: string) => {
      const rows = (await focused(page)).rows;
      await page.keyboard.press("g");
      for (let i = 0; i < rows.findIndex((r) => r.key === key); i++) await page.keyboard.press("j");
    };
    await ready(page);
    // the test garden, here (a click)
    await page.keyboard.press("ControlOrMeta+Shift+O");
    await page.getByRole("combobox", { name: "cluster" }).fill("tape-garden");
    // the garden's own line (its shoots, remembered by earlier tests, match the text too)
    await options(page).filter({ has: page.locator('[data-clip="label"]').filter({ hasText: /^tape-garden$/ }) }).first().click();
    await expect(page.getByRole("combobox", { name: "resource" })).toBeVisible();
    await page.keyboard.press("Escape");
    const garden = ((await focused(page)).spec as { context?: string }).context;
    expect(garden).toMatch(/^@\d+\/tape-garden$/);
    await list("shoots", 3);
    await expect(page.locator(`section[data-pane="${(await inspect(page)).focusedPane}"] header`).getByLabel("location")).toHaveAttribute("data-plane", "garden");

    // a shoot row: its shoot and control plane first, highlighted
    await select("shoot-baz");
    await page.keyboard.press("ControlOrMeta+J");
    await expect(jump.getByRole("separator").first()).toHaveAccessibleName("clusters");
    await expect(jump).toContainText("⌘⏎ tab");
    await expect(jump.getByRole("menuitem").nth(0)).toHaveText("shoot baz");
    await expect(jump.getByRole("menuitem").nth(1)).toHaveText(/^control plane of baz/);
    await expect(jump.locator("[data-active]")).toContainText("shoot baz");
    // ⏎: the shoot here, listing nothing yet (⌘O over it); ⌘← goes back to the shoots
    await page.keyboard.press("Enter");
    await expect(jump).toHaveCount(0);
    await expect.poll(async () => (await focused(page)).spec).toMatchObject({ resource: "", context: expect.stringMatching(/^@\d+\/tape-garden\/shoot--foo--baz$/) });
    expect((await inspect(page)).overlays).toEqual(["open"]);
    await page.keyboard.press("Escape");
    await page.keyboard.press("ControlOrMeta+ArrowLeft");
    await expect.poll(async () => (await focused(page)).spec).toMatchObject({ resource: "shoots", context: garden });

    // ⇧⏎: its control plane in a split below, on the managed seed loam, in the shoot's namespace there
    await expect.poll(async () => (await focused(page)).status?.synced).toBe(true);
    await select("shoot-baz");
    const from = (await inspect(page)).focusedPane;
    await page.keyboard.press("ControlOrMeta+J");
    await expect(jump.locator("[data-active]")).toContainText("shoot baz");
    await page.keyboard.press("j");
    await expect(jump.locator("[data-active]")).toContainText("control plane of baz");
    await page.keyboard.press("Shift+Enter");
    await expect(jump).toHaveCount(0);
    let s = await inspect(page);
    expect(s.focusedPane).not.toBe(from);
    await expect.poll(async () => (await focused(page)).spec).toMatchObject({ resource: "", context: expect.stringMatching(/\/tape-garden\/seed--loam$/), namespace: "shoot--foo--baz" });
    // the header says where: landscape › seed loam › CONTROL PLANE foo/baz (the seed's kind only in the tooltip); the tab leads with its mark
    const where = () => page.locator(`section[data-pane="${s.focusedPane}"] header`).getByLabel("location");
    await expect(where()).toHaveAttribute("data-plane", "controlPlane");
    await expect(where()).toHaveText(/^tape-garden›seed loam›⛭ CPfoo\/baz$/);
    // the landscape's safety rule (match: tape-garden) labels its seed's cluster too
    await expect(page.locator(`section[data-pane="${s.focusedPane}"] header`).getByLabel("context label")).toHaveText("GARDEN");
    await where().hover();
    await expect(page.getByRole("dialog", { name: "location details" })).toContainText("seed: loam (managed seed: shoot garden/loam on seed soil)");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("tab", { selected: true })).toContainText("⛭");
    // narrow: landscape and seed give way, the badge stays whole and inside the header
    const size = page.viewportSize()!;
    await page.setViewportSize({ width: 560, height: size.height });
    const badge = where().getByRole("button", { name: "plane control plane" });
    const controlColor = await badge.evaluate((el) => getComputedStyle(el).color);
    await expect.poll(async () => {
      const [b, l] = [await badge.boundingBox(), await where().boundingBox()];
      const clipped = await badge.evaluate((el) => el.scrollWidth > el.clientWidth);
      return !!b && !!l && !clipped && b.x >= l.x && b.x + b.width <= l.x + l.width + 0.5;
    }).toBe(true);
    // the other pane's too (it has no room to spare: the filter fields don't give way)
    await expect(page.locator(`section[data-pane="${from}"] header`).getByRole("button", { name: "plane garden" })).toBeVisible();
    // the pane has room for it all at that width; narrower, landscape and seed give way, the badge stays whole
    const cut = (l: ReturnType<typeof where>) => l.evaluate((el) => [...el.querySelectorAll<HTMLElement>("*")].filter((c) => c.scrollWidth > c.clientWidth + 1).map((c) => c.textContent));
    await expect.poll(() => cut(where())).toEqual([]);
    // landscape and seed long before the name: they're down to a few letters while the name is (nearly) whole
    // (the GARDEN label before it takes its share: the safety rule of the test garden's landscape)
    // Allow the landscape chip's padding and border so the text has the same room as a plain name.
    const landscapeInset = await where().getByRole("button", { name: "tape-garden" }).evaluate((el) => {
      const s = getComputedStyle(el);
      return [s.paddingLeft, s.paddingRight, s.borderLeftWidth, s.borderRightWidth].reduce((n, v) => n + parseFloat(v), 0);
    });
    await page.setViewportSize({ width: Math.ceil(280 + landscapeInset), height: size.height });
    await expect(badge).toBeVisible();
    // Visible text, excluding chip padding: landscape and seed cut first, foo/baz (nearly) whole.
    const shown = () => where().evaluate((el) => [...el.querySelectorAll<HTMLElement>("[data-least=text]")].map((t) => {
      const s = getComputedStyle(t);
      const padding = parseFloat(s.paddingLeft) + parseFloat(s.paddingRight);
      return (t.clientWidth - padding) / (t.scrollWidth - padding);
    }));
    await expect.poll(async () => { const [l, sd, n] = await shown(); return l! < 0.5 && sd! < 0.6 && n! > 0.85; }, { message: "landscape and seed cut first" }).toBe(true);
    // wide again: nothing cut, whatever the width was before
    await page.setViewportSize(size);
    await expect.poll(() => cut(where())).toEqual([]);
    // nor after being in a background tab (hidden: no width at all) while the window was narrow
    await page.keyboard.press("Escape");
    await page.keyboard.press("ControlOrMeta+T");
    await page.setViewportSize({ width: 480, height: size.height });
    await page.setViewportSize(size);
    await page.keyboard.press("ControlOrMeta+W");
    await expect.poll(async () => (await inspect(page)).focusedPane).toBe(s.focusedPane);
    await expect.poll(() => cut(where())).toEqual([]);
    await page.keyboard.press("ControlOrMeta+O");
    // ⌥⌘O right away, ⌘O still open over it: the shoot, ⌘O open over that
    expect((await inspect(page)).overlays).toEqual(["open"]);
    await page.keyboard.press("ControlOrMeta+Alt+O");
    await expect.poll(async () => (await focused(page)).spec).toMatchObject({ resource: "", context: expect.stringMatching(/\/tape-garden\/shoot--foo--baz$/) });
    await expect.poll(async () => (await inspect(page)).overlays).toEqual(["open"]);
    // ⌘O is the shoot's now (not the control plane's it was opened over): what it picks lists there
    await page.getByRole("combobox", { name: "resource" }).fill("e2e-static");
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await focused(page)).spec).toMatchObject({ resource: "e2e-static", namespace: "", context: expect.stringMatching(/\/tape-garden\/shoot--foo--baz$/) });
    // the control plane and the shoot listed nothing before: no view to go back to
    const back = page.locator(`section[data-pane="${s.focusedPane}"] header`).getByRole("button", { name: "back", exact: true });
    await expect(back).toBeDisabled();
    // the shoot's header: its seed too
    await expect(where()).toHaveAttribute("data-plane", "shoot");
    await expect(where()).toHaveText(/^tape-garden›seed loam›◉ SHOOTfoo\/baz$/);
    // plane.chip applies live: the shoot keeps its color and icon, and still switches on click.
    const setPlaneChip = (chip: boolean | undefined) => page.evaluate((chip) => {
      const kw = (window as unknown as { __kw: { config: { getState(): { config: Config } }; applyConfig(c: Config): void } }).__kw;
      const c = kw.config.getState().config;
      kw.applyConfig({ ...c, config: { ...c.config, plane: chip === undefined ? undefined : { chip } } });
    }, chip);
    const shoot = where().getByRole("button", { name: "plane shoot" });
    const shootColor = await shoot.evaluate((el) => getComputedStyle(el).color);
    await expect(shoot).toHaveCSS("border-top-width", "1px");
    await setPlaneChip(false);
    await expect(shoot).toHaveCSS("border-top-width", "0px");
    await expect(shoot).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(shoot).toHaveCSS("color", shootColor);
    await expect(shoot).toHaveText("◉ SHOOT");
    await where().getByRole("button", { name: "plane shoot" }).click();
    await expect.poll(async () => (await focused(page)).spec).toMatchObject({ resource: "e2e-static", context: expect.stringMatching(/\/tape-garden\/seed--loam$/), namespace: "shoot--foo--baz" });
    await expect(where()).toHaveAttribute("data-plane", "controlPlane");
    await expect(badge).toHaveCSS("border-top-width", "0px");
    await expect(badge).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(badge).toHaveCSS("color", controlColor);
    await expect(badge).toHaveText("⛭ CP");
    // Explicit true and removing the setting both restore the default chip.
    for (const chip of [true, false, undefined]) {
      await setPlaneChip(chip);
      await expect(badge).toHaveCSS("border-top-width", chip === false ? "0px" : "1px");
      await expect(badge).toHaveCSS("color", controlColor);
      if (chip !== false) await expect(badge).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    }
    // Back with the key.
    await page.keyboard.press("ControlOrMeta+Alt+O");
    await expect.poll(async () => (await focused(page)).spec).toMatchObject({ resource: "e2e-static", namespace: "", context: expect.stringMatching(/\/tape-garden\/shoot--foo--baz$/) });
    // and back from the table
    await page.keyboard.press("ControlOrMeta+Alt+O");
    await expect.poll(async () => (await focused(page)).spec).toMatchObject({ resource: "e2e-static", context: expect.stringMatching(/\/tape-garden\/seed--loam$/), namespace: "shoot--foo--baz" });
    // a click on the landscape opens the garden here, in the shoot's project; on the seed that seed (all namespaces); ⌘← goes back
    await page.keyboard.press("ControlOrMeta+O");
    await where().getByRole("button", { name: "tape-garden" }).click();
    await expect.poll(async () => (await focused(page)).spec).toMatchObject({ context: garden, namespace: "garden-foo" });
    await expect(where()).toHaveAttribute("data-plane", "garden");
    await expect(where()).toContainText("project foo");
    await page.keyboard.press("Escape");
    await page.keyboard.press("ControlOrMeta+ArrowLeft");
    await expect.poll(async () => (await focused(page)).spec).toMatchObject({ resource: "e2e-static", context: expect.stringMatching(/\/tape-garden\/seed--loam$/), namespace: "shoot--foo--baz" });
    await where().getByRole("button", { name: "seed loam" }).click();
    await expect.poll(async () => (await focused(page)).spec).toMatchObject({ context: expect.stringMatching(/\/tape-garden\/seed--loam$/), namespace: "" });
    await expect(where()).toHaveAttribute("data-plane", "seed");
    await page.keyboard.press("Escape");
    await page.keyboard.press("ControlOrMeta+ArrowLeft");
    await expect.poll(async () => (await focused(page)).spec).toMatchObject({ resource: "e2e-static", context: expect.stringMatching(/\/tape-garden\/seed--loam$/), namespace: "shoot--foo--baz" });
    // the garden and the seed listed nothing: not ahead either
    await expect(page.locator(`section[data-pane="${s.focusedPane}"] header`).getByRole("button", { name: "forward", exact: true })).toBeDisabled();
    await page.keyboard.press("Control+D");
    await expect.poll(async () => (await inspect(page)).focusedPane).toBe(from);

    // a seed row: the seed; one that can't be resolved says why on its entry, the menu stays
    await list("seeds", 2);
    await select("seed-soil");
    await page.keyboard.press("ControlOrMeta+J");
    await expect(jump.getByRole("menuitem").nth(0)).toHaveText("seed soil");
    await expect(jump.getByRole("menuitem").filter({ hasText: /^control plane of shoot/ })).toHaveCount(0);
    await page.keyboard.press("Enter");
    await expect(jump.getByRole("menuitem").nth(0)).toContainText("no login secret");
    await page.keyboard.press("Escape");
    // ⌘⏎: loam (a managed seed) in a new tab, all namespaces
    await select("seed-loam");
    const tabs = (await inspect(page)).tabs.length;
    await page.keyboard.press("ControlOrMeta+J");
    await expect(jump.getByRole("menuitem").nth(0)).toHaveText("seed loam");
    await expect(jump.getByRole("menuitem").nth(1)).toHaveText(/^control plane of shoot loam/);
    await page.keyboard.press("j");
    await page.keyboard.press("Enter");
    await expect(jump.getByRole("menuitem").nth(1)).toContainText("seed soil: no login secret");
    await page.keyboard.press("k");
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(jump).toHaveCount(0);
    s = await inspect(page);
    expect(s.tabs).toHaveLength(tabs + 1);
    await expect.poll(async () => (await focused(page)).spec).toMatchObject({ resource: "", namespace: "", context: expect.stringMatching(/\/tape-garden\/seed--loam$/) });
    await page.keyboard.press("Escape");
    // all namespaces of the seed: the seed, a managed one (shoot garden/loam on seed soil)
    const seedWhere = page.locator(`section[data-pane="${s.focusedPane}"] header`).getByLabel("location");
    await expect(seedWhere).toHaveAttribute("data-plane", "seed");
    await expect(seedWhere).toHaveText(/^tape-garden›▣ SEEDloammanaged · shootgarden\/loamonseed soil$/);
    await expect(seedWhere.getByRole("button", { name: "plane seed" })).toBeDisabled();
    // ⌥⌘O resolves the managed seed's own control plane. Its host soil has
    // no login secret in the test garden: report that error and keep the seed.
    await page.keyboard.press("ControlOrMeta+Alt+O");
    await expect(page.locator(`section[data-pane="${s.focusedPane}"]`).getByRole("status", { name: "pane status" }).getByLabel("message")).toContainText("seed soil: no login secret");
    await expect.poll(async () => (await focused(page)).spec).toMatchObject({ resource: "", namespace: "", context: expect.stringMatching(/\/tape-garden\/seed--loam$/) });
    // remembered: ⌘⇧O lists the seed
    await page.keyboard.press("ControlOrMeta+Shift+O");
    await page.getByRole("combobox", { name: "cluster" }).fill("seed--loam");
    await expect(options(page).first()).toContainText(/seed loam.*tape-garden/);
    await page.keyboard.press("Escape");
  });

  test("⌘J's Observability Links: a shoot's UIs and its managed seed's, on its row and on any row of the shoot; a link opens in the browser", async ({ page }) => {
    type W = { __opened: string[]; __kw: { bridge(): { openURL(u: string): Promise<void> } } };
    const jump = page.getByRole("menu", { name: /^jump from/ });
    const toggle = jump.getByRole("menuitem", { name: /^Observability Links/ });
    const list = async (resource: string, n: number) => {
      await page.keyboard.press("ControlOrMeta+O");
      await page.getByRole("combobox", { name: "resource" }).fill(resource);
      await page.keyboard.press("Enter");
      await expect.poll(async () => { const p = await focused(page); return p.spec.resource === resource && p.status?.synced ? p.total : -1; }).toBe(n);
    };
    const select = async (key: string) => {
      const rows = (await focused(page)).rows;
      await page.keyboard.press("g");
      for (let i = 0; i < rows.findIndex((r) => r.key === key); i++) await page.keyboard.press("j");
    };
    await ready(page);
    await page.evaluate(() => {
      const w = window as unknown as W;
      w.__opened = [];
      w.__kw.bridge().openURL = async (u) => void w.__opened.push(u);
    });
    const opened = () => page.evaluate(() => (window as unknown as W).__opened);
    await page.keyboard.press("ControlOrMeta+Shift+O");
    await page.getByRole("combobox", { name: "cluster" }).fill("tape-garden");
    await options(page).filter({ has: page.locator('[data-clip="label"]').filter({ hasText: /^tape-garden$/ }) }).first().click();
    await expect(page.getByRole("combobox", { name: "resource" })).toBeVisible();
    await page.keyboard.press("Escape");
    await list("shoots", 3);

    // a shoot row: at the bottom, after the events, before the relationship tree, closed; ⏎ opens it, the highlight on the first link
    await select("shoot-baz");
    await page.keyboard.press("ControlOrMeta+J");
    await expect(jump.getByRole("menuitem").nth(-2)).toHaveText(/^Observability Links/);
    await expect(jump.getByRole("menuitem").nth(-3)).toHaveText(/^events/);
    await expect(jump.getByRole("menuitem").last()).toHaveText(/^Relationship tree/);
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(jump.locator("[data-active]")).toContainText("shoot baz");
    await page.keyboard.press("k");
    await page.keyboard.press("k");
    await expect(jump.locator("[data-active]")).toHaveText(/^Observability Links/);
    await page.keyboard.press("Enter");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    const links = jump.getByRole("menuitem").filter({ hasText: /\.tape\.example$/ });
    await expect(links).toHaveText([
      /^Plutono https:\/\/plutono-foo--baz/,
      /^VictoriaLogs https:\/\/victoria-logs-foo--baz/,
      /^Prometheus https:\/\/prometheus-foo--baz/,
      /^Plutono https:\/\/plutono-garden--loam/,
      /^Prometheus https:\/\/prometheus-garden--loam/,
    ]);
    await expect(links.first().locator("[data-part=type]")).toHaveText("Plutono");
    await expect(jump.getByRole("menuitem", { name: /^Shoot links/ })).toContainText("shoot foo/baz");
    await expect(jump.getByRole("menuitem", { name: /^Seed links/ })).toContainText("seed loam");
    await expect(jump.locator("[data-active]")).toHaveText(/^Plutono/);
    // ⏎ again on the entry closes it
    await page.keyboard.press("k");
    await page.keyboard.press("Enter");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(links).toHaveCount(0);
    await page.keyboard.press("Enter");
    await page.keyboard.press("j");
    await expect(jump.locator("[data-active]")).toHaveText(/^VictoriaLogs/);
    await page.keyboard.press("Enter");
    await expect(jump).toHaveCount(0);
    expect(await opened()).toEqual(["https://victoria-logs-foo--baz.ingress.loam.tape.example"]);
    expect((await focused(page)).spec).toMatchObject({ resource: "shoots" });

    // any row of a pane on the shoot: the same links, read in the garden
    await page.keyboard.press("ControlOrMeta+J");
    await jump.getByRole("menuitem", { name: /^shoot baz/ }).click();
    await expect.poll(async () => (await focused(page)).spec).toMatchObject({ resource: "", context: expect.stringMatching(/\/tape-garden\/shoot--foo--baz$/) });
    await page.getByRole("combobox", { name: "resource" }).fill("e2e-static");
    await page.keyboard.press("Enter");
    await expect.poll(async () => { const p = await focused(page); return p.spec.resource === "e2e-static" && p.status?.synced; }).toBe(true);
    await page.keyboard.press("ControlOrMeta+J");
    await expect(jump.getByRole("separator", { name: "links" })).toBeVisible();
    await expect(jump.locator("[data-active]")).not.toHaveText(/^Observability Links/);
    await toggle.click();
    await expect(links).toHaveCount(5);
    await links.filter({ hasText: /prometheus-garden--loam/ }).click();
    await expect(jump).toHaveCount(0);
    expect(await opened()).toEqual(["https://victoria-logs-foo--baz.ingress.loam.tape.example", "https://prometheus-garden--loam.ingress.soil.tape.example"]);

    // the managed seed's shoot (seed loam's cluster) on baz's control plane namespace: baz's links first, as namespaced
    await page.keyboard.press("ControlOrMeta+Shift+O");
    await page.getByRole("combobox", { name: "cluster" }).fill("https://dashboard.tape.example/namespace/garden/shoots/loam");
    await expect(options(page)).toHaveCount(1);
    await page.keyboard.press("Enter");
    await page.getByRole("combobox", { name: "resource" }).fill("e2e-static");
    await page.getByRole("combobox", { name: "namespace" }).fill("shoot--foo--baz");
    await page.getByRole("combobox", { name: "resource" }).press("Enter");
    await expect.poll(async () => { const p = await focused(page); const spec = p.spec as { context?: string; namespace?: string }; return spec.namespace === "shoot--foo--baz" && /shoot--garden--loam$/.test(spec.context ?? "") && p.status?.synced; }).toBe(true);
    await page.keyboard.press("ControlOrMeta+J");
    await toggle.click();
    await expect(links).toHaveText([
      /^Plutono https:\/\/plutono-foo--baz/,
      /^VictoriaLogs https:\/\/victoria-logs-foo--baz/,
      /^Prometheus https:\/\/prometheus-foo--baz/,
      /^Plutono https:\/\/plutono-garden--loam/,
      /^Prometheus https:\/\/prometheus-garden--loam/,
    ]);
    await expect(jump.getByRole("menuitem", { name: /^Namespaced Shoot links/ })).toContainText("shoot foo/baz");
    await expect(jump.getByRole("menuitem", { name: /^Seed links/ })).toContainText("seed soil isn't a managed seed");
    await page.keyboard.press("Escape");
  });

  test("⌘J on a row in a shoot's control plane namespace: the Shoot in its garden, listed narrowed to it; ⌘← goes back", async ({ page }) => {
    const jump = page.getByRole("menu", { name: /^jump from/ });
    await ready(page);
    // the managed seed loam's cluster (its shoot garden/loam), on managed resources of bar's control plane
    await page.keyboard.press("ControlOrMeta+Shift+O");
    await page.getByRole("combobox", { name: "cluster" }).fill("https://dashboard.tape.example/namespace/garden/shoots/loam");
    await expect(options(page)).toHaveCount(1);
    await page.keyboard.press("Enter");
    await page.getByRole("combobox", { name: "resource" }).fill("e2e-managedresources");
    await page.keyboard.press("Enter");
    await expect.poll(async () => { const p = await focused(page); return p.spec.resource === "e2e-managedresources" && p.status?.synced ? p.total : -1; }).toBe(4);
    const seed = (await focused(page)).spec as { context?: string };

    await page.keyboard.press("g");
    await page.keyboard.press("ControlOrMeta+J");
    await expect(jump.getByRole("separator").first()).toHaveAccessibleName("clusters");
    await expect(jump.getByRole("menuitem").first()).toHaveText("shoot foo/bar in the garden");
    await expect(jump.locator("[data-active]")).toHaveText("shoot foo/bar in the garden");
    // ⏎: the garden in bar's project, on shoots narrowed to bar (no ⌘O over it)
    await page.keyboard.press("Enter");
    await expect(jump).toHaveCount(0);
    await expect.poll(async () => { const p = await focused(page); return p.status?.synced ? { ...p.spec, total: p.total } : undefined; }).toMatchObject({
      context: expect.stringMatching(/^@\d+\/tape-garden$/), resource: "shoots", namespace: "garden-foo", filter: 'o.metadata.name == "bar"', total: 1,
    });
    expect((await focused(page)).rows.map((r) => r.key)).toEqual(["shoot-bar"]);
    expect((await inspect(page)).overlays).toEqual([]);
    await page.keyboard.press("ControlOrMeta+ArrowLeft");
    await expect.poll(async () => (await focused(page)).spec).toMatchObject({ context: seed.context, resource: "e2e-managedresources" });
  });

  test("⌘⇧O's third plane: a shoot's Shoot in the garden, in its project's namespace, listed narrowed to it", async ({ page }) => {
    await ready(page);
    await page.keyboard.press("ControlOrMeta+Shift+O");
    await page.getByRole("combobox", { name: "cluster" }).fill("https://dashboard.tape.example/namespace/garden-foo/shoots/bar");
    await expect(options(page)).toHaveCount(1);
    await page.keyboard.press("Shift+Tab");
    await expect(options(page).nth(0)).toContainText("bar · in the garden");
    await page.keyboard.press("Enter");
    await expect(dialog(page)).toHaveCount(0);
    await expect.poll(async () => { const p = await focused(page); return p.status?.synced ? { ...p.spec, total: p.total } : undefined; }).toMatchObject({
      context: expect.stringMatching(/^@\d+\/tape-garden$/), resource: "shoots", namespace: "garden-foo", filter: 'o.metadata.name == "bar"', total: 1,
    });
    // it lands on a resource: no ⌘O over it
    expect((await inspect(page)).overlays).toEqual([]);
  });

  test("⌘J on any row of a shoot's own cluster: its Shoot in the garden, listed narrowed to it; ⌘← goes back", async ({ page }) => {
    const jump = page.getByRole("menu", { name: /^jump from/ });
    await ready(page);
    // shoot bar's cluster, on any resource of it
    await page.keyboard.press("ControlOrMeta+Shift+O");
    await page.getByRole("combobox", { name: "cluster" }).fill("https://dashboard.tape.example/namespace/garden-foo/shoots/bar");
    await expect(options(page)).toHaveCount(1);
    await page.keyboard.press("Enter");
    await page.getByRole("combobox", { name: "resource" }).fill("e2e-static");
    await page.keyboard.press("Enter");
    await expect.poll(async () => { const p = await focused(page); return p.spec.resource === "e2e-static" && p.status?.synced; }).toBe(true);
    const shoot = (await focused(page)).spec as { context?: string };
    expect(shoot.context).toMatch(/\/tape-garden\/shoot--foo--bar$/);

    await page.keyboard.press("g");
    await page.keyboard.press("ControlOrMeta+J");
    await expect(jump.getByRole("separator").first()).toHaveAccessibleName("clusters");
    await expect(jump.getByRole("menuitem").first()).toHaveText("shoot foo/bar in the garden");
    await expect(jump.locator("[data-active]")).toHaveText("shoot foo/bar in the garden");
    await page.keyboard.press("Enter");
    await expect(jump).toHaveCount(0);
    await expect.poll(async () => { const p = await focused(page); return p.status?.synced ? { ...p.spec, total: p.total } : undefined; }).toMatchObject({
      context: expect.stringMatching(/^@\d+\/tape-garden$/), resource: "shoots", namespace: "garden-foo", filter: 'o.metadata.name == "bar"', total: 1,
    });
    expect((await focused(page)).rows.map((r) => r.key)).toEqual(["shoot-bar"]);
    await page.keyboard.press("ControlOrMeta+ArrowLeft");
    await expect.poll(async () => (await focused(page)).spec).toMatchObject({ context: shoot.context, resource: "e2e-static" });
  });
});

// e2e-batch, by name: b-del-0, b-del-1, b-pod-0, b-pod-1, b-scale-0, b-scale-1. Deletes and
// patches persist for the backend's lifetime: each test acts on its own rows.
test("without a current context, kubewing starts with ⌘⇧O open over a pane listing nothing", async ({ page }) => {
  // the backend's kubeconfig as a Dock launch without one sees it: no current context
  const opened: string[] = [];
  await page.routeWebSocket(/\/kw-ws$/, (ws) => {
    const server = ws.connectToServer();
    const contexts = new Set<number>();
    ws.onMessage((m) => {
      const msg = JSON.parse(String(m));
      if (msg.method === "Contexts") contexts.add(msg.id);
      if (msg.method === "Open") opened.push(msg.args[0]);
      server.send(m);
    });
    server.onMessage((m) => {
      const msg = JSON.parse(String(m));
      if (contexts.delete(msg.id) && msg.result) msg.result.current = "";
      ws.send(JSON.stringify(msg));
    });
  });
  await page.goto("/");
  const dialog = page.getByRole("dialog", { name: "open cluster" });
  await expect(dialog).toBeVisible();
  await expect(page.getByRole("combobox", { name: "cluster" })).toBeFocused();
  const s = await inspect(page);
  expect(s.overlays).toEqual(["clusters"]);
  expect(s.panes[s.focusedPane]!.spec.resource).toBe("");
  // Esc: the pane says there's no cluster, its button opens ⌘⇧O again; nothing was ever opened (no localhost:8080)
  await page.keyboard.press("Escape");
  const pane = page.locator(`section[data-pane="${s.focusedPane}"]`);
  await expect(pane.getByRole("button", { name: "pick a cluster" })).toHaveText(/no cluster yet/);
  await pane.getByRole("button", { name: "pick a cluster" }).click();
  await expect(dialog).toBeVisible();
  // a new tab starts empty too
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+T");
  await expect.poll(async () => (await inspect(page)).tabs.length).toBe(2);
  const t = await inspect(page);
  expect(t.panes[t.focusedPane]!.spec.resource).toBe("");
  expect(opened).toEqual([]);
});

test("a local cluster refusing the connection: the error hints at it, its button picks another cluster here", async ({ page }) => {
  // the first open fails as a stopped kind cluster's does (Go's dial error, as the bridge passes it on)
  let failed = false;
  await page.routeWebSocket(/\/kw-ws$/, (ws) => {
    const server = ws.connectToServer();
    let first: number | undefined;
    ws.onMessage((m) => {
      const msg = JSON.parse(String(m));
      if (msg.method === "Open" && !failed) {
        failed = true;
        first = msg.id;
      }
      server.send(m);
    });
    server.onMessage((m) => {
      const msg = JSON.parse(String(m));
      if (msg.id !== undefined && msg.id === first) {
        // the server pane it opened is never used: close it, answer with the error
        if (msg.result?.pane) server.send(JSON.stringify({ id: -1, method: "Close", args: [msg.result.pane] }));
        ws.send(JSON.stringify({ id: msg.id, error: `resolve "pods": Get "https://127.0.0.1:61894/api?timeout=32s": dial tcp 127.0.0.1:61894: connect: connection refused` }));
        return;
      }
      ws.send(JSON.stringify(msg));
    });
  });
  await page.goto("/");
  const pane = page.locator("section[data-pane]").first();
  const alert = pane.getByRole("alert");
  await expect(alert).toContainText("connection refused");
  await expect(alert.getByLabel("hint")).toContainText("Nothing listens on 127.0.0.1:61894");
  await alert.getByRole("button", { name: /open another cluster/ }).click();
  const dialog = page.getByRole("dialog", { name: "open cluster" });
  await expect(dialog).toBeVisible();
  // the test garden (the tape backend's own contexts aren't in a kubeconfig ⌘⇧O can open)
  await page.getByRole("combobox", { name: "cluster" }).fill("tape-garden");
  await dialog.getByRole("option").filter({ has: page.locator('[data-clip="label"]').filter({ hasText: /^tape-garden$/ }) }).first().click();
  // the pane is on it, listing nothing yet (⌘O open over it), the error gone; one tab still
  await expect(page.getByRole("combobox", { name: "resource" })).toBeVisible();
  const s = await inspect(page);
  expect(s.tabs.length).toBe(1);
  expect(s.overlays).toEqual(["open"]);
  expect(((await focused(page)).spec as { context?: string }).context).toMatch(/^@\d+\/tape-garden$/);
  await expect(alert).toHaveCount(0);
});

test.describe("marked rows", () => {
  const marked = async (page: Page) => (await focused(page)).rows.filter((r) => r.marked).map((r) => r.key);
  const status = (page: Page) => page.locator("section[data-pane]").first().getByLabel("marked rows");
  const termText = terminalScreens;
  /** e2e-batch, synced: its rows less those other tests deleted (b-del-*: the backend is shared). */
  async function openBatch(page: Page) {
    await ready(page);
    await page.keyboard.press("ControlOrMeta+O");
    await page.getByRole("combobox", { name: "resource" }).fill("e2e-batch");
    await page.keyboard.press("Enter");
    await expect.poll(async () => {
      const p = await focused(page);
      return p.spec.resource === "e2e-batch" && !!p.status?.synced && p.rows.some((r) => r.key === "b-scale-1");
    }).toBe(true);
  }
  async function goTo(page: Page, key: string) {
    const rows = (await focused(page)).rows;
    await page.keyboard.press("g");
    for (let i = 0; i < rows.findIndex((r) => r.key === key); i++) await page.keyboard.press("j");
  }

  test("⇧↓ marks from the anchor, back unmarks; space and ⌘A; esc clears; actions on one row stay on the cursor's", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await openBatch(page);
    await goTo(page, "b-pod-0");
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Shift+J");
    await expect.poll(() => marked(page)).toEqual(["b-pod-0", "b-pod-1", "b-scale-0"]);
    await expect(status(page)).toHaveText("3 marked");
    const at = async (key: string) => (await focused(page)).rows.findIndex((r) => r.key === key);
    expect((await focused(page)).selected).toBe(await at("b-scale-0"));
    // towards the anchor again: unmarked
    await page.keyboard.press("Shift+K");
    await expect.poll(() => marked(page)).toEqual(["b-pod-0", "b-pod-1"]);
    // space toggles the cursor row (it becomes the anchor)
    await page.keyboard.press("Space");
    await expect.poll(() => marked(page)).toEqual(["b-pod-0"]);
    // copy name: the marked names, a line each
    await page.keyboard.press("j");
    await page.keyboard.press("Space");
    await page.keyboard.press("ControlOrMeta+Enter");
    const menu = page.getByRole("menu");
    await expect(menu).toContainText("2 marked · cursor on b-scale-0");
    await expect(menu.getByRole("menuitem", { name: /^copy 2 names/ })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: /^delete 2…/ })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: /^debug containers in 1 pods…/ })).toBeVisible();
    // describe stays on the cursor row
    await expect(menu.getByRole("menuitem", { name: /^describe.*b-scale-0/ })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: /^copy cells of 2…/ })).toBeVisible();
    await menu.getByRole("menuitem", { name: /^copy 2 names/ }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("b-pod-0\nb-scale-0");
    // ⌘C without a text selection: the marked names too, not the cursor row's
    await page.evaluate(() => navigator.clipboard.writeText(""));
    await page.keyboard.press("ControlOrMeta+C");
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("b-pod-0\nb-scale-0");
    // copy cells: a column of every marked row, a line each; the whole row, a tab-separated line each
    await page.keyboard.press("ControlOrMeta+Shift+C");
    const cells = page.getByRole("menu", { name: "copy cells" });
    await expect(cells).toContainText("copy cells of 2 rows");
    await expect(cells.getByRole("menuitem").first()).toContainText("2 rows, tab-separated");
    const { columns: bcols, rows: brows } = await focused(page);
    const bname = bcols.indexOf("NAME");
    const line = (key: string) => brows.find((r) => r.key === key)!.cells;
    for (let i = 0; i <= bname; i++) await page.keyboard.press("j");
    await expect(cells.locator("[data-active]")).toContainText("… +1");
    await page.keyboard.press("Enter");
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe([line("b-pod-0")[bname], line("b-scale-0")[bname]].join("\n"));
    await expect(page.getByRole("status", { name: "pane status" })).toContainText("copied NAME of 2 rows");
    await expect(status(page)).toHaveText("2 marked"); // the marks stay
    // ⌘A: every row shown; esc clears
    await page.keyboard.press("ControlOrMeta+A");
    const shown = (await focused(page)).rows.length; // b-del-* may be gone (the delete test)
    await expect.poll(async () => (await marked(page)).length).toBe(shown);
    await page.keyboard.press("Escape");
    await expect.poll(() => marked(page)).toEqual([]);
    await expect(status(page)).toHaveCount(0);
    // ⌘-click toggles, ⇧-click a range from it
    const cell = (row: number) => page.locator("section[data-pane] canvas").first().boundingBox().then((b) => ({ x: b!.x + 80, y: b!.y + 24 + 22 * row + 11 }));
    const c1 = await cell(await at("b-pod-0"));
    await page.keyboard.down("Meta");
    await page.mouse.click(c1.x, c1.y);
    await page.keyboard.up("Meta");
    await expect.poll(() => marked(page)).toEqual(["b-pod-0"]);
    const c3 = await cell(await at("b-scale-0"));
    await page.keyboard.down("Shift");
    await page.mouse.click(c3.x, c3.y);
    await page.keyboard.up("Shift");
    await expect.poll(() => marked(page)).toEqual(["b-pod-0", "b-pod-1", "b-scale-0"]);
    expect((await focused(page)).selected).toBe(await at("b-scale-0"));
    // a grep hiding marked rows drops their marks
    await page.keyboard.press("/");
    await page.keyboard.type("pod-1");
    await page.keyboard.press("Enter");
    await expect.poll(() => marked(page)).toEqual(["b-pod-1"]);
  });

  test("delete of marked rows: one confirmation listing them, then both deleted", async ({ page }) => {
    await openBatch(page);
    await goTo(page, "b-del-0");
    await page.keyboard.press("Shift+ArrowDown");
    await expect.poll(() => marked(page)).toEqual(["b-del-0", "b-del-1"]);
    await page.keyboard.press("ControlOrMeta+Backspace");
    const dialog = page.getByRole("alertdialog", { name: "confirm delete" });
    // a tape's resource is named after it (on a cluster: "2 configmaps on …"); the list names the objects and their namespace
    await expect(dialog.getByRole("paragraph")).toHaveText("2 e2e-batch on tape");
    await expect(dialog.getByRole("list", { name: "objects" })).toHaveText(/b-del-0.*b-del-1/s);
    // the options apply to each; ⏎ on one deletes, as on the button
    const options = dialog.getByRole("group", { name: "delete options" });
    await options.getByRole("radio", { name: "orphan" }).check();
    await options.getByRole("checkbox", { name: "force" }).check();
    await options.getByRole("checkbox", { name: "remove finalizers first" }).check();
    await page.keyboard.press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect.poll(async () => (await focused(page)).rows.filter((r) => r.mark === "deleted").map((r) => r.key)).toEqual(["b-del-0", "b-del-1"]);
    await expect(page.locator("section[data-pane]").first().getByLabel("message")).toHaveText("deleted 2 e2e-batch");
    await expect.poll(() => marked(page)).toEqual([]);
  });

  test("label and scale marked rows: one dialog for all; scale skips rows without replicas", async ({ page }) => {
    await openBatch(page);
    await goTo(page, "b-pod-1");
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Shift+ArrowDown");
    await expect.poll(() => marked(page)).toEqual(["b-pod-1", "b-scale-0", "b-scale-1"]);
    await page.keyboard.press("Shift+L");
    const dialog = page.getByRole("dialog", { name: "label 3" });
    // app=b on one of three rows
    await expect(dialog.getByRole("list", { name: "labels" })).toContainText("app=b1/3");
    await dialog.getByRole("combobox", { name: "changes" }).fill("team=x");
    await page.keyboard.press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect(page.locator("section[data-pane]").first().getByLabel("message")).toHaveText("labeled 3 e2e-batch");

    await page.keyboard.press("s");
    const scale = page.getByRole("dialog", { name: "scale 2" });
    await expect(scale).toContainText("skipped (doesn't apply): b-pod-1");
    await expect(scale.getByRole("list", { name: "replicas now" })).toHaveText(/b-scale-0\s*2.*b-scale-1\s*3/s);
    await scale.getByRole("textbox", { name: "replicas" }).fill("0");
    await page.keyboard.press("Enter");
    await expect(scale).toHaveCount(0);
    await expect(page.locator("section[data-pane]").first().getByLabel("message")).toHaveText("scaled 2 e2e-batch to 0");
  });

  test("rollout restart of marked rows: one confirmation naming the workloads, pods skipped", async ({ page }) => {
    await openBatch(page);
    await goTo(page, "b-pod-1");
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Shift+ArrowDown");
    await expect.poll(() => marked(page)).toEqual(["b-pod-1", "b-scale-0", "b-scale-1"]);
    await page.keyboard.press("ControlOrMeta+Enter");
    await page.getByRole("menuitem", { name: /^rollout restart 2…/ }).click();
    const confirm = page.getByRole("alertdialog", { name: "confirm restart" });
    await expect(confirm).toContainText("restart 2 e2e-batch -n batch on tape");
    await expect(confirm.getByRole("list", { name: "objects" })).toHaveText(/b-scale-0.*b-scale-1/s);
    await expect(confirm).toContainText("skipped: b-pod-1");
    await page.keyboard.press("Enter");
    await expect(confirm).toHaveCount(0);
    await expect(page.locator("section[data-pane]").first().getByLabel("message")).toHaveText("restarted 2 e2e-batch");
    // the marks stay (only a delete clears them)
    expect(await marked(page)).toEqual(["b-pod-1", "b-scale-0", "b-scale-1"]);
  });

  test("debug containers in marked pods: one dialog, a pane each in a new tab", async ({ page }) => {
    await openBatch(page);
    await goTo(page, "b-pod-0");
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("b");
    const dialog = page.getByRole("dialog", { name: "debug containers" });
    await expect(dialog).toContainText("debug containers in 2 pods");
    const target = dialog.getByRole("combobox", { name: "target" });
    // b-pod-0 has a sidecar, b-pod-1 doesn't
    await target.fill("sidecar");
    await target.press("Enter");
    await expect(dialog.getByRole("alert")).toContainText('not every pod has a container "sidecar"');
    await target.fill("");
    // an image no history entry completes to (⏎ on a suggestion would only take it)
    const image = dialog.getByRole("combobox", { name: "image" });
    await image.fill("batch-debug:1");
    await expect(dialog.getByRole("listbox", { name: "image suggestions" })).toHaveCount(0);
    await image.press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("tab", { selected: true })).toContainText("debug ×2");
    await expect.poll(async () => (await termText(page)).length).toBe(2);
    await expect.poll(async () => (await termText(page)).join("\n")).toMatch(/b-pod-0[\s\S]*b-pod-1|b-pod-1[\s\S]*b-pod-0/);
    // each pod's own default container as target
    await expect.poll(async () => (await termText(page)).join("\n")).toContain('target "app"');
  });
});

test.describe("updates", () => {
  const dispatch = (page: Page, c: string) => page.evaluate((c) => (window as unknown as { __kw: { dispatch(c: string): void } }).__kw.dispatch(c), c);
  // one backend for the run: the skipped version is remembered across tests
  // the bridge's update calls, as the app makes them (checkUpdate: as the automatic check does)
  const kwBridge = (page: Page, method: "skipUpdate" | "announceUpdate" | "checkUpdate", ...args: string[]) =>
    page.evaluate(
      ([m, a]) => (window as unknown as { __kw: { bridge(): Record<string, (...x: string[]) => Promise<unknown>> } }).__kw.bridge()[m as string]!(...(a as string[])),
      [method, args] as const,
    );
  test.afterEach(async ({ page }) => {
    await kwBridge(page, "skipUpdate", "");
    await kwBridge(page, "announceUpdate", "");
  });

  test("a new version opens the dialog by itself, once, and not while typing", async ({ page }) => {
    await ready(page);
    const dialog = page.getByRole("dialog", { name: "update" });
    const hint = page.getByRole("button", { name: "update available" });
    // busy in the grep field: the check finds 0.3.0, only the hint shows
    await page.keyboard.press("/");
    await expect.poll(async () => (await inspect(page)).focus).toBe("filter");
    await kwBridge(page, "checkUpdate"); // as the automatic check does
    await expect(hint).toHaveText("⬆ 0.3.0");
    await page.waitForTimeout(300);
    await expect(dialog).toHaveCount(0);
    // back on the table: it opens by itself
    await page.keyboard.press("Escape");
    await expect(dialog).toContainText("kubewing 0.3.0 is available, you have 0.1.0");
    await dialog.getByRole("button", { name: "later" }).click();
    await expect(dialog).toHaveCount(0);
    // once per version: not after another check, nor after a reload
    await kwBridge(page, "checkUpdate");
    await page.reload();
    await ready(page);
    await kwBridge(page, "checkUpdate");
    await expect(hint).toHaveText("⬆ 0.3.0");
    await page.waitForTimeout(300);
    await expect(dialog).toHaveCount(0);
  });

  test("check for updates: release notes of every version since the running one, as Markdown; skip hides the hint", async ({ page }) => {
    await ready(page);
    // no automatic check in the test backend: no hint before one
    await expect(page.getByRole("button", { name: "update available" })).toHaveCount(0);
    // the app menu's "Check for Updates…"
    await dispatch(page, "update.check");
    const dialog = page.getByRole("dialog", { name: "update" });
    await expect(dialog).toContainText("kubewing 0.3.0 is available, you have 0.1.0");
    expect((await inspect(page)).overlays).toEqual(["update"]);
    // finals only (no candidate), newest first, down to the running version (exclusive)
    const notes = dialog.getByRole("region", { name: /^kubewing / });
    await expect(notes).toHaveCount(2);
    await expect(notes.nth(0)).toHaveAccessibleName("kubewing 0.3.0");
    await expect(notes.nth(1)).toHaveAccessibleName("kubewing 0.2.0");
    await expectResizable(page, dialog);
    // Markdown: headings, lists, emphasis, code, links into the repository at the version
    const latest = notes.nth(0);
    await expect(latest.getByRole("heading", { name: "Added" })).toBeVisible();
    await expect(latest.getByRole("heading", { name: "Fixed" })).toBeVisible();
    await expect(latest.getByRole("listitem")).toHaveCount(3);
    await expect(latest.locator("strong")).toHaveText("Updates:");
    await expect(latest.locator("code")).toHaveText("code");
    await expect(latest.getByRole("link", { name: "manual" })).toHaveAttribute("href", "https://github.com/dguendisch/kubewing/blob/v0.3.0/Manual.md#updates");
    // raw HTML stays text, a javascript: link isn't one
    await expect(latest).toContainText("<b>raw html</b>");
    await expect(latest.locator("b")).toHaveCount(0);
    await expect(latest.getByRole("link", { name: "elsewhere" })).toHaveCount(0);
    await expect(latest).toContainText("a fix elsewhere");
    // this backend can't replace itself: the button opens the release page instead
    await expect(dialog.getByRole("button", { name: "download…" })).toBeFocused();
    await expect(dialog).toContainText("checks daily (update.checkDays)");

    // esc closes, for good: it was shown, so it doesn't open again by itself; the hint stays for the offered version
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await page.waitForTimeout(300);
    await expect(dialog).toHaveCount(0);
    expect((await inspect(page)).focus).toBe("table");
    const hint = page.getByRole("button", { name: "update available" });
    await expect(hint).toHaveText("⬆ 0.3.0");

    // the hint reopens the notes; skipping hides it, remembered across a reload
    await hint.click();
    await dialog.getByRole("button", { name: "skip this version" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(hint).toHaveCount(0);
    await page.reload();
    await ready(page);
    await dispatch(page, "update.check");
    await expect(dialog).toContainText("kubewing 0.3.0 is available");
    await expect(dialog.getByRole("button", { name: "skip this version" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "update available" })).toHaveCount(0);
  });
});

test.describe("relationship tree", () => {
  async function start(page: Page) {
    await openTape(page, "rel-services", 4);
    const index = (await focused(page)).rows.findIndex((r) => r.key === "rs-web");
    await page.keyboard.press("g");
    for (let i = 0; i < index; i++) await page.keyboard.press("j");
    await page.keyboard.press("ControlOrMeta+j");
    await page.getByRole("menuitem", { name: "Relationship tree…", exact: true }).click();
    const tree = page.getByRole("tree", { name: "relationship tree", exact: true });
    await expect(tree).toBeVisible();
    await expect(tree.getByRole("treeitem")).toHaveCount(3); // root, selects, explicit scan
    await tree.getByRole("button", { name: "expand Selects pods", exact: true }).click();
    await expect(tree.getByRole("treeitem").filter({ hasText: "pod web-7d9f-a" })).toBeVisible();
    return tree;
  }

  test("context menu floats beside the row and keeps tree selection while navigating and opening YAML", async ({ page }, testInfo) => {
    const tree = await start(page);
    const pod = tree.getByRole("treeitem").filter({ hasText: "pod web-7d9f-a" });
    await pod.click();
    await page.keyboard.press("ArrowRight");
    const before = await tree.boundingBox();
    const row = (await pod.boundingBox())!;
    await page.keyboard.press("ControlOrMeta+Enter");
    const menu = page.getByRole("menu", { name: "actions for web-7d9f-a", exact: true });
    await expect(menu).toBeVisible();
    await expect(menu).toBeFocused();
    expect((await inspect(page)).focus).toBe("menu");
    expect(await tree.boundingBox()).toEqual(before);
    const box = (await menu.boundingBox())!;
    expect(box.y).toBeCloseTo(row.y + row.height, 0);
    expect(box.x).toBeCloseTo(Math.max(4, row.x), 0); // the shared menu placement keeps a window margin
    await page.screenshot({ path: testInfo.outputPath("relationship-context-menu.png") });
    const active = menu.locator('[data-active="true"]');
    await expect(active).toContainText("view YAML");
    await page.keyboard.press("ArrowUp");
    await expect(active).toContainText("open as table");
    await page.keyboard.press("k");
    await expect(active).toContainText("make root");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("j");
    await expect(active).toContainText("view YAML");
    await expect(pod).toHaveAttribute("aria-selected", "true");
    await expect(pod).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Shift+Enter");
    await expect(menu).toHaveCount(0);
    await expect.poll(async () => Object.keys((await inspect(page)).panes).length).toBe(2);
    await expect(page.getByRole("region", { name: "object detail" }).locator(".view-lines")).toContainText("web-7d9f-a");
    await page.keyboard.press("Escape");
    await expect(tree).toBeFocused();
    await expect(pod).toHaveAttribute("aria-selected", "true");
    await expect(pod).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("ControlOrMeta+Enter");
    await page.keyboard.press("Enter");
    await expect.poll(() => viewing(page)).toBe(true);
    await expect(page.getByRole("region", { name: "object detail" }).locator(".view-lines")).toContainText("web-7d9f-a");
    await page.keyboard.press("Escape");
    await expect(tree).toBeFocused();
  });

  test("right-click menu selects the clicked descendant and its object actions and make root use that object", async ({ page }) => {
    const tree = await start(page);
    await tree.getByRole("treeitem").first().click();
    const pod = tree.getByRole("treeitem").filter({ hasText: "pod web-7d9f-b" });
    const row = (await pod.boundingBox())!;
    const point = { x: row.x + row.width - 10, y: row.y + row.height / 2 };
    await page.mouse.click(point.x, point.y, { button: "right" });
    const menu = page.getByRole("menu", { name: "actions for web-7d9f-b", exact: true });
    await expect(menu).toBeVisible();
    await expect(pod).toHaveAttribute("aria-selected", "true");
    const box = (await menu.boundingBox())!;
    expect(box.x + box.width).toBeCloseTo(point.x, 0); // flips left at the window edge
    expect(box.y).toBeCloseTo(point.y, 0);
    await menu.getByRole("menuitem", { name: "object actions…", exact: true }).click();
    await expect.poll(async () => (await inspect(page)).overlays).toEqual(["menu"]);
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: /^edit YAML/ })).toBeVisible();
    await expect(page.getByRole("region", { name: "object detail" }).locator(".view-lines")).toContainText("web-7d9f-b");
    expect((await focused(page)).spec.resource).toBe("rel-pods");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(tree).toBeVisible();
    await expect(pod).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("ControlOrMeta+Enter");
    await menu.getByRole("menuitem", { name: "make root", exact: true }).click();
    await expect(menu).toHaveCount(0);
    await expect(tree.getByRole("treeitem").first()).toContainText("pod web-7d9f-b");
    await page.keyboard.press("ControlOrMeta+ArrowLeft");
    await expect(tree.getByRole("treeitem").first()).toContainText("service web");
  });

  test("context menu dismisses on Escape, outside click, another overlay, pane or tab", async ({ page }) => {
    const tree = await start(page);
    const pod = tree.getByRole("treeitem").filter({ hasText: "pod web-7d9f-a" });
    await pod.click();
    const menu = page.getByRole("menu", { name: "actions for web-7d9f-a", exact: true });
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(menu).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(tree).toBeFocused();
    await expect(pod).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("ControlOrMeta+Enter");
    await page.locator("header").getByText("Relationship tree", { exact: true }).click();
    await expect(menu).toHaveCount(0);
    await expect(tree).toBeFocused();
    await page.keyboard.press("ControlOrMeta+Enter");
    await page.keyboard.press("ControlOrMeta+o");
    await expect(menu).toHaveCount(0);
    await expect(page.getByRole("dialog", { name: "open source" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(tree).toBeFocused();

    // A group's menu opens the same selector-backed table as its footer button.
    const group = tree.getByRole("treeitem").filter({ hasText: "Selects pods" });
    await group.click({ button: "right" });
    const groupMenu = page.getByRole("menu", { name: "actions for Selects pods", exact: true });
    await expect(groupMenu.getByRole("menuitem")).toHaveCount(1);
    await page.keyboard.press("Enter");
    await expect(groupMenu).toHaveCount(0);
    await expect.poll(async () => (await focused(page)).total).toBe(3);
    expect((await focused(page)).spec.labelSelector).toBe("app=web");
    await pod.click();
    await page.keyboard.press("ControlOrMeta+Enter");
    await page.keyboard.press("ControlOrMeta+]");
    await expect(menu).toHaveCount(0);
    expect((await inspect(page)).focus).toBe("table");
    await page.keyboard.press("ControlOrMeta+t");
    await page.keyboard.press("Escape");
    await page.getByRole("tab").first().click();
    await pod.click();
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(menu).toBeVisible();
    await page.keyboard.press("ControlOrMeta+2");
    await expect(menu).toHaveCount(0);
    await page.getByRole("tab").first().click();
    await expect(menu).toHaveCount(0);
    await expect(pod).toHaveAttribute("aria-selected", "true");
  });

  test("lazy branches, YAML return, splits, grep and related tables", async ({ page }) => {
    const tree = await start(page);
    const pod = tree.getByRole("treeitem").filter({ hasText: "pod web-7d9f-a" });
    await expect(tree.getByRole("treeitem").filter({ hasText: "pod web-7d9f-b" })).toBeVisible();
    await expect(tree.getByRole("treeitem").filter({ hasText: "pod web-stray" })).toBeVisible();
    await expect(tree.getByRole("treeitem").filter({ hasText: "pod web-other" })).toHaveCount(0);
    await pod.click();
    await page.keyboard.press("ArrowRight");
    await expect(tree.getByRole("button", { name: "expand Owned by", exact: true })).toBeVisible();
    await page.keyboard.press("Enter");
    await expect.poll(() => viewing(page)).toBe(true);
    await expect(page.getByRole("region", { name: "object detail" }).locator(".view-lines")).toContainText("web-7d9f-a");
    await page.keyboard.press("Escape");
    await expect(tree).toBeVisible();
    await expect(pod).toHaveAttribute("aria-selected", "true");
    await expect(pod).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Shift+Enter");
    await expect.poll(async () => Object.keys((await inspect(page)).panes).length).toBe(2);
    await expect(tree).toBeVisible();
    await page.keyboard.press("Escape");
    await expect.poll(async () => Object.keys((await inspect(page)).panes).length).toBe(1);
    await tree.click();
    await page.keyboard.press("ControlOrMeta+f");
    await page.getByRole("textbox", { name: "filter", exact: true }).fill("web-stray");
    await expect(tree.getByRole("treeitem").filter({ hasText: "pod web-stray" })).toBeVisible();
    await expect(pod).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(pod).toBeVisible();
    await tree.getByRole("treeitem").filter({ hasText: "Selects pods" }).click();
    await page.getByRole("button", { name: "Open as table", exact: true }).click();
    await expect.poll(async () => (await focused(page)).spec.resource).toBe("rel-pods");
    await expect.poll(async () => (await focused(page)).total).toBe(3);
    expect((await focused(page)).spec.labelSelector).toBe("app=web");
  });

  test("grep uses the table field, shortcuts, commit/revert, syntax and highlighting on loaded branches", async ({ page }, testInfo) => {
    const tree = await start(page);
    const grep = page.getByRole("textbox", { name: "filter", exact: true });
    // collapsed to the search button until / (or a click on it)
    await expect(grep).toHaveCount(0);
    await page.locator("header").getByRole("button", { name: "search", exact: true }).click();
    await expect(grep).toHaveAttribute("placeholder", "/ grep");
    await page.keyboard.press("Escape");
    await expect(grep).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Find", exact: true })).toHaveCount(0);
    const a = tree.getByRole("treeitem").filter({ hasText: "pod web-7d9f-a" });
    const b = tree.getByRole("treeitem").filter({ hasText: "pod web-7d9f-b" });
    await tree.getByRole("button", { name: "collapse Selects pods", exact: true }).click();
    await expect(a).toHaveCount(0);
    await page.keyboard.press("/");
    await expect(grep).toBeFocused();
    expect((await inspect(page)).focus).toBe("filter");
    await page.keyboard.type("^pod$ web-7d9f-a");
    await expect(a).toBeVisible(); // cached objects in collapsed branches, with their ancestors
    await expect(b).toHaveCount(0);
    await expect(a.locator("mark")).toHaveText(["pod", "web-7d9f-a"]);
    await page.keyboard.press("Enter");
    await expect(tree).toBeFocused();
    await expect(grep).toHaveValue("^pod$ web-7d9f-a");
    await page.screenshot({ path: testInfo.outputPath("relationship-grep.png") });
    await page.keyboard.press("ControlOrMeta+f");
    expect(await grep.evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd])).toEqual([0, 16]);
    await page.keyboard.type("web-stray");
    await expect(a).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(tree).toBeFocused();
    await expect(grep).toHaveValue("^pod$ web-7d9f-a");
    await expect(a).toBeVisible();
    await grep.click();
    expect(await grep.evaluate((el: HTMLInputElement) => el.selectionStart === el.selectionEnd)).toBe(true);
    await grep.fill("web-7d9f-a | web-7d9f-b");
    await expect(page.getByRole("status", { name: "grep draft" })).toContainText("| web-7d9f-b · ⏎ apply");
    await expect(b).toHaveCount(0);
    await page.keyboard.press("Enter");
    await expect(a).toBeVisible();
    await expect(b).toBeVisible();
    await page.keyboard.press("/");
    await grep.fill("web !web-7d9f-b");
    await expect(page.getByRole("status", { name: "grep draft" })).toContainText("!web-7d9f-b · ⏎ apply");
    await expect(b).toBeVisible();
    await a.click(); // leaving the field commits its unfinished exclusion
    await expect(b).toHaveCount(0);
    await page.keyboard.press("Enter");
    await expect.poll(() => viewing(page)).toBe(true);
    await page.keyboard.press("Escape");
    await expect(tree).toBeFocused();
    await expect(grep).toHaveValue("web !web-7d9f-b");
    await expect(b).toHaveCount(0);
    await page.keyboard.press("/");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Enter");
    await expect(grep).toHaveCount(0); // emptied, the field goes
    await expect(a).toHaveCount(0); // clearing restores the collapsed view
    await expect(tree.getByRole("button", { name: "expand Selects pods", exact: true })).toBeVisible();
  });

  test("direct owners, cycle links, make root and history restoration", async ({ page }, testInfo) => {
    const tree = await start(page);
    await tree.getByRole("button", { name: "expand pod web-7d9f-a", exact: true }).click();
    await tree.getByRole("button", { name: "expand Owned by", exact: true }).click();
    const rs = tree.getByRole("treeitem").filter({ hasText: "replicaset web-7d9f" });
    await expect(rs).toBeVisible();
    await expect(tree.getByRole("treeitem").filter({ hasText: "deployment web" })).toHaveCount(0);
    await rs.getByRole("button", { name: /^expand/ }).click();
    await tree.getByRole("button", { name: "expand Owns", exact: true }).click();
    const cycle = tree.getByRole("treeitem").filter({ hasText: "pod web-7d9f-a · already above" });
    await expect(cycle).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("relationships.png") });
    await cycle.click();
    await page.keyboard.press("Enter");
    const selected = tree.locator('[aria-selected="true"]');
    await expect(selected).toContainText("pod web-7d9f-a");
    await expect(selected).not.toContainText("already above");
    await rs.click();
    await page.getByRole("button", { name: "Make root", exact: true }).click();
    await expect(tree.getByRole("treeitem").first()).toContainText("replicaset web-7d9f");
    await page.keyboard.press("ControlOrMeta+ArrowLeft");
    await expect(tree.getByRole("treeitem").first()).toContainText("service web");
    await expect(cycle).toBeVisible();
    await expect(page.getByRole("button", { name: "Refresh", exact: true })).toHaveCount(0);
    await expect(page.locator("footer")).toContainText("⌘R refresh");
    await page.keyboard.press("ControlOrMeta+r");
    await expect(tree).not.toHaveAttribute("aria-busy", "true");
    await expect(cycle).toBeVisible();
  });

  test("row menu entry opens in a split and cluster-scoped scans ask explicitly", async ({ page }) => {
    await openTape(page, "rel-nodes", 2);
    await page.keyboard.press("ControlOrMeta+Enter");
    await page.getByRole("menuitem", { name: /^relationship tree…/ }).click({ modifiers: ["Shift"] });
    const tree = page.getByRole("tree", { name: "relationship tree", exact: true });
    await expect(tree).toBeVisible();
    await tree.getByRole("button", { name: "expand Scan for owned…", exact: true }).click();
    await expect(page.getByRole("button", { name: "Scan all namespaces and cluster types" })).toBeVisible();
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(page.getByRole("button", { name: "Scan all namespaces and cluster types" })).toHaveCount(0);
  });
});


test("relationship tree keeps missing references inspectable and opens their referring field", async ({ page }) => {
  await openTape(page, "rel-pods", 6);
  const index = (await focused(page)).rows.findIndex((r) => r.key === "rp-gizmo-0");
  await page.keyboard.press("g");
  for (let i = 0; i < index; i++) await page.keyboard.press("j");
  await page.keyboard.press("ControlOrMeta+j");
  await page.getByRole("menuitem", { name: "Relationship tree…", exact: true }).click();
  const tree = page.getByRole("tree", { name: "relationship tree", exact: true });
  await tree.getByRole("button", { name: "expand References", exact: true }).click();
  const missing = tree.getByRole("treeitem").filter({ hasText: "secret gizmo-token" });
  await expect(missing).toContainText("Missing");
  await missing.click();
  await expect(page.locator("footer")).toContainText("not found");
  await page.keyboard.press("ControlOrMeta+Enter");
  const menu = page.getByRole("menu", { name: "actions for gizmo-token", exact: true });
  await expect(menu.getByRole("menuitem", { name: /^view YAML/ })).toHaveAttribute("aria-disabled", "true");
  await expect(menu.locator('[data-active="true"]')).toContainText("open as table");
  await page.keyboard.press("ArrowDown");
  await expect(menu.locator('[data-active="true"]')).toContainText("open as table");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Show referring field", exact: true }).click();
  await expect.poll(() => viewing(page)).toBe(true);
  await expect.poll(async () => (await inspect(page)).cursor).toBeGreaterThan(0);
  await expect(page.getByRole("region", { name: "object detail" }).locator(".view-lines")).toContainText("gizmo-token");
  await expect(tree).toBeVisible();
});

test.describe("Access checks", () => {
  test("service account identity has scoped completion, standard groups and manual entry fallback", async ({ page }, testInfo) => {
    const checks: { check: { namespace: string }; identity: { kind: string; namespace?: string; name?: string } }[] = [];
    await page.routeWebSocket(/[/]kw-ws$/, (ws) => {
      const server = ws.connectToServer();
      ws.onMessage((m) => {
        const msg = JSON.parse(String(m));
        if (msg.method === "CheckAccess") checks.push({ check: msg.args[1], identity: msg.args[2] });
        if (msg.method === "AccessServiceAccounts" && msg.args[1] === "private") { ws.send(JSON.stringify({ id: msg.id, error: "serviceaccounts is forbidden" })); return; }
        server.send(m);
      });
      server.onMessage((m) => ws.send(m));
    });
    await openTape(page, "rel-pods", 6);
    await page.keyboard.press("ControlOrMeta+Enter");
    await page.getByRole("menuitem", { name: "check access…", exact: true }).click();
    const table = page.getByRole("table", { name: "Kubernetes authorization", exact: true });
    await expect(table).toContainText("Allowed");
    await expect.poll(() => checks.length).toBe(5);
    const targetNamespace = checks[0]!.check.namespace;
    const form = page.getByRole("form", { name: "Access identity" });
    await form.getByRole("combobox", { name: "Check as", exact: true }).selectOption("serviceAccount");
    await expect(table).not.toContainText("Allowed");
    await expect(table).toContainText("Not checked");
    const namespace = form.getByRole("combobox", { name: "identity namespace" });
    await namespace.fill("pr");
    await expect(page.getByRole("listbox", { name: "identity namespace suggestions" }).getByRole("option").first()).toHaveText("prod");
    await page.keyboard.press("Enter");
    await expect(namespace).toHaveValue("prod");
    await expect(form.getByRole("alert")).toHaveCount(0);
    await namespace.fill("shop"); // the service-account tape's namespace is absent from the discovery fixture
    const account = form.getByRole("combobox", { name: "identity service account" });
    await account.fill("giz");
    await expect(page.getByRole("listbox", { name: "identity service account suggestions" }).getByRole("option").first()).toHaveText("gizmo");
    await page.keyboard.press("Tab");
    await expect(account).toHaveValue("gizmo");
    expect(checks).toHaveLength(5);
    await form.getByRole("button", { name: "Check", exact: true }).click();
    const details = page.getByRole("region", { name: "Selected access check" });
    await expect(details).toContainText("system:serviceaccount:shop:gizmo");
    await expect(details).toContainText("system:authenticated, system:serviceaccounts, system:serviceaccounts:shop");
    await expect.poll(() => checks.length).toBe(10);
    expect(checks[5]).toMatchObject({ check: { namespace: targetNamespace }, identity: { kind: "serviceAccount", namespace: "shop", name: "gizmo" } });
    await page.screenshot({ path: testInfo.outputPath("access-service-account.png") });
    await namespace.fill("private");
    await expect(account).toHaveValue("");
    await expect(form).toContainText("Completion unavailable; type a name.");
    await account.fill("manual-account");
    await form.getByRole("button", { name: "Check", exact: true }).click();
    await expect(details).toContainText("system:serviceaccount:private:manual-account");
    await expect.poll(() => checks.length).toBe(15);
    await account.fill("unfinished-draft");
    await page.keyboard.press("Escape"); // return from the form to the results
    await page.keyboard.press("Escape"); // back to the resource table
    await expect(table).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+ArrowRight");
    await expect(account).toHaveValue("unfinished-draft");
    await expect(table).toContainText("Not checked");
    await expect(table).not.toContainText("Allowed");
    expect(checks).toHaveLength(15);
  });

  test("user identity edits clear results, discard late replies and persist through history", async ({ page }, testInfo) => {
    const identities: { kind: string; user?: string; groups?: string[] }[] = [];
    const delayed = new Set<number>();
    const replies: (() => void)[] = [];
    await page.routeWebSocket(/[/]kw-ws$/, (ws) => {
      const server = ws.connectToServer();
      ws.onMessage((m) => {
        const msg = JSON.parse(String(m));
        if (msg.method === "CheckAccess") { identities.push(msg.args[2]); if (msg.args[2].user === "alice") delayed.add(msg.id); }
        server.send(m);
      });
      server.onMessage((m) => { if (delayed.has(JSON.parse(String(m)).id)) replies.push(() => ws.send(m)); else ws.send(m); });
    });
    await openTape(page, "rel-pods", 6);
    await page.keyboard.press("ControlOrMeta+Enter");
    await page.getByRole("menuitem", { name: "check access…", exact: true }).click();
    const table = page.getByRole("table", { name: "Kubernetes authorization", exact: true });
    await expect(table).toContainText("Allowed");
    const form = page.getByRole("form", { name: "Access identity" });
    await form.getByRole("combobox", { name: "Check as", exact: true }).selectOption("user");
    await form.getByRole("textbox", { name: "identity username" }).fill("alice");
    await form.getByRole("textbox", { name: "identity groups" }).fill("team:readers, system:authenticated");
    await form.getByRole("button", { name: "Check", exact: true }).click();
    await expect.poll(() => replies.length).toBe(5);
    await expect(table).toContainText("Checking…");
    expect(identities[5]).toEqual({ kind: "user", user: "alice", groups: ["team:readers", "system:authenticated"] });
    await form.getByRole("textbox", { name: "identity username" }).fill("bob");
    await form.getByRole("textbox", { name: "identity groups" }).fill("");
    await expect(table).toContainText("Not checked");
    await expect(table).not.toContainText("Checking…");
    await expect(page.getByRole("button", { name: "Recheck", exact: true })).toBeDisabled();
    await form.getByRole("button", { name: "Check", exact: true }).click();
    const details = page.getByRole("region", { name: "Selected access check" });
    await expect(details).toContainText("read access only for bob");
    await expect(details).toContainText("Groups: none");
    expect(identities[10]).toEqual({ kind: "user", user: "bob", groups: [] });
    for (const reply of replies) reply();
    // A round trip through history flushes the old replies and keeps the new snapshot.
    await page.keyboard.press("Escape");
    await expect(table).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+ArrowRight");
    await expect(details).toContainText("read access only for bob");
    await expect(details).not.toContainText("alice");
    await expect(form.getByRole("textbox", { name: "identity username" })).toHaveValue("bob");
    expect(identities).toHaveLength(15);
    await page.setViewportSize({ width: 700, height: 800 });
    await page.screenshot({ path: testInfo.outputPath("access-user-narrow.png") });
  });

  test("forbidden subject reviews explain the caller permission and allow returning to self", async ({ page }) => {
    await openTape(page, "rel-pods", 6);
    await page.keyboard.press("ControlOrMeta+Enter");
    await page.getByRole("menuitem", { name: "check access…", exact: true }).click();
    const form = page.getByRole("form", { name: "Access identity" });
    const who = form.getByRole("combobox", { name: "Check as", exact: true });
    await who.selectOption("user");
    await form.getByRole("textbox", { name: "identity username" }).fill("review-forbidden");
    await form.getByRole("button", { name: "Check", exact: true }).click();
    const table = page.getByRole("table", { name: "Kubernetes authorization", exact: true });
    await expect(table).toContainText("Couldn’t check");
    await expect(table).not.toContainText("Not allowed");
    await expect(page.getByRole("region", { name: "Selected access check" })).toContainText("current connection cannot check other identities: permission to create subjectaccessreviews.authorization.k8s.io is required");
    await who.selectOption("self");
    await expect(table).toContainText("Allowed");
    await expect(table).not.toContainText("Couldn’t check");
    await expect(page.getByRole("status", { name: "Access identity status" })).toHaveText("Checks for: Current connection");
  });

  test("common checks show authorization and details, preserve history and recheck on request", async ({ page }, testInfo) => {
    let reviews = 0;
    await page.routeWebSocket(/[/]kw-ws$/, (ws) => {
      const server = ws.connectToServer();
      ws.onMessage((m) => { if (JSON.parse(String(m)).method === "CheckAccess") reviews++; server.send(m); });
      server.onMessage((m) => ws.send(m));
    });
    await openTape(page, "rel-pods", 6);
    const before = await focused(page);
    await page.keyboard.press("ControlOrMeta+Enter");
    await page.getByRole("menuitem", { name: "check access…", exact: true }).click();
    const table = page.getByRole("table", { name: "Kubernetes authorization", exact: true });
    await expect(table.getByRole("row")).toHaveCount(6);
    await expect(table.getByRole("row", { name: "Read object ✓ Allowed", exact: true })).toBeVisible();
    await expect(table.getByRole("row", { name: "Read logs ✓ Allowed", exact: true })).toBeVisible();
    await expect(table.getByRole("row", { name: "Open exec session ✕ Not allowed", exact: true })).toBeVisible();
    await expect(table.getByRole("row", { name: "Delete object ✕ Not allowed", exact: true })).toBeVisible();
    await expect.poll(() => reviews).toBe(5);
    await page.keyboard.press("j");
    await page.keyboard.press("j");
    await expect(page.getByRole("region", { name: "Selected access check" })).toContainText("create rel-pods/exec");
    await expect(page.getByRole("region", { name: "Selected access check" })).toContainText("tape authorization: read access only");
    await page.screenshot({ path: testInfo.outputPath("access-checks.png") });
    await page.keyboard.press("Escape");
    await expect(table).toHaveCount(0);
    expect((await focused(page)).selected).toBe(before.selected);
    await page.keyboard.press("ControlOrMeta+ArrowRight");
    await expect(table).toBeVisible();
    await expect(table.locator('[aria-selected="true"]')).toContainText("Open exec session");
    expect(reviews).toBe(5);
    await page.keyboard.press("ControlOrMeta+r");
    await expect.poll(() => reviews).toBe(10);
    await expect(table.getByRole("row", { name: "Read object ✓ Allowed", exact: true })).toBeVisible();
  });

  test("custom checks work without visible rows and use collection or named subresource scope", async ({ page }) => {
    const checks: { resource: string; group: string; namespace: string; name: string; verb: string; subresource: string }[] = [];
    await page.routeWebSocket(/[/]kw-ws$/, (ws) => {
      const server = ws.connectToServer();
      ws.onMessage((m) => { const msg = JSON.parse(String(m)); if (msg.method === "CheckAccess") checks.push(msg.args[1]); server.send(m); });
      server.onMessage((m) => ws.send(m));
    });
    await openTape(page, "rel-pods", 6);
    await page.keyboard.press("/");
    await page.getByRole("textbox", { name: "filter", exact: true }).fill("no-such-pod");
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await focused(page)).total).toBe(0);
    await page.evaluate(() => (window as unknown as { __kw: { dispatch(c: string): void } }).__kw.dispatch("view.checkAccess"));
    const form = page.getByRole("form", { name: "Custom access check" });
    await expect(form).toBeVisible();
    const resource = form.getByRole("combobox", { name: "access resource" });
    await resource.fill("po");
    await page.keyboard.press("Tab");
    await expect(resource).toHaveValue("pods");
    const verb = form.getByRole("combobox", { name: "access verb" });
    await verb.fill("create");
    await expect(form.getByRole("textbox", { name: "access name" })).toBeDisabled();
    await form.getByRole("button", { name: "Check access", exact: true }).click();
    await expect.poll(() => checks.length).toBe(1);
    expect(checks[0]).toMatchObject({ resource: "pods", verb: "create", name: "", subresource: "" });
    await form.getByRole("combobox", { name: "access subresource" }).fill("exec");
    await form.getByRole("textbox", { name: "access name" }).fill("absent-pod");
    await form.getByRole("combobox", { name: "access namespace" }).fill("payments");
    await form.getByRole("button", { name: "Check access", exact: true }).click();
    await expect.poll(() => checks.length).toBe(2);
    expect(checks[1]).toMatchObject({ resource: "pods", verb: "create", name: "absent-pod", namespace: "payments", subresource: "exec" });
    await resource.fill("nodes");
    await expect(form.getByRole("combobox", { name: "access namespace" })).toBeDisabled();
    await form.getByRole("combobox", { name: "access subresource" }).fill("");
    await verb.fill("get");
    await form.getByRole("button", { name: "Check access", exact: true }).click();
    await expect.poll(() => checks.length).toBe(3);
    expect(checks[2]).toMatchObject({ resource: "nodes", verb: "get", namespace: "" });
    await resource.fill("widgets.example.org");
    await form.getByRole("combobox", { name: "access namespace" }).fill("payments");
    await form.getByRole("button", { name: "Check access", exact: true }).click();
    await expect.poll(() => checks.length).toBe(4);
    expect(checks[3]).toMatchObject({ resource: "widgets", group: "example.org", namespace: "payments" });
  });

  test("failed reviews and incomplete evaluations have their own state and can recover", async ({ page }) => {
    await openTape(page, "rel-pods", 6);
    await page.evaluate(() => (window as unknown as { __kw: { dispatch(c: string): void } }).__kw.dispatch("view.checkAccess"));
    const form = page.getByRole("form", { name: "Custom access check" });
    const resource = form.getByRole("combobox", { name: "access resource" });
    const table = page.getByRole("table", { name: "Kubernetes authorization", exact: true });
    await resource.fill("unavailable");
    await form.getByRole("button", { name: "Check access", exact: true }).click();
    await expect(table).toContainText("Couldn’t check");
    await expect(page.getByRole("region", { name: "Selected access check" })).toContainText("access review endpoint is unavailable");
    await resource.fill("incomplete");
    await form.getByRole("button", { name: "Check access", exact: true }).click();
    await expect(table).toContainText("Couldn’t check");
    await expect(page.getByRole("region", { name: "Selected access check" })).toContainText("authorization webhook timed out");
    await resource.fill("pods");
    await form.getByRole("button", { name: "Check access", exact: true }).click();
    await expect(table).toContainText("Allowed");
    await expect(table).not.toContainText("Couldn’t check");
    await expect(page.getByRole("region", { name: "Selected access check" })).not.toContainText("timed out");
  });

  test("row menu opens an independent split", async ({ page }) => {
    await openTape(page, "rel-pods", 6);
    await page.keyboard.press("ControlOrMeta+Enter");
    await page.getByRole("menuitem", { name: "check access…", exact: true }).click({ modifiers: ["Shift"] });
    const table = page.getByRole("table", { name: "Kubernetes authorization", exact: true });
    await expect(table).toBeVisible();
    expect(Object.keys((await inspect(page)).panes)).toHaveLength(2);
    await page.keyboard.press("Escape");
    await expect(table).toHaveCount(0);
    expect(Object.keys((await inspect(page)).panes)).toHaveLength(1);
  });
});

test.describe("RBAC views", () => {
  test("namespace completion scopes grants and grep highlights phrases and links", async ({ page }) => {
    await openTape(page, "rel-serviceaccounts", 1);
    await page.keyboard.press("ControlOrMeta+Enter");
    await page.getByRole("menuitem", { name: "RBAC permissions…", exact: true }).click();
    const table = page.getByRole("table", { name: "RBAC grants", exact: true });
    await expect(table.getByRole("row")).toHaveCount(5);
    const scope = page.getByRole("combobox", { name: "binding namespace", exact: true });
    await scope.fill("pr");
    await expect(page.getByRole("listbox", { name: "binding namespace suggestions" }).getByRole("option").first()).toHaveText("prod");
    await page.keyboard.press("Tab");
    await expect(scope).toHaveValue("prod");
    await expect(scope).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(table.getByRole("row")).toHaveCount(4); // cluster grants remain, shop's binding is excluded
    await scope.focus();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("listbox", { name: "binding namespace suggestions" }).getByRole("option").first()).toContainText("all namespaces");
    await page.keyboard.press("Enter");
    await expect(scope).toHaveValue("");
    await expect(table.getByRole("row")).toHaveCount(5);
    await page.keyboard.press("/");
    const grep = page.getByRole("textbox", { name: "filter", exact: true });
    await grep.fill('^core "configmaps get" !public-config');
    await page.keyboard.press("Enter");
    await expect(table.getByRole("row")).toHaveCount(2);
    await expect(table.locator("mark")).toHaveText(["core", "configmaps", "get"]);
    await grep.fill("pods/log audit-reader");
    await page.keyboard.press("Enter");
    await expect(table.getByRole("row")).toHaveCount(2);
    await expect(table.locator("mark")).toHaveText(["pods/log", "audit-reader", "audit-reader"]);
    await grep.fill("!public-config");
    await page.keyboard.press("Enter");
    await expect(table.getByRole("row")).toHaveCount(4);
    await expect(table.locator("mark")).toHaveCount(0);
    // Tab between adjacent filters keeps keyboard focus in the fields.
    await grep.focus();
    await page.keyboard.press("Tab");
    await expect(scope).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(grep).toBeFocused();
  });

  test("h and the checkbox hide cluster-wide grants and preserve the filter through navigation", async ({ page }, testInfo) => {
    await openTape(page, "rel-serviceaccounts", 1);
    await page.keyboard.press("ControlOrMeta+Enter");
    await page.getByRole("menuitem", { name: "RBAC permissions…", exact: true }).click();
    const region = page.getByRole("region", { name: "RBAC permissions", exact: true });
    const table = page.getByRole("table", { name: "RBAC grants", exact: true });
    const hide = page.getByRole("checkbox", { name: "hide cluster-wide", exact: true });
    const namespace = page.getByRole("combobox", { name: "binding namespace", exact: true });
    await expect(table.getByRole("row")).toHaveCount(5);
    await expect(namespace).toHaveAttribute("placeholder", "⇥ namespace");
    await expect(hide).not.toBeChecked();
    await page.keyboard.press("h");
    await expect(hide).toBeChecked();
    await expect(table.getByRole("row")).toHaveCount(2);
    await expect(table).toContainText("RoleBinding shop/gizmo-reader");
    await expect(table).not.toContainText("ClusterRoleBinding");
    await page.screenshot({ path: testInfo.outputPath("rbac-filters.png") });
    await page.setViewportSize({ width: 700, height: 800 });
    await page.screenshot({ path: testInfo.outputPath("rbac-filters-narrow.png") });
    await page.setViewportSize({ width: 1400, height: 800 });
    await page.keyboard.press("Enter");
    await expect(page.getByRole("region", { name: "object detail" }).locator(".view-lines")).toContainText("gizmo-reader");
    await page.keyboard.press("Escape");
    await expect(hide).toBeChecked();
    await expect(table.getByRole("row")).toHaveCount(2);
    await page.keyboard.press("t");
    await expect(page.getByRole("tree", { name: "relationship tree", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(hide).toBeChecked();
    await expect(table.getByRole("row")).toHaveCount(2);
    await namespace.fill("prod");
    await page.keyboard.press("Enter");
    await expect(table.getByRole("row")).toHaveCount(1);
    await expect(region).toContainText("No matching grants");
    await hide.uncheck();
    await expect(region).toBeFocused();
    await expect(table.getByRole("row")).toHaveCount(4); // only cluster grants in this namespace
    await hide.check();
    await expect(region).toBeFocused();
    await expect(table.getByRole("row")).toHaveCount(1);
    await page.keyboard.press("h");
    await expect(hide).not.toBeChecked();
    await expect(table.getByRole("row")).toHaveCount(4);
  });

  test("pod navigation actions are grouped and RBAC follows its single service account", async ({ page }, testInfo) => {
    await openTape(page, "rel-pods", 6);
    const index = (await focused(page)).rows.findIndex((r) => r.key === "rp-gizmo-0");
    await page.keyboard.press("g");
    for (let i = 0; i < index; i++) await page.keyboard.press("j");
    await page.keyboard.press("ControlOrMeta+Enter");
    const menu = page.getByRole("menu", { name: "actions for gizmo-0", exact: true });
    await expect(menu.getByRole("separator")).toHaveCount(4);
    await expect(menu.getByRole("menuitem", { name: /^relationship tree…/ })).toBeVisible();
    await menu.getByRole("menuitem", { name: /^RBAC permissions…/ }).click();
    const grants = page.getByRole("table", { name: "RBAC grants", exact: true });
    await expect(grants.getByRole("row")).toHaveCount(5);
    const podDetails = page.getByText("Pod gizmo-0 · Grants for", { exact: false });
    await expect(podDetails).toContainText("ServiceAccount shop/gizmo");
    await expect(page.getByText("· the pod’s account, shared by all containers.", { exact: false })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("pod-rbac.png") });
    await expect(page.getByRole("button", { name: "Root YAML", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Relationship tree", exact: true })).toHaveCount(0);
    await page.keyboard.press("Shift+y");
    const yaml = page.getByRole("region", { name: "object detail" }).locator(".view-lines");
    await expect(yaml).toContainText("kind: Pod");
    await expect(yaml).toContainText("serviceAccountName: gizmo");
    await page.keyboard.press("Escape");
    await page.keyboard.press("t");
    const tree = page.getByRole("tree", { name: "relationship tree", exact: true });
    await expect(tree.getByRole("treeitem").first()).toContainText("pod gizmo-0");
    await page.keyboard.press("Escape");
    await expect(podDetails).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(grants).toHaveCount(0);
    expect((await focused(page)).rows[(await focused(page)).selected]!.key).toBe("rp-gizmo-0");
  });

  test("service-account grants show provenance, filter and open YAML with history and splits", async ({ page }, testInfo) => {
    await openTape(page, "rel-serviceaccounts", 1);
    await page.keyboard.press("ControlOrMeta+Enter");
    await page.getByRole("menuitem", { name: "RBAC permissions…", exact: true }).click();
    const region = page.getByRole("region", { name: "RBAC permissions", exact: true });
    const table = page.getByRole("table", { name: "RBAC grants", exact: true });
    await expect(table.getByRole("row")).toHaveCount(5);
    await expect(table).toContainText("pods/log");
    await expect(table).toContainText("public-config");
    await expect(table).toContainText("system:serviceaccounts:shop");
    await expect(table).toContainText("shop (namespaced requests only)");
    await page.screenshot({ path: testInfo.outputPath("rbac-permissions.png") });
    await page.keyboard.press("/");
    await page.getByRole("textbox", { name: "filter", exact: true }).fill("pods/log");
    await page.keyboard.press("Enter");
    await expect(table.getByRole("row")).toHaveCount(2);
    await table.getByRole("button", { name: "ClusterRole audit-reader", exact: true }).click({ modifiers: ["Shift"] });
    await expect(page.getByRole("region", { name: "object detail" }).locator(".view-lines")).toContainText("audit-reader");
    await expect(table).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(region).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("region", { name: "object detail" }).locator(".view-lines")).toContainText("audit-readers");
    await page.keyboard.press("Escape");
    await expect(table.getByRole("row")).toHaveCount(2);
    await page.keyboard.press("ControlOrMeta+r");
    await expect(region).not.toHaveAttribute("aria-busy", "true");
    await expect(table.getByRole("row")).toHaveCount(2);
  });

  test("relationship tree navigation restores RBAC filters and selection with back and forward", async ({ page }) => {
    await openTape(page, "rel-serviceaccounts", 1);
    await page.keyboard.press("ControlOrMeta+Enter");
    await page.getByRole("menuitem", { name: "RBAC permissions…", exact: true }).click();
    const region = page.getByRole("region", { name: "RBAC permissions", exact: true });
    const table = page.getByRole("table", { name: "RBAC grants", exact: true });
    const tree = page.getByRole("tree", { name: "relationship tree", exact: true });
    const namespace = page.getByRole("combobox", { name: "binding namespace", exact: true });
    const grep = page.getByRole("textbox", { name: "filter", exact: true });
    await expect(table.getByRole("row")).toHaveCount(5);
    await namespace.fill("prod");
    await page.keyboard.press("Enter");
    await expect(table.getByRole("row")).toHaveCount(4);
    await page.keyboard.press("/");
    await grep.fill("core");
    await page.keyboard.press("Enter");
    await expect(table.getByRole("row")).toHaveCount(3);
    await page.keyboard.press("ArrowDown");
    await expect(table.getByRole("row").nth(2)).toHaveAttribute("data-selected", "true");
    const selected = await table.locator('[data-selected="true"]').innerText();
    for (const back of ["Escape", "ControlOrMeta+ArrowLeft"]) {
      await page.keyboard.press("t");
      await expect(tree).toBeVisible();
      await page.keyboard.press(back);
      await expect(region).toBeFocused();
      await expect(namespace).toHaveValue("prod");
      await expect(grep).toHaveValue("core");
      await expect(table.getByRole("row")).toHaveCount(3);
      await expect(table.locator('[data-selected="true"]')).toHaveText(selected, { useInnerText: true });
      await page.keyboard.press("ControlOrMeta+ArrowRight");
      await expect(tree).toBeVisible();
      await page.keyboard.press(back);
      await expect(region).toBeFocused();
    }
    await page.keyboard.press("Escape");
    await expect(region).toHaveCount(0);
    expect((await focused(page)).rows[0]!.key).toBe("rsa-gizmo");
  });

  test("YAML shortcuts and modifier clicks open new tabs and preserve the RBAC view", async ({ page }) => {
    await openTape(page, "rel-serviceaccounts", 1);
    await page.keyboard.press("ControlOrMeta+Enter");
    await page.getByRole("menuitem", { name: "RBAC permissions…", exact: true }).click();
    const region = page.getByRole("region", { name: "RBAC permissions", exact: true });
    const table = page.getByRole("table", { name: "RBAC grants", exact: true });
    const grep = page.getByRole("textbox", { name: "filter", exact: true });
    const yaml = page.getByRole("region", { name: "object detail" }).locator(".view-lines");
    await expect(table.getByRole("row")).toHaveCount(5);
    await page.keyboard.press("/");
    await grep.fill("pods/log");
    await page.keyboard.press("Enter");
    await expect(table.getByRole("row")).toHaveCount(2);
    const selected = await table.locator('[data-selected="true"]').innerText();
    const targets = [
      { open: () => page.keyboard.press("ControlOrMeta+Enter"), kind: "ClusterRoleBinding", name: "audit-readers" },
      { open: () => table.getByRole("button", { name: "ClusterRole audit-reader", exact: true }).click({ modifiers: ["ControlOrMeta"] }), kind: "ClusterRole", name: "audit-reader" },
      { open: () => table.getByRole("button", { name: "ClusterRoleBinding audit-readers", exact: true }).click({ modifiers: ["ControlOrMeta"] }), kind: "ClusterRoleBinding", name: "audit-readers" },
      { open: () => table.getByRole("cell", { name: "pods/log", exact: true }).click({ modifiers: ["ControlOrMeta"] }), kind: "ClusterRoleBinding", name: "audit-readers" },
      { open: () => page.keyboard.press("ControlOrMeta+y"), kind: "ServiceAccount", name: "gizmo" },
    ];
    for (const target of targets) {
      await target.open();
      await expect.poll(async () => (await inspect(page)).tabs.length).toBe(2);
      await expect(yaml).toContainText("kind: " + target.kind);
      await expect(yaml).toContainText("name: " + target.name);
      await page.keyboard.press("ControlOrMeta+w");
      await expect(region).toBeFocused();
      await expect(grep).toHaveValue("pods/log");
      await expect(table.getByRole("row")).toHaveCount(2);
      await expect(table.locator('[data-selected="true"]')).toHaveText(selected, { useInnerText: true });
    }
    // Root actions stay available even when grep leaves no selected grant.
    await page.keyboard.press("/");
    await grep.fill("no-such-grant");
    await page.keyboard.press("Enter");
    await expect(table.getByRole("row")).toHaveCount(1);
    await page.keyboard.press("y");
    await expect(yaml).toContainText("kind: ServiceAccount");
    await page.keyboard.press("Escape");
    await expect(table.getByRole("row")).toHaveCount(1);
    await page.keyboard.press("t");
    await expect(page.getByRole("tree", { name: "relationship tree", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "RBAC permissions…", exact: true }).click();
    await expect(grep).toHaveValue("no-such-grant");
  });

  test("granted-to opens in a split, follows service accounts and returns to the relationship tree", async ({ page }) => {
    await openTape(page, "rel-roles", 1);
    await page.keyboard.press("ControlOrMeta+Enter");
    await page.getByRole("menuitem", { name: /^RBAC granted to…/ }).click({ modifiers: ["Shift"] });
    const subjects = page.getByRole("table", { name: "RBAC subjects", exact: true });
    await expect(subjects.getByRole("row")).toHaveCount(4);
    await expect(subjects).toContainText("User alice");
    await expect(subjects).toContainText("ServiceAccount tools/ci");
    await expect(page.getByRole("table", { name: "role rules", exact: true })).toContainText("configmaps");
    await expect.poll(async () => Object.keys((await inspect(page)).panes).length).toBe(2);
    await page.keyboard.press("/");
    await page.locator(`section[data-pane="${(await inspect(page)).focusedPane}"]`).getByRole("textbox", { name: "filter", exact: true }).fill("^ServiceAccount");
    await page.keyboard.press("Enter");
    await expect(subjects.getByRole("row")).toHaveCount(3);
    await expect(subjects.locator("mark")).toHaveText(["ServiceAccount", "ServiceAccount"]);
    await subjects.getByRole("button", { name: "ServiceAccount shop/gizmo", exact: true }).click({ modifiers: ["ControlOrMeta"] });
    await expect.poll(async () => (await inspect(page)).tabs.length).toBe(2);
    await expect(page.getByRole("table", { name: "RBAC grants", exact: true }).getByRole("row")).toHaveCount(5);
    await page.keyboard.press("ControlOrMeta+w");
    await expect(subjects.getByRole("row")).toHaveCount(3);
    await subjects.getByRole("button", { name: "ServiceAccount shop/gizmo", exact: true }).click();
    await expect(page.getByRole("table", { name: "RBAC grants", exact: true }).getByRole("row")).toHaveCount(5);
    await page.keyboard.press("Escape");
    await expect(subjects).toBeVisible();
    await page.keyboard.press("t");
    const tree = page.getByRole("tree", { name: "relationship tree", exact: true });
    await expect(tree).toBeVisible();
    await page.getByRole("button", { name: "RBAC granted to…", exact: true }).click();
    await expect(subjects).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(tree).toBeVisible();
    await page.keyboard.press("ControlOrMeta+ArrowLeft");
    await expect(subjects.getByRole("row")).toHaveCount(3);
  });

  test("aggregated role rules preserve URL restrictions and namespace filtering keeps cluster grants", async ({ page }) => {
    await openTape(page, "rbac-clusterroles", 1);
    await page.keyboard.press("ControlOrMeta+Enter");
    await page.getByRole("menuitem", { name: "RBAC granted to…", exact: true }).click();
    const subjects = page.getByRole("table", { name: "RBAC subjects", exact: true });
    await expect(subjects.getByRole("row")).toHaveCount(4);
    await expect(page.getByRole("table", { name: "role rules", exact: true })).toContainText("URL: /healthz, /healthz/*");
    await expect(page.getByRole("region", { name: "RBAC granted to", exact: true })).toContainText("aggregated");
    const scope = page.getByRole("combobox", { name: "binding namespace", exact: true });
    await scope.focus();
    await scope.pressSequentially("jobs"); // j must type, not move the hidden table cursor
    await expect(scope).toHaveValue("jobs");
    await page.keyboard.press("Enter");
    await expect(subjects.getByRole("row")).toHaveCount(4);
    await expect(subjects).toContainText("Cluster + all namespaces");
    await page.keyboard.press("h");
    await expect(page.getByRole("checkbox", { name: "hide cluster-wide", exact: true })).toBeChecked();
    await expect(subjects.getByRole("row")).toHaveCount(1);
    await expect(page.getByRole("table", { name: "role rules", exact: true })).toContainText("URL: /healthz, /healthz/*");
    await page.keyboard.press("h");
    await expect(subjects.getByRole("row")).toHaveCount(4);
  });

  test("incomplete results never claim no access and a refresh can recover", async ({ page }) => {
    let incomplete = true;
    await page.routeWebSocket(/\/kw-ws$/, (ws) => {
      const server = ws.connectToServer();
      const requests = new Set<number>();
      ws.onMessage((m) => {
        const msg = JSON.parse(String(m));
        if (msg.method === "RBAC") requests.add(msg.id);
        server.send(m);
      });
      server.onMessage((m) => {
        const msg = JSON.parse(String(m));
        if (requests.delete(msg.id) && incomplete && msg.result) {
          msg.result.grants = [];
          msg.result.issues = ["RoleBindings: forbidden in all namespaces"];
          return ws.send(JSON.stringify(msg));
        }
        ws.send(m);
      });
    });
    await openTape(page, "rel-serviceaccounts", 1);
    await page.keyboard.press("ControlOrMeta+Enter");
    await page.getByRole("menuitem", { name: "RBAC permissions…", exact: true }).click();
    await expect(page.getByText("Incomplete results · 1 issue", { exact: true })).toBeVisible();
    await expect(page.getByRole("region", { name: "RBAC permissions", exact: true })).toContainText("No grants found in the available data; results are incomplete.");
    incomplete = false;
    await page.keyboard.press("ControlOrMeta+r");
    await expect(page.getByRole("table", { name: "RBAC grants", exact: true }).getByRole("row")).toHaveCount(5);
    await expect(page.getByText("Incomplete results · 1 issue", { exact: true })).toHaveCount(0);
  });
});
