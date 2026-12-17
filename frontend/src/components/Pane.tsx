import { RelationshipPane } from "../relationships/RelationshipPane";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { applySpec, logFollowControls, markExtend, markToggle, moveColumn, openColumns, pickLogContainers, refresh } from "../commands";
import { RecordButton, TravelBadge, TravelBar, useKey, usePaneStatus } from "./Travel";
import { Table } from "../grid/Table";
import { CellTooltip, type CellTooltipHandle } from "../grid/CellTooltip";
import { rowAt, type PaneData } from "../grid/rowcache";
import type { SafetyRule } from "../transport/types";
import { loadRule, ruleKey, useRules } from "../store/rules";
import { bridge, paneData, setUI, useContexts, useUI } from "../store/store";
import { useConfig } from "../store/config";
import { formatAge } from "../grid/cells";
import { prettyKey } from "../keys/keymap";
import { bottomCorners, paneIds } from "../store/layout";
import * as S from "../store/state";
import { Terminal } from "../term/Terminal";
import { FindBar } from "../term/FindBar";
import { b64encode } from "../term/sessions";
import { LogView } from "../logs/LogView";
import { useLogStatus } from "../logs/useLogStatus";
import { containerChoices, togglePicked } from "../logs/options";
import { usePressAway } from "./usePressAway";
import { DraftField } from "./DraftField";
import { HistoryButtons } from "./HistoryNav";
import { Grip } from "./PaneDrag";
import { StatusError, StatusMessage } from "./ErrorDetail";
import { ConnectionStatus } from "./ConnectionDetail";
import { Spinner } from "./Spinner";
import { GrepField } from "./GrepField";
import { ruleColor } from "./safetyStyle";
import { PaneName } from "./NameField";
import { ObjectPane } from "./ObjectPane";
import { ApplyPane } from "./ApplyPane";
import { resourceLabel } from "./tabTitle";
import { ResourceName } from "./ResourceName";
import { LocationCrumb, useLocation } from "./LocationCrumb";
import { SafetyLabel } from "./SafetyLabel";
import { locationNamespace, locationParts, locationTitle } from "./location";
import { locationKey, useLocations } from "../store/location";

/**
 * The pointer itself moved, no button held (not a text selection or a drag).
 * A layout change under a resting pointer (a split opening below it) is
 * reported as a move too, without movement: that one must not take the focus
 * from the new pane.
 */
const pointerMoved = (e: React.MouseEvent) => (e.movementX !== 0 || e.movementY !== 0) && e.buttons === 0;

/** Focus follows mouse: the pane under the pointer takes the focus (see S.hoverFocus). */
function hoverFocus(e: React.MouseEvent<HTMLElement>, id: string) {
  if (!pointerMoved(e) || S.activeTab(useUI.getState()).focused === id) return;
  setUI((s) => S.hoverFocus(s, id));
  // as a click would: the pane left loses the browser focus (its editor would get the typing otherwise)
  const a = document.activeElement;
  if (S.activeTab(useUI.getState()).focused === id && a instanceof HTMLElement && !e.currentTarget.contains(a)) a.blur();
}

