import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { openCluster } from "../commands";
import { chord, keyFor, prettyKey } from "../keys/keymap";
import { useConfig } from "../store/config";
import { bridge, setUI, useUI } from "../store/store";
import { useResizable } from "./Resizable";
import * as S from "../store/state";
import type { ClusterEntry, ClusterList, ClusterOpen } from "../transport/types";
import { cyclePlane, entryCard, isHeader, item as listItem, items as listItems, keepIndex, lines as listLines, sameLine, startOf, type Item, type Line, type Plane, type Section } from "./clusterList";
import { clusterPickerKeys } from "./clusterPickerKeys";
import { planeColor, planes as planeMarks } from "./location";
import { Badges, usePlainLabel } from "./Pane";
import { Clipped } from "./Clipped";
import { hintProps } from "./hint";
import { CellTooltip, type CellTooltipHandle } from "../grid/CellTooltip";
import type { RefObject } from "react";
import { useRealPointerMove } from "./realPointer";

/** ⌘⇧O: a cluster for the focused pane, a split below or a new tab. */
export function ClusterPicker() {
  const overlay = useUI((s) => s.overlay);
  if (overlay?.kind !== "clusters") return null;
  // mounted per open: the list is read anew, the text starts empty
  return <Picker paneId={overlay.pane} favorite={overlay.favorite} />;
}

const errorText = (e: unknown) => String((e as Error)?.message ?? e);

/** An entry's safety label and RO; a landscape's label as plain text under safety.chip: false, as in the pane header. Untitled: the line's card says it. */
function EntryBadges({ rule }: { rule: ClusterEntry["rule"] }) {
  return <Badges rule={rule} plain={usePlainLabel(rule)} titled={false} />;
}

/** A line's plane mark, kept small and quiet beside its cluster name; untitled: the line's card says it. */
function EntryMark({ entry }: { entry: ClusterEntry }) {
  const plane = entry.garden ? (entry.shoot ? (entry.controlPlane ? "controlPlane" : "shoot") : entry.seed ? "seed" : "garden") : undefined;
  const { icon, word } = plane ? planeMarks[plane] : { icon: "○", word: "cluster" };
  return (
    <span
      role="img"
      aria-label={word}
      className="w-4 shrink-0 text-center text-fg-muted"
      style={{ color: plane ? planeColor[plane] : undefined }}
    >
      {icon}
    </span>
  );
}

const planes: { value: Plane; label: string }[] = [
  { value: "shoot", label: "shoot" },
  { value: "controlPlane", label: "control plane" },
  { value: "garden", label: "garden" },
];
// where a pick opens, by the jump menu's keys (⏎ here, ⇧⏎ split, ⌘⏎ tab: rebindable together)
const runs: [string, S.ClusterTarget][] = [
  ["menu.run", "here"],
  ["menu.runSplit", "pane"],
  ["menu.runTab", "tab"],
];

/**
 * One field above the list. Empty, the list holds the recently opened
 * clusters (and gardenctl sessions' targets), the latest first, then the
 * favorites not among them, then the gardens; typing filters them in that
 * order, a favorite whose nickname matches first, a text gardenctl's patterns
 * match (a dashboard URL, an API host, shoot--project--name) adds its targets
 * on top of the rest, a path (/…, ~/…) a kubeconfig file. ↑/↓ move; as in the
 * ⌘J menu, ⏎ opens in the focused pane, ⇧⏎ in a split below, ⌘⏎ in a new tab
 * (a click, ⇧-click, ⌘-click too); a shoot, its control plane or its Shoot
 * object in the garden as the footer's toggle says (⇥, ⇧⇥ back), Esc
 * closes; the clipboard button beside the field imports a kubeconfig. ⌘B
 * (F2, ☆, ✎) opens the highlighted line's favorite
 * form above the list: nickname, namespace and resource it starts in; ⏎
 * stars it (saves), Esc cancels, ★ unstars. It opens listing nothing, with
 * ⌘O over it (in a favorite's namespace), a favorite with a resource listing
 * that. Resolving a Gardener target may take a login (the garden's exec
 * plugin): the dialog stays until it's done or failed.
 */
