import { useLayoutEffect, useRef, useState } from "react";
import { setUI } from "../store/store";
import * as S from "../store/state";
import type { FilterField } from "../store/state";
import { prettyKey } from "../keys/keymap";
import { useKey } from "./Travel";
import { DraftField } from "./DraftField";
import { GrepField, type FieldBarKeys } from "./GrepField";
import { appliedOf, insertAfter, kindHint, kindTag, kinds, newFieldKind, onBackspaceEmpty, replaceKind, shownFields } from "./filterBarModel";

const fieldClass = "kw-lcd w-full rounded border border-border bg-bg px-2 py-0.5 text-fg outline-none focus:border-accent";
const chipTone = "bg-[color-mix(in_srgb,var(--color-fg-muted)_30%,transparent)]";

function Loupe() {
  return (
    <svg aria-hidden viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.6">
      <circle cx="7" cy="7" r="4.5" />
      <path d="M10.5 10.5 14 14" strokeLinecap="round" />
    </svg>
  );
}

/**
 * The search button: alone while no filter is in use (loupe and `/`), else after the fields as the
 * add button (loupe and +), which ⇥ from the last field reaches.
 */
export function SearchButton({ onOpen, add, onFocus, onBlur }: { onOpen: () => void; add?: boolean; onFocus?: () => void; onBlur?: () => void }) {
  const key = useKey("filter.focus");
  return (
    <button
      type="button"
      aria-label={add ? "add search field" : "search"}
      title={add ? "add a search field (its mode chip chooses grep, full YAML, labels or CEL)" : `search: grep, full YAML, label selector, CEL${key ? ` (${prettyKey(key)})` : ""}`}
      className="kw-lcd flex shrink-0 cursor-pointer items-center gap-1 rounded border border-border bg-bg px-2 py-0.5 text-fg-muted outline-none hover:text-fg focus-visible:border-accent focus-visible:text-fg"
      onMouseDown={(e) => e.preventDefault()}
      onFocus={onFocus}
      onBlur={onBlur}
      onClick={onOpen}
    >
      <Loupe />
      {add ? "+" : key ? prettyKey(key) : null}
    </button>
  );
}

/**
 * A field's mode in front of its text, a grey chip with ▾: a click, or ↑/↓ (⇧⇥ from the text gets
 * there), lists the modes; ⏎ or a click picks one, Esc goes back to the text. Modes other fields
 * use are greyed out. Its width sets where the field's text starts.
 */
