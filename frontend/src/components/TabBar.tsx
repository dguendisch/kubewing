import { useEffect, type ReactNode } from "react";
import { dispatch } from "../commands";
import { prettyKey } from "../keys/keymap";
import { useConfig } from "../store/config";
import { ruleKey, useRules } from "../store/rules";
import { locationKey, useLocations } from "../store/location";
import { bridge, setUI, usePortForwards, useUI } from "../store/store";
import * as S from "../store/state";
import { clampSideWidth, SIDE_WIDTH, useSideWidth } from "../store/tabbar";
import { UpdateHint } from "../update/UpdateDialog";
import { locationNamespace, planeIcon } from "./location";
import { NameField } from "./NameField";
import { downForwards } from "./ports";
import { startGroupDrag, startTabDrag, useTabDrag } from "./TabDrag";
import { openTabMenu } from "./tabActions";
import { tabTitle } from "./tabTitle";

const noDrag = { ["--wails-draggable" as string]: "no-drag" };
const windowDrag = { ["--wails-draggable" as string]: "drag" };

/** A tab's title as the bar shows it; a group's: its name, else the title of the tab it shows. */
export function useTitles() {
  const panes = useUI((s) => s.panes);
  const rules = useRules();
  const locations = useLocations();
  const tab = (t: S.Tab | undefined) => {
    const p = t ? panes[t.focused] : undefined;
    return tabTitle(t, p, ruleKey(p) ? rules[ruleKey(p)] : undefined, p ? planeIcon(locations[locationKey(p.spec.context, locationNamespace(p))]) : "");
  };
  const group = (g: S.TabGroup, shown: S.Tab | undefined) => tab(shown && g.name ? { ...shown, name: g.name } : shown);
  return { tab, group };
}

const show = (id: string) =>
  setUI((s) => {
    const i = s.tabs.findIndex((t) => t.id === id);
    return i < 0 ? s : { ...s, activeTab: i };
  });

/** A click on a group: the tab it shows (its most recently used). */
const showGroup = (g: string) =>
  setUI((s) => {
    const i = S.groupTab(s, g);
    return i < 0 ? s : { ...s, activeTab: i };
  });

/** Right-click: the tab's or group's menu, at the pointer. */
const menuOn = (target: { tabId: string } | { groupId: string }) => (e: React.MouseEvent) => {
  e.preventDefault();
  const at = { x: e.clientX, y: e.clientY };
  setUI((s) => openTabMenu(s, target, at));
};

/** The bar as the store has it: its top-level entries, the active tab and the tab each group shows. */
function useBar() {
  const tabs = useUI((s) => s.tabs);
  const active = useUI((s) => s.activeTab);
  const groups = useUI((s) => s.groups);
  const mru = useUI((s) => s.mru);
  const entries = S.tabEntries(tabs);
  const shows = (g: string) => tabs[S.groupTab({ tabs, mru }, g)];
  return { tabs, active, groups: groups ?? {}, entries, shows };
}

/** A tab's or group's shortcut: ⌘N on the bar's top level, ⌥⌘N on the tabs of the group you're in. */
function Shortcut({ n, inGroup }: { n?: number; inGroup?: boolean }) {
  return n ? (
    <span aria-hidden className="text-small text-fg-muted [text-box:trim-both_cap_alphabetic]">
      {inGroup ? "⌥⌘" : "⌘"}
      {n}
    </span>
  ) : null;
}

/**
 * One tab: a click shows it, a double-click names it, a drag moves it. Its
 * ✕ shows on hover: on the left in the top bar (closing tab after tab, the
 * next one slides under the pointer, × included), at the right end in the
 * side bar (the same spot on every row).
 */