function Picker({ paneId, favorite }: { paneId: string; favorite?: ClusterEntry }) {
  const id = useId();
  // the whole text of what is cut short (Clipped)
  const tooltip = useRef<CellTooltipHandle>(null);
  // the buttons' hints: a card of their own, without a header (hint)
  const hints = useRef<CellTooltipHandle>(null);
  const moved = useRealPointerMove();
  const [list, setList] = useState<ClusterList>();
  const [text, setText] = useState("");
  const [matches, setMatches] = useState<ClusterEntry[]>([]);
  // a star or a nickname changes the matches' marks too: they're fetched again
  const [marked, setMarked] = useState(0);
  // a shoot name in several projects: the choices replace the list
  const [choices, setChoices] = useState<ClusterEntry[]>();
  const [active, setActive] = useState(0);
  const [busy, setBusy] = useState<string>();
  // the favorite's form of a line, as filled so far
  const [form, setForm] = useState<FavoriteForm>();
  const bindings = useConfig((s) => s.bindings);
  const recentLimit = useConfig((s) => s.config?.config.clusters?.recentLimit);
  const keyOf = (cmd: string) => keyFor(bindings, cmd, "menu");
  // a shoot line opens the shoot, its control plane or its Shoot in the garden: shoot at every open
  const [plane, setPlane] = useState<Plane>("shoot");
  const [error, setError] = useState<string>();
  const now = useMemo(() => new Date(), [list]);
  const live = useRef(false);
  const field = useRef<HTMLInputElement>(null);
  const { root, rect, style, grips } = useResizable("open cluster", { w: 480, h: 200 });
  // starred, unstarred or saved: the highlight stays on that line through the reloads that follow
  const keep = useRef<ClusterEntry>(undefined);
  // ⌘B in a pane: its line's form opens once the list is there, filled as Go proposes
  const opening = useRef(favorite);

  const load = () => {
    setMarked((n) => n + 1);
    return bridge().clusters().then(setList, (e: unknown) => setError(errorText(e)));
  };
  useEffect(() => {
    live.current = true;
    let current = true;
    void bridge().clusters().then(
      (list) => { if (current) setList(list); },
      (e: unknown) => { if (current) setError(errorText(e)); },
    );
    return () => { current = false; live.current = false; };
  }, [recentLimit]);
  // the patterns are matched in Go (gardenctl's regexps); a later answer for an older text is dropped
  useEffect(() => {
    let live = true;
    if (!text.trim()) return setMatches([]);
    bridge()
      .matchTarget(text)
      .then(
        (m) => live && setMatches(m),
        () => live && setMatches([]),
      );
    return () => {
      live = false;
    };
  }, [text, marked]);

  const shown: Item[] = useMemo(() => {
    if (choices) return choices.map((e) => listItem(e, plane, now));
    const its = listItems(list, matches, text, now, plane);
    // a pane's cluster neither recent, starred nor a garden (a terminal's gardenctl target): listed on top
    const all = [...(list?.recent ?? []), ...(list?.favorites ?? []), ...(list?.gardens ?? [])];
    return favorite && list && !all.some((e) => sameLine(e, favorite)) ? [listItem(favorite, plane, now), ...its] : its;
  }, [list, matches, text, choices, now, plane, favorite]);
  // the empty field's groups (recent, favorites, gardens), each collapsible: expanded at every open
  const [collapsed, setCollapsed] = useState<ReadonlySet<Section>>(new Set());
  const grouped = !choices && !text.trim();
  const lines: Line[] = useMemo(() => listLines(shown, grouped, collapsed), [shown, grouped, collapsed]);
  // a new list (typed text, matches arriving, a forgotten entry): the highlight stays on its
  // entry while the text is empty (browsing), else goes to the first pickable match; a toggled
  // plane keeps it on its line, as does a star or a nickname
  const [prev, setPrev] = useState({ lines, plane });
  if (prev.lines !== lines) {
    setPrev({ lines, plane });
    const was = keep.current ? { row: keep.current } : text.trim() && prev.plane === plane ? undefined : prev.lines[active];
    setActive(keepIndex(was, lines));
  }
  const at = lines[active];
  const cur = isHeader(at) ? undefined : at;
  // a group's header: ⏎ (or a click) toggles it, ← collapses the highlighted line's group, → expands it
  const fold = (section: Section, shut: boolean) =>
    setCollapsed((c) => {
      if (c.has(section) === shut) return c;
      const next = new Set(c);
      if (shut) next.add(section);
      else next.delete(section);
      return next;
    });

  useEffect(() => {
    const want = opening.current;
    if (!want || !list) return;
    opening.current = undefined;
    const i = lines.findIndex((x) => !isHeader(x) && sameLine(x.row, want));
    const line = lines[i];
    if (isHeader(line) || !line) return;
    setActive(i);
    setForm(formOf(line.row, want));
  }, [list, lines]);

  const close = () => setUI(S.closeOverlay);
  const finishOpen = async (o: ClusterOpen, to: S.ClusterTarget, e?: ClusterEntry) => {
    if (!live.current) return; // closed or reopened while resolving / reading the clipboard
    if (o.choices?.length) {
      setChoices(o.choices);
      setActive(0);
      return;
    }
    close();
    const start = e ? startOf(e, o) : { namespace: o.namespace ?? "", resource: "" };
    await openCluster(paneId, o.cluster, start.namespace, to, start.resource);
  };
  const pick = async (it: Item | undefined, to: S.ClusterTarget) => {
    if (!it || busy) return;
    if (it.entry.disabled) return setError(it.entry.disabled);
    setError(undefined);
    setBusy(it.entry.garden ? `resolving ${it.label}… (the garden may ask to log in)` : `opening ${it.label}…`);
    try {
      await finishOpen(await bridge().openCluster(it.entry), to, it.entry);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(undefined);
    }
  };
  const importClipboard = async (to: S.ClusterTarget) => {
    if (busy) return;
    // the button disables itself while busy, dropping the focus out of the dialog: Esc must still close it
    field.current?.focus();
    setError(undefined);
    setBusy("importing kubeconfig from clipboard…");
    try {
      const contents = await bridge().pasteText();
      if (!live.current) return;
      await finishOpen(await bridge().importKubeconfig(contents), to);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(undefined);
    }
  };
  const forget = (it: Item) => {
    bridge()
      .forgetCluster(it.row)
      .then(load, (e: unknown) => setError(errorText(e)));
  };
  // ⌘B, F2, ☆, ✎: the line's favorite form, filled with its favorite's values
  const openForm = (it: Item | undefined) => {
    if (!it || busy || choices) return;
    setError(undefined);
    setForm(formOf(it.row));
  };
  const closeForm = () => {
    setForm(undefined);
    field.current?.focus();
  };
  // ⏎ in the form: stars the line (a shoot's with its control plane), or saves its favorite
  const saveForm = async () => {
    if (!form || busy) return;
    try {
      await bridge().saveFavorite(form.row, form.nickname.trim(), { namespace: form.namespace.trim(), resource: form.resource.trim() });
    } catch (e) {
      return setError(errorText(e));
    }
    setError(undefined);
    keep.current = form.row;
    closeForm();
    await load();
  };
  // ★: unstars, nickname and start with it; the line stays where it's listed otherwise
  const unstar = async (row: ClusterEntry) => {
    if (busy) return;
    setError(undefined);
    keep.current = row;
    if (form) closeForm();
    try {
      await bridge().unfavoriteCluster(row);
    } catch (e) {
      setError(errorText(e));
    }
    await load();
  };
  // ⌘B (cluster.favorite) comes through the dispatcher: the keymap sees keys before the field. Set as
  // the list commits (a layout effect), so it acts on the line shown even right after a reload
  useLayoutEffect(() => {
    const keys = { favorite: () => void (form ? saveForm() : openForm(cur)) };
    clusterPickerKeys.current = keys;
    return () => {
      if (clusterPickerKeys.current === keys) clusterPickerKeys.current = undefined;
    };
  });
  const move = (d: number) => {
    const n = lines.length;
    keep.current = undefined;
    setForm(undefined);
    if (n) setActive((a) => (a + d + n) % n);
  };

  const starKey = keyFor(bindings, "cluster.favorite", "dialog");
  // the form stars the shoot line (with its control plane): its Shoot in the garden is no plane of its own
  const formLine = form && listItem(form.row, plane === "garden" ? "shoot" : plane, now);
  const hint = busy ?? error ?? (list?.errors?.length ? list.errors.join("; ") : text.trim() && !shown.length ? "nothing matches: gardenctl's patterns are in ~/.garden/gardenctl-v2.yaml" : undefined);
  useEffect(() => {
    tooltip.current?.hide();
    hints.current?.hide();
  }, [lines]);
  /** A line's card, whenever it's hovered: all it knows of the cluster (entryCard); none over its buttons, which show their hints instead. */
  const rowTip = (it: Item, li: HTMLElement, target: EventTarget | null) => {
    const button = target instanceof Element ? target.closest("button") : null;
    if (button && li.contains(button)) tooltip.current?.leave();
    else tooltip.current?.show(entryCard(it, now), li.getBoundingClientRect());
  };
  useEffect(() => {
    const hide = () => {
      tooltip.current?.hide();
      hints.current?.hide();
    };
    window.addEventListener("resize", hide);
    window.addEventListener("blur", hide);
    return () => {
      window.removeEventListener("resize", hide);
      window.removeEventListener("blur", hide);
    };
  }, []);

  return (
    <div
      ref={root}
      role="dialog"
      aria-label="open cluster"
      style={style}
      className={`absolute z-30 flex flex-col border border-accent bg-bg-elev shadow-dialog ${rect ? "" : "top-16 left-1/2 max-h-[70vh] w-[44rem] max-w-[90vw] -translate-x-1/2"}`}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          if (choices) return setChoices(undefined);
          close();
        }
      }}
    >
      {grips}
      <div className="m-2 flex shrink-0 items-center gap-2">
        <input
          ref={field}
          role="combobox"
          aria-label="cluster"
          aria-expanded={lines.length > 0}
          aria-controls={`${id}-list`}
          aria-autocomplete="list"
          aria-activedescendant={at ? `${id}-${active}` : undefined}
          autoFocus
          autoComplete="off"
          spellCheck={false}
          placeholder="nickname, recent cluster, gardener dashboard URL, shoot--project--name, kubeconfig path"
          className="min-w-0 flex-1 rounded border border-border bg-bg px-2 py-1 text-fg outline-none focus:border-accent"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setChoices(undefined);
            setError(undefined);
            setForm(undefined);
            keep.current = undefined;
          }}
          onKeyDown={(e) => {
            const ctrl = e.ctrlKey && !e.metaKey && !e.altKey;
            if (e.key === "ArrowDown" || (ctrl && e.key === "n")) {
              e.preventDefault();
              move(1);
            } else if (e.key === "ArrowUp" || (ctrl && e.key === "p")) {
              e.preventDefault();
              move(-1);
            } else if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
              e.preventDefault();
              keep.current = undefined;
              setForm(undefined);
              setActive(e.key === "ArrowUp" ? 0 : Math.max(0, lines.length - 1));
            } else if (grouped && (e.key === "ArrowLeft" || e.key === "ArrowRight") && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
              // the field is empty: no caret to move
              const section = isHeader(at) ? at.header : at?.section;
              if (!section) return;
              e.preventDefault();
              keep.current = undefined;
              setForm(undefined);
              if (e.key === "ArrowLeft") setActive(lines.findIndex((x) => isHeader(x) && x.header === section));
              fold(section, e.key === "ArrowLeft");
            } else if (e.key === "Tab" && !e.metaKey && !e.ctrlKey && !e.altKey) {
              e.preventDefault();
              setPlane((p) => cyclePlane(p, e.shiftKey ? -1 : 1));
            } else if (e.key === "F2") {
              e.preventDefault();
              openForm(cur);
            } else {
              const c = chord(e);
              const to = runs.find(([cmd]) => keyOf(cmd) === c)?.[1] ?? (c === "Enter" ? "here" : undefined);
              if (!to) return;
              e.preventDefault();
              e.stopPropagation();
              if (isHeader(at)) fold(at.header, !at.collapsed);
              else void pick(cur, to);
            }
          }}
        />
        <button
          type="button"
          disabled={!!busy}
          aria-label="from clipboard"
          {...hintProps(hints, "use kubeconfig from clipboard")}
          className="flex shrink-0 items-center self-stretch rounded border border-border px-2 text-fg-muted hover:border-accent hover:text-fg focus-visible:outline-accent disabled:opacity-50"
          onClick={(e) => void importClipboard(e.shiftKey ? "pane" : e.metaKey ? "tab" : "here")}
        >
          <ClipboardIcon />
        </button>
      </div>
      {hint && (
        <div role="status" aria-label="cluster status" className={`mx-2 mb-1 max-h-[30vh] shrink-0 overflow-auto whitespace-pre-wrap break-words ${error ? "text-deleted" : "text-fg-muted"} select-text`}>
          {hint}
        </div>
      )}
      {choices && <div className="mx-2 mb-1 text-fg-muted">the shoot exists in several projects: pick one (esc: back)</div>}
      {form && formLine && (
        <div
          // another line's form starts anew, the nickname field focused
          key={lineKey(form.row)}
          role="group"
          aria-label="favorite"
          className="mx-2 mb-2 flex shrink-0 flex-col gap-1.5 rounded border border-accent p-2 text-fg-muted"
          onKeyDown={(e) => {
            // the form's own ⏎ and Esc: the dialog stays
            if (e.key === "Enter") {
              e.preventDefault();
              e.stopPropagation();
              void saveForm();
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              setError(undefined);
              closeForm();
            }
          }}
        >
          <div className="flex items-center gap-2">
            <span className={form.row.favorite ? "text-accent" : undefined}>{form.row.favorite ? "★" : "☆"}</span>
            <Clipped tooltip={tooltip} text={`${formLine.label} · ${formLine.detail}`}>
              <span className="text-fg">{formLine.label}</span> · {formLine.detail}
            </Clipped>
            {form.row.favorite && (
              <button type="button" className="ml-auto shrink-0 rounded border border-border px-1.5 leading-tight hover:border-deleted hover:text-deleted" onClick={() => void unstar(form.row)}>
                unstar
              </button>
            )}
          </div>
          <div className="flex gap-2">
            <FormField label="nickname" autoFocus value={form.nickname} placeholder="a word to type here" onChange={(nickname) => setForm({ ...form, nickname })} />
            <FormField label="namespace" value={form.namespace} placeholder="as it starts · * all" onChange={(namespace) => setForm({ ...form, namespace })} />
            <FormField label="resource" value={form.resource} placeholder="none: ⌘O picks" onChange={(resource) => setForm({ ...form, resource })} />
          </div>
          <div>
            ⏎ {form.row.favorite ? "save" : "star"} · esc cancel{form.row.shoot ? " · a control plane always starts in its shoot's namespace" : ""}
          </div>
        </div>
      )}
      <ul
        id={`${id}-list`}
        role="listbox"
        aria-label="clusters"
        className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto border-t border-border"
        onScroll={() => {
          tooltip.current?.hide();
          hints.current?.hide();
        }}
      >
        {lines.map((line, i) =>
          isHeader(line) ? (
            <li
              key={`\u0000${line.header}`}
              id={`${id}-${i}`}
              role="option"
              aria-selected={i === active}
              aria-expanded={!line.collapsed}
              aria-label={`${line.header}, ${line.count}`}
              data-header={line.header}
              ref={i === active ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}
              onMouseDown={(e) => {
                e.preventDefault();
                setActive(i);
                fold(line.header, !line.collapsed);
              }}
              onMouseMove={(e) => {
                if (moved(e)) setActive(i);
                tooltip.current?.leave();
              }}
              className={`flex cursor-default items-center gap-1.5 px-2 pt-1 text-tiny tracking-wide uppercase ${i === active ? "bg-bg-hover text-fg" : "text-fg-muted"} ${i > 0 ? "mt-1 border-t border-border" : ""}`}
            >
              <span aria-hidden className="w-4 text-center">{line.collapsed ? "▸" : "▾"}</span>
              {line.header}
              <span className="opacity-60">{line.count}</span>
            </li>
          ) : (
            <ClusterLine
              key={`${i}\u0000${line.label}\u0000${line.detail}`}
              id={`${id}-${i}`}
              it={line}
              active={i === active}
              choosing={!!choices}
              starKey={starKey}
              hints={hints}
              onMouseDown={(e) => {
                e.preventDefault();
                setActive(i);
                void pick(line, e.shiftKey ? "pane" : e.metaKey ? "tab" : "here");
              }}
              onMouseMove={(e) => {
                if (moved(e)) setActive(i);
                rowTip(line, e.currentTarget, e.target);
              }}
              onMouseLeave={() => tooltip.current?.leave()}
              onEdit={() => {
                setActive(i);
                openForm(line);
              }}
              onStar={() => {
                setActive(i);
                if (line.row.favorite) void unstar(line.row);
                else openForm(line);
              }}
              onForget={() => forget(line)}
            />
          ),
        )}
      </ul>
      <div className="flex items-center gap-3 border-t border-border px-2 py-0.5 text-fg-muted">
        <Toggle hints={hints} label="gardener shoot" keyHint="⇥" options={planes} value={plane} onChange={setPlane} dim={!cur?.row.shoot} />
        <Clipped tooltip={tooltip} aria-label="keys" className="ml-auto" text={`${pretty(keyOf("menu.run"), "⏎")} here · ${pretty(keyOf("menu.runSplit"), "⇧⏎")} split · ${pretty(keyOf("menu.runTab"), "⌘⏎")} tab${starKey ? ` · ${prettyKey(starKey)} star` : ""} · esc close`} />
      </div>
      <CellTooltip ref={tooltip} label="cluster details" />
      <CellTooltip ref={hints} label="hint" />
    </div>
  );
}

