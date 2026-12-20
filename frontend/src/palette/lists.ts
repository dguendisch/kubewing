/**
 * The palette's list stages: what a command lists once picked (jump to…,
 * open cluster…, go to tab…), each as candidates plus what a pick does
 * there: ⏎ here, ⇧⏎ in a split, ⌘⏎ in a new tab, where that means anything.
 */
import { useEffect, useState } from "react";
import { jumpable, sectionTitle, useJump } from "../actions/jump";
import { loadJump } from "../actions/jumpLoad";
import { moveHistory, openCluster, runJumpItem } from "../commands";
import { entryDetail, entryLabel, startOf } from "../components/clusterList";
import { describeHistory } from "../components/history";
import { paneTitle, tabTitle } from "../components/tabTitle";
import { paneIds } from "../store/layout";
import { bridge, setUI, usePortForwards, useUI } from "../store/store";
import * as S from "../store/state";
import type { ClusterEntry, ClusterList } from "../transport/types";
import type { PaletteCandidate } from "./grammar";
import type { ListStage } from "./titles";

export interface ListState {
  items: PaletteCandidate[];
  /** Shown under the list: loading, an error. */
  hint?: string;
  /** Runs an entry (its candidate value); keeps the palette open where the list goes on (the owned scan). */
  pick: (value: string, where: S.ClusterTarget) => void | Promise<void>;
  /**
   * The entry opens more instead of running: "sub" lists what it opens on its own (its section's other
   * entries: Observability Links' links), "stay" stays in the list (the owned scan fills it in).
   */
  stays?: (value: string) => "sub" | "stay" | undefined;
}

const none: ListState = { items: [], pick: () => {} };

const errorText = (e: unknown) => String((e as Error)?.message ?? e);

/** The entries of a list stage for the pane (and its cursor row: jump to…). */
export function useList(list: ListStage | undefined, paneId: string, rowKey: string | undefined): ListState {
  const jump = useJumpList(list === "jump", paneId, rowKey);
  const clusters = useClusterList(list === "clusters", paneId);
  const tabs = useTabList(list === "tabs");
  const panes = usePaneList(list === "panes");
  const back = useHistoryList(list === "back" || list === "forward" ? list : undefined, paneId);
  const forwards = useForwardList(list === "forwards");
  switch (list) {
    case "jump":
      return jump;
    case "clusters":
      return clusters;
    case "tabs":
      return tabs;
    case "panes":
      return panes;
    case "back":
    case "forward":
      return back;
    case "forwards":
      return forwards;
    default:
      return none;
  }
}

/** The ⌘J entries of the cursor row, loaded as ⌘J loads them (scan and links on request). */
function useJumpList(on: boolean, paneId: string, rowKey: string | undefined): ListState {
  const serverId = useUI((s) => s.panes[paneId]?.serverId);
  const [error, setError] = useState<string>();
  const { items, rel, scanning } = useJump();
  useEffect(() => {
    if (!on || !serverId || !rowKey) return;
    setError(undefined);
    return loadJump(serverId, rowKey, {}, () => {}, setError);
  }, [on, serverId, rowKey]);
  if (!on) return none;
  return {
    items: items.filter((it) => !it.header || it.disabled).map((it) => ({
      value: it.id,
      label: it.label,
      detail: [sectionTitle[it.section], it.detail, it.note].filter(Boolean).join(" · "),
      disabled: it.header ? it.disabled : jumpable(it) ? undefined : it.disabled,
      group: sectionTitle[it.section],
    })),
    hint: error ?? (!rel ? "looking up relations…" : scanning ? "scanning…" : undefined),
    pick: (value, where) => {
      const st = useJump.getState();
      const it = st.items.find((x) => x.id === value);
      // the links' sub-list opens them; already open, they stay open (⌘J's ⏎ would close them)
      if (it?.toggle && st.linksOpen) return;
      if (it) return runJumpItem(paneId, rowKey, it, where);
    },
    stays: (value) => {
      const it = useJump.getState().items.find((x) => x.id === value);
      return it?.toggle ? "sub" : it?.scan ? "stay" : undefined;
    },
  };
}