function ModeChip({ kind, taken, onPick, onFocus, animate, onAnimated }: { kind: FilterField; taken: readonly FilterField[]; onPick: (k: FilterField) => void; onFocus: () => void; animate: boolean; onAnimated: () => void }) {
  const chip = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(kinds.indexOf(kind));
  useLayoutEffect(() => {
    const el = chip.current;
    el?.parentElement?.style.setProperty("--kw-tag-w", `${el.offsetLeft + el.offsetWidth}px`);
  }, [kind]);
  const show = () => { setActive(kinds.indexOf(kind)); setOpen(true); };
  const pick = (k: FilterField) => {
    if (taken.includes(k)) return;
    setOpen(false);
    onPick(k);
  };
  const move = (d: 1 | -1) => {
    let i = active;
    for (let n = 0; n < kinds.length; n++) {
      i = (i + d + kinds.length) % kinds.length;
      if (!taken.includes(kinds[i]!)) break;
    }
    setActive(i);
  };
  return (
    <>
      <button
        ref={chip}
        type="button"
        aria-label="search mode"
        aria-haspopup="listbox"
        aria-expanded={open}
        title={`search mode: ${kindHint[kind]} (click or ↓ to change)`}
        className={`${animate ? "kw-filter-tag " : ""}absolute top-1/2 left-1 z-10 flex -translate-y-1/2 cursor-pointer items-center gap-0.5 rounded-sm ${chipTone} px-1.5 text-[0.8em] leading-[1.6] text-fg outline-none focus-visible:ring-1 focus-visible:ring-accent`}
        onMouseDown={(e) => { e.preventDefault(); chip.current?.focus(); }}
        onFocus={onFocus}
        onBlur={() => setOpen(false)}
        onAnimationEnd={(e) => {
          e.stopPropagation();
          e.currentTarget.classList.remove("kw-filter-tag");
          onAnimated();
        }}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            if (!open) show();
            else move(e.key === "ArrowDown" ? 1 : -1);
          } else if (open && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            pick(kinds[active]!);
          } else if (open && e.key === "Escape") {
            // the list closes, the text gets the keys again
            e.preventDefault();
            e.stopPropagation();
            setOpen(false);
            onPick(kind);
          } else if (e.key === "Tab") setOpen(false);
        }}
      >
        {kindTag[kind]}
        <svg aria-hidden viewBox="0 0 10 10" width="8" height="8" fill="currentColor"><path d="M1.5 3.5h7L5 7.5z" /></svg>
      </button>
      {open ? (
        <ul role="listbox" aria-label="search modes" className="absolute top-full left-0 z-40 mt-px min-w-72 whitespace-nowrap border border-border bg-bg-elev py-0.5 shadow-menu">
          {kinds.map((k, i) => {
            const off = taken.includes(k);
            return (
              <li
                key={k}
                role="option"
                aria-selected={i === active}
                aria-disabled={off || undefined}
                className={`flex cursor-pointer items-center gap-2 px-2 py-0.5 ${i === active ? "bg-bg-hover" : ""} ${off ? "cursor-default opacity-50" : ""}`}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => !off && setActive(i)}
                onClick={() => pick(k)}
              >
                <span className={`rounded-sm ${chipTone} px-1.5 text-[0.8em] leading-[1.6] text-fg`}>{kindTag[k]}</span>
                <span className="text-fg-muted">{kindHint[k]}</span>
                {off ? <span className="ml-auto text-fg-muted">in use</span> : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </>
  );
}

const patchOf = (k: FilterField, v: string): Partial<S.PaneSpec> =>
  k === "grep" ? { grep: v } : k === "find" ? { find: v || undefined } : k === "labels" ? { labelSelector: v } : { filter: v };

/**
 * A table pane's filters: the search button while no filter is in use, else a field per filter in use,
 * in the order added (see filterBarModel.ts), and the add button. A new field starts as grep; its mode
 * chip changes the mode, keeping the text.
 */
export function FilterBar({ pane, filterField, apply }: { pane: S.PaneState; filterField?: FilterField; apply: (patch: Partial<S.PaneSpec>) => void }) {
  const bar = useRef<HTMLDivElement>(null);
  const inputs = useRef<Partial<Record<FilterField, HTMLInputElement | null>>>({});
  // a field changing mode replaces its input: the old one's blur mustn't leave the filter
  const switching = useRef(false);
  // the text a field changing mode takes along, for the new mode's field as it mounts
  const carry = useRef<{ kind: FilterField; text: string }>(undefined);
  // what each field holds (a label or CEL draft isn't applied yet): a field with text stays
  const [texts, setTexts] = useState<Partial<Record<FilterField, string>>>({});
  // the add button has the focus: the field focused before isn't (its draft status goes)
  const [atAdd, setAtAdd] = useState(false);
  const applied = appliedOf(pane.spec);
  for (const k of kinds) if (texts[k] && !applied[k]) applied[k] = " ";
  const order = pane.filterOrder ?? [];
  const shown = shownFields(order, applied, filterField);
  // Only what you open in the bar animates: a new field grows in, a new mode's chip slides in. A re-mount,
  // a new split's copy or a filter set elsewhere shows as it is. Once played, the class goes: the browser
  // replays a CSS animation whenever the element is put back into the page (a split resized re-parents the pane).
  const seen = useRef<FilterField[] | null>(null);
  const grownSlots = useRef(new Set<number>());
  const slidChips = useRef(new Set<FilterField>());
  if (seen.current && filterField) {
    const prev = seen.current;
    shown.forEach((k, i) => {
      if (i >= prev.length) grownSlots.current.add(i);
      if (!prev.includes(k)) slidChips.current.add(k);
    });
  }
  for (const i of grownSlots.current) if (i >= shown.length) grownSlots.current.delete(i);
  for (const k of slidChips.current) if (!shown.includes(k)) slidChips.current.delete(k);
  seen.current = shown;

  const inBar = (t: EventTarget | null) => t instanceof Node && !!bar.current?.contains(t);
  // Focused by key (not a click), the field's text comes selected, so typing replaces it.
  // Its mode chip, focused itself, keeps the focus.
  useLayoutEffect(() => {
    const active = document.activeElement;
    const target = filterField ? inputs.current[filterField] : undefined;
    if (filterField && target && !target.parentElement?.contains(active)) {
      target.focus();
      target.select();
    } else if (!filterField && inBar(active)) (active as HTMLElement).blur();
    switching.current = false;
    carry.current = undefined;
  }, [filterField]);

  const toTable = () => setUI((s) => (s.focus === "filter" ? { ...s, focus: "table" } : s));
  const go = (field: FilterField | undefined, filterOrder?: FilterField[]) =>
    setUI((s) => {
      const t = S.updatePane(S.focusPane(s, pane.id), pane.id, (p) => ({ ...p, filterOrder: filterOrder ?? p.filterOrder, lastFilterField: field ?? p.lastFilterField }));
      return field ? { ...t, focus: "filter", filterField: field } : { ...t, focus: t.focus === "filter" ? "table" : t.focus };
    });
  // a field reached directly (⌥/, the menu bar, a click) keeps the place it was shown at
  const focus = (f: FilterField) => () => go(f, shown);
  const toField = (f: FilterField, filterOrder?: FilterField[]) => {
    go(f, filterOrder);
    inputs.current[f]?.focus(); // already the focused field: the effect won't run
  };

  const switchMode = (field: FilterField, to: FilterField) => {
    if (to === field) return toField(field);
    switching.current = true;
    carry.current = { kind: to, text: texts[field] ?? "" };
    if (appliedOf(pane.spec)[field]) apply(patchOf(field, ""));
    go(to, replaceKind(order, shown, field, to));
  };
  const add = () => {
    const k = newFieldKind(shown, applied);
    if (k) toField(k, shown.includes(k) ? shown : insertAfter(shown, shown[shown.length - 1]!, k));
  };

  const keys = (field: FilterField): FieldBarKeys => ({
    chip: <ModeChip kind={field} taken={shown.filter((k) => k !== field)} onPick={(to) => switchMode(field, to)} onFocus={focus(field)} animate={slidChips.current.has(field)} onAnimated={() => slidChips.current.delete(field)} />,
    seed: carry.current?.kind === field ? carry.current.text : undefined,
    // to the field before (or after); none left: back to the table, the button shows again
    onBackspaceEmpty: () => go(onBackspaceEmpty(shown, field)),
    onText: (text) => setTexts((t) => ((t[field] ?? "") === text ? t : { ...t, [field]: text })),
  });

  if (!shown.length) return <SearchButton onOpen={() => go("grep")} />;
  return (
    <div
      ref={bar}
      className="order-last flex w-full min-w-0 gap-2 @3xl/pane:order-none @3xl/pane:w-[clamp(14rem,calc(100cqw-40rem),31rem)] @3xl/pane:shrink-0"
      onBlur={(e) => {
        if (switching.current || inBar(e.relatedTarget)) return;
        toTable();
      }}
    >
      {shown.map((field, i) => {
        const focused = filterField === field && !atAdd;
        // the focused field gets more room; a new field grows in
        const box = `${grownSlots.current.has(i) ? "kw-filter-in " : ""}min-w-0 ${focused ? "flex-5" : "flex-3"}`;
        const common = { focused, onDone: toTable, onFocus: focus(field), onBlur: () => {}, bar: keys(field), placeholder: kindHint[field] };
        const ref = (el: HTMLInputElement | null) => { inputs.current[field] = el; };
        return (
          <div
            key={i}
            className={box}
            onAnimationEnd={(e) => {
              if (e.target !== e.currentTarget) return;
              e.currentTarget.classList.remove("kw-filter-in");
              grownSlots.current.delete(i);
            }}
          >
            {field === "grep" || field === "find" ? (
              <GrepField
                key={field}
                ref={ref}
                {...common}
                applied={field === "grep" ? pane.spec.grep : pane.spec.find ?? ""}
                onApply={(v) => apply(patchOf(field, v))}
                withinFilter={inBar}
                box="w-full"
                {...(field === "find" ? { label: "yaml search", scope: "the objects' keys and values (full YAML), as the MATCH column shows" } : {})}
              />
            ) : (
              <DraftField
                key={field}
                ref={ref}
                {...common}
                field={field === "cel" ? "filter" : "labels"}
                label={field === "cel" ? "cel" : "label selector"}
                applied={field === "cel" ? pane.spec.filter : pane.spec.labelSelector}
                serverId={pane.serverId}
                onApply={(v) => apply(patchOf(field, v))}
                className={`${field === "cel" ? "truncate " : ""}${fieldClass}`}
                box="w-full"
              />
            )}
          </div>
        );
      })}
      {newFieldKind(shown, applied) ? <SearchButton add onOpen={add} onBlur={() => setAtAdd(false)} onFocus={() => { setAtAdd(true); setUI((s) => ({ ...S.focusPane(s, pane.id), focus: "filter" })); }} /> : null}
    </div>
  );
}