/**
 * A cluster's line, flowing: its safety label, kind, name, where it lives (a
 * gardenctl session's marked), ★ and nickname if starred, the highlighted
 * line's buttons (✎ ☆/★ ✕); then when it was last opened, at the line's end. Where gives way first, then the name; the label, marks, nickname,
 * buttons and time never do.
 */
function ClusterLine({ id, it, active, choosing, starKey, hints, onMouseDown, onMouseMove, onMouseLeave, onEdit, onStar, onForget }: {
  id: string;
  it: Item;
  active: boolean;
  choosing: boolean;
  starKey: string | undefined;
  hints: RefObject<CellTooltipHandle | null>;
  onMouseDown: (e: React.MouseEvent<HTMLLIElement>) => void;
  onMouseMove: (e: React.MouseEvent<HTMLLIElement>) => void;
  onMouseLeave: () => void;
  onEdit: () => void;
  onStar: () => void;
  onForget: () => void;
}) {
  const { row, entry } = it;
  const buttons = active && (!choosing || row.from === "recent");
  return (
    <li
      id={id}
      role="option"
      aria-selected={active}
      aria-disabled={entry.disabled ? true : undefined}
      ref={active ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}
      onMouseDown={onMouseDown}
      onMouseMove={onMouseMove}
      onMouseLeave={onMouseLeave}
      className={`flex cursor-default items-center gap-2 px-2 py-0.5 ${active ? "bg-bg-hover text-fg" : "text-fg-muted"} ${entry.disabled ? "opacity-50" : ""}`}
    >
      <span className="flex min-w-0 flex-1 items-center gap-2">
        {entry.rule.label || entry.rule.readOnly ? (
          <span className="flex shrink-0 gap-1 whitespace-nowrap">
            <EntryBadges rule={entry.rule} />
          </span>
        ) : null}
        <EntryMark entry={entry} />
        <span data-clip="label" className="min-w-0 truncate text-fg">{highlight(it.label, it.hits)}</span>
        {/* a path cut at its start: its end tells the files apart */}
        {/* only the room the name leaves (basis 0, up to its own width): a shrink of its own would take
            a sliver off the name too, cutting it with an ellipsis that's too small to measure */}
        <span data-clip="detail" className={`ml-1 max-w-max min-w-0 flex-[1_1_0] truncate ${entry.kubeconfig?.length ? "[direction:rtl] text-left" : ""}`}>
          {entry.kubeconfig?.length ? `\u200e${it.where}\u200e` : it.where}
        </span>
        {/* typing: the hidden name it matched by, where its name and where don't show it */}
        {it.via && (
          <span aria-label="matched by" className="max-w-max min-w-0 flex-[1_1_0] truncate">
            · {highlight(it.via.text, it.via.hits)}
          </span>
        )}
        {it.gardenctl && <span className="shrink-0 rounded border border-border px-1 text-tiny leading-tight">session</span>}
        {entry.disabled && <span className="max-w-max min-w-0 flex-[1_1_0] truncate italic">{entry.disabled}</span>}
        {(row.favorite || row.nickname) && (
          <span className="flex shrink-0 items-center gap-1">
            {row.favorite && (
              <span role="img" aria-label="favorite" className="text-accent">
                <span className={glyphLift["★"]}>★</span>
              </span>
            )}
            {row.nickname && (
              <span aria-label="nickname" className="rounded border border-border px-1 leading-tight text-fg">
                {highlight(row.nickname, it.nickHits ?? [])}
              </span>
            )}
          </span>
        )}
        {buttons && (
          <span className="ml-auto flex shrink-0 items-center gap-1">
            {!choosing && row.favorite && (
              <RowButton hints={hints} label={`edit favorite ${it.label}`} title={`edit favorite${starKey ? ` (${prettyKey(starKey)})` : ""}`} onPress={onEdit}>
                ✎
              </RowButton>
            )}
            {!choosing && (
              <RowButton
                hints={hints}
                label={`${row.favorite ? "unstar" : "star"} ${it.label}`}
                title={row.favorite ? "unstar" : `star…${starKey ? ` (${prettyKey(starKey)})` : ""}`}
                pressed={!!row.favorite}
                onPress={onStar}
              >
                {row.favorite ? "★" : "☆"}
              </RowButton>
            )}
            {row.from === "recent" && (
              <RowButton hints={hints} label={`forget ${it.label}`} title="forget" danger onPress={onForget}>
                ✕
              </RowButton>
            )}
          </span>
        )}
      </span>
      {/* at the line's end, so times line up on their right edge; never cut */}
      <span aria-label="used" className="shrink-0 whitespace-nowrap tabular-nums opacity-75">{it.used}</span>
    </li>
  );
}