/** One split pane: header (source + filter bar), live table, status line. */
export function Pane({ id }: { id: string }) {
  const pane = useUI((s) => s.panes[id]);
  const isFocused = useUI((s) => S.activeTab(s).focused === id);
  // macOS rounds the window's bottom corners: a pane in one follows the curve, so its frame isn't cut off
  const corners = useUI((s) => {
    const t = s.tabs.find((x) => paneIds(x.layout).includes(id));
    // maximized (⌘⇧⏎), it fills the tab: both bottom corners
    const c = t && (t.maximized === id ? { left: true, right: true } : bottomCorners(t.layout, id));
    return `${c?.left ? "rounded-bl-(--kw-window-radius)" : ""} ${c?.right ? "rounded-br-(--kw-window-radius)" : ""}`;
  });
  const filterField = useUI((s) => (isFocused && s.focus === "filter" ? s.filterField ?? "grep" : undefined));
  const tableFocused = useUI((s) => isFocused && s.focus === "table" && !s.overlay);
  const relationshipsFocused = useUI((s) => isFocused && (s.focus === "relationships" || s.focus === "rbac" || s.focus === "access") && !s.overlay);
  // the object view's viewer or editor has the keys (no dialog over it)
  const objectFocused = useUI((s) => isFocused && !s.overlay && (s.focus === "detail" || s.focus === "edit" || s.focus === "editpreview") && S.activeTab(s).id === tabOf(s, id));
  // ⌘⇧⏎: the other panes of the tab are hidden behind this one
  const hidden = useUI((s) => {
    const t = s.tabs.find((x) => x.maximized === id);
    return t ? paneIds(t.layout).length - 1 : 0;
  });
  const followMouse = useConfig((c) => !!c.config?.config.focusFollowsMouse);
  const frame = useConfig((c) => c.config?.config.safety?.frame !== false);

  // open on mount / spec change of a table pane without server pane
  useEffect(() => {
    // the store's pane, not this render's: a second run in the same commit (StrictMode) must see it opening
    const p = useUI.getState().panes[id];
    if (p && !p.term && !p.logs && !p.apply && !p.serverId && !p.opening && !p.error && !S.emptySpec(p.spec)) void applySpec(id, p.spec);
  }, [id, pane?.serverId, pane?.opening, pane?.error]);

  // a split following its table's selection: the row selected there, as it moves
  const follow = pane?.object?.follow ? pane.object.from : undefined;
  const followed = useUI((s) => (follow ? s.panes[follow] : undefined));
  useEffect(() => {
    if (!follow || !followed?.serverId || followed.object) return;
    const d = paneData.get(followed.serverId);
    const look = () => {
      const p = useUI.getState().panes[follow];
      if (!p?.serverId) return;
      const x = paneData.get(p.serverId);
      const key = p.cursor || x.order[p.selected - x.offset];
      if (key) setUI((s) => S.followTo(s, id, key));
    };
    look();
    // the rows move too (a sort, a new object above it): the key at the selection, once a frame says so
    return d ? paneData.subscribe(followed.serverId, look) : undefined;
  }, [follow, followed?.serverId, followed?.selected, !!followed?.object]);

  // back/forward through jumps: select the row that view had once the pane has it (frames only carry the window, so Go knows its index)
  const reselect = pane?.reselect;
  const serverId = pane?.serverId;
  useEffect(() => {
    if (!reselect || !serverId) return;
    const look = () =>
      void bridge()
        .rowIndex(serverId, reselect)
        .then((i) => (i >= 0 || paneData.get(serverId).status.synced) && setUI((s) => S.reselected(s, id, reselect, i)), () => {});
    look();
    return paneData.subscribe(serverId, look);
  }, [reselect, serverId]);
  const termFocused = useUI((s) => isFocused && s.focus === "terminal" && !s.overlay);
  // the terminal's find results, shown in its find bar
  const [findResult, setFindResult] = useState<{ index: number; count: number }>();

  // closing happens in the store once no UI pane references the server pane (see connect)

  const key = ruleKey(pane);
  const rule = useRules((r) => (key ? r[key] : undefined));
  useEffect(() => {
    loadRule(pane, (c, ctx) => bridge().clusterRule(c, ctx));
  }, [key, rule]);

  if (!pane) return null;
  // a labeled context colors the focused pane's frame (in place of the accent), so prod is never mistaken
  // for dev (unless safety.frame: false); the others keep theirs plain, as without a rule. Same width as any
  // pane's frame, so nothing shifts when the focus moves
  const color = frame ? ruleColor(rule) : undefined;
  // maximized: a dashed frame says others are hidden behind it (beside the ⤡ badge)
  return (
    <section
      data-pane={id}
      data-context={pane.context}
      data-focused={isFocused || undefined}
      aria-label={`pane ${pane.spec.resource}`}
      className={`@container/pane relative flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden border ${hidden ? "border-dashed" : ""} ${corners} ${isFocused ? "border-accent" : "border-border"}`}
      style={color && isFocused ? ({ borderColor: color, "--kw-frame": color } as React.CSSProperties) : undefined}
      onMouseDown={() => setUI((s) => S.focusPane(s, id))}
      onMouseMove={followMouse ? (e) => hoverFocus(e, id) : undefined}
    >
      <Grip id={id} />
      {hidden ? <Maximized hidden={hidden} /> : null}
      {pane.logs ? (
        <LogPane pane={pane} id={id} logs={pane.logs} rule={rule} />
      ) : pane.apply ? (
        <>
          <ApplyHeader pane={pane} apply={pane.apply} rule={rule} />
          <ApplyPane pane={pane} focused={objectFocused} />
        </>
      ) : pane.term ? (
        <>
          <TermHeader pane={pane} term={pane.term} rule={rule} />
          <div className="kw-panel relative min-h-0 flex-1 bg-bg">
            <FindBar paneId={id} result={findResult} />
            <Terminal
              session={pane.term.session}
              focused={termFocused}
              find={pane.term.find}
              onFindResult={setFindResult}
              onInput={(d) => {
                if (!pane.term!.typed) setUI((s) => S.termTyped(s, id));
                void bridge().sessionInput(pane.term!.session, b64encode(d)).catch(() => {});
              }}
              onResize={(c, r) => void bridge().sessionResize(pane.term!.session, c, r).catch(() => {})}
              onFocus={() => setUI((s) => S.focusTerminal(s, id))}
            />
          </div>
        </>
      ) : pane.relationships && !pane.object ? (
        <RelationshipPane key={pane.relationships.id} pane={pane} rule={rule} focused={relationshipsFocused} filterField={filterField} />
      ) : pane.object?.split ? (
        <ObjectPane pane={pane} rule={rule} focused={objectFocused} />
      ) : (
        <div className="relative flex min-h-0 flex-1 flex-col">
          {/* the table stays laid out under an object opened over it (invisible, not display: none,
              which would reset its scroll): back, it's scrolled as it was */}
          <div className={`${pane.object ? "invisible" : ""} flex min-h-0 flex-1 flex-col`}>
            <TablePane pane={pane} id={id} rule={rule} filterField={filterField} tableFocused={tableFocused && !pane.object} />
          </div>
          {pane.object ? (
            <div className="absolute inset-0 flex flex-col">
              <ObjectPane pane={pane} rule={rule} focused={objectFocused} />
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}

const tabOf = (s: S.UIState, paneId: string) => s.tabs.find((t) => paneIds(t.layout).includes(paneId))?.id;

/** Top right of a maximized pane: ⤡ and how many are hidden behind it (narrow, so it covers little of the header); a click shows them again. */
function Maximized({ hidden }: { hidden: number }) {
  // the live key (keybindings.yaml may rebind or unbind it)
  const key = useConfig((c) => c.bindings.find((b) => b.command === "pane.toggleMaximize")?.key);
  const others = `${hidden} other pane${hidden === 1 ? "" : "s"}`;
  return (
    <button
      type="button"
      aria-label="maximized pane"
      title={`maximized: ${others} hidden — click${key ? ` or ${prettyKey(key)}` : ""} to show all`}
      // no focus change: the pane keeps it, and keys go on to the table or shell
      onMouseDown={(e) => {
        e.stopPropagation();
        e.preventDefault();
      }}
      onClick={() => setUI(S.toggleMaximize)}
      className="absolute top-0 right-0 z-20 flex items-center gap-0.5 rounded-bl bg-accent px-1 text-small leading-4 text-bg hover:opacity-90"
    >
      <span aria-hidden>⤡</span>
      {hidden}
    </button>
  );
}

/** An apply pane's header: where it applies to (the cluster, the namespace of objects naming none), and whether its text is applied. */
function ApplyHeader({ pane, apply, rule }: { pane: S.PaneState; apply: S.ApplyState; rule?: SafetyRule }) {
  return (
    <header className="flex items-center gap-2 border-b border-border bg-bg-elev px-2 py-1">
      <Badges rule={rule} pane={pane} />
      <PaneName pane={pane} />
      <PaneLocation pane={pane} fallback={pane.context ?? ""} />
      <span className="shrink-0 whitespace-nowrap font-semibold text-accent">apply</span>
      <span className="min-w-0 truncate text-fg-muted" title="objects that name no namespace go here">
        {apply.namespace}
      </span>
      <NameGap paneId={pane.id} />
      {S.unsaved(pane) ? (
        <span aria-label="unsaved changes" title="text not applied yet" className="shrink-0 text-changed">
          ● unsaved
        </span>
      ) : null}
    </header>
  );
}

function TermHeader({ pane, term, rule }: { pane: S.PaneState; term: S.Term; rule?: SafetyRule }) {
  return (
    <header className="flex items-center gap-2 border-b border-border bg-bg-elev px-2 py-1">
      {/* first and neutral, with an icon: a shell on this machine, not a resource type of the cluster (accent, after the location) */}
      {term.local ? (
        <span aria-label="local terminal" title="a shell on this machine, with the context's kubeconfig" className="shrink-0 font-semibold text-fg">
          <span aria-hidden>💻</span> local terminal
        </span>
      ) : null}
      <Badges rule={rule} pane={pane} />
      <PaneName pane={pane} />
      <PaneLocation pane={pane} fallback={pane.context ?? ""} />
      {term.local ? null : <span className="shrink-0 whitespace-nowrap font-semibold text-accent">{term.ops ? "node shell" : term.debug ? "debug" : "exec"}</span>}
      {term.local ? (
        term.local.namespace ? <span className="text-fg-muted">{term.local.namespace}</span> : null
      ) : term.ops ? (
        <>
          <span className="shrink-0 whitespace-nowrap">{term.ops.node}</span>
          {/* one line: the image without its registry path, the pod (generated, so last) truncating first; all of it on hover */}
          <span
            className="min-w-0 truncate text-fg-muted"
            title={[term.ops.image, term.ops.settings, `${term.ops.namespace}/${term.pod}`].filter(Boolean).join(" · ")}
          >
            {[term.ops.image.split("/").pop(), term.ops.settings, `${term.ops.namespace}/${term.pod}`].filter(Boolean).join(" · ")}
          </span>
        </>
      ) : (
        <span className="min-w-0 truncate">
          {term.pod}/{term.container}
        </span>
      )}
      {term.debug ? (
        <span className="min-w-0 truncate text-fg-muted">
          {term.debug.image}
          {term.debug.target ? ` · target ${term.debug.target}` : ""}
        </span>
      ) : null}
      <NameGap paneId={pane.id} />
      {term.exited !== undefined ? (
        // only a session that failed on its own gets here: one the user ended took its pane with it
        <span aria-label="session ended" className="shrink-0 whitespace-nowrap text-deleted">
          {/^\d+$/.test(term.exited) ? `exited ${term.exited}` : term.exited} · ⌃D closes
        </span>
      ) : null}
    </header>
  );
}

/** A multi-pod log tail pane: header with a live filter, the log view, a status line. */
function LogPane({ pane, id, logs, rule }: { pane: S.PaneState; id: string; logs: S.Logs; rule?: SafetyRule }) {
  const focused = useUI((s) => S.activeTab(s).focused === id && !s.overlay);
  // not while finding: the find field has the focus (the view would take it back from there)
  const viewFocused = useUI((s) => focused && s.focus === "logs");
  const filterFocused = useUI((s) => focused && s.focus === "logsfilter");
  const [findResult, setFindResult] = useState<{ index: number; count: number }>();
  const st = useLogStatus(logs.session, logs.filter, logs.containers);
  const pickingContainers = useUI((s) => s.overlay?.kind === "logContainers" && s.overlay.pane === id);
  const [pendingFollow, setPendingFollow] = useState<boolean>();
  const [followError, setFollowError] = useState<string>();
  const followKey = useConfig((c) => c.bindings.find((b) => b.command === "logs.toggleFollow")?.key);
  const setFollow = async (follow: boolean) => {
    if (pendingFollow !== undefined) return;
    setPendingFollow(follow);
    setFollowError(undefined);
    try {
      await bridge().logsFollow(logs.session, follow);
      setUI((s) => S.logsFollowing(s, logs.session, follow));
    } catch (e) {
      setFollowError(String((e as Error)?.message ?? e));
    } finally {
      setPendingFollow(undefined);
    }
  };
  const followControl = useRef(setFollow);
  followControl.current = setFollow;
  useEffect(() => {
    const control = (follow: boolean) => void followControl.current(follow);
    logFollowControls.set(logs.session, control);
    return () => {
      if (logFollowControls.get(logs.session) === control) logFollowControls.delete(logs.session);
    };
  }, [logs.session]);
  return (
    <>
      <header className="flex items-center gap-2 border-b border-border bg-bg-elev px-2 py-1">
        <Badges rule={rule} pane={pane} />
        <PaneName pane={pane} />
        <PaneLocation pane={pane} fallback={pane.context ?? ""} />
        <span className="font-semibold text-accent">logs</span>
        <span>{logs.title}</span>
        <label className="flex items-center gap-1.5 text-fg-muted" title={logs.previous ? "the previous instance's logs are read once" : "receive new log lines"}>
          <input type="checkbox" checked={pendingFollow ?? (logs.follow && !logs.previous)} disabled={pendingFollow !== undefined || logs.previous} onChange={(e) => void setFollow(e.target.checked)} className="accent-accent" />
          follow
          {followKey ? <span aria-hidden="true" className="text-small">{prettyKey(followKey)}</span> : null}
        </label>
        <LogContainers paneId={id} picked={logs.containers} available={st.containers} open={pickingContainers} />
        <LogFilter paneId={id} value={logs.filter} focused={filterFocused} shown={st.shown} total={st.total} />
        {logs.exited !== undefined ? <LogEnded /> : null}
      </header>
      {followError ? (
        <div role="alert" className="px-2 text-deleted select-text">{followError}</div>
      ) : null}
      <div className="kw-panel relative min-h-0 flex-1 bg-bg">
        <FindBar paneId={id} result={findResult} kind="logs" />
        <LogView
          session={logs.session}
          focused={viewFocused}
          filter={logs.filter}
          timestamps={logs.timestamps}
          prefix={logs.prefix}
          wrap={logs.wrap}
          containers={logs.containers}
          find={logs.find}
          onFindResult={setFindResult}
          onFocus={() => setUI((s) => S.focusPane(s, id))}
        />
      </div>
      <footer role="status" aria-label="logs status" className="flex items-center gap-3 border-t border-border bg-bg-elev px-2 py-0.5 text-small text-fg-muted">
        <LogFollowing follow={logs.follow} previous={!!logs.previous} live={logs.exited === undefined && st.following > 0} />
        <span>{logs.filter || logs.containers ? `${st.shown.toLocaleString()} / ${st.total.toLocaleString()} lines` : `${st.total.toLocaleString()} lines`}</span>
        <span>
          {st.following} container{st.following === 1 ? "" : "s"} in {st.pods} pod{st.pods === 1 ? "" : "s"}
        </span>
        {st.ended ? <span>{st.ended} ended</span> : null}
        {st.limited ? <span className="text-changed">{st.limited} not followed (limit)</span> : null}
        {st.dropped ? <span className="text-deleted">{st.dropped.toLocaleString()} dropped</span> : null}
        <ToggleHint name="timestamps" command="logs.toggleTimestamps" on={logs.timestamps} />
        <ToggleHint name="wrap" command="logs.toggleWrap" on={logs.wrap} />
      </footer>
    </>
  );
}

/** As the table's "connected": a green dot while new lines stream in; grey once
 *  nothing is followed (read once without follow, every container ended, or the session over). */
function LogFollowing({ follow, previous, live }: { follow: boolean; previous: boolean; live: boolean }) {
  if (previous)
    return (
      <span title="the logs of each container's previous, terminated instance, read once">
        <span>●</span> previous instance
      </span>
    );
  if (follow && live)
    return (
      <span>
        <span className="text-connected">●</span> following
      </span>
    );
  return (
    <span title={follow ? "every followed container ended" : "follow is off: enable it to receive new log lines"}>
      <span>●</span> not following
    </span>
  );
}

/** An ended tail: the key that closes the log pane (pane.close in the logs context; keybindings.yaml may change it), not ⌘W's tab. */
function LogEnded() {
  const key = useConfig((c) => c.bindings.find((b) => b.command === "pane.close" && (!b.when || b.when.includes("logs")))?.key);
  return <span className="text-deleted">ended{key ? ` · ${prettyKey(key)} closes` : ""}</span>;
}

/** A log pane option on/off, with the key that toggles it (keybindings.yaml may change it); dimmed while off. */
function ToggleHint({ name, command, on }: { name: string; command: "logs.toggleTimestamps" | "logs.toggleWrap"; on: boolean }) {
  const key = useConfig((c) => c.bindings.find((b) => b.command === command)?.key);
  const hint = key ? ` (${prettyKey(key)})` : "";
  return (
    <span className={on ? undefined : "opacity-50"} title={`${name} ${on ? "on" : "off"}${hint}`}>
      {name} {on ? "on" : "off"}
      {hint}
    </span>
  );
}

/**
 * The containers a log pane follows: a button naming them and, below it (c),
 * a checkbox each. A change applies at once: an unchecked container's lines
 * hide and it stops; a checked one starts (Go follows it). Space toggles,
 * ↑/↓ move, Esc or ⏎ close.
 */
function LogContainers({ paneId, picked, available, open }: { paneId: string; picked?: string[]; available: string[]; open: boolean }) {
  const key = useConfig((c) => c.bindings.find((b) => b.command === "logs.containers")?.key);
  const box = useRef<HTMLSpanElement>(null);
  const [error, setError] = useState<string>();
  usePressAway(box, "logContainers", open);
  useEffect(() => {
    if (open) box.current?.querySelector<HTMLInputElement>("[role=dialog] input")?.focus();
    else setError(undefined);
  }, [open]);
  const choices = containerChoices(available, picked);
  const checked = picked ?? choices;
  const label = !picked ? "all" : picked.length <= 2 ? picked.join(", ") : `${picked.length} of ${choices.length}`;
  const pick = (next: string[] | undefined) => {
    setError(undefined);
    void pickLogContainers(paneId, next).then(setError);
  };
  const move = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape" || e.key === "Enter") {
      e.preventDefault();
      setUI(S.closeOverlay);
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const boxes = [...e.currentTarget.querySelectorAll<HTMLInputElement>("input")];
      const i = boxes.indexOf(document.activeElement as HTMLInputElement);
      boxes[(i + (e.key === "ArrowDown" ? 1 : boxes.length - 1)) % boxes.length]?.focus();
    }
  };
  return (
    <span ref={box} className="relative shrink-0">
      <button
        type="button"
        aria-label="containers"
        aria-expanded={open}
        title="the containers followed and shown"
        onClick={() => setUI((s) => (open ? S.closeOverlay(s) : S.openOverlay(S.focusPane(S.closeOverlay(s), paneId), { kind: "logContainers", pane: paneId })))}
        className={`flex items-center gap-1 rounded border px-1.5 text-fg-muted hover:border-accent ${open ? "border-accent" : "border-border"}`}
      >
        containers: <span className="max-w-48 truncate text-fg">{label}</span> ▾
        {key ? <span aria-hidden="true" className="text-small">{prettyKey(key)}</span> : null}
      </button>
      {open ? (
        <div role="dialog" aria-label="containers" onKeyDown={move} className="absolute top-full left-0 z-30 mt-1 flex min-w-48 flex-col gap-1 border border-accent bg-bg-elev p-2 shadow-menu">
          <label className="flex items-center gap-1.5 text-fg-muted">
            <input
              type="checkbox"
              aria-label="all containers"
              checked={!picked}
              ref={(el) => {
                if (el) el.indeterminate = !!picked;
              }}
              onChange={() => pick(undefined)}
              className="accent-accent"
            />
            all <span className="text-small">(of pods that come later too)</span>
          </label>
          {choices.map((c) => (
            <label key={c} className="flex items-center gap-1.5 text-fg">
              <input type="checkbox" checked={checked.includes(c)} onChange={() => pick(togglePicked(choices, picked, c))} className="accent-accent" />
              {c}
              {available.includes(c) ? null : <span className="text-small text-fg-muted">no pod has it now</span>}
            </label>
          ))}
          {error ? (
            <div role="alert" className="text-deleted select-text">
              {error}
            </div>
          ) : null}
          <span className="text-small text-fg-muted">space toggles · esc closes</span>
        </div>
      ) : null}
    </span>
  );
}

/** The log pane's live grep field (fzf-like, as the table's; `/` focuses it). */
function LogFilter({ paneId, value, focused, shown, total }: { paneId: string; value: string; focused: boolean; shown: number; total: number }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const el = ref.current;
    // by key (`/`), not a click into it: the filter's text comes selected, so typing replaces it
    if (focused && el && document.activeElement !== el) {
      el.focus();
      el.select();
    } else if (!focused) el?.blur();
  }, [focused]);
  return (
    <span className="ml-auto flex items-center gap-1">
      <input
        ref={ref}
        aria-label="grep"
        placeholder="/ grep"
        title={'terms must all match · !x excludes · ^x starts, x$ ends a cell · a | b either · "a b" is one term'}
        value={value}
        spellCheck={false}
        onFocus={() => setUI((s) => (s.focus === "logsfilter" ? s : { ...S.focusPane(s, paneId), focus: "logsfilter" }))}
        // a click elsewhere (another pane, the log view) hands the focus back to the panes, as the table's grep does;
        // ⌘F has already moved it to the find field
        onBlur={() => setUI((s) => (s.focus === "logsfilter" ? { ...s, focus: "logs" } : s))}
        onChange={(e) => setUI((s) => S.setLogFilter(s, paneId, e.target.value))}
        className="w-48 rounded border border-border bg-bg px-2 py-0.5 text-fg outline-none focus:border-accent"
      />
      {value ? (
        <span className="text-fg-muted">
          {shown}/{total}
        </span>
      ) : null}
    </span>
  );
}


/** The location gives way first; if the resource and namespace cannot fit either, one ellipsis stands for them all. */
function PaneIdentity({ pane, rule }: { pane: S.PaneState; rule?: SafetyRule }) {
  const outer = useRef<HTMLSpanElement>(null);
  const content = useRef<HTMLSpanElement>(null);
  const tooltip = useRef<CellTooltipHandle>(null);
  const [layout, setLayout] = useState({ minimum: 0, collapsed: false });
  const namespace = pane.spec.namespace;
  const context = S.splitCluster(pane.spec.context).context || pane.context || "(current)";
  const location = useLocations((m) => m[locationKey(pane.spec.context, locationNamespace(pane))]);
  const showLocation = rule?.showContextname !== false || !!locationParts(location);
  const detail = `${location?.plane && location.garden ? `${locationTitle(location)}\n` : ""}context: ${context}\nresource: ${resourceLabel(pane).full}\nnamespace: ${namespace || "all namespaces"}`;
  useEffect(() => { tooltip.current?.hide(); }, [detail]);
  useLayoutEffect(() => {
    const box = outer.current, row = content.current;
    if (!box || !row) return;
    const hide = () => tooltip.current?.hide();
    const measure = () => {
      if (!box.getClientRects().length) return;
      const children = [...row.children];
      const gap = parseFloat(getComputedStyle(row).columnGap) || 0;
      const minimum = Math.ceil(children.reduce((sum, child) => sum + (parseFloat(getComputedStyle(child).minWidth) || 0), Math.max(0, children.length - 1) * gap));
      const collapsed = box.getBoundingClientRect().width + 0.5 < minimum;
      setLayout((old) => old.minimum === minimum && old.collapsed === collapsed ? old : { minimum, collapsed });
      hide();
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(box);
    for (const child of row.children) ro.observe(child);
    window.addEventListener("resize", hide);
    window.addEventListener("blur", hide);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", hide);
      window.removeEventListener("blur", hide);
    };
  }, [showLocation]);
  return (
    <>
      <span
        ref={outer}
        aria-label="listing scope"
        className="relative min-w-[3ch] shrink overflow-hidden whitespace-nowrap"
        onMouseMove={(e) => {
          // The visible breadcrumb keeps its own tooltip and link hints. The shared dots show everything.
          if (!layout.collapsed && showLocation && e.target instanceof Node && content.current?.firstElementChild?.contains(e.target)) return;
          tooltip.current?.show(detail, e.currentTarget.getBoundingClientRect());
        }}
        onMouseLeave={() => tooltip.current?.leave()}
      >
        {/* Retain the full row's intrinsic width so expanding and collapsing never changes its flex allocation. */}
        <span ref={content} aria-hidden={layout.collapsed || undefined} inert={layout.collapsed} className={`flex items-center gap-2 ${layout.collapsed ? "invisible" : ""}`} style={{ minWidth: layout.minimum }}>
          <PaneLocation
            pane={pane}
            fallback={context}
            fallbackTitle={S.splitCluster(pane.spec.context).kubeconfig ? "from a terminal's own kubeconfig (⌘O lists its contexts)" : undefined}
          />
          <ResourceName pane={pane} />
          <span className="kw-text-lift truncate text-fg-muted" style={{ minWidth: `${namespace ? 3 : 2}ch` }}>{namespace ? `-n ${namespace}` : "-A"}</span>
        </span>
        {layout.collapsed ? <span className="absolute inset-0 flex items-center text-fg-muted"><span className="kw-text-lift">...</span></span> : null}
      </span>
      <CellTooltip ref={tooltip} label="listing details" />
    </>
  );
}

/**
 * The header's "what and where", the same over a table and its object views
 * (viewer, editor): the safety label and RO, the pane's name, where it is
 * (PaneLocation), the resource and the namespace. travel: the table's
 * time-travel badge, after the labels.
 */
export function PaneWhere({ pane, rule, travel }: { pane: S.PaneState; rule?: SafetyRule; travel?: ReactNode }) {
  return (
    <>
      <Badges rule={rule} pane={pane} />
      {travel}
      <PaneName pane={pane} />
      <PaneIdentity pane={pane} rule={rule} />
    </>
  );
}

/** Where the pane is: a Gardener cluster's landscape, plane and seed; any other cluster's context name. */
function PaneLocation({ pane, fallback, fallbackTitle }: { pane: S.PaneState; fallback: string; fallbackTitle?: string }) {
  // "" too: kubewing's own current context may be gardenctl's kubeconfig
  const location = useLocation(pane.spec.context, locationNamespace(pane));
  const key = ruleKey(pane);
  const rule = useRules((r) => (key ? r[key] : undefined));
  const onLandscape = useLabelOnLandscape(pane, rule);
  const chip = useConfig((c) => c.config?.config.safety?.chip !== false);
  if (rule?.showContextname === false && !locationParts(location)) return null;
  return <LocationCrumb paneId={pane.id} location={location} fallback={fallback} fallbackTitle={fallbackTitle} landscapeRule={onLandscape ? rule : undefined} safetyChip={chip} />;
}

/**
 * safety.label: landscape: whether a pane's rule label goes on the landscape
 * crumb instead of a chip of its own. Only for a rule that matched the
 * landscape (a rule for one cluster keeps its chip: it isn't the
 * landscape's name), and only where the header shows the landscape: on
 * every plane, the garden's own too (its landscape crumb reads the label).
 */
function useLabelOnLandscape(pane: S.PaneState | undefined, rule: SafetyRule | undefined): boolean {
  const mode = useConfig((c) => c.config?.config.safety?.label);
  const location = useLocations((m) => (pane ? m[locationKey(pane.spec.context, locationNamespace(pane))] : undefined));
  return mode === "landscape" && !!rule?.label && !!rule.byLandscape && !!locationParts(location);
}

/** The header's empty stretch: a double-click there names the pane (⌘I). */
function NameGap({ paneId }: { paneId: string }) {
  return <span aria-hidden className="flex-1 self-stretch" onDoubleClick={() => setUI((s) => S.renamePane(s, paneId))} />;
}

/**
 * safety.chip: false: whether a rule's label shows as plain text where it
 * stands for its landscape (safety.label: landscape, a rule that matched the
 * landscape), as on the landscape crumb, rather than as a chip.
 */
export function usePlainLabel(rule: SafetyRule | undefined): boolean {
  const plain = useConfig((c) => c.config?.config.safety?.label === "landscape" && c.config.config.safety.chip === false);
  return plain && !!rule?.byLandscape;
}

/** The safety label and RO; plain: the label as plain text (usePlainLabel), for lists such as the clusters dialog. */
export function Badges({ rule, pane, plain, titled = true }: { rule?: SafetyRule; pane?: S.PaneState; plain?: boolean; titled?: boolean }) {
  // safety.label: landscape: the label is the landscape crumb's, not a chip of its own
  const onLandscape = useLabelOnLandscape(pane, rule);
  return (
    <>
      {onLandscape ? null : <SafetyLabel rule={rule} plain={plain} titled={titled} />}
      {rule?.readOnly ? (
        <span aria-label="read-only" title={titled ? "read-only context: mutations are refused" : undefined} className="kw-chip kw-label shrink-0 border border-fg-muted px-1 leading-4 text-fg-muted">
          RO
        </span>
      ) : null}
    </>
  );
}

function TablePane({
  pane,
  id,
  rule,
  filterField,
  tableFocused,
}: {
  pane: S.PaneState;
  id: string;
  rule?: SafetyRule;
  filterField?: S.FilterField;
  tableFocused: boolean;
}) {
  if (S.emptySpec(pane.spec)) return <EmptyPane pane={pane} rule={rule} />;
  return (
    <>
      <Header pane={pane} rule={rule} filterField={filterField} />
      <div className="kw-panel relative min-h-0 flex-1">
        {pane.serverId ? (
          <Table
            serverId={pane.serverId}
            grep={pane.spec.grep}
            find={pane.spec.find}
            selected={pane.selected}
            focused={tableFocused}
            covered={!!pane.object}
            type={pane.type}
            onHeaderMenu={() => void openColumns(id)}
            onColumnMoved={(from, to) => moveColumn(id, from, to)}
            sort={S.sortOf(pane.spec.sort)}
            onSort={(column) => void applySpec(id, { ...pane.spec, sort: S.nextSort(pane.spec.sort, column) })}
            onSelect={(row) => setUI((s) => S.updatePane(s, id, (p) => ({ ...p, selected: row })))}
            onMark={(row, how) => {
              setUI((s) => S.focusPane(s, id));
              const p = useUI.getState().panes[id]!;
              if (how === "range") return void markExtend(p, { index: row }, paneData.get(p.serverId!).total);
              setUI((s) => S.updatePane(s, id, (q) => ({ ...q, selected: row })));
              void markToggle(p, keyAt({ ...p, selected: row }));
            }}
            onContextMenu={(row, x, y, column) => {
              // a row outside the marks: the menu is for it alone, as in Finder
              const d = paneData.get(pane.serverId!);
              if (d.status.marked && !rowAt(d, row)?.marked) void bridge().mark(pane.serverId!, { op: "clear" }).catch(() => {});
              setUI((s) => S.updatePane(S.focusPane(s, id), id, (p) => ({ ...p, selected: row })));
              const key = keyAt({ ...pane, selected: row });
              if (key) setUI((s) => S.openOverlay(S.closeOverlay(s), { kind: "menu", pane: id, key, index: 0, rowIndex: row, at: { x, y }, column }));
            }}
          />
        ) : null}
        {pane.error ? (
          <div role="alert" aria-label="connection error" className="absolute inset-x-0 top-0 max-h-full overflow-auto whitespace-pre-wrap break-words p-3 text-deleted select-text">
            {pane.error}
            <LocalRefusedHint pane={pane} />
          </div>
        ) : null}
      </div>
      <PaneFooter key={pane.serverId ?? "opening"} pane={pane} />
    </>
  );
}

/** ⌘⇧O's pane before ⌘O picked what it lists: its cluster, and the key to pick (a click opens ⌘O too). */
function EmptyPane({ pane, rule }: { pane: S.PaneState; rule?: SafetyRule }) {
  // the current context of a kubeconfig without one: nothing to list from, ⌘⇧O picks a cluster
  const noCluster = useContexts((c) => !c.list?.current) && !S.splitCluster(pane.spec.context).context;
  const key = useConfig((c) => c.bindings.find((b) => b.command === (noCluster ? "cluster.open" : "source.open"))?.key);
  return (
    <>
      <header className="flex items-center gap-2 border-b border-border bg-bg-elev px-2 py-1">
        <Badges rule={rule} pane={pane} />
        <PaneName pane={pane} />
        {noCluster ? <span className="text-fg-muted">no cluster</span> : <PaneLocation pane={pane} fallback={S.clusterLabel(pane.spec.context)} />}
        <NameGap paneId={pane.id} />
      </header>
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <button
          type="button"
          aria-label={noCluster ? "pick a cluster" : "pick what to list"}
          onClick={() => setUI((s) => S.openOverlay(S.closeOverlay(S.focusPane(s, pane.id)), { kind: noCluster ? "clusters" : "open", pane: pane.id }))}
          className="text-fg-muted hover:text-fg"
        >
          {noCluster ? "no cluster yet" : "nothing listed yet"}
          {key ? `: ${prettyKey(key)}` : ""} picks {noCluster ? "one" : "a resource"}
        </button>
      </div>
      {/* nothing is watched: no sync state or counts, only messages (⌥⌘O's) */}
      <footer role="status" className="flex flex-wrap items-center gap-x-3 gap-y-0.5 border-t border-border bg-bg-elev px-2 py-0.5 text-fg-muted" aria-label="pane status">
        <span className="shrink-0 whitespace-nowrap">nothing listed</span>
        <StatusMessage pane={pane} className="ml-auto" />
      </footer>
    </>
  );
}

/**
 * Under an open's error: a local cluster that refused the connection is
 * likely stopped (kind, minikube) or gone with its kubeconfig entry left
 * behind; a button picks another cluster (⌘⇧O).
 */
function LocalRefusedHint({ pane }: { pane: S.PaneState }) {
  const key = useConfig((c) => c.bindings.find((b) => b.command === "cluster.open")?.key);
  const addr = S.localRefused(pane.error);
  if (!addr) return null;
  const ctx = pane.context || S.splitCluster(pane.spec.context).context;
  return (
    <div aria-label="hint" className="mt-2 flex items-center gap-3 text-fg-muted">
      <span>
        Nothing listens on {addr}: a local cluster (kind, minikube, …) that's stopped, or a kubeconfig entry left from one that's gone
        {ctx ? ` (context ${ctx})` : " (your kubeconfig's current context)"}.
      </span>
      <button
        type="button"
        onClick={() => setUI((s) => S.openOverlay(S.closeOverlay(S.focusPane(s, pane.id)), { kind: "clusters", pane: pane.id }))}
        className="shrink-0 border border-border px-2 py-0.5 text-fg hover:border-accent"
      >
        open another cluster{key ? ` (${prettyKey(key)})` : ""}
      </button>
    </div>
  );
}

/** Opens the column dialog (same as o); shows its key, which keybindings.yaml may change. */
function ColumnsButton({ paneId, pushRight }: { paneId: string; pushRight: boolean }) {
  const key = useConfig((c) => c.bindings.find((b) => b.command === "view.columns")?.key);
  return (
    <button
      type="button"
      aria-label="columns"
      title={`columns: -o wide, custom ones${key ? ` (${prettyKey(key)})` : ""}`}
      className={`kw-button ${pushRight ? "ml-auto" : ""} shrink-0 hover:text-fg`}
      // keeps the focus where it is: the dialog restores it on close
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => void openColumns(paneId)}
    >
      <span aria-hidden>▥</span> columns
    </button>
  );
}

