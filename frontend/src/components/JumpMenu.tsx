import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { placeMenu, rowLocators, type Anchor } from "../actions/anchor";
import { firstJumpable, jumpItems, jumpable, sectionTitle, useJump } from "../actions/jump";
import { runJump } from "../commands";
import { CellTooltip, type CellTooltipHandle } from "../grid/CellTooltip";
import { useConfig } from "../store/config";
import { bridge, setUI, useUI } from "../store/store";
import { keyFor, prettyKey } from "../keys/keymap";
import { usePressAway } from "./usePressAway";

/**
 * ⌘J: where the selected row leads — its namespace, its owners up the chain
 * (the direct ones at once, the chain checked and filled in when looked up),
 * what it owns and refers to; from its YAML first what the field at the
 * cursor refers to. Go computes every entry as a pipeline (internal/relations);
 * ⏎ shows it in this pane (⌘← goes back), ⇧⏎ in a split below, ⌘⏎ in a
 * new tab. The owned scan (any kind owned by this UID) runs only on request.
 * A Gardener row of a garden first lists its clusters (shoot, control plane,
 * seed), opened as a ⌘⇧O pick: resolved only when chosen, ⌘⏎ in a new tab.
 * Observability Links (a shoot's row, any row on a shoot) opens in place:
 * its links listed below it, looked up the first time; a link opens in the browser.
 */
export function JumpMenu() {
  const overlay = useUI((s) => s.overlay);
  const serverId = useUI((s) => (s.overlay ? s.panes[s.overlay.pane]?.serverId : undefined));
  if (overlay?.kind !== "jump" || !serverId || !overlay.key) return null;
  return <Menu key={`${serverId}:${overlay.key}:${JSON.stringify(overlay.managers)}`} serverId={serverId} rowKey={overlay.key} />;
}

