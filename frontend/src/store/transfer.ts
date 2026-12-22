/**
 * Moving a pane, a whole tab of them, or a group of tabs, to another window. Each window has
 * its own UI state, so the pane is handed over: its state goes to the other window, and what Go runs
 * for it (the table's watch, a shell, a log tail) stays as it is and sends
 * its events there from then on (Reassign). The pane arrives as it was: its
 * filters, history, a shell's screen (the transcript), a log pane's backlog,
 * the moment it was scrubbed back to.
 *
 * A shell's output and a log tail's lines are numbered: Reassign says the
 * number of the last one sent here; this window hands over everything up to
 * it, the other one keeps what arrives after. Nothing is lost or doubled
 * even while the shell keeps printing.
 */
import type { Timeline, LogLine, LogStream, WindowMessage } from "../transport/types";
import { sessions, b64decode } from "../term/sessions";
import { logBuffers } from "../logs/buffer";
import { setTimeline, useTimelines } from "./travel";
import { bridge, onWindowMessage, paneData, setUI, useUI } from "./store";
import { paneIds } from "./layout";
import * as S from "./state";
import { earlyExits, forgetSeq, handedOff, waitFor } from "./streams";
import { barInsets } from "./tabbar";
import { windowName } from "./window";

/** What travels with each pane: its state, a shell's screen, a log pane's lines, a table's timeline. */
export interface PaneHandoff {
  pane: S.PaneState;
  /** A shell's transcript (base64 chunks; the exit, if it ended). */
  transcript?: { data?: string; exit?: string | number; clear?: true }[];
  logs?: { lines: LogLine[]; streams: LogStream[]; containers?: string[]; dropped: number };
  timeline?: Timeline;
}

/** A pane handed over, to land at `to`. */
export interface Handoff extends PaneHandoff {
  to: S.MoveTarget;
}

/** A tab handed over with its panes, to land at index `at` of the tabs there: in a group of that window's, a new one with the tab `pair`, or none. */
export interface TabHandoff {
  tab: S.Tab;
  panes: PaneHandoff[];
  at: number;
  group?: string;
  pair?: string;
}

/** A group handed over with its tabs (each with its panes), to land at index `at` of the tabs there; `shown`: the tab to show. */
export interface GroupHandoff {
  group: S.TabGroup;
  tabs: { tab: S.Tab; panes: PaneHandoff[] }[];
  at: number;
  shown: number;
}


const sessionOf = (p: S.PaneState) => p.term?.session ?? p.logs?.session;

function encode(u: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < u.length; i += 0x8000) bin += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(bin);
}

/**
 * Hands panes of this window to another one: what Go runs for them sends
 * its events there from now on, and `send` gets their snapshots to send
 * along. Then they leave this window (`leave`, as if closed; a
 * window left empty closes), but what they run lives on there.
 */
async function handOver(paneIds: string[], target: string, send: (panes: PaneHandoff[]) => Promise<void>, leave: (s: S.UIState) => S.UIState): Promise<void> {
  const t = bridge();
  const all = useUI.getState().panes;
  const moving = paneIds.map((id) => all[id]).filter((p): p is S.PaneState => !!p);
  if (!moving.length) return;
  // a split object view borrows its table's watch: it keeps it if its table comes along, else it opens its own there
  const owned = new Set(moving.flatMap((p) => S.paneServerIds(p).filter((id) => id !== p.serverId || !p.leased)));
  const panes = moving.map((p) => (p.leased && (!p.serverId || !owned.has(p.serverId)) ? { ...p, serverId: undefined, leased: undefined, opening: false } : p));
  const servers = [...new Set(panes.flatMap(S.paneServerIds))];
  const sessionIds = panes.map(sessionOf).filter((x): x is string => !!x);
  const ids = [...servers, ...sessionIds];
  for (const id of ids) handedOff.add(id);
  let cut: Record<string, number> = {};
  try {
    if (ids.length) cut = await t.reassign(ids, target);
  } catch (e) {
    for (const id of ids) handedOff.delete(id);
    throw e;
  }
  await Promise.all(sessionIds.filter((id) => cut[id] !== undefined).map((id) => waitFor(id, cut[id]!)));
  const snapshots = panes.map((pane) => {
    const h: PaneHandoff = { pane: { ...pane, flash: undefined, planeSwitch: undefined } };
    if (pane.term) h.transcript = sessions.snapshot(pane.term.session).map((c) => (c instanceof Uint8Array ? { data: encode(c) } : "clear" in c ? c : { exit: c.exit }));
    if (pane.logs) {
      const b = logBuffers.get(pane.logs.session);
      h.logs = { lines: b.lines, streams: b.streams, containers: b.containers, dropped: b.dropped };
    }
    if (pane.serverId) h.timeline = useTimelines.getState().byPane[pane.serverId];
    return h;
  });
  try {
    await send(snapshots);
  } catch (e) {
    // still here: back to this window
    if (ids.length) await t.reassign(ids, windowName).catch(() => {});
    for (const id of ids) handedOff.delete(id);
    throw e;
  }
  const gone = new Set(moving.map((p) => p.id));
  setUI((s) => {
    s = leave(s);
    // a split object view staying here loses the watch it borrowed from a table that left: it opens its own
    for (const p of Object.values(s.panes)) {
      if (!gone.has(p.id) && p.leased && p.serverId && servers.includes(p.serverId)) s = S.updatePane(s, p.id, (q) => ({ ...q, serverId: undefined, leased: undefined, opening: false }));
    }
    return s;
  });
  for (const id of servers) {
    paneData.drop(id);
    setTimeline(id, undefined);
  }
  for (const id of sessionIds) {
    sessions.drop(id);
    logBuffers.drop(id);
  }
  for (const id of ids) {
    forgetSeq(id);
    handedOff.delete(id);
  }
}