function keyAt(p: S.PaneState): string | undefined {
  if (!p.serverId) return undefined;
  const d = paneData.get(p.serverId);
  return d.order[p.selected - d.offset];
}

function Header({ pane, rule, filterField }: { pane: S.PaneState; rule?: SafetyRule; filterField?: S.FilterField }) {
  const input = useRef<HTMLInputElement>(null);
  const labelInput = useRef<HTMLInputElement>(null);
  const celInput = useRef<HTMLInputElement>(null);
  const findInput = useRef<HTMLInputElement>(null);
  const fields = [input, findInput, labelInput, celInput];
  // a field not shown (the YAML search's) has no element: it mustn't match a null target
  const inFields = (target: EventTarget | null) => !!target && fields.some((f) => f.current === target);
  // the full-YAML search has a field only while it's in use: focused (⌥/), or holding a search
  const finding = filterField === "find" || !!pane.spec.find;

  // "filter" focus covers all fields: `/` lands in grep, `⌥/` in the YAML search, `l` in labels, `c` in CEL; a click sets the field it lands in.
  // Focused by key (not a click), the field's text comes selected, so typing replaces it
  useEffect(() => {
    const active = document.activeElement;
    const target = { grep: input, find: findInput, labels: labelInput, cel: celInput }[filterField ?? "grep"].current;
    if (filterField && target && active !== target) {
      target.focus();
      target.select();
    }
    else if (!filterField && inFields(active)) (active as HTMLElement).blur();
  }, [filterField]);
  // moving between the fields stays in "filter"
  const toTable = () => setUI((s) => (s.focus === "filter" ? { ...s, focus: "table" } : s));
  const onBlur = (e: React.FocusEvent) => {
    if (inFields(e.relatedTarget)) return;
    toTable();
  };
  const focus = (f: S.FilterField) => () => setUI((s) => ({ ...S.focusPane(s, pane.id), focus: "filter", filterField: f }));

  // the latest spec, for applies that land after other edits
  const apply = (patch: Partial<S.PaneSpec>) => {
    const cur = useUI.getState().panes[pane.id];
    if (cur) void applySpec(pane.id, { ...cur.spec, ...patch });
  };

  const field = "kw-lcd rounded border border-border bg-bg px-2 py-0.5 text-fg outline-none focus:border-accent";
  const { fieldSelector } = pane.spec;
  const st = usePaneStatus(pane.serverId);
  return (
    <header className={`flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b bg-bg-elev px-2 py-1 ${st?.at ? "border-accent" : "border-border"}`}>
      <div className="flex min-w-0 flex-1 items-center gap-2 self-stretch">
        <HistoryButtons pane={pane} />
        <PaneWhere pane={pane} rule={rule} travel={st?.at ? <TravelBadge paneId={pane.id} at={st.at} behind={st.behind} /> : null} />
        {fieldSelector ? (
          <span aria-label="field selector" title="field selector (from a jump)" className="truncate border border-border px-1 text-fg-muted">
            {fieldSelector}
          </span>
        ) : null}
        <NameGap paneId={pane.id} />
      </div>
      {/* Let the filters narrow from 31rem to 14rem before moving them together to a second row below 48rem. */}
      <div className="order-last flex w-full min-w-0 gap-2 @3xl/pane:order-none @3xl/pane:w-[clamp(14rem,calc(100cqw-40rem),31rem)] @3xl/pane:shrink-0">
        {finding ? (
          <GrepField ref={findInput} applied={pane.spec.find ?? ""} focused={filterField === "find"} onApply={(find) => apply({ find: find || undefined })}
            onDone={toTable} onFocus={focus("find")} onBlur={onBlur} withinFilter={(target) => inFields(target)} box="min-w-0 flex-4"
            label="yaml search" placeholder="⌥/ full yaml" scope="the objects' keys and values (full YAML), as the MATCH column shows" />
        ) : null}
        <GrepField ref={input} applied={pane.spec.grep} focused={filterField === "grep"} onApply={(grep) => apply({ grep })}
          onDone={toTable} onFocus={focus("grep")} onBlur={onBlur} withinFilter={(target) => inFields(target)} box="min-w-0 flex-4"
          placeholder={finding ? "/ grep" : "/ grep (⌥/ full yaml)"} />
        <DraftField
          ref={labelInput}
          field="labels"
          label="label selector"
          placeholder="⇥ labels"
          applied={pane.spec.labelSelector}
          serverId={pane.serverId}
          focused={filterField === "labels"}
          onApply={(labelSelector) => apply({ labelSelector })}
          onDone={toTable}
          onFocus={focus("labels")}
          onBlur={onBlur}
          className={`w-full ${field}`}
          box="min-w-0 flex-3"
        />
        <DraftField
          ref={celInput}
          field="filter"
          label="cel"
          placeholder="⇥ cel"
          applied={pane.spec.filter}
          serverId={pane.serverId}
          focused={filterField === "cel"}
          onApply={(filter) => apply({ filter })}
          onDone={toTable}
          onFocus={focus("cel")}
          onBlur={onBlur}
          className={`w-full truncate ${field}`}
          box="min-w-0 flex-3"
        />
      </div>
      <HideHealthy pane={pane} apply={apply} />
    </header>
  );
}

