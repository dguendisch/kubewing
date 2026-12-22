import { useEffect, useRef, useState, type ReactNode } from "react";
import { discardRecording, dispatch, openChangeLog, selectedKey, toggleRecording, toggleTravel, travel } from "../commands";
import { CellTooltip, type CellTooltipHandle } from "../grid/CellTooltip";
import { useConfig } from "../store/config";
import { Clipped } from "./Clipped";
import { PastErrors, StatusMessage } from "./ErrorDetail";
import { prettyKey, type CommandId, type FocusContext } from "../keys/keymap";
import { bridge, paneData, setUI, useUI } from "../store/store";
import { useResizable } from "./Resizable";
import * as S from "../store/state";
import { ago, at as momentAt, clock, position, setTimeline, size, stepText, useTimelines } from "../store/travel";
import type { Status, TravelStep } from "../transport/types";

/** The pane's status from its frames (re-renders when it changes). */
export function usePaneStatus(serverId: string | undefined) {
  const [st, setSt] = useState(serverId ? paneData.get(serverId).status : undefined);
  useEffect(() => {
    if (!serverId) return;
    setSt(paneData.get(serverId).status);
    return paneData.subscribe(serverId, (x) => setSt((prev) => (prev === x.status ? prev : x.status)));
  }, [serverId]);
  return st;
}

/** The live key of a command, for hints (keybindings.yaml may rebind it). */
export function useKey(cmd: CommandId, context?: FocusContext) {
  return useConfig((c) => c.bindings.find((b) => b.command === cmd && (!context || b.when?.includes(context)))?.key);
}

/** "⏸ 12:03:14" in the pane header while it shows the past; a click goes back to live. */
export function TravelBadge({ paneId, at, behind }: { paneId: string; at: string; behind?: number }) {
  return (
    <button
      type="button"
      aria-label="time-travel"
      title={`showing ${clock(at)} (${ago(at)})${behind ? ` · ${behind} live changes since` : ""} · click to go back to live`}
      className="shrink-0 rounded border border-accent px-1 text-accent hover:bg-bg-hover"
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => void travel(paneId, { live: true })}
    >
      ⏸︎ {clock(at)}
    </button>
  );
}

/**
 * Replaces the status line while the pane shows the past: the recorded span
 * as a bar, a tick per change of the pane's rows (the selected row's stand
 * out), the cursor at the moment shown, and above it what changed then. A
 * click on the bar goes there (snapped to a near change).
 */
