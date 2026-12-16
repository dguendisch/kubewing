import { create } from "zustand";
import { setUI, useUI } from "../store/store";
import * as S from "../store/state";
import type { Rect } from "../store/layout";
import { canDetachGroup, canDetachTab, detachGroup, detachTab, sendGroup, sendTab } from "../store/transfer";
import { SIDE_TOP, TAB_BAR, tabsPosition, useSideWidth } from "../store/tabbar";
import { otherWindows, useWindows } from "../store/window";
import { tabTitle } from "./tabTitle";
import { windowDrag, type WindowDrag } from "./windowDrag";

/**
 * Moving tabs and groups by dragging them in the tab bar: past a few pixels
 * a press on a tab (or a group) becomes a drag. The bar stays as it is
 * meanwhile: the dragged one dims, its title follows the pointer, and a
 * marker shows where a release puts it, a line where it goes in or an
 * outline around what it joins. Esc cancels. A press that doesn't move
 * stays a click (and a double-click names it).
 *
 * The first and last fifth of a tab put the dragged tab before or after it;
 * its middle drops it onto the tab, a new group of the two. A tab in a group
 * has no middle (groups don't nest): its halves put the dragged tab before
 * or after it, in the group. Onto a group's chip or
 * header: into the group. A group moves as a whole, among the bar's
 * top-level entries.
 *
 * Other windows take tabs and groups too (Chrome): dragged over another
 * window, that window shows where it would go in its tab bar, and a release
 * moves it there with all its panes (store/transfer.ts). Released outside
 * every window, it gets a window of its own there.
 */
export const useTabDrag = create<{ tab?: string; group?: string; title?: string; x?: number; y?: number; drop?: TabDrop; away?: boolean; outside?: boolean }>(() => ({}));

/** Pixels the pointer moves before a press on a tab becomes a drag (as for a pane's grip). */
const THRESHOLD = 4;
/** How far above or below the top bar (beside the side bar) a drag still counts as over it. */
const NEAR = 24;

type Box = { left: number; right: number; top: number; bottom: number };

const boxOf = (el: Element | null | undefined): Box | undefined => {
  const r = el?.getBoundingClientRect();
  return r ? { left: r.left, right: r.right, top: r.top, bottom: r.bottom } : undefined;
};
const inside = (b: Box, x: number, y: number) => x >= b.left && x < b.right && y >= b.top && y < b.bottom;

const sideBar = () => document.querySelector<HTMLElement>("[data-tabbar=side]");
const topBar = () => document.querySelector<HTMLElement>("[data-tabbar=top]");
const rowTwo = () => document.querySelector<HTMLElement>("[data-tabbar=top] [data-row='2']");

/**
 * Where a dragged group belongs for a pointer at (x, y), given the other entries' boxes in order:
 * in the row the pointer is in (the nearest one, above or below the bar), before the first entry
 * whose middle lies right of it, else after that row's last one.
 */
export function dropIndex(boxes: Box[], x: number, y: number): number {
  if (!boxes.length) return 0;
  const dist = (b: Box) => (y < b.top ? b.top - y : y > b.bottom ? y - b.bottom : 0);
  const d = Math.min(...boxes.map(dist));
  const row = boxes.map((b, i) => ({ b, i })).filter(({ b }) => dist(b) === d);
  const hit = row.find(({ b }) => x < (b.left + b.right) / 2);
  return hit ? hit.i : row[row.length - 1]!.i + 1;
}

/** The same down a column (the side bar): before the nearest box if above its middle, else after it. */
export function dropIndexY(boxes: Box[], y: number): number {
  if (!boxes.length) return 0;
  const dist = (b: Box) => (y < b.top ? b.top - y : y > b.bottom ? y - b.bottom : 0);
  let i = 0;
  for (let k = 1; k < boxes.length; k++) if (dist(boxes[k]!) < dist(boxes[i]!)) i = k;
  return y < (boxes[i]!.top + boxes[i]!.bottom) / 2 ? i : i + 1;
}