/**
 * The hide healthy checkbox, for a kind with a health rule (built in or health.yaml's): the status names what it
 * hides. Other kinds aren't affected, so there's nothing to show.
 */
function HideHealthy({ pane, apply }: { pane: S.PaneState; apply: (patch: Partial<S.PaneSpec>) => void }) {
  const healthy = usePaneStatus(pane.serverId)?.healthy;
  if (!healthy) return null;
  return (
    <label title={`hide ${healthy} (h)`} className="flex shrink-0 cursor-pointer items-center gap-1 text-fg-muted">
      <input
        type="checkbox"
        aria-label="hide healthy"
        checked={!!pane.spec.hideHealthy}
        onChange={(e) => apply({ hideHealthy: e.target.checked })}
        // a click mustn't leave focus in the header: keys go back to the table
        onMouseUp={(e) => e.currentTarget.blur()}
        className="accent-(--color-accent)"
      />
      hide healthy
    </label>
  );
}

/**
 * A listing's state in place of the connection: listing (n of m types), then when it was listed
 * (ticking); a click lists again, as ⌘R.
 */
function Listed({ paneId, st }: { paneId: string; st: NonNullable<PaneData["status"]> }) {
  const key = useKey("source.refresh");
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const running = st.loading || (!st.synced && !st.error);
  return (
    <button
      type="button"
      aria-label="refresh listing"
      title={`listed once, not watched: changes show on the next listing, marked. Click to list again${key ? ` (${prettyKey(key)})` : ""}`}
      className="shrink-0 cursor-pointer hover:text-fg"
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => void refresh(paneId)}
    >
      {running ? (
        <>
          <Spinner /> listing{st.listTypes ? ` ${st.listing ?? 0}/${st.listTypes} types` : "…"}
        </>
      ) : (
        <>
          <span className={st.error ? "text-deleted" : "text-connected"}>●</span> listed {st.listedAt ? `${formatAge(st.listedAt, now)} ago` : "…"} ⟳
        </>
      )}
    </button>
  );
}