/** A line's favorite form as filled so far: the line, its nickname and where it starts. */
interface FavoriteForm {
  row: ClusterEntry;
  nickname: string;
  namespace: string;
  resource: string;
}

/** The form of a line, filled with values' favorite (the line's own, or Go's proposal for a pane). */
const formOf = (row: ClusterEntry, values: ClusterEntry = row): FavoriteForm => ({
  row,
  nickname: values.nickname ?? "",
  namespace: values.start?.namespace ?? "",
  resource: values.start?.resource ?? "",
});

const lineKey = (e: ClusterEntry) => [e.garden, e.project, e.namespace, e.shoot, e.seed, e.context, ...(e.kubeconfig ?? [])].join("\u0000");

function FormField({ label, value, placeholder, autoFocus, onChange }: { label: string; value: string; placeholder: string; autoFocus?: boolean; onChange: (v: string) => void }) {
  return (
    <label className="flex min-w-0 flex-1 flex-col gap-0.5">
      {label}
      <input
        aria-label={label}
        autoFocus={autoFocus}
        autoComplete="off"
        spellCheck={false}
        value={value}
        placeholder={placeholder}
        className="rounded border border-border bg-bg px-1.5 py-0.5 text-fg outline-none focus:border-accent"
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}

/** How far a glyph's ink sits below the middle of its line box (SF Mono and its fallbacks). */
const glyphLift: Record<string, string> = { "★": "relative -top-[0.07em]", "☆": "relative -top-[0.07em]", "✕": "relative -top-[0.04em]" };

/** The field's clipboard button: a kubeconfig copied there, imported. */
function ClipboardIcon() {
  return (
    <svg aria-hidden viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="8" y="2" width="8" height="4" rx="1" />
      <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" />
    </svg>
  );
}

/** A small button at a line's end, its title as a hint; a press doesn't pick the line, and the field keeps the focus. */
function RowButton({ hints, label, title, pressed, danger, onPress, children }: { hints: RefObject<CellTooltipHandle | null>; label: string; title: string; pressed?: boolean; danger?: boolean; onPress: () => void; children: string }) {
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-label={label}
      aria-pressed={pressed}
      {...hintProps(hints, title)}
      onMouseDown={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onPress();
      }}
      className={`shrink-0 rounded border border-border px-1.5 leading-tight ${pressed ? "text-accent" : "text-fg-muted"} ${danger ? "hover:border-deleted hover:text-deleted" : "hover:border-accent hover:text-fg"}`}
    >
      <span className={glyphLift[children]}>{children}</span>
    </button>
  );
}