function TabItem({ tab, index, active, title, shortcut, side, inGroup }: { tab: S.Tab; index: number; active: boolean; title: string; shortcut?: number; side?: boolean; inGroup?: boolean }) {
  const dragged = useTabDrag((d) => d.tab === tab.id);
  const renaming = useUI((s) => s.overlay?.kind === "renameTab" && s.overlay.tabId === tab.id);
  const look = active ? "bg-bg-tab text-fg" : "text-fg-muted group-hover:bg-bg-elev group-hover:text-fg";
  const className = side
    ? `kw-tab kw-label flex h-6 w-full min-w-0 items-center gap-2 rounded-md pr-6 text-left whitespace-nowrap ${inGroup ? "pl-7" : "pl-2"} ${look} ${dragged ? "opacity-40" : ""}`
    : `kw-tab kw-label flex h-5 items-center gap-2 rounded-md whitespace-nowrap pr-3 pl-5 ${look} ${dragged ? "opacity-40" : ""}`;
  const label = side ? <span className="min-w-0 flex-1 truncate">{title}</span> : <span className="[text-box:trim-both_cap_alphabetic]">{title}</span>;
  const keys = side ? (
    <span className="group-hover:invisible">
      <Shortcut n={shortcut} inGroup={inGroup} />
    </span>
  ) : (
    <Shortcut n={shortcut} inGroup={inGroup} />
  );
  const close = (
    <button
      type="button"
      aria-label={`close tab ${title}`}
      title="close tab (⌘W)"
      className={`absolute top-1/2 hidden -translate-y-1/2 items-center justify-center rounded text-small leading-none text-fg-muted group-hover:flex hover:bg-fg/15 hover:text-fg ${side ? "right-1.5 size-4" : "left-1 size-3.5"}`}
      onClick={() => setUI((s) => S.requestCloseTab(s, tab.id))}
    >
      ✕
    </button>
  );
  const wrap = `group relative flex ${side ? "w-full" : ""}`;
  const menu = menuOn({ tabId: tab.id });
  // a field can't sit in a button: while named, the tab is a plain element around it
  if (renaming)
    return (
      <div className={wrap} style={noDrag} data-entry={inGroup ? undefined : ""} onContextMenu={menu}>
        <div role="tab" data-tab={tab.id} data-side={side || undefined} aria-selected={active} className={className}>
          <NameField label="tab name" initial={tab.name ?? ""} shown={title} onName={(name) => (s) => S.nameTab(s, tab.id, name)} className={side ? "w-full" : ""} />
          {keys}
        </div>
        {close}
      </div>
    );
  return (
    // not a window drag handle: dragging moves the tab, and Wails would take a double-click to zoom the window
    <div className={wrap} style={noDrag} data-entry={inGroup ? undefined : ""} onContextMenu={menu}>
      <button
        role="tab"
        data-tab={tab.id}
        data-side={side || undefined}
        aria-selected={active}
        aria-keyshortcuts={shortcut ? `${inGroup ? "Alt+" : ""}Meta+${shortcut}` : undefined}
        title={side ? title : tab.name ? undefined : "double-click to name the tab (⌘⇧I)"}
        onClick={() => show(tab.id)}
        onPointerDown={(e) => {
          if (e.button === 0) startTabDrag(tab.id, e.nativeEvent);
        }}
        onDoubleClick={() => setUI((s) => S.renameTab({ ...s, activeTab: index }, tab.id))}
        className={className}
      >
        {label}
        {keys}
      </button>
      {close}
    </div>
  );
}

/**
 * A group: a chip in the top bar, a header row above its tabs in the side
 * bar. A click shows the tab it shows (its most recently used), a
 * double-click names it, a drag moves it with its tabs, its ✕ (on hover)
 * closes them all; the ✕ sits where a tab's does (the top bar: left, the
 * side bar: the row's right end).
 */
