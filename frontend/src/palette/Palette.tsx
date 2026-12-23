import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { marksSettled, selectedKey } from "../commands";
import { rank, rankTerms, type Match } from "../complete/complete";
import { loadLine } from "../complete/progress";
import { useCatalog } from "../complete/useCatalog";
import { Suggestions, useFieldCompletion } from "../complete/useFieldCompletion";
import { CellTooltip, type CellTooltipHandle } from "../grid/CellTooltip";
import type { FocusContext } from "../keys/keymap";
import { useConfig } from "../store/config";
import { ruleKey, useRules } from "../store/rules";
import { bridge, paneData, setUI, useContexts, useUI } from "../store/store";
import * as S from "../store/state";
import type { MarkedRow, ObjectNames, RowInfo } from "../transport/types";
import { offers } from "./applies";
import { absorb, accept, actionOf, candidatesFor, enter, entryOf, pop, queryOf, stageOf, type Chip, type Line, type PaletteCandidate, type Stage, type Sources } from "./grammar";
import { useList } from "./lists";
import { pollNames, recent, remember, run } from "./run";

/**
 * ⌘P: every command by name, in one field. A command that takes more goes
 * on in the same field, stage by stage, each picked part a chip: a row
 * action's target (type, name, -n, --context), open's pipeline stages
 * (| grep …), a list of its own (jump to…, open cluster…, go to tab…).
 * ⇥ takes the highlighted entry and stays, ⏎ takes it and runs the line
 * once it's complete (⇧⏎ in a split, ⌘⏎ in a new tab), ⌫ on an empty
 * field takes the last chip back, Esc closes. Typed or pasted kubectl
 * lines (describe po etcd-0 -n kube-system) become chips word by word.
 */
export function Palette() {
  const overlay = useUI((s) => s.overlay);
  if (overlay?.kind !== "palette" || !overlay.pane) return null;
  // mounted per open: a fresh line, the row as it is now
  return <Dialog key={`${overlay.pane}\0${JSON.stringify(overlay.palette ?? null)}`} paneId={overlay.pane} origin={overlay.restore} initial={overlay.palette as Line | undefined} />;
}

const placeholders: Record<Stage["kind"], string> = {
  command: "a command: split down, describe, jump to…, open…, | grep …",
  item: "pick one (⏎ with nothing typed: the command itself)",
  type: "a type: pods, deploy … (⏎ now: the cursor row)",
  name: "its name",
  flag: "-n namespace, -A, --context",
  namespace: "a namespace",
  context: "a context",
  more: "⏎ runs it; -n, --context, | a stage",
  pipe: "a stage: grep, where, labels, sort …",
  arg: "its argument",
};

