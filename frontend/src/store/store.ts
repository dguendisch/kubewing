import { create } from "zustand";
import type { Transport } from "../transport/types";
import { applyFrame, emptyPane, followCursor, inversePerm, keyAt, permuteColumns, permuteRow, type PaneData } from "../grid/rowcache";
import { b64decode, sessions } from "../term/sessions";
import type { ContextList, PortForward, TypeView } from "../transport/types";
import { menuSpec } from "../keys/appMenu";
import type { Binding } from "../keys/keymap";
import { applyConfig, useConfig } from "./config";
import { clearRules } from "./rules";
import { clearLocations } from "./location";
import { addError, checkFollow, contextNamespace, emptyState, initialState, pickClusterState, logsEnded, logsFollowing, orphanedEdits, orphanedServerPanes, orphanedSessions, paneFocus, sessionEnded, tidyGroups, touchTab, updatePane, type UIState } from "./state";
import { logBuffers } from "../logs/buffer";
import { useUpdate } from "../update/update";
import { earlyExits, forgetSeq, handedOff, receivedSeq } from "./streams";
import { isMainWindow, otherWindows, useWindows, windowName } from "./window";

/**
 * UI state (layout, focus, overlays) lives in a React-subscribed store.
 * High-frequency pane data lives outside React: grids subscribe directly
 * and repaint via Glide's updateCells, bypassing re-render.
 */
export const useUI = create<UIState>(() => (isMainWindow ? initialState() : { ...emptyState(), detached: true }));

/** Kubeconfig contexts: kubewing's own loaded before the first render; ⌘O re-reads its pane's kubeconfig's. */
export const useContexts = create<{ list?: ContextList }>(() => ({}));

/** All UI updates go through here; tidyGroups keeps the tab groups in step with the tabs, touchTab the MRU tab order, checkFollow the object views following a table. */
export const setUI = (f: (s: UIState) => UIState) => useUI.setState((s) => settle(trackCursors(s, f(s))), true);

// a window between panes (its pane on the way, or its last one gone as it closes) has nothing to keep in sync
const settle = (next: UIState) => (next.tabs.length === 0 ? next : paneFocus(touchTab(checkFollow(tidyGroups(next)))));

/** Another row selected (keys, clicks, a reselect): the cursor becomes the key shown there. */
function trackCursors(prev: UIState, next: UIState): UIState {
  let out = next;
  for (const q of Object.values(next.panes)) {
    const p = prev.panes[q.id];
    if (q.cursor === null || (p && p.selected === q.selected && p.serverId === q.serverId)) continue;
    const key = q.serverId ? keyAt(paneData.get(q.serverId), q.selected) : undefined;
    if (key !== q.cursor) out = updatePane(out, q.id, (x) => ({ ...x, cursor: key }));
  }
  return out;
}

/** A frame moved rows: each selection on it goes where its row went (by setState: the cursor itself stays). */
function followCursors(serverId: string, prev: PaneData, next: PaneData) {
  for (const p of Object.values(useUI.getState().panes)) {
    if (p.serverId !== serverId || p.leased) continue;
    const m = followCursor(prev, next, p.selected, p.cursor);
    if (m.lookup) lookupCursor(p.id, serverId, p.cursor!);
    else if (m.selected !== undefined || m.cursor !== undefined) useUI.setState((s) => settle(updatePane(s, p.id, (x) => ({ ...x, ...m }))), true);
  }
}

/** A table's list or watch works again: what failed stays behind its status line's ⚠. */
function keepError(serverId: string, text: string) {
  for (const p of Object.values(useUI.getState().panes)) if (p.serverId === serverId && !p.leased) setUI((s) => addError(s, p.id, text));
}

/** Selects a row Go knows the place of, before the frame that has it there: the cursor is given, not read from the rows shown. */
export function selectRow(paneId: string, index: number, key: string) {
  useUI.setState((s) => settle(updatePane(s, paneId, (p) => ({ ...p, selected: index, cursor: key }))), true);
}

const lookups = new Map<string, string>();

/** The selected row left the window: Go knows its index, or that it's gone (deleted, filtered out), leaving the row now at its place selected. */
function lookupCursor(paneId: string, serverId: string, key: string, attempt = 0) {
  if (lookups.get(paneId) === key) return;
  lookups.set(paneId, key);
  const seq = paneData.get(serverId).seq;
  let again = false;
  bridge()
    .rowIndex(serverId, key)
    .then((i) =>
      useUI.setState((s) => {
        const q = s.panes[paneId];
        if (q?.serverId !== serverId || q.cursor !== key) return s; // moved on meanwhile
        const d = paneData.get(serverId);
        // frames may have come meanwhile, the answer stale: back in the
        // window, the row is where the window has it; else ask again (a few times)
        const w = d.order.indexOf(key);
        if (w >= 0) return settle(updatePane(s, paneId, (x) => ({ ...x, selected: d.offset + w })));
        if (d.seq !== seq && attempt < 3) {
          again = true;
          return s;
        }
        if (i >= 0) return settle(updatePane(s, paneId, (x) => ({ ...x, selected: i })));
        const selected = Math.max(0, Math.min(q.selected, d.total - 1));
        return settle(updatePane(s, paneId, (x) => ({ ...x, selected, cursor: keyAt(d, selected) })));
      }, true),
    )
    .catch(() => {})
    .finally(() => {
      if (lookups.get(paneId) === key) lookups.delete(paneId);
      if (again) lookupCursor(paneId, serverId, key, attempt + 1);
    });
}