function Menu({ serverId, rowKey }: { serverId: string; rowKey: string }) {
  const index = useUI((s) => s.overlay?.index ?? 0);
  const at = useUI((s) => s.overlay?.at);
  const rowIndex = useUI((s) => s.overlay?.rowIndex);
  // opened from an object's YAML: the text and cursor line, read once (the menu is for that moment)
  const [field] = useState(() => useUI.getState().overlay?.yaml);
  const [managers] = useState(() => useUI.getState().overlay?.managers);
  const [blame] = useState(() => useUI.getState().overlay?.blame);
  const el = useRef<HTMLDivElement>(null);
  const tooltip = useRef<CellTooltipHandle>(null);
  usePressAway(el, "jump");
  const { rel, items, scanning, resolving, linksOpen, linksLoading, owners, ownersError } = useJump();
  const checkingOwners = !!rel?.ownersPending && !owners && !ownersError;
  const [error, setError] = useState<string>();
  const bindings = useConfig((s) => s.bindings);
  const showTooltip = (text: string, source: HTMLElement) => tooltip.current?.show(text, source.getBoundingClientRect());
  const keyOf = (cmd: string) => {
    const k = keyFor(bindings, cmd, "menu");
    return k && prettyKey(k);
  };

  // the relations, then (on request) the owned scan; both keep the highlight by entry id
  const select = (next: ReturnType<typeof jumpItems>, keepId?: string) => {
    const i = keepId ? next.findIndex((x) => x.id === keepId && jumpable(x)) : -1;
    const index = i >= 0 ? i : firstJumpable(next);
    setUI((s) => (s.overlay?.kind === "jump" ? { ...s, overlay: { ...s.overlay, index } } : s));
  };
  useEffect(() => {
    useJump.setState({ items: [], rel: undefined }, true);
    let live = true;
    // the field section (looked up from the YAML at the cursor) and the relations come together: the highlight starts once
    const fieldRels = field
      ? bridge()
          .fieldRelations(serverId, field.text, field.line)
          .catch((e: unknown) => [{ id: "field:error", section: "field" as const, label: "references at the cursor", gone: String((e as Error)?.message ?? e) }])
      : Promise.resolve(undefined);
    const lineManagers = blame && field
      ? bridge().blame(serverId, rowKey, field.text).then((r) => [...new Set(r.lines.find((l) => l.line === field.line)?.owners.map((o) => o.manager) ?? [])]).catch(() => [])
      : Promise.resolve(undefined);
    const lookup = managers ? bridge().managerRelations(serverId, rowKey, managers) : bridge().relations(serverId, rowKey);
    // the owner chain (a lookup per owner, one level after the other) starts alongside and is filled in when done
    const owners = managers
      ? undefined
      : bridge()
          .relationOwners(serverId, rowKey)
          .then(
            (o) => ({ owners: o }),
            (e: unknown) => ({ ownersError: String((e as Error)?.message ?? e) }),
          );
    Promise.all([lookup, fieldRels, lineManagers])
      .then(
        ([r, f, m]) => {
          if (!live) return;
          const scan = () => runScan(serverId, rowKey, select);
          const toggleLinks = () => runToggleLinks(serverId, rowKey, select);
          const next = jumpItems(r, { field: f, managers: m });
          useJump.setState({ rel: r, field: f, managers: m, items: next, scan, toggleLinks }, true);
          select(next);
          if (!r.ownersPending || !owners) return;
          void owners.then((patch) => {
            if (!live || useJump.getState().rel !== r) return;
            const cur = { ...useJump.getState(), ...patch };
            const at = cur.items[useUI.getState().overlay?.index ?? -1]?.id;
            const items = jumpItems(r, cur);
            useJump.setState({ ...patch, items });
            select(items, at);
          });
        },
        (e) => live && setError(String((e as Error)?.message ?? e)),
      );
    return () => {
      live = false;
      useJump.setState({ items: [], rel: undefined }, true);
    };
  }, [serverId, rowKey]);

  // anchored like the ⌘⏎ menu: to the pointer (right-click), else below the row
  const [pos, setPos] = useState<{ x: number; y: number; above: boolean }>();
  useLayoutEffect(() => {
    const m = el.current;
    if (!m) return;
    const loc = rowLocators.get(serverId);
    const box = rowIndex !== undefined ? loc?.row(rowIndex) : undefined;
    const viewport = loc?.viewport();
    const anchor: Anchor | undefined = at
      ? { kind: "point", ...at }
      : box && viewport
        ? { kind: "row", row: box, viewport }
        : viewport
          ? { kind: "row", row: { ...viewport, height: 0 }, viewport }
          : undefined;
    setPos(anchor && placeMenu(anchor, { width: m.offsetWidth, height: m.offsetHeight }, { width: window.innerWidth, height: window.innerHeight }));
  }, [serverId, rowIndex, at?.x, at?.y, items.length, !!error]);

  useEffect(() => {
    el.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: "nearest" });
  }, [index, items]);

  useEffect(() => { tooltip.current?.hide(); }, [items, pos]);
  useEffect(() => {
    const hide = () => tooltip.current?.hide();
    window.addEventListener("resize", hide);
    window.addEventListener("blur", hide);
    return () => {
      window.removeEventListener("resize", hide);
      window.removeEventListener("blur", hide);
    };
  }, []);

  const title = rel ? `${rel.kind.toLowerCase()} ${rel.name}${rel.namespace ? ` · ${rel.namespace}` : ""}` : "…";
  return (
    <div
      ref={el}
      role="menu"
      aria-label={`jump from ${rel?.name ?? "…"}`}
      aria-busy={(!rel && !error) || scanning || !!resolving || linksLoading || checkingOwners || undefined}
      className={`absolute z-40 flex max-h-[80vh] w-96 flex-col overflow-y-auto border border-accent bg-bg-elev py-1 shadow-menu ${pos ? "" : "top-24 left-1/2 -translate-x-1/2"}`}
      style={pos ? { left: pos.x, top: pos.y } : undefined}
      onScroll={() => tooltip.current?.hide()}
    >
      <div className="kw-strip flex border-b border-border px-3 pb-1 text-fg-muted">
        <span className="truncate" onMouseMove={(e) => showTooltip(title, e.currentTarget)} onMouseLeave={() => tooltip.current?.leave()}>
          jump from <span className="text-fg">{title}</span>
        </span>
        <span className="ml-auto shrink-0 pl-2">
          ⏎ here · {keyOf("menu.runSplit") ?? "⇧⏎"} split · {keyOf("menu.runTab") ?? "⌘⏎"} tab
        </span>
      </div>
      {managers ? <div className="border-b border-border px-3 py-1 text-small text-fg-muted">Candidates in this cluster, across namespaces. A manager name does not identify the writer.</div> : null}
      {error ? <div role="alert" className="px-3 py-0.5 text-deleted">{error}</div> : null}
      {!rel && !error ? <div className="px-3 py-0.5 text-fg-muted">{managers ? "looking for controllers and pods…" : field ? "looking up references and relations…" : "looking up relations…"}</div> : null}
      {items.map((it, i) => (
        <div key={it.id}>
          {i === 0 || items[i - 1]!.section !== it.section ? (
            <div role="separator" aria-label={sectionTitle[it.section]} className={`kw-label px-3 text-small text-fg-muted uppercase ${i > 0 ? "mt-1 border-t border-border pt-1" : ""}`}>
              {sectionTitle[it.section]}
            </div>
          ) : null}
          <button
            role="menuitem"
            aria-disabled={it.disabled ? true : undefined}
            aria-expanded={it.toggle ? !!linksOpen : undefined}
            data-active={i === index || undefined}
            className={`flex w-full items-baseline gap-2 py-0.5 pr-3 text-left ${i === index ? "bg-bg-hover" : ""} ${it.disabled ? "text-fg-muted" : "text-fg"}`}
            style={{ paddingLeft: `${0.75 + (it.indent ?? 0) * 0.75}rem` }}
            onMouseMove={(e) => {
              if (!it.disabled) setUI((s) => (s.overlay?.kind === "jump" && s.overlay.index !== i ? { ...s, overlay: { ...s.overlay, index: i } } : s));
              showTooltip([it.label, it.disabled ?? it.note].filter(Boolean).join("\n"), e.currentTarget);
            }}
            onMouseLeave={() => tooltip.current?.leave()}
            onFocus={(e) => showTooltip([it.label, it.disabled ?? it.note].filter(Boolean).join("\n"), e.currentTarget)}
            onBlur={() => tooltip.current?.leave()}
            onClick={(e) => void runJump(i, e.shiftKey ? "pane" : e.metaKey ? "tab" : "here")}
          >
            <span className={it.header ? "shrink-0" : "truncate"}>
              {it.indent && it.section === "owner" ? "↑ " : ""}
              <Label label={it.label} type={it.type} muted={!!it.disabled} />
            </span>
            {it.disabled ? <span className="truncate text-small">· {it.disabled}</span> : null}
            {!it.disabled && it.note ? <span className="truncate text-small text-fg-muted">· {it.note}</span> : null}
            <span className="ml-auto shrink-0 text-fg-muted">{it.detail}</span>
          </button>
        </div>
      ))}
      <CellTooltip ref={tooltip} label="jump details" />
    </div>
  );
}

