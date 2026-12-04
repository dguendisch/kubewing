import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { placeMenu } from "../actions/anchor";
import { moveHistory, openHistoryList, pickHistory } from "../commands";
import { useConfig } from "../store/config";
import { prettyKey } from "../keys/keymap";
import { setUI, useUI } from "../store/store";
import * as S from "../store/state";
import { describeHistory, describeView } from "./history";
import { ResourceName } from "./ResourceName";

/** How long a press on ← / → takes to open the history list instead of going one step. */
const holdMs = 400;

type Dir = "back" | "forward";

/**
 * Top left of a table pane, as in a browser: ← back and → forward, greyed
 * out when there's nowhere to go. A click goes one step; holding the button
 * (or a right-click) lists that history, the nearest view first.
 */
export function HistoryButtons({ pane }: { pane: S.PaneState }) {
  return (
    <span className="flex shrink-0 items-center">
      <HistoryButton pane={pane} dir="back" />
      <HistoryButton pane={pane} dir="forward" />
    </span>
  );
}

function HistoryButton({ pane, dir }: { pane: S.PaneState; dir: Dir }) {
  const list = dir === "back" ? pane.back : pane.forward;
  const next = list?.at(-1);
  // the live key (keybindings.yaml may rebind or unbind it)
  const key = useConfig((c) => c.bindings.find((b) => b.command === `history.${dir}`)?.key);
  const open = useUI((s) => s.overlay?.kind === "history" && s.overlay.pane === pane.id && s.overlay.dir === dir);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // the press opened the list (or closed it): the click that ends it goes nowhere
  const swallow = useRef(false);
  const el = useRef<HTMLButtonElement>(null);
  useEffect(() => () => clearTimeout(timer.current), []);

  const showList = () => {
    const b = el.current?.getBoundingClientRect();
    if (b) openHistoryList(pane.id, dir, { x: b.left, y: b.bottom });
  };
  const title = next
    ? `${dir} to ${describeHistory(next, pane.spec.context).label}${key ? ` (${prettyKey(key)})` : ""} · hold for the list (${list!.length})`
    : dir === "back" ? "nothing to go back to" : "nothing to go forward to";
  return (
    <button
      ref={el}
      type="button"
      aria-label={dir}
      aria-haspopup="menu"
      aria-expanded={open}
      data-history={`${pane.id}:${dir}`}
      // while its list is open: lit as the top bar's active tab (the theme styles in theme.css)
      data-lit={open || undefined}
      title={title}
      disabled={!next}
      className={`kw-button rounded-md px-1 text-base leading-none ${open ? "bg-bg-tab text-fg" : next ? "text-fg hover:bg-bg-hover" : "text-fg-muted opacity-40"}`}
      onMouseDown={(e) => {
        // keep the keyboard focus where it is (table or field); the pane still gets focused (section)
        e.preventDefault();
        if (e.button !== 0) return;
        swallow.current = false;
        if (open) {
          swallow.current = true; // a press on the open list's button closes it, as a browser does
          return setUI(S.closeOverlay);
        }
        timer.current = setTimeout(() => {
          swallow.current = true;
          showList();
        }, holdMs);
      }}
      onMouseUp={() => clearTimeout(timer.current)}
      onMouseLeave={() => clearTimeout(timer.current)}
      onClick={() => {
        if (swallow.current) return void (swallow.current = false);
        void moveHistory(dir, pane.id);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        clearTimeout(timer.current);
        if (!open) showList();
      }}
    >
      {dir === "back" ? "←" : "→"}
    </button>
  );
}

/**
 * The list a held ← / → opens, below the button: that history's views, the
 * nearest first (index i is i+1 steps). j/k or arrows move, ⏎ or a click
 * goes there, Esc or a click elsewhere closes.
 */