/**
 * Sends a pane of this window to another one, to land at `to` there. The
 * pane leaves this window once it's on its way; if this was its last, the
 * window closes.
 */
export async function sendPane(paneId: string, target: string, to: S.MoveTarget): Promise<void> {
  await handOver(
    [paneId],
    target,
    ([h]) => bridge().sendWindow(target, "handoff", { ...h!, to } satisfies Handoff),
    (s) => S.closePane(s, paneId),
  );
}

/**
 * Sends a tab of this window, with all its panes, to another one, to land
 * at a place of its tabs (an index; or as dropped there: into a group, or
 * paired with a tab). If it was this window's last tab, the window closes.
 */
export async function sendTab(tabId: string, target: string, place: number | S.TabTarget): Promise<void> {
  const tab = useUI.getState().tabs.find((t) => t.id === tabId);
  if (!tab) return;
  const { at, group, pair } = typeof place === "number" ? { at: place } : place;
  await handOver(
    paneIds(tab.layout),
    target,
    (panes) => bridge().sendWindow(target, "handofftab", { tab, panes, at, group, pair } satisfies TabHandoff),
    (s) => {
      const i = s.tabs.findIndex((t) => t.id === tabId);
      return i < 0 ? s : S.closeTab(s, i);
    },
  );
}

/**
 * Sends a group of this window, with all its tabs and their panes, to
 * another one, to land at index `at` of its tabs as a group there. If they
 * were this window's last tabs, the window closes.
 */
export async function sendGroup(groupId: string, target: string, at: number): Promise<void> {
  const s = useUI.getState();
  const group = s.groups?.[groupId];
  const tabs = s.tabs.filter((t) => t.group === groupId);
  if (!group || !tabs.length) return;
  const shown = Math.max(0, tabs.indexOf(s.tabs[S.groupTab(s, groupId)]!));
  await handOver(
    tabs.flatMap((t) => paneIds(t.layout)),
    target,
    (panes) => {
      // the snapshots come in the order of the panes asked for: tab by tab
      let i = 0;
      const each = tabs.map((tab) => ({ tab, panes: paneIds(tab.layout).map(() => panes[i++]!).filter(Boolean) }));
      return bridge().sendWindow(target, "handoffgroup", { group, tabs: each, at, shown } satisfies GroupHandoff);
    },
    (x) => S.closeGroup(x, groupId),
  );
}

/** What arrives with a pane, before it's in the layout: its screen, lines and timeline. */
function restore(h: PaneHandoff) {
  if (h.pane.term && h.transcript) {
    sessions.prepend(
      h.pane.term.session,
      h.transcript.map((c) => (c.data !== undefined ? b64decode(c.data) : c.clear ? { clear: true as const } : { exit: c.exit ?? "" })),
    );
  }
  if (h.pane.logs && h.logs) logBuffers.prepend(h.pane.logs.session, h.logs);
  if (h.pane.serverId && h.timeline) setTimeline(h.pane.serverId, h.timeline);
}