type Listener = (d: PaneData) => void;

class PaneDataStore {
  private data = new Map<string, PaneData>();
  private listeners = new Map<string, Set<Listener>>();
  // a column move shown before Go has it (perm[new] = old): rows of frames without columns come in the old order
  private moves = new Map<string, number[]>();

  get(serverId: string): PaneData {
    return this.data.get(serverId) ?? emptyPane();
  }

  apply(serverId: string, f: Parameters<typeof applyFrame>[1]) {
    const prev = this.get(serverId);
    const perm = this.moves.get(serverId);
    if (f.columns) this.moves.delete(serverId); // Go's order, the move in it (or not, if it failed)
    else if (perm && f.rows) f = { ...f, rows: f.rows.map((r) => permuteRow(r, perm)) };
    const next = applyFrame(prev, f);
    this.data.set(serverId, next);
    // before the listeners: a split following the table reads the moved selection
    if (next !== prev) followCursors(serverId, prev, next);
    if (prev.status.error && !next.status.error) keepError(serverId, prev.status.error);
    this.listeners.get(serverId)?.forEach((l) => l(next));
  }

  /**
   * A header drag: the columns move at once (perm: see columnMove), not when
   * Go's frame with the saved order comes. undo puts them back (the save failed).
   */
  moveColumns(serverId: string, perm: number[]): { undo: () => void } {
    const prev = this.get(serverId);
    const next = permuteColumns(prev, perm);
    if (next === prev) return { undo: () => {} };
    const before = this.moves.get(serverId);
    const total = before ? perm.map((i) => before[i]!) : perm;
    this.moves.set(serverId, total);
    this.set(serverId, next);
    return {
      undo: () => {
        if (this.moves.get(serverId) !== total) return; // Go's order came meanwhile, or another move
        before ? this.moves.set(serverId, before) : this.moves.delete(serverId);
        this.set(serverId, permuteColumns(this.get(serverId), inversePerm(perm)));
      },
    };
  }

  private set(serverId: string, d: PaneData) {
    this.data.set(serverId, d);
    this.listeners.get(serverId)?.forEach((l) => l(d));
  }

  subscribe(serverId: string, l: Listener): () => void {
    let set = this.listeners.get(serverId);
    if (!set) this.listeners.set(serverId, (set = new Set()));
    set.add(l);
    return () => set.delete(l);
  }

  drop(serverId: string) {
    this.data.delete(serverId);
    this.moves.delete(serverId);
    this.listeners.delete(serverId);
  }
}

export const paneData = new PaneDataStore();

/** Active port-forwards (pushed by Go on every change). */
export const usePortForwards = create<{ list: PortForward[] }>(() => ({ list: [] }));

/** Column settings per resource type (columns.yaml; pushed by Go on every change). */
export const useColumns = create<{ types: Record<string, TypeView> }>(() => ({ types: {} }));

let transport: Transport | undefined;

/** Messages from other windows (a pane handed over, a drag passing over); set by transfer/drag code. */
let windowMessage: ((m: import("../transport/types").WindowMessage) => void) | undefined;
export function onWindowMessage(f: typeof windowMessage) {
  windowMessage = f;
}