export function HistoryList() {
  const o = useUI((s) => s.overlay);
  const pane = useUI((s) => (s.overlay?.kind === "history" ? s.panes[s.overlay.pane] : undefined));
  const el = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ x: number; y: number }>();
  const entries = o?.kind === "history" ? [...((o.dir === "back" ? pane?.back : pane?.forward) ?? [])].reverse() : [];

  useLayoutEffect(() => {
    const m = el.current;
    if (!m || o?.kind !== "history" || !o.at) return setPos(undefined);
    setPos(placeMenu({ kind: "point", ...o.at }, { width: m.offsetWidth, height: m.offsetHeight }, { width: window.innerWidth, height: window.innerHeight }));
  }, [o?.kind, o?.at?.x, o?.at?.y, entries.length]);

  // a dropdown: a press anywhere else closes it (its own button toggles it itself)
  const open = o?.kind === "history";
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      const t = e.target instanceof Element ? e.target : null;
      if (t && (el.current?.contains(t) || t.closest("[data-history]"))) return;
      setUI((s) => (s.overlay?.kind === "history" ? S.closeOverlay(s) : s));
    };
    window.addEventListener("mousedown", away, { capture: true });
    return () => window.removeEventListener("mousedown", away, { capture: true });
  }, [open]);

  if (o?.kind !== "history" || !pane || entries.length === 0) return null;
  const index = o.index ?? 0;
  return (
    <div
      ref={el}
      role="menu"
      aria-label={`${o.dir} history`}
      className="absolute z-40 flex max-h-[70vh] w-96 flex-col overflow-y-auto border border-accent bg-bg-elev py-1 shadow-menu"
      style={pos ? { left: pos.x, top: pos.y } : { visibility: "hidden" }}
      // the pane under it must not take the press (it would refocus and close this)
      onMouseDown={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      {entries.map((h, i) => (
        <button
          key={i}
          role="menuitem"
          aria-label={Object.values(describeHistory(h, pane.spec.context)).filter(Boolean).join(" ")}
          data-active={i === index || undefined}
          className={`flex w-full items-center gap-2 px-3 py-0.5 text-left text-fg ${i === index ? "bg-bg-hover" : ""}`}
          onMouseMove={() => setUI((s) => (s.overlay?.kind === "history" && s.overlay.index !== i ? { ...s, overlay: { ...s.overlay, index: i } } : s))}
          onClick={() => void pickHistory(i)}
        >
          <HistoryView entry={h} context={pane.spec.context} />
        </button>
      ))}
    </div>
  );
}

/**
 * An entry as the pane header shows its view: the context (only another
 * cluster's), the resource chip, the namespace; a tree's mode and root
 * after them, a table's filters muted. The spaces keep its text readable.
 */
function HistoryView({ entry, context }: { entry: S.HistoryEntry; context?: string }) {
  const { spec, relationships: rel } = entry;
  const root = rel?.root.object;
  const other = spec.context && spec.context !== context ? S.clusterLabel(spec.context) : undefined;
  const namespace = root ? root.namespace : spec.namespace;
  const detail = root ? "" : describeView(spec, context).detail;
  return (
    <>
      {other ? <span className="shrink-0">{other} </span> : null}
      <ResourceName pane={root ? { spec, type: root.resource || root.kind.toLowerCase() } : { spec, type: entry.table?.type, ambiguous: entry.table?.ambiguous }} />{" "}
      <span className="shrink-0 text-fg-muted">{namespace ? `-n ${namespace}` : root ? "cluster-scoped" : "-A"}</span>
      {rel ? (
        <>
          {" "}
          <span className="shrink-0 font-semibold text-accent">{rel.mode === "access" ? "Access" : rel.mode === "rbac" ? "RBAC" : "Relationship tree"}</span>{" "}
          <span className="truncate">{root!.name || "custom check"}</span>
        </>
      ) : null}
      {detail ? <span className="truncate text-small text-fg-muted"> {detail}</span> : null}
    </>
  );
}