/** Once the panes are in the layout: complete frames, and the exits of sessions that ended on the way. */
function settle(panes: S.PaneState[]) {
  // the next frame has everything, not only what changed since the last one the old window got
  for (const id of new Set(panes.flatMap(S.paneServerIds))) void bridge().resync(id).catch(() => {});
  for (const p of panes) {
    const session = sessionOf(p);
    const exit = session ? earlyExits.get(session) : undefined;
    if (session && exit !== undefined) {
      earlyExits.delete(session);
      setUI((s) => S.sessionEnded(s, session, exit));
    }
  }
}

/** A pane handed over by another window arrives: it joins this window's layout. */
export function receivePane(h: Handoff) {
  restore(h);
  let id = "";
  setUI((s) => {
    const r = S.insertPane(s, h.pane, S.canInsert(s, h.to) ? h.to : { newTab: true });
    id = r.id;
    return r.state;
  });
  settle([h.pane]);
  return id;
}

/** A tab handed over by another window arrives with its panes: it joins this window's tab bar. */
export function receiveTab(h: TabHandoff) {
  for (const p of h.panes) restore(p);
  setUI((s) => {
    const r = S.insertTab(s, h.tab, h.panes.map((p) => p.pane), h.at, h.group).state;
    // dropped onto a tab here: the two make a group
    return h.pair ? S.groupWith(r, h.pair, r.tabs[r.activeTab]!.id) : r;
  });
  settle(h.panes.map((p) => p.pane));
}

/** A group handed over by another window arrives with its tabs: a group of this window's now. */
export function receiveGroup(h: GroupHandoff) {
  const panes = h.tabs.flatMap((t) => t.panes);
  for (const p of panes) restore(p);
  setUI((s) => S.insertGroup(s, h.group, h.tabs.map((t) => ({ tab: t.tab, panes: t.panes.map((p) => p.pane) })), h.at, h.shown).state);
  settle(panes.map((p) => p.pane));
}

/** Whether the pane can leave for a window of its own: not the only pane of a detached window (it already is one). */
export function canDetach(s: S.UIState, paneId: string): boolean {
  if (!s.panes[paneId]) return false;
  const panes = s.tabs.reduce((n, t) => n + paneIds(t.layout).length, 0);
  return !s.detached || panes > 1;
}

/**
 * Detaches a pane into a new window of its own (its grip dropped outside
 * every window), as big as the pane; the pane is its only tab there. at:
 * the new window's top-left on screen (where it was dropped), else where
 * the pane is.
 */
export async function detachPane(paneId: string, at?: { x: number; y: number }): Promise<void> {
  if (!canDetach(useUI.getState(), paneId)) return;
  const el = document.querySelector(`[data-pane="${CSS.escape(paneId)}"]`);
  const r = el?.getBoundingClientRect();
  const bar = barInsets();
  // the page's top-left on screen is the window's (no title bar: hidden)
  const bounds = r
    ? { x: Math.round(at?.x ?? window.screenX + r.left - bar.x), y: Math.round(at?.y ?? window.screenY + r.top - bar.y), w: Math.round(r.width + bar.x), h: Math.round(r.height + bar.y) }
    : { x: Math.round(at?.x ?? 0), y: Math.round(at?.y ?? 0), w: 0, h: 0 };
  try {
    const name = await bridge().openWindow(bounds);
    await sendPane(paneId, name, { newTab: true });
  } catch (e) {
    setUI((s) => S.updatePane(s, paneId, (p) => ({ ...p, flash: { text: `couldn't detach: ${String((e as Error).message ?? e)}`, error: true } })));
  }
}

/** Whether the tab can leave for a window of its own: not the only tab of a detached window (it already is one). */
export function canDetachTab(s: S.UIState, tabId: string): boolean {
  return s.tabs.some((t) => t.id === tabId) && (!s.detached || s.tabs.length > 1);
}

/**
 * A new window for a tab's panes (or a group's), as big as its pane area
 * plus the tab bar it will show (groupRow: a group's row in the top bar).
 * at: the window's top-left on screen, else where the tab is.
 */
function windowFor(tabId: string, groupRow: boolean, at?: { x: number; y: number }) {
  const r = document.querySelector(`[data-tab-area="${CSS.escape(tabId)}"]`)?.getBoundingClientRect();
  // a hidden tab has no size: the shown one's area is as big
  const size = r?.width ? r : document.querySelector("main")?.getBoundingClientRect();
  const bar = barInsets(groupRow);
  return {
    x: Math.round(at?.x ?? window.screenX + (size?.left ?? 0) - bar.x),
    y: Math.round(at?.y ?? window.screenY + (size?.top ?? 0) - bar.y),
    w: size ? Math.round(size.width + bar.x) : 0,
    h: size ? Math.round(size.height + bar.y) : 0,
  };
}