export type Zone = "before" | "on" | "after";

/** Where along a tab (from its start, of its size) the pointer is: its first and last fifth are before and after it, the middle 60% onto it. */
export const zoneOf = (pos: number, size: number): Zone => (pos < size * 0.2 ? "before" : pos > size * 0.8 ? "after" : "on");

/**
 * What in the bar a dragged tab can go to, by indexes among the other tabs:
 * a tab, a group (its chip; header: the side bar's row above its tabs), or
 * one of the side bar's "new tab" rows (a group's last place; the last row:
 * the end, in no group).
 */
export type BarItem = { tab: number; id: string; group?: string } | { group: string; first: number; last: number; header?: boolean } | { end: number; group?: string };

/**
 * Where a tab dropped at `zone` of `item` goes. Before or after a tab:
 * there, in the tab's group; onto it: a new group of the two (tabDropAt
 * never drops onto a grouped tab; if it did: into its group right after it). Before a group: before it; onto
 * it: last in it; after it: after it (below a side bar header: first in it).
 */
export function dropFor(item: BarItem, zone: Zone): S.TabTarget {
  if ("end" in item) return item.group ? { at: item.end, group: item.group } : { at: item.end };
  if ("tab" in item) {
    if (zone === "on") return item.group ? { at: item.tab + 1, group: item.group } : { at: item.tab + 1, pair: item.id };
    const at = zone === "before" ? item.tab : item.tab + 1;
    return item.group ? { at, group: item.group } : { at };
  }
  if (zone === "before") return { at: item.first };
  if (zone === "on") return { at: item.last + 1, group: item.group };
  return item.header ? { at: item.first, group: item.group } : { at: item.last + 1 };
}

/** Where a drag would drop: the target, and what shows it (a line where it goes in, or an outline around what it joins, with a hint). */
export interface TabDrop {
  target: S.TabTarget;
  /** A group's drag: the place among the other entries. */
  entry?: number;
  line?: Rect;
  box?: Rect;
  hint?: string;
}

interface Spot {
  box: Box;
  item: BarItem;
}

/** The other tabs (without the dragged one) and where each is among them. */
function others(s: S.UIState, without: string | undefined) {
  const rest = s.tabs.filter((t) => t.id !== without);
  return { rest, index: new Map(rest.map((t, i) => [t.id, i])) };
}

/** The side bar's rows as laid out now, the dragged tab's apart (own). */
function sideSpots(s: S.UIState, without: string | undefined): { spots: Spot[]; own?: Box } {
  const { rest, index } = others(s, without);
  const spots: Spot[] = [];
  let own: Box | undefined;
  for (const el of document.querySelectorAll<HTMLElement>("[data-tabbar=side] [data-tab], [data-tabbar=side] [data-group], [data-tabbar=side] [data-new-tab]")) {
    const box = boxOf(el)!;
    const { tab, group, newTab } = el.dataset;
    if (newTab) {
      // a group's: last in it (the dragged tab's own group, if it's its only tab: it's in it already)
      const r = S.groupRange(rest, newTab);
      if (r) spots.push({ box, item: { end: r.last + 1, group: newTab } });
    } else if (newTab !== undefined) spots.push({ box, item: { end: rest.length } });
    else if (tab && tab === without) own = box;
    else if (tab && index.has(tab)) spots.push({ box, item: { tab: index.get(tab)!, id: tab, group: rest[index.get(tab)!]!.group } });
    else if (group) {
      const r = S.groupRange(rest, group);
      // the dragged tab's own group, if it's its only tab: it's in it already
      if (r) spots.push({ box, item: { group, ...r, header: true } });
      else own = box;
    }
  }
  return { spots, own };
}