/** The types a listing couldn't list: a click shows which and why (in the error popover). */
function Skipped({ pane, n }: { pane: S.PaneState; n: number }) {
  const open = useUI((s) => s.overlay?.kind === "error" && s.overlay.pane === pane.id && s.overlay.view === "skipped");
  return (
    <button
      type="button"
      aria-label="skipped types"
      aria-haspopup="dialog"
      aria-expanded={open}
      data-error-anchor={`${pane.id}:skipped`}
      title="types that couldn't be listed (forbidden, an API down): click for which and why"
      className="shrink-0 cursor-pointer text-deleted underline decoration-dotted underline-offset-2"
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => {
        if (open) return setUI(S.closeOverlay);
        const b = e.currentTarget.getBoundingClientRect();
        void bridge()
          .skipped(pane.serverId!)
          .then((list) => {
            const text = list.map((t) => `${t.resource}: ${t.reason}`).join("\n");
            setUI((s) => S.openOverlay(S.closeOverlay(S.focusPane(s, pane.id)), { kind: "error", pane: pane.id, view: "skipped", text, at: { x: b.left, y: b.top } }));
          }, () => {});
      }}
    >
      {n} not listed
    </button>
  );
}

/** Auto refresh choices of a listing, in seconds (0 = off: only ⌘R). */
const autoRefreshes = [0, 10, 30, 60, 300];