/** ⌘⇧O's lines: recent, favorites, gardens; a pick resolves and opens as there. */
function useClusterList(on: boolean, paneId: string): ListState {
  const [list, setList] = useState<ClusterList>();
  const [state, setState] = useState<{ error?: string; busy?: string }>({});
  useEffect(() => {
    if (!on) return;
    let live = true;
    bridge().clusters().then((l) => live && setList(l), (e: unknown) => live && setState({ error: errorText(e) }));
    return () => void (live = false);
  }, [on]);
  if (!on) return none;
  const now = new Date();
  const entries: ClusterEntry[] = [...(list?.recent ?? []), ...(list?.favorites ?? []), ...(list?.gardens ?? [])];
  return {
    items: entries.map((e, i) => ({
      value: String(i),
      label: e.nickname ? `${e.nickname} · ${entryLabel(e)}` : entryLabel(e),
      aliases: [entryLabel(e), e.context, e.shoot, e.seed, e.project].filter((x): x is string => !!x),
      detail: entryDetail(e, now),
      disabled: e.disabled,
      group: i < (list?.recent?.length ?? 0) ? "recent" : e.garden && !e.shoot && !e.seed ? "gardens" : "favorites",
    })),
    hint: state.error ?? state.busy ?? (!list ? "reading the clusters…" : undefined),
    pick: async (value, where) => {
      const e = entries[Number(value)];
      if (!e) return;
      setState({ busy: e.garden ? `resolving ${entryLabel(e)}… (the garden may ask to log in)` : `opening ${entryLabel(e)}…` });
      try {
        const o = await bridge().openCluster(e);
        if (useUI.getState().overlay?.kind !== "palette") return;
        // several targets to pick from: ⌘⇧O lists them
        if (o.choices?.length) return setUI((x) => S.openOverlay(S.closeOverlay(x), { kind: "clusters", pane: paneId }));
        setUI(S.closeOverlay);
        const start = startOf(e, o);
        await openCluster(paneId, o.cluster, start.namespace, where, start.resource);
      } catch (err) {
        setState({ error: errorText(err) });
      }
    },
  };
}

/** Every tab, by its title, its group's name beside it. */
function useTabList(on: boolean): ListState {
  const tabs = useUI((s) => s.tabs);
  const panes = useUI((s) => s.panes);
  const groups = useUI((s) => s.groups);
  const active = useUI((s) => s.activeTab);
  if (!on) return none;
  return {
    items: tabs.map((t, i) => ({
      value: t.id,
      label: tabTitle(t, panes[t.focused]) || `tab ${i + 1}`,
      detail: [t.group ? groups?.[t.group]?.name ?? "group" : "", i === active ? "this tab" : ""].filter(Boolean).join(" · "),
    })),
    pick: (value) => setUI((x) => {
      const i = x.tabs.findIndex((t) => t.id === value);
      return i < 0 ? S.closeOverlay(x) : { ...S.closeOverlay(x), activeTab: i, focus: "table", switcher: undefined };
    }),
  };
}

/** The panes of the tab, by what they show. */
function usePaneList(on: boolean): ListState {
  const tab = useUI((s) => s.tabs[s.activeTab]);
  const panes = useUI((s) => s.panes);
  if (!on || !tab) return none;
  return {
    items: paneIds(tab.layout).map((id) => ({ value: id, label: panes[id]?.name ?? paneTitle(panes[id]) ?? id, detail: id === tab.focused ? "this pane" : undefined })),
    pick: (value) => setUI((x) => S.focusPane(S.closeOverlay(x), value)),
  };
}

/** The pane's back or forward views, the nearest first. */
function useHistoryList(dir: "back" | "forward" | undefined, paneId: string): ListState {
  const pane = useUI((s) => s.panes[paneId]);
  if (!dir || !pane) return none;
  const entries = [...((dir === "back" ? pane.back : pane.forward) ?? [])].reverse();
  return {
    items: entries.map((h, i) => {
      const d = describeHistory(h, pane.spec.context);
      return { value: String(i), label: d.label, detail: d.detail };
    }),
    hint: entries.length ? undefined : dir === "back" ? "nothing to go back to" : "nothing to go forward to",
    pick: (value) => {
      setUI(S.closeOverlay);
      return moveHistory(dir, paneId, Number(value) + 1);
    },
  };
}

/** The port-forwards, each to stop, a lost one also to reconnect. */
function useForwardList(on: boolean): ListState {
  const list = usePortForwards((f) => f.list);
  if (!on) return none;
  const label = (f: (typeof list)[number]) => `${f.service ? `service ${f.service}` : `pod ${f.pod}`} ${f.ports.map((p) => `${p.local}→${p.service ?? p.remote}`).join(", ")}`;
  return {
    items: list.flatMap((f) => [
      { value: `stop:${f.id}`, label: `stop ${label(f)}`, detail: [f.namespace, f.status].filter(Boolean).join(" · ") },
      ...(f.status === "active" ? [] : [{ value: `retry:${f.id}`, label: `reconnect ${label(f)}`, detail: f.error }]),
    ]),
    hint: list.length ? undefined : "no port-forwards",
    pick: (value) => {
      const [op, id] = [value.slice(0, value.indexOf(":")), value.slice(value.indexOf(":") + 1)];
      setUI(S.closeOverlay);
      void (op === "stop" ? bridge().portForwardStop(id) : bridge().portForwardRetry(id)).catch(() => {});
    },
  };
}