/** The top bar's row the pointer is in, as laid out now: the first row's tabs, chips and + (the end), or the shown group's tabs. */
function topSpots(s: S.UIState, without: string | undefined, y: number): { spots: Spot[]; own?: Box } {
  const { rest, index } = others(s, without);
  const two = rowTwo();
  const spots: Spot[] = [];
  let own: Box | undefined;
  const tabSpot = (el: HTMLElement, box: Box) => {
    const id = el.dataset.tab!;
    if (id === without) own = box;
    else if (index.has(id)) spots.push({ box, item: { tab: index.get(id)!, id, group: rest[index.get(id)!]!.group } });
  };
  if (two && y >= boxOf(two)!.top) {
    for (const el of two.querySelectorAll<HTMLElement>("[data-tab]")) tabSpot(el, boxOf(el)!);
    return { spots, own };
  }
  for (const el of document.querySelectorAll<HTMLElement>("[data-tabbar=top] [data-row='1'] > [data-entry]")) {
    const box = boxOf(el)!;
    const g = el.dataset.groupItem;
    if (!g) {
      const t = el.querySelector<HTMLElement>("[data-tab]");
      if (t) tabSpot(t, box);
      continue;
    }
    const r = S.groupRange(rest, g);
    if (r) spots.push({ box, item: { group: g, ...r } });
    else own = box;
  }
  // the row's +: the end, in no group (as the side bar's last row); with the dragged tab alone in the bar's only group, the one place out of it
  const plus = boxOf(document.querySelector('[data-tabbar=top] [data-row="1"] > [data-new-tab=""]'));
  if (plus) spots.push({ box: plus, item: { end: rest.length } });
  return { spots, own };
}

/** The spot under or nearest the pointer: the nearest row first (wrapped tabs), then along it; down the side bar, the nearest row. */
function nearest(spots: Spot[], x: number, y: number, vertical: boolean): Spot | undefined {
  const dy = (b: Box) => (y < b.top ? b.top - y : y > b.bottom ? y - b.bottom : 0);
  const dx = (b: Box) => (x < b.left ? b.left - x : x > b.right ? x - b.right : 0);
  const best = (l: Spot[], d: (b: Box) => number) => l.reduce<Spot | undefined>((a, b) => (!a || d(b.box) < d(a.box) ? b : a), undefined);
  if (vertical) return best(spots, dy);
  const d = Math.min(...spots.map((sp) => dy(sp.box)));
  return best(spots.filter((sp) => dy(sp.box) === d), dx);
}

const rect = (b: Box): Rect => ({ x: b.left, y: b.top, w: b.right - b.left, h: b.bottom - b.top });
/** A line across a side bar row at y (in a group: indented). */
const hline = (b: Box, y: number, indent = 0): Rect => ({ x: b.left + indent, y: y - 1, w: b.right - b.left - indent, h: 2 });
/** A line down a top bar entry at x. */
const vline = (b: Box, x: number): Rect => ({ x: x - 1, y: b.top, w: 2, h: b.bottom - b.top });

/** Whether (x, y) is over the bar (near it, for the top bar's rows), so a drop goes somewhere in it. */
function overBar(x: number, y: number): boolean {
  const side = boxOf(sideBar());
  if (side) return x >= side.left && x < side.right + NEAR && y >= side.top && y < side.bottom;
  const top = boxOf(topBar());
  return !!top && x >= top.left && x < top.right && y >= top.top - NEAR && y < top.bottom + NEAR;
}

/** Off the bar, a tab from another window goes last: a line after the last entry. */
function endDrop(s: S.UIState): TabDrop {
  const target = { at: s.tabs.length };
  if (sideBar()) {
    const end = boxOf(sideBar()!.querySelector('[data-new-tab=""]'));
    return { target, line: end ? hline(end, end.top) : undefined };
  }
  const last = rowOneBoxes().at(-1);
  return { target, line: last ? vline(last, last.right) : undefined };
}

/**
 * Where a tab dragged to (x, y) would go. without: the dragged tab, if it's
 * from here (over it: nowhere); remote: from another window (off the bar:
 * last, else nowhere).
 */