const detachFailed = (tabId: string | undefined, e: unknown) => {
  const tab = useUI.getState().tabs.find((t) => t.id === tabId);
  if (tab) setUI((s) => S.updatePane(s, tab.focused, (p) => ({ ...p, flash: { text: `couldn't detach: ${String((e as Error).message ?? e)}`, error: true } })));
};

/**
 * Detaches a tab with its panes into a new window of its own (its header
 * dragged out of every window), as big as the tab's panes plus a tab bar.
 * at: the new window's top-left on screen (where it was dropped), else
 * where the tab is.
 */
export async function detachTab(tabId: string, at?: { x: number; y: number }): Promise<void> {
  if (!canDetachTab(useUI.getState(), tabId)) return;
  try {
    const name = await bridge().openWindow(windowFor(tabId, false, at));
    await sendTab(tabId, name, 0);
  } catch (e) {
    detachFailed(tabId, e);
  }
}

/** Whether the group can leave for a window of its own: not all of a detached window's tabs (it already is one). */
export function canDetachGroup(s: S.UIState, groupId: string): boolean {
  return s.tabs.some((t) => t.group === groupId) && (!s.detached || s.tabs.some((t) => t.group !== groupId));
}

/** Detaches a group with its tabs into a new window of its own (its chip or header dragged out of every window). */
export async function detachGroup(groupId: string, at?: { x: number; y: number }): Promise<void> {
  const s = useUI.getState();
  if (!canDetachGroup(s, groupId)) return;
  const shown = s.tabs[S.groupTab(s, groupId)]?.id;
  try {
    const name = await bridge().openWindow(windowFor(shown ?? "", true, at));
    await sendGroup(groupId, name, 0);
  } catch (e) {
    detachFailed(shown, e);
  }
}

/**
 * ⌘N: a new window, its one tab showing what the focused pane shows (as ⌘T
 * does here), as big as this window and cascaded from it.
 */
export async function newWindow(): Promise<void> {
  const from = S.focusedPane(useUI.getState());
  const t = bridge();
  try {
    // Go knows the window's frame (WKWebView's screenX/Y don't match it); headless, the page's
    const own = (await t.windows().catch(() => [])).find((w) => w.name === windowName)?.bounds;
    const b = own?.w ? own : { x: window.screenX, y: window.screenY, w: window.innerWidth, h: window.innerHeight };
    const step = 24;
    const name = await t.openWindow({ x: Math.round(b.x + step), y: Math.round(b.y + step), w: Math.round(b.w), h: Math.round(b.h) });
    const pane: S.PaneState = { id: from.id, spec: { ...from.spec }, selected: 0 };
    await t.sendWindow(name, "handoff", { pane, to: { newTab: true } } satisfies Handoff);
  } catch (e) {
    setUI((s) => S.updatePane(s, from.id, (p) => ({ ...p, flash: { text: `couldn't open a window: ${String((e as Error).message ?? e)}`, error: true } })));
  }
}

/** Messages from other windows: a pane, a tab or a group handed over. */
export function listenForPanes() {
  onWindowMessage((m) => {
    if (m.kind === "handoff") {
      receivePane(m.data as Handoff);
      void focusWindow();
    } else if (m.kind === "handofftab") {
      receiveTab(m.data as TabHandoff);
      void focusWindow();
    } else if (m.kind === "handoffgroup") {
      receiveGroup(m.data as GroupHandoff);
      void focusWindow();
    } else if (m.kind === "logtravel" || m.kind === "logfailed") logMessage?.(m);
    else dragMessage?.(m);
  });
}

/** A change log in another window moving its table here, or the answer that it couldn't; set by the commands. */
let logMessage: ((m: WindowMessage) => void) | undefined;
export function onLogMessage(f: typeof logMessage) {
  logMessage = f;
}

/** Drag messages (another window's drag passing over this one); set by PaneDrag. */
let dragMessage: ((m: WindowMessage) => void) | undefined;
export function onDragMessage(f: typeof dragMessage) {
  dragMessage = f;
}

/** Brings this window to the front (a pane just arrived in it). */
async function focusWindow() {
  window.focus();
}