/** A listing's auto refresh: off by default; a click cycles through the intervals. Runs while the pane is shown. */
function AutoRefresh({ pane }: { pane: S.PaneState }) {
  const every = pane.autoRefresh ?? 0;
  useEffect(() => {
    if (!every) return;
    const t = setInterval(() => void refresh(pane.id), every * 1000);
    return () => clearInterval(t);
  }, [every, pane.id]);
  const next = autoRefreshes[(autoRefreshes.indexOf(every) + 1) % autoRefreshes.length]!;
  const label = (s: number) => (s >= 60 ? `${s / 60}m` : `${s}s`);
  return (
    <button
      type="button"
      aria-label="auto refresh"
      aria-pressed={every > 0}
      title={`list again on its own: click for ${next ? `every ${label(next)}` : "off (⌘R only)"}`}
      className={`shrink-0 ${every ? "text-fg" : "hover:text-fg"}`}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => setUI((s) => S.updatePane(s, pane.id, (p) => ({ ...p, autoRefresh: next || undefined })))}
    >
      {every ? `every ${label(every)}` : "auto refresh off"}
    </button>
  );
}

/** While the pane shows the past the timeline replaces the status line. */
function PaneFooter({ pane }: { pane: S.PaneState }) {
  const st = usePaneStatus(pane.serverId);
  return st?.at ? <TravelBar pane={pane} at={st.at} behind={st.behind} /> : <StatusLine pane={pane} />;
}