function tabDropAt(s: S.UIState, x: number, y: number, without?: string, remote = false): TabDrop | undefined {
  if (!overBar(x, y)) return remote ? endDrop(s) : undefined;
  const vertical = !!sideBar();
  const { spots, own } = vertical ? sideSpots(s, without) : topSpots(s, without, y);
  if (own && inside(own, x, y)) return undefined;
  const spot = nearest(spots, x, y, vertical);
  // nothing else there (the dragged tab alone in its row): nowhere to go
  if (!spot) return remote ? endDrop(s) : undefined;
  const b = spot.box;
  const pos = vertical ? y - b.top : x - b.left;
  const size = vertical ? b.bottom - b.top : b.right - b.left;
  // a tab in a group is no target to drop onto (groups don't nest): its halves are before and after it
  const zone = "tab" in spot.item && spot.item.group ? (pos < size / 2 ? "before" : "after") : zoneOf(pos, size);
  const target = dropFor(spot.item, zone);
  if (zone === "on" && !("end" in spot.item)) {
    const g = target.group ? s.groups?.[target.group] : undefined;
    return { target, box: rect(b), hint: target.pair ? "＋ new group" : `→ ${g?.name ?? "the group"}` };
  }
  if (!vertical) return { target, line: vline(b, zone === "before" || "end" in spot.item ? b.left : b.right) };
  const top = "end" in spot.item || zone === "before";
  return { target, line: hline(b, top ? b.top : b.bottom, target.group ? 16 : 0) };
}

/** The boxes of the side bar's top-level entries (a group's: its header and tabs) in `tabs`' order. */
const sideEntryBoxes = (tabs: S.Tab[]): Box[] =>
  S.tabEntries(tabs).map((e) => {
    const sel = "tab" in e ? `[data-tab="${CSS.escape(tabs[e.tab]!.id)}"]` : `[data-group-box="${CSS.escape(e.group)}"]`;
    return boxOf(sideBar()?.querySelector(sel)) ?? { left: 0, right: 0, top: Infinity, bottom: Infinity };
  });

/** The top bar's first row: the boxes of its entries but the group `without`. */
function rowOneBoxes(without?: string): Box[] {
  return [...document.querySelectorAll<HTMLElement>("[data-tabbar=top] [data-row='1'] > [data-entry]")].filter((el) => !without || el.dataset.groupItem !== without).map((el) => boxOf(el)!);
}

/** Where a group dragged to (x, y) would go: between the other top-level entries. without, remote: as for tabDropAt. */
function groupDropAt(s: S.UIState, x: number, y: number, without?: string, remote = false): TabDrop | undefined {
  if (!overBar(x, y)) return remote ? endDrop(s) : undefined;
  const rest = without ? s.tabs.filter((t) => t.group !== without) : s.tabs;
  const side = sideBar();
  const own = without ? boxOf(document.querySelector(side ? `[data-tabbar=side] [data-group-box="${CSS.escape(without)}"]` : `[data-tabbar=top] [data-group-item="${CSS.escape(without)}"]`)) : undefined;
  if (own && inside(own, x, y)) return undefined;
  const boxes = side ? sideEntryBoxes(rest) : rowOneBoxes(without);
  const k = side ? dropIndexY(boxes, y) : dropIndex(boxes, x, y);
  const b = boxes[k] ?? boxes[boxes.length - 1];
  const line = !b ? undefined : side ? hline(b, boxes[k] ? b.top : b.bottom) : vline(b, boxes[k] ? b.left : b.right);
  return { target: { at: S.entryStart(rest, k) }, entry: k, line };
}

/**
 * A tab (or a group) from another window over this one at (x, y): over the
 * tab bar, the place the pointer is at, as when dragged here; anywhere else,
 * after the last one. rect: a marker in the bar where it would go.
 */
export function tabTargetAt(x: number, y: number, what: "tab" | "group" = "tab"): { target: S.TabTarget; rect?: Rect } {
  const s = useUI.getState();
  const d = what === "group" ? groupDropAt(s, x, y, undefined, true) : tabDropAt(s, x, y, undefined, true);
  return { target: d?.target ?? { at: s.tabs.length }, rect: d?.box ?? d?.line };
}