function Dialog({ paneId, origin, initial }: { paneId: string; origin: FocusContext; initial?: Line }) {
  const pane = useUI((s) => s.panes[paneId]);
  const bindings = useConfig((s) => s.bindings);
  const rule = useRules((r) => {
    const k = ruleKey(pane);
    return k ? r[k] : undefined;
  });
  const input = useRef<HTMLInputElement>(null);
  const tooltip = useRef<CellTooltipHandle>(null);
  // the row the palette was opened on (an object view's object, a table's cursor row)
  const [rowKey] = useState(() => (pane && ["table", "detail", "relationships", "rbac"].includes(origin) ? selectedKey(pane) : undefined));
  const [row, setRow] = useState<{ row: RowInfo; marked?: MarkedRow[] }>();
  useEffect(() => {
    const id = pane?.serverId;
    if (!id || !rowKey) return;
    let live = true;
    const marked = pane.object ? Promise.resolve([]) : marksSettled(id).then(() => bridge().marked(id)).catch(() => []);
    Promise.all([bridge().rowInfo(id, rowKey), marked]).then(([r, m]) => live && setRow({ row: r, marked: m.length ? m : undefined }), () => {});
    return () => void (live = false);
  }, [pane?.serverId, rowKey]);

  const [line, setLine] = useState<Line>(initial ?? { chips: [], text: "" });
  // a list entry's own entries shown on their own (Observability Links' links): a chip after the line's, ⌫ leaves it
  const [sub, setSub] = useState<{ value: string; label: string; group?: string }>();
  const hasRow = !!rowKey;
  const stage = stageOf(line, hasRow);
  const entry = entryOf(line.chips);

  // completion data: the context the line names (--context), else the pane's
  const { kubeconfig } = S.splitCluster(pane?.spec.context ?? "");
  const ctxChip = line.chips.find((c) => c.kind === "context")?.value;
  const context = ctxChip ? (kubeconfig ? `${kubeconfig}/${ctxChip}` : ctxChip) : (pane?.spec.context ?? "");
  const cat = useCatalog(context, true);
  const contexts = useContexts((c) => c.list);
  useEffect(() => {
    bridge().contexts(kubeconfig ? `${kubeconfig}/` : "").then((list) => useContexts.setState({ list }), () => {});
  }, [kubeconfig]);

  // a target's names: the namespace given, else every namespace (the pane's first)
  const typeChip = stage.kind === "name" ? stage.type : undefined;
  const nsChip = line.chips.find((c) => c.kind === "namespace")?.value;
  const [names, setNames] = useState<ObjectNames>();
  useEffect(() => {
    setNames(undefined);
    if (!typeChip) return;
    return pollNames(context, typeChip, nsChip ?? "", setNames);
  }, [context, typeChip, nsChip]);
  const nameList = useMemo(() => {
    const ns = pane?.spec.namespace;
    const all = names?.names ?? [];
    return ns && !nsChip ? [...all.filter((n) => n.namespace === ns), ...all.filter((n) => n.namespace !== ns)] : all;
  }, [names, nsChip, pane?.spec.namespace]);

  const list = useList(stage.kind === "item" ? stage.list : undefined, paneId, rowKey);
  const columns = pane?.serverId ? paneData.get(pane.serverId).columns.map((c) => c.name) : [];
  const traveling = !!pane?.serverId && !!paneData.get(pane.serverId).status?.at;
  const src: Sources = {
    offers: offers({ focus: origin, traveling, hasRow, row: row?.row, marked: row?.marked, rule }, bindings),
    recent: [...recent()],
    hasRow,
    types: cat.resources,
    namespaces: cat.namespaces,
    contexts: (contexts?.contexts ?? []).map((c) => c.replace(/^.*\//, "")),
    names: nameList,
    items: list.items,
    columns,
  };
  const query = queryOf(line, stage);
  const inSub = !!sub && stage.kind === "item";
  const candidates = inSub ? list.items.filter((c) => c.group === sub.group && c.value !== sub.value) : candidatesFor(line, stage, src);
  // commands and list entries are found by several words in any order; the other stages take one word
  const find = stage.kind === "command" || stage.kind === "item" ? rankTerms : rank;
  const matches: Match[] = find(query, candidates, query ? 100 : 400);

  // a stage's CEL or label selector argument completes over the pane's objects (stages on it, or open of its type)
  const bare = line.chips[0]?.kind === "pipe";
  const sameType = !line.chips.some((c) => c.kind === "type") || line.chips.find((c) => c.kind === "type")?.value === pane?.spec.resource;
  const fieldSyntax = stage.kind === "arg" && (stage.pipe.arg === "cel" || stage.pipe.arg === "labels") ? (stage.pipe.arg === "cel" ? "cel" : "labels") : undefined;
  const field = useFieldCompletion({
    input,
    value: line.text,
    setValue: (text) => setLine((l) => ({ ...l, text })),
    serverId: (bare || sameType) && !pane?.term && !pane?.logs ? pane?.serverId : undefined,
    enabled: !!fieldSyntax,
    syntax: fieldSyntax ?? "cel",
  });

  // the highlight: the first match once something is typed, or right away where ⏎ alone does nothing else
  const preselect = query.length > 0 || stage.kind === "command" || (stage.kind === "item" && !entry?.command) || inSub;
  // (the best match even when it's disabled: it says why, and ⏎ on it runs nothing else; in a sub-list
  // the first one that runs: its headers only name what follows). Derived while rendering, so a key
  // pressed right after typing never meets the previous list's highlight; a move holds for this list only
  const listKey = `${stage.kind}\0${query}\0${candidates.length}\0${inSub}`;
  const first = inSub ? Math.max(matches.findIndex((m) => !m.candidate.disabled), 0) : 0;
  const [moved, setMoved] = useState<{ key: string; i: number }>();
  const active = moved?.key === listKey ? moved.i : preselect && matches.length ? first : -1;
  const setActive = (i: number) => setMoved({ key: listKey, i });
  const cur = active >= 0 ? (matches[active]?.candidate as PaletteCandidate | undefined) : undefined;

  useLayoutEffect(() => {
    input.current?.focus();
  }, [line.chips.length]);

  const close = () => setUI((x) => (x.overlay?.kind === "palette" ? S.closeOverlay(x) : x));
  // complete words become chips as they're typed (or pasted)
  const change = (next: Line) => setLine(absorb(next, src));
  const go = (pick: PaletteCandidate | undefined, where: S.ClusterTarget) => {
    // an entry that opens more (Observability Links: its links on their own; the owned scan: in the list) does so, the text cleared
    const stays = stage.kind === "item" && pick && !pick.disabled && !sub ? list.stays?.(pick.value) : undefined;
    if (stays) {
      setLine({ ...line, text: "" });
      if (stays === "sub") setSub({ value: pick!.value, label: pick!.label, group: pick!.group });
      return void list.pick(pick!.value, where);
    }
    const r = enter(line, pick, hasRow);
    setLine(r.line);
    if (!r.run) return;
    const id = r.line.chips[0]?.kind === "command" ? r.line.chips[0].value : undefined;
    if (id) remember(id);
    void run(r.run, { paneId, where, list, types: cat.resources });
  };
  const move = (d: number) => {
    const n = matches.length;
    if (!n) return;
    let i = active;
    for (let k = 0; k < n; k++) {
      i = i < 0 ? (d > 0 ? 0 : n - 1) : (i + d + n) % n;
      if (!matches[i]!.candidate.disabled) break;
    }
    setActive(i);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (fieldSyntax && field.onKeyDown(e)) return;
    const ctrl = e.ctrlKey && !e.metaKey && !e.altKey;
    if (e.key === "ArrowDown" || (ctrl && e.key === "n")) {
      e.preventDefault();
      move(1);
    } else if (e.key === "ArrowUp" || (ctrl && e.key === "p")) {
      e.preventDefault();
      move(-1);
    } else if (e.key === "Tab" && !e.shiftKey) {
      e.preventDefault();
      const pick = cur && !cur.disabled ? cur : (matches.find((m) => !m.candidate.disabled)?.candidate as PaletteCandidate | undefined);
      const next = accept(line, stage, pick);
      if (next !== line) change(next);
    } else if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      go(cur, e.shiftKey ? "pane" : e.metaKey ? "tab" : "here");
    } else if (e.key === "Backspace" && !line.text && (line.chips.length || sub) && e.currentTarget.selectionStart === 0 && e.currentTarget.selectionEnd === 0) {
      e.preventDefault();
      if (sub) setSub(undefined);
      else setLine(pop(line));
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  };

  const showTip = (m: Match, el: HTMLElement) => {
    const c = m.candidate as PaletteCandidate;
    tooltip.current?.show([c.label, c.detail, c.disabled].filter(Boolean).join("\n"), el.getBoundingClientRect());
  };
  const runnable = !!actionOf(line) && stage.kind !== "arg";
  const footer = stage.kind === "command" ? "⇥ take · ⏎ run · esc close" : `⇥ take · ⏎ ${runnable || stage.kind === "item" ? "run" : "take"} · ⇧⏎ split · ⌘⏎ tab · ⌫ back`;
  const hint = stage.kind === "name" ? (names?.error ?? (names?.loading || !names ? "listing names…" : names.truncated ? "more than listed: -n narrows down" : undefined)) : inSub && !candidates.length ? (list.items.find((c) => c.value === sub.value)?.detail?.replace(/^.*?· /, "") || "looking up…") : stage.kind === "item" ? list.hint : stage.kind === "type" && !cat.ready ? "loading types…" : stage.kind === "type" && cat.pending?.includes("resources") ? loadLine(cat) : undefined;

  return (
    <div
      role="dialog"
      aria-label="command palette"
      // a press on the chips, the padding or the status keeps the field focused
      onMouseDown={(e) => e.target !== input.current && e.preventDefault()}
      className="absolute top-16 left-1/2 z-40 flex w-[44rem] py-1 max-w-[90vw] -translate-x-1/2 flex-col border border-accent bg-bg-elev shadow-dialog">
      <div className="kw-strip flex border-b border-border px-3 pb-1 text-small text-fg-muted">
        <span>{entry ? `${entry.title}${stage.kind !== "more" ? ` · ${stage.kind === "item" ? "pick one" : stage.kind}` : ""}` : "every command by name"}</span>
        <span className="ml-auto">{footer}</span>
      </div>
      <div className="relative flex flex-wrap items-center gap-1 border-b border-border px-2 py-1.5">
        {[...line.chips, ...(inSub ? [{ kind: "item" as const, value: sub.value, label: sub.label }] : [])].map((c, i) => (
          <ChipView key={i} chip={c} tip={(el) => tooltip.current?.show(c.label, el.getBoundingClientRect())} leave={() => tooltip.current?.leave()} />
        ))}
        <input
          ref={input}
          role="combobox"
          aria-label="command"
          aria-expanded={matches.length > 0}
          aria-controls="palette-list"
          aria-autocomplete="list"
          aria-activedescendant={active >= 0 ? `palette-${active}` : undefined}
          autoComplete="off"
          spellCheck={false}
          autoFocus
          data-stage={stage.kind}
          placeholder={placeholders[stage.kind]}
          className="min-w-48 flex-1 bg-transparent px-1 py-0.5 text-fg outline-none"
          value={line.text}
          onChange={(e) => {
            change({ ...line, text: e.target.value });
            field.trackCaret(e.target);
          }}
          onSelect={(e) => field.trackCaret(e.currentTarget)}
          onKeyDown={onKeyDown}
          onBlur={(e) => {
            // a click elsewhere in the app closes it (its own clicks keep the focus: mousedown below); another app's window doesn't
            if (!document.hasFocus()) return;
            if (!e.relatedTarget || !(e.currentTarget.closest('[role="dialog"]')?.contains(e.relatedTarget as Node) ?? false)) close();
          }}
        />
        {fieldSyntax && field.list ? <Suggestions list={field.list} accept={field.accept} label="argument suggestions" /> : null}
      </div>
      <ul id="palette-list" role="listbox" aria-label="palette suggestions" className="max-h-[60vh] overflow-y-auto py-1"
        // the dialog's rounded bottom clips the list's scrollbar and rows (overlays aren't clipped: completion lists hang out of them)
        style={{ borderBottomLeftRadius: "inherit", borderBottomRightRadius: "inherit" }}
        onScroll={() => tooltip.current?.hide()}
      >
        {matches.map((m, i) => {
          const c = m.candidate as PaletteCandidate;
          const group = !query && c.group && (i === 0 || (matches[i - 1]!.candidate as PaletteCandidate).group !== c.group) ? c.group : undefined;
          return (
            <li key={`${c.value}\0${i}`} role="none">
              {group ? (
                <div role="separator" aria-label={group} className={`kw-label px-3 text-small text-fg-muted uppercase ${i > 0 ? "mt-1 border-t border-border pt-1" : ""}`}>
                  {group}
                </div>
              ) : null}
              <div
                id={`palette-${i}`}
                role="option"
                aria-selected={i === active}
                aria-disabled={c.disabled ? true : undefined}
                ref={i === active ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}
                onMouseDown={(e) => {
                  e.preventDefault();
                  if (!c.disabled) go(c, e.shiftKey ? "pane" : e.metaKey ? "tab" : "here");
                }}
                onMouseMove={(e) => {
                  if (!c.disabled && i !== active) setActive(i);
                  showTip(m, e.currentTarget);
                }}
                onMouseLeave={() => tooltip.current?.leave()}
                className={`flex cursor-default items-baseline gap-3 px-3 py-0.5 ${i === active ? "bg-bg-hover" : ""} ${c.disabled ? "text-fg-muted" : "text-fg"}`}
              >
                <span className="min-w-0 shrink truncate">{highlight(c.label, m.hits)}</span>
                {c.detail ? <span className="min-w-0 shrink-[1000] truncate text-fg-muted">{highlight(c.detail, m.detailHits)}</span> : null}
                {c.disabled ? <span className="min-w-0 shrink truncate text-small italic">· {c.disabled}</span> : null}
                {c.key ? <span className="ml-auto shrink-0 pl-2 text-fg-muted">{c.key}</span> : null}
              </div>
            </li>
          );
        })}
      </ul>
      {hint ? (
        <div role="status" aria-label="palette status" className="border-t border-border px-3 py-0.5 text-fg-muted">
          {hint}
        </div>
      ) : null}
      <CellTooltip ref={tooltip} label="palette details" />
    </div>
  );
}

function ChipView({ chip, tip, leave }: { chip: Chip; tip: (el: HTMLElement) => void; leave: () => void }) {
  const tone = chip.kind === "command" ? "border-accent text-fg" : chip.kind === "pipe" || chip.kind === "flag" ? "border-border text-accent" : "border-border text-fg";
  return (
    <span data-chip={chip.kind} onMouseMove={(e) => e.currentTarget.scrollWidth > e.currentTarget.clientWidth && tip(e.currentTarget)} onMouseLeave={leave} className={`max-w-64 shrink-0 truncate rounded border px-1.5 leading-snug ${tone}`}>
      {chip.label}
    </span>
  );
}

function highlight(text: string, hits: number[]) {
  if (!hits.length) return text;
  const set = new Set(hits);
  return [...text].map((ch, i) =>
    set.has(i) ? (
      <b key={i} className="font-normal text-accent">
        {ch}
      </b>
    ) : (
      ch
    ),
  );
}