/**
 * An entry's label with its resource type set apart from the name, in the
 * color of the resource in a pane's header (a disabled entry's stays muted).
 */
function Label({ label, type, muted }: { label: string; type?: string; muted: boolean }) {
  if (!type || !label.startsWith(type)) return <>{label}</>;
  return (
    <>
      <span data-part="type" className={muted ? undefined : "text-accent"}>
        {type}
      </span>
      {label.slice(type.length)}
    </>
  );
}

/**
 * Observability Links: ⏎ opens its links below it (looked up the first
 * time, the highlight on the first) and closes them again; an error stays
 * on the entry, ⏎ tries again.
 */
function runToggleLinks(serverId: string, rowKey: string, select: (items: ReturnType<typeof jumpItems>, keepId?: string) => void) {
  const st = useJump.getState();
  if (!st.rel || st.linksLoading) return;
  const update = (patch: Partial<typeof st>) => {
    const cur = { ...useJump.getState(), ...patch };
    const items = jumpItems(cur.rel!, cur);
    useJump.setState({ ...patch, items });
    return items;
  };
  const opened = (items: ReturnType<typeof jumpItems>) => select(items, items.find((i) => i.url)?.id ?? "links");
  if (st.linksOpen) return void select(update({ linksOpen: false }), "links");
  if (st.links) return void opened(update({ linksOpen: true }));
  select(update({ linksLoading: true, linksError: undefined }), "links");
  bridge()
    .observabilityLinks(serverId, rowKey)
    .then(
      (links) => {
        if (useJump.getState().rel !== st.rel) return; // menu closed or moved on
        opened(update({ linksLoading: false, linksOpen: true, links }));
      },
      (e) => {
        if (useJump.getState().rel !== st.rel) return;
        select(update({ linksLoading: false, linksError: String((e as Error)?.message ?? e) }), "links");
      },
    );
}

/**
 * The owned scan. For a cluster-scoped owner it lists every type in every
 * namespace, so the first ⏎ only asks (the entry says so) and the second runs it.
 */
function runScan(serverId: string, rowKey: string, select: (items: ReturnType<typeof jumpItems>, keepId?: string) => void) {
  const st = useJump.getState();
  if (!st.rel || st.scanning || st.scanned) return;
  const update = (patch: Partial<typeof st>) => {
    const cur = { ...useJump.getState(), ...patch };
    const items = jumpItems(cur.rel!, cur);
    useJump.setState({ ...patch, items });
    return items;
  };
  if (st.rel.scanAll && !st.scanAsked) return void select(update({ scanAsked: true }), "scan");
  select(update({ scanning: true, scanError: undefined }), "scan");
  bridge()
    .ownedScan(serverId, rowKey)
    .then(
      (r) => {
        if (useJump.getState().rel !== st.rel) return; // menu closed or moved on
        select(update({ scanning: false, scanned: r }));
      },
      (e) => {
        if (useJump.getState().rel !== st.rel) return;
        select(update({ scanning: false, scanError: String((e as Error)?.message ?? e) }), "scan");
      },
    );
}
