import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { placeMenu, type Anchor } from "../actions/anchor";
import { prettyKey, type CommandId } from "../keys/keymap";
import { useConfig } from "../store/config";
import { setUI } from "../store/store";
import * as S from "../store/state";
import type { TreeRow } from "./model";

export interface RelationshipAction {
  id: string;
  label: string;
  group: "view" | "navigate";
  command?: CommandId;
  splitCommand?: CommandId;
  disabled?: string;
  run: () => void;
  split?: () => void;
}

/** The table menu's presentation and anchoring, acting on a tree path instead of a source row. */
export function RelationshipMenu({ paneId, row, menu, items, tree, onRun }: {
  paneId: string;
  row: TreeRow;
  menu: S.Overlay;
  items: RelationshipAction[];
  tree: RefObject<HTMLDivElement | null>;
  onRun: (index: number, split?: boolean) => void;
}) {
  const el = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<ReturnType<typeof placeMenu>>();
  const bindings = useConfig((s) => s.bindings);
  const index = menu.index ?? 0;
  const object = row.node?.object;
  const name = object?.name ?? row.group?.label ?? (row.more ? "Load more…" : "No related objects");
  const itemId = (i: number) => paneId + ":relationship-action:" + i;
  const shortcut = (cmd?: CommandId) => {
    const b = cmd && bindings.find((b) => b.command === cmd && (!b.when?.length || b.when.includes("relationships")));
    return b ? prettyKey(b.key) : undefined;
  };
  const highlight = (i: number) => setUI((s) => s.overlay?.kind === "relationshipMenu" && s.overlay.pane === paneId && s.overlay.key === row.path ? { ...s, overlay: { ...s.overlay, index: i } } : s);
  // As in the table menu, a stationary pointer must not steal the keyboard default.
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const hoverArmed = useRef(false);
  const onPointer = (e: React.MouseEvent, i: number) => {
    if (!hoverArmed.current) {
      const p = pointer.current;
      if (!p) return void (pointer.current = { x: e.clientX, y: e.clientY });
      if (Math.abs(e.clientX - p.x) < 2 && Math.abs(e.clientY - p.y) < 2) return;
      hoverArmed.current = true;
    }
    if (!items[i]?.disabled && i !== index) highlight(i);
  };

  useLayoutEffect(() => { if (pos) el.current?.focus({ preventScroll: true }); }, [!!pos]);
  useLayoutEffect(() => {
    const place = () => {
      const m = el.current, viewport = tree.current?.getBoundingClientRect();
      const box = document.getElementById(paneId + ":" + row.path)?.getBoundingClientRect();
      if (!m || !viewport) return;
      const anchor: Anchor = menu.at ? { kind: "point", ...menu.at } : { kind: "row", row: box ?? { x: viewport.x, y: viewport.y, width: viewport.width, height: 0 }, viewport };
      setPos(placeMenu(anchor, { width: m.offsetWidth, height: m.offsetHeight }, { width: window.innerWidth, height: window.innerHeight }));
    };
    place();
    const viewport = tree.current;
    window.addEventListener("resize", place);
    viewport?.addEventListener("scroll", place);
    return () => { window.removeEventListener("resize", place); viewport?.removeEventListener("scroll", place); };
  }, [paneId, row.path, menu.at?.x, menu.at?.y, items.length, bindings]);
  useEffect(() => { el.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: "nearest" }); }, [index]);
  useEffect(() => {
    const away = (e: MouseEvent) => {
      if (e.target instanceof Node && el.current?.contains(e.target)) return;
      setUI((s) => s.overlay?.kind === "relationshipMenu" && s.overlay.pane === paneId ? S.closeOverlay(s) : s);
    };
    window.addEventListener("mousedown", away, { capture: true });
    return () => window.removeEventListener("mousedown", away, { capture: true });
  }, [paneId]);

  // A portal keeps the floating menu outside the pane's clipped scroll/layout area.
  return createPortal(<div ref={el} role="menu" aria-label={`actions for ${name}`} aria-activedescendant={items[index] ? itemId(index) : undefined} tabIndex={-1}
    data-placement={pos ? (pos.above ? "above" : "below") : undefined}
    className="fixed z-40 flex max-h-[calc(100vh-8px)] w-80 max-w-[calc(100vw-8px)] flex-col overflow-y-auto border border-accent bg-bg-elev py-1 shadow-menu outline-none"
    style={pos ? { left: pos.x, top: pos.y } : { visibility: "hidden" }}
    onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); }} onContextMenu={(e) => e.preventDefault()}>
    <div className="border-b border-border px-3 pb-1 text-fg-muted">
      <span className="text-fg">{name}</span>{object ? ` · ${object.kind.toLowerCase()}${object.namespace ? ` · ${object.namespace}` : ""}` : null}
    </div>
    {items.map((it, i) => {
      const key = shortcut(it.command), splitKey = shortcut(it.splitCommand);
      return <div key={it.id}>
        {i > 0 && items[i - 1]!.group !== it.group ? <div role="separator" className="my-1 border-t border-border" /> : null}
        <button id={itemId(i)} role="menuitem" tabIndex={-1} aria-disabled={it.disabled ? true : undefined} aria-keyshortcuts={key} title={it.disabled}
          data-active={i === index || undefined}
          className={`flex w-full items-baseline gap-2 px-3 py-0.5 text-left ${i === index ? "bg-bg-hover" : ""} ${it.disabled ? "text-fg-muted" : "text-fg"}`}
          onMouseMove={(e) => onPointer(e, i)} onClick={() => onRun(i)}>
          <span>{it.label}</span>
          {it.disabled ? <span className="truncate text-small">· {it.disabled}</span> : null}
          <span className="ml-auto text-fg-muted">{key}</span>
          {splitKey ? <span className="text-small text-fg-muted" title={`${splitKey}: in a split to the right`}>· {splitKey} split</span> : null}
        </button>
      </div>;
    })}
    {!items.length ? <div className="px-3 py-0.5 text-fg-muted">No actions for this relationship</div> : null}
  </div>, document.body);
}
