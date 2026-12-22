import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { goToChange, onlyChangesOf } from "../commands";
import { CellTooltip, type CellTooltipHandle } from "../grid/CellTooltip";
import { prettyKey } from "../keys/keymap";
import { answered, indexOf, setChangeLog, useChangeLogs, windowOf } from "../store/changelog";
import { useConfig } from "../store/config";
import { font, gridHeights } from "../store/font";
import * as S from "../store/state";
import { bridge, setUI, useUI } from "../store/store";
import { clock, stepText, useTimelines } from "../store/travel";
import { Clipped } from "./Clipped";
import { PastErrors, StatusMessage } from "./ErrorDetail";
import { RecordButton, useKey, usePaneStatus } from "./Travel";

const step = 500;
/** As many as Go gives at most: past it, the table's filter narrows them. */
const most = 10_000;
const refreshEvery = 1000;

/**
 * ⇧C in a table: what changed, in a pane of its own: a line per change of
 * its rows, the newest first, with the first changed field's old and new
 * value. ⏎ (or a click) takes the table to that moment and selects the row
 * there. It follows the recording, and the moment as the table moves in
 * time. All it needs comes with Go's answers, so it works in any window.
 */
export function ChangeLogView({ pane, focused }: { pane: S.PaneState; focused: boolean }) {
  const { table, only, cur } = pane.changeLog!;
  const log = useChangeLogs((s) => s.byPane[pane.id]);
  const look = useChangeLogs((s) => s.look);
  const [limit, setLimit] = useState(step);
  const gone = !!log?.gone;
  useEffect(() => {
    if (gone) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      const prev = useChangeLogs.getState().byPane[pane.id];
      try {
        const a = await bridge().changeLog(table, { key: only?.key, limit, rev: prev?.rev });
        if (live) setChangeLog(pane.id, answered(useChangeLogs.getState().byPane[pane.id], a));
      } catch {
        // the only failure: the server pane is closed
        if (live) setChangeLog(pane.id, { rev: "", total: prev?.total ?? 0, entries: prev?.entries ?? [], gone: true });
        return;
      }
      if (live) timer = setTimeout(() => void load(), refreshEvery);
    };
    void load();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [pane.id, table, only?.key, limit, look, gone]);
  // the list goes with the pane, not when it's only moved in the layout
  useEffect(() => () => void (useUI.getState().panes[pane.id] || setChangeLog(pane.id, undefined)), [pane.id]);

  // the moment its table shows: from the table's frames, or (in another window) from the last answer
  const st = usePaneStatus(table);
  const tl = useTimelines((s) => s.byPane[table]);
  const at = st?.synced ? st.at : log?.at;
  const stepAt = st?.synced ? tl?.step?.at : log?.stepAt;
  const stepKey = st?.synced ? tl?.step?.key : log?.stepKey;
  // the highlight goes along as it moves (← / →, a click on the timeline)
  useEffect(() => {
    if (stepAt && stepKey) setUI((s) => S.updateChangeLog(s, pane.id, (l) => ({ ...l, cur: { at: stepAt, key: stepKey } })));
  }, [pane.id, stepAt, stepKey]);

  useConfig((s) => s.themeGen); // the font may have changed
  const row = gridHeights(font().size).row;
  const entries = log?.entries ?? [];
  const list = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, height: 0 });
  const measure = () => {
    const el = list.current;
    if (el) setView((v) => (v.top === el.scrollTop && v.height === el.clientHeight ? v : { top: el.scrollTop, height: el.clientHeight }));
  };
  // scrolled down, newer entries on top don't push the ones in view away
  const first = useRef<{ at: string; key: string }>(undefined);
  useLayoutEffect(() => {
    const el = list.current;
    const was = first.current;
    if (el && was && el.scrollTop > 0) {
      const i = entries.findIndex((e) => e.at === was.at && e.key === was.key);
      if (i > 0) el.scrollTop += i * row;
    }
    first.current = entries[0] && { at: entries[0].at, key: entries[0].key };
    measure();
  }, [entries]);
  const index = indexOf(entries, cur);
  useLayoutEffect(() => {
    const el = list.current;
    if (!el || !cur) return;
    const y = index * row;
    if (y < el.scrollTop) el.scrollTop = y;
    else if (y + row > el.scrollTop + el.clientHeight) el.scrollTop = y + row - el.clientHeight;
    measure();
  }, [cur?.at, cur?.key]);
  useLayoutEffect(measure);

  const tooltip = useRef<CellTooltipHandle>(null);
  const onlyKey = useKey("changelog.only");
  const hint = ["⏎ the table then", onlyKey && `${prettyKey(onlyKey)} ${only ? "all rows" : "only this object"}`, at ? "←/→ change" : "", "esc close"].filter(Boolean).join(" · ");
  const [from, to] = windowOf(entries.length, view.top, view.height, row);
  const moment = at ? Date.parse(at) : undefined;
  return (
    <div role="region" aria-label="change log" className="flex min-h-0 flex-1 flex-col bg-bg">
      <div
        ref={list}
        role="listbox"
        aria-label="changes"
        className="min-h-0 flex-1 overflow-auto"
        onScroll={() => {
          measure();
          tooltip.current?.hide();
          const el = list.current!;
          if (log && entries.length < log.total && limit < most && el.scrollTop + 2 * el.clientHeight > el.scrollHeight) setLimit(Math.min(most, entries.length + step));
        }}
      >
        {!entries.length ? (
          <div className="px-2 py-1 text-fg-muted">{!log || gone ? "" : log.recording || log.keptFrom ? "nothing changed yet" : "nothing recorded"}</div>
        ) : (
          <div className="relative" style={{ height: entries.length * row }}>
            {entries.slice(from, to).map((e, n) => {
              const i = from + n;
              const t = stepText({ ...e, rows: 1, row: 0 });
              const current = at === e.at;
              return (
                <div
                  key={`${e.at} ${e.key}`}
                  role="option"
                  aria-selected={i === index}
                  aria-current={current || undefined}
                  className={`absolute inset-x-0 flex cursor-pointer items-center gap-3 px-2 ${i === index && (focused || cur) ? "bg-bg-hover" : ""} ${moment !== undefined && Date.parse(e.at) > moment ? "opacity-60" : ""}`}
                  style={{ top: i * row, height: row }}
                  onClick={() => goToChange(pane.id, e)}
                  onMouseMove={(m) => tooltip.current?.show(t.all, m.currentTarget.getBoundingClientRect())}
                  onMouseLeave={() => tooltip.current?.leave()}
                >
                  <span className={`shrink-0 ${current ? "text-accent" : "text-fg-muted"}`}>
                    <span aria-hidden className="inline-block w-[1.2em]">{current ? "⏸︎" : ""}</span>
                    {clock(e.at)}
                  </span>
                  <span className="w-[28%] shrink-0 truncate text-fg">
                    {e.namespace && !pane.spec.namespace ? <span className="text-fg-muted">{e.namespace}/</span> : null}
                    {e.name}
                  </span>
                  <span className={`min-w-0 truncate ${e.what === "added" ? "text-added" : e.what === "deleted" ? "text-deleted" : "font-mono text-changed"}`}>{t.what}</span>
                  {t.more ? <span className="shrink-0 text-fg-muted">{t.more}</span> : null}
                </div>
              );
            })}
          </div>
        )}
      </div>
      <footer role="status" aria-label="change log status" className="flex shrink-0 items-center gap-3 border-t border-border bg-bg-elev px-2 py-0.5 text-fg-muted">
        <span aria-label="number of changes" className="shrink-0">
          {!log ? "" : entries.length < log.total ? `newest ${entries.length} of ${log.total} changes` : `${log.total} change${log.total === 1 ? "" : "s"}`}
        </span>
        {only ? (
          <button type="button" aria-label="all rows" title="show the changes of all rows again" className="min-w-0 truncate rounded border border-border px-1 hover:text-fg" onClick={() => onlyChangesOf(pane.id, undefined)}>
            only {only.name} ✕
          </button>
        ) : null}
        {gone ? <span className="shrink-0 text-changed">its table was closed</span> : null}
        {pane.flash ? <StatusMessage pane={pane} className="ml-auto" /> : <Clipped text={hint} tooltip={tooltip} className="ml-auto shrink-[100]" />}
        <PastErrors pane={pane} />
        {gone ? null : <RecordButton paneId={pane.id} st={log} at={at} inLog pushRight={false} />}
      </footer>
      <CellTooltip ref={tooltip} label="change details" />
    </div>
  );
}