/** A segmented toggle in the footer: clicked, or cycled by its key in the field. */
function Toggle<T extends string>({ hints, label, keyHint, options, value, onChange, dim }: { hints: RefObject<CellTooltipHandle | null>; label: string; keyHint: string; options: { value: T; label: string }[]; value: T; onChange: (v: T) => void; dim?: boolean }) {
  return (
    <span role="radiogroup" aria-label={label} {...hintProps(hints, `${label} (${keyHint}, ⇧${keyHint} back)`)} className={`flex items-center gap-1 ${dim ? "opacity-50" : ""}`}>
      <span className="mr-0.5">{keyHint}</span>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          tabIndex={-1}
          // the field keeps the focus
          onMouseDown={(e) => {
            e.preventDefault();
            onChange(o.value);
          }}
          className={`rounded border px-1.5 leading-tight ${o.value === value ? "border-accent text-fg" : "border-border hover:text-fg"}`}
        >
          {o.label}
        </button>
      ))}
    </span>
  );
}

const pretty = (key: string | undefined, fallback: string) => (key ? prettyKey(key) : fallback);

function highlight(text: string, hits: number[]) {
  if (!hits.length) return text;
  const set = new Set(hits);
  return [...text].map((ch, i) =>
    set.has(i) ? (
      <b key={i} className="font-bold text-accent">
        {ch}
      </b>
    ) : (
      ch
    ),
  );
}