export function connect(t: Transport) {
  transport = t;
  t.onFrame((p) => paneData.apply(p.pane, p.frame));
  // a session's pane may not be here yet: it's on its way from another window (its exit waits for it)
  const sessionHere = (id: string) => Object.values(useUI.getState().panes).some((p) => (p.term?.session ?? p.logs?.session) === id);
  t.onSession((p) => {
    receivedSeq(p.id, p.seq);
    if (p.data) sessions.push(p.id, b64decode(p.data));
    if (p.exit !== undefined && p.exit !== "") {
      sessions.push(p.id, { exit: p.exit });
      if (sessionHere(p.id)) setUI((x) => sessionEnded(x, p.id, p.exit!));
      else earlyExits.set(p.id, p.exit);
    }
  });
  t.onLogs((p) => {
    receivedSeq(p.id, p.seq);
    if (p.follow !== undefined) {
      earlyExits.delete(p.id);
      setUI((x) => logsFollowing(x, p.id, p.follow!));
    }
    if (p.streams) logBuffers.setStreams(p.id, p.streams);
    if (p.containers) logBuffers.setContainers(p.id, p.containers);
    if (p.lines?.length || p.dropped) logBuffers.pushLines(p.id, p.lines ?? [], p.dropped);
    if (p.exit !== undefined && p.exit !== "") {
      if (sessionHere(p.id)) setUI((x) => logsEnded(x, p.id, p.exit!));
      else earlyExits.set(p.id, p.exit);
    }
  });
  t.onWindow((m) => {
    if (m.kind === "windows") {
      const names = (m.data as string[]) ?? [];
      useWindows.setState({ names });
      setUI((s) => ({ ...s, otherWindows: otherWindows(names).length > 0 }));
    } else windowMessage?.(m);
  });
  t.onPortForwards((l) => usePortForwards.setState({ list: l }, true));
  t.portForwards().then((l) => usePortForwards.setState({ list: l }, true), () => {});
  t.onUpdate((st) => useUpdate.setState({ status: st }));
  t.updateStatus().then((st) => useUpdate.setState({ status: st }), () => {});
  t.onColumns((c) => useColumns.setState({ types: c ?? {} }, true));
  t.columnConfigs().then((c) => useColumns.setState({ types: c ?? {} }, true), () => {});
  t.onConfig((c) => {
    clearRules(); // context rules may have changed; panes refetch on render
    clearLocations(); // so may gardenctl's gardens
    applyConfig(c);
  });
  t.config().then(applyConfig, () => {});
  // the native menu follows the merged keymap (keybindings.yaml); its clicks are dispatched in useKeys
  const sendMenu = (b: Binding[]) => void t.setMenu(menuSpec(b)).catch(() => {});
  sendMenu(useConfig.getState().bindings);
  useConfig.subscribe((next, prev) => {
    if (next.bindings !== prev.bindings) sendMenu(next.bindings);
    // editor.wrap sets the wrap at the start and when it's changed in config.yaml; w / ⌃W toggle it in between
    const wrap = next.config?.config.editor?.wrap ?? true;
    if (next.config && (!prev.config || (prev.config.config.editor?.wrap ?? true) !== wrap)) setUI((s) => (s.wrap === wrap ? s : { ...s, wrap }));
    // tabs.newTab: where new tabs go, switched at once when it's saved
    const last = next.config?.config.tabs?.newTab === "last";
    if (next.config && (!prev.config || (prev.config.config.tabs?.newTab === "last") !== last)) setUI((s) => (!!s.newTabLast === last ? s : { ...s, newTabLast: last || undefined }));
  });
  // A server pane lives as long as UI state references it, not as long as a
  // component is mounted: hidden tabs, navigation history and panes re-parented by a split keep their data.
  // What was handed to another window lives on there.
  useUI.subscribe((next, prev) => {
    // The backend checks again: another window may have closed since its last announcement.
    if (next.tabs.length === 0 && prev.tabs.length > 0) {
      const restart = () => setUI((s) => s.tabs.length ? s : pickClusterState({ ...s, otherWindows: false }));
      void t.closeWindow(windowName).then((closed) => { if (!closed) restart(); }, restart);
    }
    for (const id of orphanedServerPanes(prev, next)) {
      if (handedOff.has(id)) continue;
      t.close(id).catch(() => {});
      paneData.drop(id);
    }
    for (const id of orphanedSessions(prev, next)) {
      if (handedOff.has(id)) continue;
      t.sessionClose(id).catch(() => {});
      sessions.drop(id);
      logBuffers.drop(id);
      forgetSeq(id);
      earlyExits.delete(id);
    }
    for (const id of orphanedEdits(prev, next)) t.editClose(id).catch(() => {});
  });
}

/**
 * Loads the kubeconfig contexts. Called once before the first render: the
 * first pane then starts in the current context's namespace, if it sets one.
 * Without a current context (no kubeconfig, or none set as current, as a
 * Dock launch may have), the first pane lists nothing and ⌘⇧O picks a cluster.
 */
export async function loadContexts() {
  const list = await bridge().contexts("").catch(() => undefined);
  useContexts.setState({ list });
  // another window starts empty and waits for the pane it was opened for
  if (!isMainWindow) return;
  // and what config.yaml set, should it have arrived first
  const { otherWindows, wrap, newTabLast } = useUI.getState();
  const kept = { otherWindows, wrap, newTabLast };
  if (!list?.current) return useUI.setState({ ...pickClusterState(), ...kept }, true);
  const ns = contextNamespace(list, "");
  if (ns) useUI.setState({ ...initialState("", ns), ...kept }, true);
}

export function bridge(): Transport {
  if (!transport) throw new Error("transport not connected");
  return transport;
}