/** Starts following a press on a tab; window listeners take over until it's released. */
export function startTabDrag(tabId: string, down: PointerEvent) {
  startDrag({ tab: tabId }, down);
}

/** Starts following a press on a group (its chip or header): the group moves with all its tabs. */
export function startGroupDrag(groupId: string, down: PointerEvent) {
  startDrag({ group: groupId }, down);
}

function startDrag(what: { tab: string } | { group: string }, down: PointerEvent) {
  let dragging = false;
  const cursor = document.body.style.cursor;
  const elsewhere = () => otherWindows(useWindows.getState().names).length > 0;
  // out of every window: a window of its own, unless it's already one, or it's all there is
  const detachable = () => {
    const s = useUI.getState();
    return "tab" in what
      ? canDetachTab(s, what.tab) && (s.tabs.length > 1 || elsewhere())
      : canDetachGroup(s, what.group) && (s.tabs.some((t) => t.group !== what.group) || elsewhere());
  };
  let outside: { sx: number; sy: number } | undefined;
  const s0 = useUI.getState();
  const title = (() => {
    if ("tab" in what) {
      const t = s0.tabs.find((x) => x.id === what.tab);
      return tabTitle(t, t && s0.panes[t.focused]);
    }
    const t = s0.tabs[S.groupTab(s0, what.group)];
    return s0.groups?.[what.group]?.name ?? tabTitle(t, t && s0.panes[t.focused]);
  })();
  const dropHere = (e: PointerEvent) => {
    const s = useUI.getState();
    return "tab" in what ? tabDropAt(s, e.clientX, e.clientY, what.tab) : groupDropAt(s, e.clientX, e.clientY, what.group);
  };
  // leaving the window, what leaves is shown (dimmed, saying where it goes)
  let left = false;
  const showLeaving = () =>
    setUI((s) => {
      const i = "tab" in what ? s.tabs.findIndex((t) => t.id === what.tab) : S.groupTab(s, what.group);
      return i >= 0 && i !== s.activeTab ? { ...s, activeTab: i, overlay: undefined, focus: "table" } : s;
    });
  // across windows: only once the press is a drag (a click asks nothing)
  let across: WindowDrag<S.TabTarget> | undefined;
  const follow = () =>
    windowDrag<S.TabTarget>("tab" in what ? "tab" : "group", title, (e, w) => {
      outside = w.in === "outside" && detachable() ? { sx: w.sx, sy: w.sy } : undefined;
      if (w.in !== "here" && !left) {
        left = true;
        showLeaving();
      }
      useTabDrag.setState({ x: e.clientX, y: e.clientY, drop: w.in === "here" ? dropHere(e) : undefined, away: w.in === "other" || undefined, outside: !!outside || undefined });
    });

  const move = (e: PointerEvent) => {
    if (!dragging) {
      if (Math.abs(e.clientX - down.clientX) < THRESHOLD && Math.abs(e.clientY - down.clientY) < THRESHOLD) return;
      dragging = true;
      document.body.style.cursor = "grabbing";
      useTabDrag.setState({ ...what, title });
      across = follow();
    }
    across!.move(e);
  };
  // where it was grabbed: a new window opens with its tab bar under the pointer, about where it was grabbed
  const grab = (() => {
    const sel = "tab" in what ? `[data-tab="${CSS.escape(what.tab)}"]` : `[data-group="${CSS.escape(what.group)}"]`;
    const r = document.querySelector(`[data-tabbar] ${sel}`)?.getBoundingClientRect();
    if (tabsPosition() === "left") {
      const w = useSideWidth.getState().width;
      return r ? { x: Math.min(down.clientX - r.left + 6, w - 10), y: SIDE_TOP + Math.min(down.clientY - r.top, r.height) } : { x: w / 2, y: SIDE_TOP + 12 };
    }
    return r ? { x: Math.min(down.clientX - r.left + 80, 200), y: Math.min(down.clientY - r.top, TAB_BAR) } : { x: 80, y: TAB_BAR / 2 };
  })();
  const end = async (keep: boolean) => {
    window.removeEventListener("pointermove", move, true);
    window.removeEventListener("pointerup", up, true);
    window.removeEventListener("pointercancel", cancel, true);
    window.removeEventListener("keydown", key, true);
    if (!dragging || !across) return;
    document.body.style.cursor = cursor;
    const { away, drop } = useTabDrag.getState();
    useTabDrag.setState({ tab: undefined, group: undefined, title: undefined, x: undefined, y: undefined, drop: undefined, away: undefined, outside: undefined });
    if (!keep) return across.cancel();
    if (outside) {
      across.cancel();
      const at = { x: outside.sx - grab.x, y: outside.sy - grab.y };
      return "tab" in what ? detachTab(what.tab, at) : detachGroup(what.group, at);
    }
    if (away) {
      // the window under the pointer says where it goes (its last answer may still be on the way)
      const d = await across.drop();
      if (d?.target) await ("tab" in what ? sendTab(what.tab, d.window, d.target) : sendGroup(what.group, d.window, d.target.at));
      return;
    }
    across.cancel();
    if (!drop) return;
    if ("tab" in what) setUI((s) => S.dropTab(s, what.tab, drop.target));
    else if (drop.entry !== undefined) setUI((s) => S.moveEntry(s, what, drop.entry!));
  };
  const up = () => void end(true);
  const cancel = () => void end(false);
  const key = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    void end(false);
  };
  window.addEventListener("pointermove", move, true);
  window.addEventListener("pointerup", up, true);
  window.addEventListener("pointercancel", cancel, true);
  window.addEventListener("keydown", key, true);
}