function StatusLine({ pane }: { pane: S.PaneState }) {
  const [d, setD] = useState<PaneData | undefined>(pane.serverId ? paneData.get(pane.serverId) : undefined);
  useEffect(() => {
    if (!pane.serverId) return;
    setD(paneData.get(pane.serverId));
    // status changes rarely; coarse subscription is fine here
    return paneData.subscribe(pane.serverId, (x) => setD((prev) => (prev?.status === x.status && prev?.total === x.total ? prev : x)));
  }, [pane.serverId]);
  const st = d?.status;
  const error = pane.error || st?.error;
  return (
    <footer role="status" className="flex flex-wrap items-center gap-x-3 gap-y-0.5 border-t border-border bg-bg-elev px-2 py-0.5 text-fg-muted" aria-label="pane status">
      {st?.snapshot ? <Listed paneId={pane.id} st={st} /> : <ConnectionStatus pane={pane} st={st} />}
      <span className="kw-lcd shrink-0 whitespace-nowrap">
        {d?.total ?? 0} shown / {st?.objects ?? 0} objects
      </span>
      {st?.marked ? (
        <span aria-label="marked rows" className="shrink-0 whitespace-nowrap text-marked" title="actions on many rows act on these (esc clears)">
          {st.marked} marked
        </span>
      ) : null}
      {st?.skipped ? <Skipped pane={pane} n={st.skipped} /> : null}
      {st?.snapshot ? <AutoRefresh pane={pane} /> : null}
      {error ? <StatusError paneId={pane.id} which="source" text={error} /> : null}
      {st?.filterErrors ? <StatusError paneId={pane.id} which="filter" text={st.filterError ?? ""} prefix={`filter failed on ${st.filterErrors}: `} /> : null}
      {st?.metricsError ? <StatusError paneId={pane.id} which="metrics" text={st.metricsError} summary="metrics issue · details" /> : null}
      {st?.allocLoading ? <span aria-label="requests/limits loading" className="shrink-0 whitespace-nowrap"><Spinner /> loading requests/limits…</span> : null}
      {st?.allocError ? <StatusError paneId={pane.id} which="allocation" text={st.allocError} summary="requests/limits issue · details" /> : null}
      <StatusMessage pane={pane} className="ml-auto" />
      <RecordButton paneId={pane.id} on={!!st?.recording} pushRight={!pane.flash && !pane.planeSwitch} />
      {pane.type ? <ColumnsButton paneId={pane.id} pushRight={false} /> : null}
    </footer>
  );
}