function GroupItem({ group, count, holdsActive, title, shortcut, side }: { group: S.TabGroup; count: number; holdsActive: boolean; title: string; shortcut?: number; side?: boolean }) {
  const dragged = useTabDrag((d) => d.group === group.id);
  const renaming = useUI((s) => s.overlay?.kind === "renameGroup" && s.overlay.groupId === group.id);
  // the side bar lists the active tab under its header, which stays plain
  const lit = holdsActive && !side;
  const count_ = (
    <span aria-label="tabs in the group" className="kw-badge inline-flex h-4 min-w-[1.5em] items-center justify-center rounded bg-fg/10 px-1 text-small tracking-normal text-fg-muted tabular-nums">
      <span className="[text-box:trim-both_cap_alphabetic]">{count}</span>
    </span>
  );
  const close = (
    <button
      type="button"
      aria-label={`close group ${title}`}
      title="close the group with its tabs (⌥⌘W)"
      className={`absolute top-1/2 hidden -translate-y-1/2 items-center justify-center rounded text-small leading-none text-fg-muted group-hover:flex hover:bg-fg/15 hover:text-fg ${side ? "right-1.5 size-4" : "left-1 size-3.5"}`}
      onClick={() => setUI((s) => S.requestCloseGroup(s, group.id))}
    >
      ✕
    </button>
  );
  const frame = side
    ? `group relative flex w-full items-center rounded-md ${lit ? "bg-bg-tab text-fg" : "text-fg-muted hover:bg-bg-elev hover:text-fg"}`
    : `kw-tab group relative flex items-center rounded-md border ${lit ? "border-accent/70 bg-bg-tab text-fg" : "border-fg-muted/40 text-fg-muted hover:bg-bg-elev hover:text-fg"}`;
  // the label class on the button itself: buttons don't inherit text-transform (preflight)
  const inner = side ? "kw-label flex h-6 min-w-0 flex-1 items-center gap-2 pr-6 pl-2 text-left whitespace-nowrap" : "kw-label flex h-5 items-center gap-1.5 pr-2 pl-5 whitespace-nowrap";
  const keys = side ? (
    <span className="group-hover:invisible">
      <Shortcut n={shortcut} />
    </span>
  ) : (
    <Shortcut n={shortcut} />
  );
  return (
    <div className={`${frame} ${dragged ? "opacity-40" : ""}`} style={noDrag} data-entry="" data-group-item={group.id} data-lit={lit || undefined} onContextMenu={menuOn({ groupId: group.id })}>
      {renaming ? (
        <div data-group={group.id} className={inner}>
          <NameField label="group name" initial={group.name ?? ""} shown={title} onName={(name) => (s) => S.nameGroup(s, group.id, name)} className={side ? "w-full" : ""} />
        </div>
      ) : (
        <button
          type="button"
          data-group={group.id}
          aria-label={`group ${title}`}
          aria-current={holdsActive || undefined}
          aria-keyshortcuts={shortcut ? `Meta+${shortcut}` : undefined}
          title={`${title}: the tab used last · double-click to name the group (⌥⌘I)`}
          onClick={() => showGroup(group.id)}
          onPointerDown={(e) => {
            if (e.button === 0) startGroupDrag(group.id, e.nativeEvent);
          }}
          onDoubleClick={() => setUI((s) => S.renameGroup(s, group.id))}
          className={inner}
        >
          <span className={side ? "min-w-0 flex-1 truncate font-semibold" : "font-semibold [text-box:trim-both_cap_alphabetic]"}>{title}</span>
          {count_}
          {keys}
        </button>
      )}
      {close}
    </div>
  );
}

/** The right end of the top bar, the foot of the side bar: a new version, the port-forwards, the cheat sheet. */
function BarControls() {
  const forwards = usePortForwards((s) => s.list.length);
  // those that lost their connection: amber while all reconnect on their own, red when one waits for r/↻
  const down = usePortForwards((s) => downForwards(s.list));
  const waiting = usePortForwards((s) => s.list.some((f) => f.status === "lost"));
  // the live key (keybindings.yaml may rebind or unbind it)
  const listKey = useConfig((c) => c.bindings.find((b) => b.command === "portforward.list"));
  const listKeyText = listKey && prettyKey(listKey.key);
  const helpKey = useConfig((c) => c.bindings.find((b) => b.command === "help.toggle"));
  const helpKeyText = helpKey && prettyKey(helpKey.key);
  return (
    <>
      <UpdateHint />
      {forwards ? (
        <button
          type="button"
          aria-label="active port-forwards"
          title={`port-forwards${down ? `: ${down} lost ${down === 1 ? "its" : "their"} connection${waiting ? "" : ", reconnecting"}` : ""}${listKeyText ? ` (${listKeyText})` : ""}`}
          className={`self-center rounded px-3 hover:text-fg ${down ? (waiting ? "text-deleted" : "text-warn") : "text-fg-muted"}`}
          onClick={() => dispatch("portforward.list")}
        >
          ⇄ {forwards}
          {down ? ` · ${down} lost` : null}
        </button>
      ) : null}
      <button
        type="button"
        aria-label="keyboard shortcuts"
        data-help-button
        title={`keyboard shortcuts${helpKeyText ? ` (${helpKeyText})` : ""}`}
        className="mr-1 flex size-5 items-center justify-center self-center rounded-full border border-fg-muted/60 text-small leading-none text-fg-muted hover:border-fg hover:text-fg"
        onClick={() => dispatch("help.toggle")}
      >
        ?
      </button>
    </>
  );
}