export function TravelBar({ pane, at, behind }: { pane: S.PaneState; at: string; behind?: number }) {
  const tl = useTimelines((s) => (pane.serverId ? s.byPane[pane.serverId] : undefined));
  const st = usePaneStatus(pane.serverId);
  const tooltip = useRef<CellTooltipHandle>(null);
  const bar = useRef<HTMLDivElement>(null);
  const keys = { prev: useKey("travel.prev"), next: useKey("travel.next"), prevRow: useKey("travel.prevRow"), nextRow: useKey("travel.nextRow"), back: useKey("travel.back"), live: useKey("travel.live") };
  // relative times ("4m ago") move on
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  // live changes keep coming in behind: the bar's span and ticks follow (at most once a second)
  const id = pane.serverId;
  useEffect(() => {
    if (!id) return;
    const t = setTimeout(() => {
      bridge()
        .timeline(id)
        .then(
          (next) => setTimeline(id, next.at ? next : undefined),
          () => setTimeline(id, undefined),
        );
    }, tl ? 1000 : 0);
    return () => clearTimeout(t);
  }, [id, behind, at, st?.recording]);
  // the selected row's own changes
  const row = selectedKey(pane);
  const [own, setOwn] = useState<{ row: string; changes: string[] }>();
  useEffect(() => {
    if (!id || !row) return;
    let live = true;
    const t = setTimeout(() => {
      bridge()
        .rowChanges(id, row)
        .then(
          (changes) => live && setOwn({ row, changes }),
          () => live && setOwn(undefined),
        );
    }, own?.row === row ? 1000 : 0);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [id, row, behind]);
  const ownTicks = own?.row === row ? own?.changes ?? [] : [];
  // gone from the past (back to live, recording stopped): the timeline goes
  useEffect(() => () => void (id && setTimeline(id, undefined)), [id]);
  const hint = [
    keys.prev && keys.next ? `${prettyKey(keys.prev)}/${prettyKey(keys.next)} change` : "",
    keys.prevRow && keys.nextRow ? `${prettyKey(keys.prevRow)}/${prettyKey(keys.nextRow)} of this row` : "",
    keys.back ? `${prettyKey(keys.back)} 1m` : "",
    keys.live ? `${prettyKey(keys.live)} live` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const go = (e: React.MouseEvent) => {
    const b = bar.current?.getBoundingClientRect();
    if (!tl || !b || b.width === 0) return;
    void travel(pane.id, { to: momentAt(tl, (e.clientX - b.left) / b.width, 6 / b.width) });
  };
  return (
    <footer role="status" aria-label="timeline" className="flex flex-col gap-0.5 border-t border-accent bg-bg-elev px-2 py-0.5 text-fg-muted">
      <div className="flex items-center gap-3">
        <span className="shrink-0 text-accent">
          ⏸︎ {clock(at)} <span className="text-fg-muted">({ago(at)})</span>
        </span>
        {tl ? <StepLine pane={pane} at={at} step={tl.step} /> : <span className="flex-1" />}
        {pane.flash || pane.planeSwitch ? (
          // messages show here while the timeline replaces the status line
          <StatusMessage pane={pane} />
        ) : (
          // narrow, the hints give way before what changed
          <Clipped text={hint} tooltip={tooltip} className="shrink-[100]" />
        )}
        <PastErrors pane={pane} />
        <RecordButton paneId={pane.id} st={st} at={at} pushRight={false} />
      </div>
      <div className="flex items-center gap-3">
      <span className="shrink-0">{tl ? clock(tl.horizon) : ""}</span>
      <div
        ref={bar}
        role="slider"
        aria-label="moment"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={tl ? Math.round(position(tl, at) * 100) : 100}
        aria-valuetext={clock(at)}
        className="relative h-3 min-w-24 flex-1 cursor-pointer"
        onMouseDown={(e) => {
          e.preventDefault(); // the table keeps the focus
          go(e);
        }}
      >
        <div className="absolute inset-x-0 top-1/2 h-px bg-border" />
        {tl?.changes.map((c) => (
          <div key={c} data-change={c} className={`absolute top-0.5 h-2 w-px bg-changed ${ownTicks.length ? "opacity-50" : ""}`} style={{ left: `${position(tl, c) * 100}%` }} />
        ))}
        {tl
          ? ownTicks.map((c) => (
              <div key={c} data-row-change={c} className="absolute top-0 h-3 w-0.5 -translate-x-1/2 bg-changed" style={{ left: `${position(tl, c) * 100}%` }} />
            ))
          : null}
        {tl ? <div aria-hidden className="absolute -top-0.5 h-4 w-0.5 -translate-x-1/2 bg-accent" style={{ left: `${position(tl, at) * 100}%` }} /> : null}
      </div>
      <span className="shrink-0">{tl?.stopped ? `stopped ${clock(tl.stopped)}` : "now"}</span>
      {behind ? <span aria-label="live changes since" title={"changes of the rows shown since you went into the past" + (tl?.stopped ? "" : "; they are on the timeline too")} className="shrink-0">+{behind} since</span> : null}
      <span className="shrink-0">{tl ? `${tl.changes.length} changes` : ""}</span>
      {tl ? (
        <span
          aria-label="history size"
          title={`recorded history of this source (all its objects, every split): ~${size(tl.bytes)} of ${size(tl.budget)}; past it the oldest changes go · history.budget in config.yaml (⌘⇧, reloads)`}
          className={`shrink-0 ${tl.bytes > tl.budget * 0.8 ? "text-changed" : ""}`}
        >
          {size(tl.bytes)} / {size(tl.budget)}
        </span>
      ) : null}
      </div>
      <CellTooltip ref={tooltip} label="time-travel keys" />
    </footer>
  );
}

/** What changed at the moment shown: the row (a click selects it), its first field, how much more; all of it on hover. */
function StepLine({ pane, at, step }: { pane: S.PaneState; at: string; step?: TravelStep }) {
  const tooltip = useRef<CellTooltipHandle>(null);
  // another change: the card is the old one's
  useEffect(() => tooltip.current?.hide(), [step?.at, step?.key]);
  if (!step) return <span aria-label="change shown" className="min-w-0 flex-auto truncate">nothing changed up to here</span>;
  const t = stepText(step);
  return (
    <span
      aria-label="change shown"
      className="flex min-w-0 flex-auto items-baseline gap-2"
      onMouseMove={(e) => tooltip.current?.show(t.all, e.currentTarget.getBoundingClientRect())}
      onMouseLeave={() => tooltip.current?.leave()}
    >
      {step.at !== at ? <span className="shrink-0">last change {clock(step.at)}:</span> : null}
      <button
        type="button"
        aria-label={`select ${step.name}`}
        disabled={step.row < 0}
        className="max-w-[40%] shrink-0 truncate text-fg enabled:hover:text-accent"
        onMouseDown={(e) => e.preventDefault()} // the table keeps the focus
        onClick={() => setUI((s) => S.updatePane(s, pane.id, (p) => ({ ...p, selected: step.row })))}
      >
        {step.name}
      </button>
      <span className={`min-w-0 truncate ${step.what === "changed" ? "font-mono text-changed" : step.what === "added" ? "text-added" : "text-deleted"}`}>{t.what}</span>
      {t.more ? <span className="shrink-0">{t.more}</span> : null}
      <CellTooltip ref={tooltip} label="change details" />
    </span>
  );
}

/** ⇧H in the YAML: the field's values over time; ⏎ takes the pane to one, Esc back to the YAML. */
export function FieldList() {
  const o = useUI((s) => s.overlay);
  const list = useRef<HTMLDivElement>(null);
  const { root, rect, style, grips } = useResizable("field history", { w: 320, h: 120 });
  const index = o?.kind === "field" ? (o.index ?? 0) : 0;
  useEffect(() => {
    list.current?.querySelector(`[data-index="${index}"]`)?.scrollIntoView({ block: "nearest" });
  }, [index]);
  if (o?.kind !== "field" || !o.field) return null;
  const f = o.field;
  return (
    <div ref={root} role="dialog" aria-label="field history" style={style} className={`absolute z-30 flex flex-col border border-accent bg-bg-elev shadow-dialog ${rect ? "" : "inset-x-24 top-16 max-h-[70vh]"}`}>
      {grips}
      <div className="flex gap-3 border-b border-border px-3 py-1 text-fg-muted">
        <span className="font-mono text-fg">{f.path}</span>
        <span className="ml-auto">j/k · ⏎: the table then · esc: back</span>
      </div>
      <div ref={list} role="menu" aria-label="field values" className="min-h-0 overflow-y-auto py-1">
        {f.changes.map((c, i) => (
          <button
            key={c.at}
            type="button"
            role="menuitem"
            data-index={i}
            aria-current={i === index}
            className={`flex w-full gap-3 px-3 text-left font-mono ${i === index ? "bg-bg-hover text-fg" : "text-fg-muted"}`}
            onMouseDown={(e) => e.preventDefault()}
            onMouseEnter={() => setUI((x) => (x.overlay?.kind === "field" ? { ...x, overlay: { ...x.overlay, index: i } } : x))}
            onClick={() => dispatch("menu.run")}
          >
            <span className="shrink-0">{clock(c.at)}</span>
            <span className="shrink-0 text-fg-muted">{i === 0 ? "from" : ago(c.at)}</span>
            <span className={`truncate ${c.absent ? "italic" : "text-fg"}`}>{c.absent ? "(not set)" : c.value}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** Record changes on/off for the pane's source (shared by its splits); off by default, it costs per event. Off, what was recorded is kept: its span, and a button to discard it. With something recorded, icons go into the past (at: the moment shown, if it's there) and open the change log (not in the log itself: inLog). */
export function RecordButton({ paneId, st, at, inLog, pushRight }: { paneId: string; st?: Pick<Status, "recording" | "keptFrom" | "keptTo">; at?: string; inLog?: boolean; pushRight: boolean }) {
  const key = useKey("history.toggleRecording");
  const on = !!st?.recording;
  const logOpen = useUI((s) => !!S.changeLogOf(s, s.panes[paneId]?.serverId));
  const dropKey = useKey("history.discardRecording");
  const kept = !on && st?.keptFrom && st.keptTo ? `${clock(st.keptFrom)}–${clock(st.keptTo)}` : "";
  // what a recording is for: beside the red button while it runs, beside its span once stopped
  const icons = (
    <span className="flex items-center gap-2">
      <IconButton label={at ? "back to live" : "into the past"} title={at ? "back to live" : "time travel: the table as it was"} command="travel.toggle" lit={!!at} onClick={() => toggleTravel(paneId)}>
        {/* a clock turned back */}
        <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
        <path d="M3 3v5h5" />
        <path d="M12 7v5l4 2" />
      </IconButton>
      {inLog ? null : (
        <IconButton label="open change log" title="change log: what changed, newest first" command="changelog.toggle" lit={logOpen} onClick={() => void openChangeLog(paneId)}>
          {/* a list, a dot per entry */}
          <path d="M4 5h.01M4 12h.01M4 19h.01" strokeWidth="3" />
          <path d="M9 5h12M9 12h12M9 19h12" />
        </IconButton>
      )}
    </span>
  );
  return (
    <span className={`flex shrink-0 items-center gap-3 ${pushRight ? "ml-auto" : ""}`}>
    {kept ? (
      <span className="flex items-center gap-1 whitespace-nowrap">
        <span aria-label="kept recording" title="recording stopped: time-travel (t), changes (c), the change log (⇧C) and diff versions still show what was recorded">
          recorded {kept}
        </span>
        <button type="button" aria-label="discard recording" title={`drop the recording (frees its memory)${dropKey ? ` (${prettyKey(dropKey)})` : ""}`} className="hover:text-fg" onMouseDown={(e) => e.preventDefault()} onClick={() => void discardRecording(paneId)}>
          ✕
        </button>
      </span>
    ) : null}
    {kept ? icons : null}
    <button
      type="button"
      aria-label="record changes"
      aria-pressed={on}
      title={`${on ? "recording: diff versions ([ / ]) and time-travel (t); click to stop (what was recorded stays)" : kept ? "start a new recording: it replaces the kept one" : "record changes: keep this source's changes, for diff versions ([ / ]) and time-travel (t); costs per event"}${key ? ` (${prettyKey(key)})` : ""}`}
      className={`kw-button shrink-0 ${on ? "text-deleted" : "hover:text-fg"}`}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => void toggleRecording(paneId)}
    >
      <span aria-hidden>{on ? "●" : "⏸︎"}</span> {on ? "recording" : "record changes"}
    </button>
    {on ? icons : null}
    </span>
  );
}

/** An icon in the status line for a command, its key in the hint; lit: in the accent color. */
function IconButton({ label, title, command, lit, onClick, children }: { label: string; title: string; command: CommandId; lit?: boolean; onClick: () => void; children: ReactNode }) {
  const key = useKey(command);
  return (
    <button
      type="button"
      aria-label={label}
      title={`${title}${key ? ` (${prettyKey(key)})` : ""}`}
      className={`kw-button shrink-0 ${lit ? "text-accent" : "hover:text-fg"}`}
      onMouseDown={(e) => e.preventDefault()} // the table keeps the focus
      onClick={onClick}
    >
      <svg aria-hidden viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ display: "inline-block", verticalAlign: "-0.15em" }}>
        {children}
      </svg>
    </button>
  );
}
