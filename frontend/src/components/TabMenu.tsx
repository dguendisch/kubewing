import { useLayoutEffect, useRef, useState } from "react";
import { placeMenu } from "../actions/anchor";
import { keyFor, prettyKey } from "../keys/keymap";
import { useConfig } from "../store/config";
import { setUI, useUI } from "../store/store";
import * as S from "../store/state";
import { runTabMenu, tabMenuItems, targetsActive } from "./tabActions";
import { useTitles } from "./TabBar";
import { usePressAway } from "./usePressAway";

/**
 * Right-click on a tab or a group: what the bar's keys do, for that tab or
 * group. j/k or arrows move, ⏎ or a click runs, Esc or a press elsewhere closes.
 */
export function TabMenu() {
  const open = useUI((s) => s.overlay?.kind === "tabMenu");
  return open ? <Menu /> : null;
}

function Menu() {
  const s = useUI();
  const o = s.overlay!;
  const el = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ x: number; y: number }>();
  const bindings = useConfig((c) => c.bindings);
  const titles = useTitles();
  usePressAway(el, "tabMenu");
  const items = tabMenuItems(s);
  const keys = targetsActive(s);
  const index = o.index ?? 0;

  useLayoutEffect(() => {
    const m = el.current;
    if (!m || !o.at) return;
    setPos(placeMenu({ kind: "point", ...o.at }, { width: m.offsetWidth, height: m.offsetHeight }, { width: window.innerWidth, height: window.innerHeight }));
  }, [o.at?.x, o.at?.y, items.length]);

  // its tab or group closed (another window, a session ending): nothing to act on
  useLayoutEffect(() => {
    if (!items.length) setUI((x) => (x.overlay?.kind === "tabMenu" ? S.closeOverlay(x) : x));
  }, [items.length]);

  const g = o.groupId ? s.groups?.[o.groupId] : undefined;
  const range = g ? S.groupRange(s.tabs, g.id) : undefined;
  const title = g ? titles.group(g, s.tabs[S.groupTab(s, g.id)]) : titles.tab(s.tabs.find((t) => t.id === o.tabId));
  return (
    <div
      ref={el}
      role="menu"
      aria-label={`${g ? "group" : "tab"} ${title}`}
      className="absolute z-40 flex w-64 flex-col border border-accent bg-bg-elev py-1 shadow-menu"
      style={pos ? { left: pos.x, top: pos.y } : { visibility: "hidden" }}
      // the keyboard focus stays where it is (the table, a shell)
      onMouseDown={(e) => e.preventDefault()}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="truncate border-b border-border px-3 pb-1 text-fg-muted">
        <span className="text-fg">{title}</span> · {g ? `group of ${range ? range.last - range.first + 1 : 0} tabs` : "tab"}
      </div>
      {items.map((it, i) => {
        const key = keys && it.command ? keyFor(bindings, it.command, "table") : undefined;
        return (
          <div key={it.label}>
            {i > 0 && items[i - 1]!.group !== it.group ? <div role="separator" className="my-1 border-t border-border" /> : null}
            <button
              type="button"
              role="menuitem"
              aria-disabled={it.disabled ? true : undefined}
              aria-keyshortcuts={key}
              title={it.disabled}
              data-active={i === index || undefined}
              className={`flex w-full items-baseline gap-2 px-3 py-0.5 text-left ${i === index ? "bg-bg-hover" : ""} ${
                it.disabled ? "text-fg-muted" : it.group === "danger" ? "text-deleted" : "text-fg"
              }`}
              onMouseMove={() => {
                if (!it.disabled) setUI((x) => (x.overlay?.kind === "tabMenu" && x.overlay.index !== i ? { ...x, overlay: { ...x.overlay, index: i } } : x));
              }}
              onClick={() => setUI((x) => runTabMenu(x, i))}
            >
              <span>{it.label}</span>
              {it.disabled ? <span className="truncate text-small">· {it.disabled}</span> : null}
              <span className="ml-auto text-fg-muted">{key ? prettyKey(key) : null}</span>
            </button>
          </div>
        );
      })}
    </div>
  );
}