/** A + that opens a tab where it is: in its group (the top bar's second row, the end of a group in the side bar), or outside any. */
function NewTab({ group, side, children }: { group?: string; side?: boolean; children: ReactNode }) {
  const look = side
    ? `flex w-full items-center gap-2 rounded-md text-left hover:bg-bg-elev hover:text-fg ${group ? "h-5 pl-7 text-fg-muted/70" : "h-6 pl-2 text-fg-muted"}`
    : "flex h-5 items-center rounded-md px-2 text-fg-muted hover:bg-bg-elev hover:text-fg";
  return (
    <button
      aria-label={group ? "new tab in the group" : "new tab"}
      // a pane (or a tab) dropped here gets a tab of its own, in this group
      data-new-tab={group ?? ""}
      style={noDrag}
      className={look}
      onClick={() => setUI((s) => S.newTab(s, { group }))}
    >
      {children}
    </button>
  );
}

/**
 * The tab bar above the panes (tabs.position: top). Its first row has the
 * ungrouped tabs and the groups (a chip each); while the active tab is in a
 * group, a second row has that group's tabs, set off below a
 * divider. Too many for a row
 * wrap into more (they keep their width); the panes give up the room.
 */
export function TopBar() {
  const { tabs, active, groups, entries, shows } = useBar();
  const titles = useTitles();
  const shownGroup = tabs[active]?.group;
  const row2 = shownGroup ? S.groupRange(tabs, shownGroup) : undefined;
  return (
    // Rounded 20px tabs in the 29px strip: the macOS window edge hides its top 2px, so 6px above and 3px below
    // center them in what shows (4px each), level with the traffic lights
    <nav role="tablist" data-tabbar="top" className="flex shrink-0 flex-col bg-bg" style={windowDrag}>
      <div data-row="1" className="flex min-h-7 flex-wrap items-center gap-1 pt-1.5 pr-2 pb-0.75 pl-2">
        {/* room for the traffic lights, on the first line only: wrapped lines (and the group's row) start at the left */}
        <div aria-hidden className="w-17 shrink-0 self-stretch" />
        {entries.map((e, k) => {
          const n = S.tabShortcut(k, entries.length);
          if ("tab" in e) return <TabItem key={tabs[e.tab]!.id} tab={tabs[e.tab]!} index={e.tab} active={e.tab === active} title={titles.tab(tabs[e.tab])} shortcut={n} />;
          const g = groups[e.group] ?? { id: e.group };
          return <GroupItem key={e.group} group={g} count={e.last - e.first + 1} holdsActive={active >= e.first && active <= e.last} title={titles.group(g, shows(e.group))} shortcut={n} />;
        })}
        <NewTab>+</NewTab>
        <div className="ml-auto flex self-center" style={noDrag}>
          <BarControls />
        </div>
      </div>
      {row2 ? (
        // set off from the first row's tabs (which may wrap into several lines too) by a divider and a tint
        <div data-row="2" aria-label="the group's tabs" className="flex min-h-6 flex-wrap items-center gap-1 border-t border-border bg-fg/5 pt-0.75 pr-2 pb-0.75 pl-2">
          {tabs.slice(row2.first, row2.last + 1).map((t, k) => (
            <TabItem key={t.id} tab={t} index={row2.first + k} active={row2.first + k === active} title={titles.tab(t)} shortcut={S.tabShortcut(k, row2.last - row2.first + 1)} inGroup />
          ))}
          <NewTab group={shownGroup}>+</NewTab>
        </div>
      ) : null}
    </nav>
  );
}