/**
 * While a tab (or a group) is dragged: where a release puts it (a line, or
 * an outline around what it joins) and its title at the pointer; out of the
 * window, the panes shown dimmed, saying where they go.
 */
export function TabDragPreview() {
  const drag = useTabDrag();
  const shown = useUI((s) => s.tabs[s.activeTab]?.id);
  const what = drag.group ? "group" : "tab";
  const id = drag.tab ?? (drag.group ? shown : undefined);
  const leaving = id && (drag.away || drag.outside) ? document.querySelector(`[data-tab-area="${CSS.escape(id)}"]`) : null;
  if (leaving) {
    const r = leaving.getBoundingClientRect();
    return (
      <div className="pointer-events-none fixed inset-0 z-50">
        <div
          aria-label={`leaving ${what}`}
          className="absolute flex items-center justify-center bg-bg/70 backdrop-grayscale"
          style={{ left: r.left, top: r.top, width: r.width, height: r.height }}
        >
          <span className="rounded border border-accent bg-bg-elev px-3 py-1 text-fg shadow-menu">{drag.away ? `↗ the ${what} moves to the other window` : `↗ the ${what} opens in a new window`}</span>
        </div>
      </div>
    );
  }
  if (!id || drag.x === undefined || drag.y === undefined || drag.away) return null;
  const mark = drag.drop?.box ?? drag.drop?.line;
  return (
    <div className="pointer-events-none fixed inset-0 z-50">
      {mark ? (
        <div
          aria-label="drop target"
          data-drop={drag.drop?.box ? "onto" : "between"}
          className={`absolute ${drag.drop?.box ? "rounded-md border-2 border-accent bg-accent/15" : "rounded-full bg-accent"}`}
          style={{ left: mark.x, top: mark.y, width: mark.w, height: mark.h }}
        />
      ) : null}
      <div aria-label={`moving ${what}`} className="absolute rounded border border-accent bg-bg-elev px-2 py-0.5 whitespace-nowrap text-fg shadow-menu" style={{ left: drag.x + 12, top: drag.y + 12 }}>
        {drag.title}
        {drag.drop?.hint ? <span className="ml-2 text-accent">{drag.drop.hint}</span> : null}
      </div>
    </div>
  );
}