/**
 * The tab bar as a side bar (tabs.position: left): a row per tab, a group's
 * under its header (indented), ending with a +
 * for a tab in the group; the last row's + opens one outside any group. The
 * window's traffic lights sit above the rows; the bar's right edge resizes it.
 */
export function SideBar() {
  const { tabs, active, groups, entries, shows } = useBar();
  const titles = useTitles();
  const width = useSideWidth((w) => w.width);
  const activeId = tabs[active]?.id;
  // the width as last dragged
  useEffect(() => {
    bridge().tabsWidth().then((w) => w && useSideWidth.setState({ width: clampSideWidth(w) }), () => {});
  }, []);
  // the active tab's row stays in view
  useEffect(() => {
    if (activeId) document.querySelector(`[data-tabbar=side] [data-tab="${CSS.escape(activeId)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [activeId]);
  return (
    <aside data-tabbar="side" className="relative flex h-full shrink-0 flex-col border-r border-border bg-bg" style={{ width, ...windowDrag }}>
      <div className="shrink-0" style={{ height: 28 }} />
      <nav role="tablist" aria-orientation="vertical" className="flex min-h-0 flex-1 flex-col gap-px overflow-y-auto px-1.5 pb-1">
        {entries.map((e, k) => {
          const n = S.tabShortcut(k, entries.length);
          if ("tab" in e) return <TabItem key={tabs[e.tab]!.id} tab={tabs[e.tab]!} index={e.tab} active={e.tab === active} title={titles.tab(tabs[e.tab])} shortcut={n} side />;
          const g = groups[e.group] ?? { id: e.group };
          return (
            <div key={e.group} role="presentation" data-group-box={e.group} className="flex flex-col gap-px">
              <GroupItem group={g} count={e.last - e.first + 1} holdsActive={active >= e.first && active <= e.last} title={titles.group(g, shows(e.group))} shortcut={n} side />
              {tabs.slice(e.first, e.last + 1).map((t, i) => (
                <TabItem
                  key={t.id}
                  tab={t}
                  index={e.first + i}
                  active={e.first + i === active}
                  title={titles.tab(t)}
                  shortcut={active >= e.first && active <= e.last ? S.tabShortcut(i, e.last - e.first + 1) : undefined}
                  side
                  inGroup
                />
              ))}
              <NewTab group={e.group} side>
                + <span className="text-small">new tab</span>
              </NewTab>
            </div>
          );
        })}
        <NewTab side>
          + <span className="text-small">new tab</span>
        </NewTab>
      </nav>
      <div className="flex shrink-0 items-center justify-end px-1.5 py-1" style={noDrag}>
        <BarControls />
      </div>
      <SideResizer />
    </aside>
  );
}

/** The side bar's right edge: a drag resizes the bar (remembered), a double-click puts the default width back. */
function SideResizer() {
  const start = (down: PointerEvent) => {
    down.preventDefault();
    const w0 = useSideWidth.getState().width;
    const move = (e: PointerEvent) => useSideWidth.setState({ width: clampSideWidth(w0 + e.clientX - down.clientX) });
    const up = () => {
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", up, true);
      const w = useSideWidth.getState().width;
      if (w !== w0) void bridge().setTabsWidth(w).catch(() => {});
    };
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", up, true);
  };
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="resize the tab bar"
      title="drag to resize · double-click: the default width"
      className="absolute top-0 -right-0.5 z-10 h-full w-1.5 cursor-col-resize hover:bg-accent/40"
      style={noDrag}
      onPointerDown={(e) => {
        if (e.button === 0) start(e.nativeEvent);
      }}
      onDoubleClick={() => {
        useSideWidth.setState({ width: clampSideWidth(SIDE_WIDTH.default) });
        void bridge().setTabsWidth(0).catch(() => {});
      }}
    />
  );
}
