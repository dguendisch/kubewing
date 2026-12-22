import { useEffect, useRef, useState } from "react";
import { create } from "zustand";
import { dispatch, editSlot, editUp, flash, jumpToField, openManagerJump, objectFreezeControls } from "../commands";
import { Editor } from "../editor/Editor";
import type { BlameState } from "../editor/blame";
import { setDiffRange, useDiffNavOf, useFindNavOf, viewSlot, Viewer, type ContextAction, type FieldRefs, type ViewState } from "../editor/Viewer";
import { prettyKey } from "../keys/keymap";
import { bridge, setUI, useUI } from "../store/store";
import { hasHistory } from "../store/travel";
import * as S from "../store/state";
import { StatusLineMessages } from "./ErrorDetail";
import { HistoryButtons } from "./HistoryNav";
import { PaneWhere } from "./Pane";
import { useKey, usePaneStatus } from "./Travel";
import type { DescribeResult, Decoded, Detail as DetailData, DiffInfo, SafetyRule } from "../transport/types";

/**
 * One describe call per look: StrictMode runs effects twice and a remount
 * re-runs them, but a look is (pane, row, describeGen); a second request for
 * the same look gets the same promise instead of advancing the baseline.
 */
const looks = new Map<string, Promise<DescribeResult>>();
function look(serverId: string, key: string, gen: number) {
  const id = `${serverId}|${key}|${gen}`;
  let p = looks.get(id);
  if (!p) {
    p = bridge().describe(serverId, key);
    looks.set(id, p);
    if (looks.size > 50) looks.delete(looks.keys().next().value!);
  }
  return p;
}

/** Per pane: the describe and the decoded value shown, for window.__kw.inspect() (tests). */
export const shownDescribe = new Map<string, DescribeResult>();
export const shownDecode = new Map<string, Decoded>();

export function ago(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.round(s / 60)}m` : `${Math.round(s / 3600)}h`;
}

/** While the object diff follows the newest version, how often it looks for a newer one. */
const followEvery = 2000;

/**
 * A pane's object view, in Monaco: the full YAML, (d) the diff of a version
 * of the normalized object against the one before ([ / ] older and newer,
 * from the shared watch's history; the newest by default, followed as it
 * changes), or (⇧D) kubectl describe output. ⏎ decodes the value under the
 * cursor in place (a breadcrumb above it, Esc back up); e edits the object
 * in place. Over the table (⏎) or in a split of its own (⇧⏎), which can
 * follow the table's selection.
 */
export function ObjectPane({ pane, rule, focused }: { pane: S.PaneState; rule?: SafetyRule; focused: boolean }) {
  const o = pane.object!;
  // The object's YAML state outlives viewer/editor switches and individual edit sessions.
  const yamlView = useRef<{ serverId?: string; key: string; state: ViewState }>(undefined);
  if (yamlView.current?.serverId !== pane.serverId || yamlView.current?.key !== o.key)
    yamlView.current = { serverId: pane.serverId, key: o.key, state: {} };
  return (
    <>
      <ObjectHeader pane={pane} o={o} rule={rule} />
      {o.edit ? (
        <EditView pane={pane} e={o.edit} focused={focused} sharedViewState={yamlView.current.state} />
      ) : (
        <>
          {/* the object stays mounted under a decoded value: back up, its cursor and scroll are where they were */}
          <div className={`${o.decode ? "hidden" : "flex"} min-h-0 flex-1 flex-col`}>
            <DetailView pane={pane} o={o} focused={focused && !o.decode} viewState={yamlView.current.state} />
          </div>
          {o.decode ? <DecodeView pane={pane} o={o} d={o.decode} focused={focused} /> : null}
        </>
      )}
      <ObjectStatus pane={pane} />
    </>
  );
}

/** The pane's message (an action's result, why a decode was refused), in its status line. */
function ObjectStatus({ pane }: { pane: S.PaneState }) {
  if (!pane.flash && !pane.planeSwitch && !pane.errors) return null;
  return (
    <footer role="status" aria-label="object status" className="border-t border-border bg-bg-elev px-2 py-0.5">
      <StatusLineMessages pane={pane} />
    </footer>
  );
}

/** The table's header start (PaneWhere), then what's shown (the object, the decoded path), the follow checkbox. */
function ObjectHeader({ pane, o, rule }: { pane: S.PaneState; o: S.ObjectView; rule?: SafetyRule }) {
  const blocked = useUI((s) => S.followBlocked(s, pane));
  const title = o.title ?? "…";
  return (
    <header className="flex items-center gap-2 whitespace-nowrap border-b border-border bg-bg-elev px-2 py-1">
      {o.split ? null : <HistoryButtons pane={pane} />}
      <PaneWhere pane={pane} rule={rule} />
      <Breadcrumb pane={pane} o={o} title={title} />
      {o.split ? <FollowBox paneId={pane.id} on={!!o.follow} blocked={o.edit ? "while editing" : blocked} off={o.followOff} /> : null}
      {S.unsaved(pane) ? (
        <span aria-label="unsaved changes" title="unsaved changes in the editor" className="shrink-0 text-changed">
          ● unsaved
        </span>
      ) : null}
    </header>
  );
}

/**
 * Where the view is: the object, then each decoded level's path. A click on
 * the object (or a level) goes back up to it, as Esc does level by level.
 */
function Breadcrumb({ pane, o, title }: { pane: S.PaneState; o: S.ObjectView; title: string }) {
  const paths = useDecodePaths(pane.id);
  const levels = o.decode?.levels ?? [];
  const up = (to: number) => (e: React.MouseEvent) => {
    e.preventDefault(); // the viewer keeps the focus
    setUI((s) => {
      let x = S.focusPane(s, pane.id);
      // up to level `to` (-1: the object)
      for (let n = (x.panes[pane.id]?.object?.decode?.levels.length ?? 0) - 1; n > to; n--) x = S.decodeUp(x, pane.id);
      return x;
    });
  };
  const crumb = "min-w-0 truncate rounded px-1 font-mono hover:bg-bg-hover hover:text-fg";
  return (
    <nav aria-label="object path" className="flex min-w-0 shrink items-center gap-0.5 text-fg-muted">
      <button type="button" className={`${crumb} ${levels.length ? "" : "text-fg"}`} title={levels.length ? "back to the object (esc goes up a level)" : title} onMouseDown={up(-1)}>
        {title}
      </button>
      {levels.map((l, i) => (
        <span key={i} className="flex min-w-0 items-center gap-0.5">
          <span aria-hidden>›</span>
          <button type="button" className={`${crumb} ${i === levels.length - 1 ? "text-fg" : ""}`} title={paths[i]?.full ?? `line ${l.line + 1}`} onMouseDown={up(i)}>
            {paths[i]?.path ?? "…"}
          </button>
        </span>
      ))}
    </nav>
  );
}

/**
 * The decoded levels being edited: each one's field and chain (base64 →
 * brotli · yaml); a click on one goes back up to it, encoding the levels
 * below into it as Esc does.
 */
function EditLevels({ pane, levels }: { pane: S.PaneState; levels: S.EditLevel[] }) {
  const crumb = "min-w-0 truncate rounded px-1 font-mono hover:bg-bg-hover hover:text-fg";
  const up = (to: number) => (ev: React.MouseEvent) => {
    ev.preventDefault(); // the editor keeps the focus
    void editUp(pane.id, to);
  };
  const last = levels.at(-1)!;
  const chain = [...last.field.steps, last.field.kind].filter(Boolean).join(" → ");
  return (
    <nav aria-label="edit levels" className="flex min-w-0 shrink items-center gap-0.5">
      <button type="button" className={crumb} title="back to the object, the values encoded into it" onMouseDown={up(0)}>
        object
      </button>
      {levels.map((l, i) => (
        <span key={i} className="flex min-w-0 items-center gap-0.5">
          <span aria-hidden>›</span>
          <button type="button" className={`${crumb} ${i === levels.length - 1 ? "text-fg" : ""}`} title={`${l.field.label}: ${[...l.field.steps, l.field.kind].join(" → ")}`} onMouseDown={up(i + 1)}>
            {l.field.label}
          </button>
        </span>
      ))}
      <span aria-label="edit chain" className="ml-2 shrink-0 font-mono text-fg-muted">
        {chain}
        {last.text !== last.opened ? " · changed" : ""}
      </span>
    </nav>
  );
}

/** Per pane: each decoded level's own path ("data.kubeconfig") and the full one (through the levels), from the decoded answers. */
type Crumb = { path: string; full: string };
const useCrumbs = create<Record<string, Crumb[]>>(() => ({}));
function setDecodePath(paneId: string, level: number, path: string, full: string) {
  useCrumbs.setState((s) => {
    const list = (s[paneId] ?? []).slice(0, level);
    list[level] = { path, full };
    return { ...s, [paneId]: list };
  });
}
const none: Crumb[] = [];
const useDecodePaths = (paneId: string): Crumb[] => useCrumbs((s) => s[paneId] ?? none);

/** The split's "follow" checkbox: on, it shows the table's selected row as it moves. */
function FollowBox({ paneId, on, blocked, off }: { paneId: string; on: boolean; blocked?: string; off?: string }) {
  const title = blocked
    ? `can't follow: ${blocked}`
    : on
      ? "shows the row selected in the table it came from, as the selection moves; off: stays on this object"
      : off
        ? `stopped following: ${off}`
        : "follow the table's selection: show whichever row is selected there";
  return (
    <label title={title} className={`ml-auto flex shrink-0 items-center gap-1 ${blocked ? "text-fg-muted opacity-50" : "cursor-pointer text-fg-muted"}`}>
      <input
        type="checkbox"
        aria-label="follow selection"
        checked={on}
        disabled={!!blocked && !on}
        onChange={(e) => setUI((s) => S.setFollow(S.focusPane(s, paneId), paneId, e.target.checked))}
        // a click mustn't leave focus on the checkbox: keys go back to the viewer
        onMouseUp={(e) => e.currentTarget.blur()}
        className="accent-(--color-accent)"
      />
      follow
      {off && !on ? <span className="text-changed">· {off}</span> : null}
    </label>
  );
}

/** The object: YAML, its diff, or describe (and describe's diff). */
function DetailView({ pane, o, focused, viewState }: { pane: S.PaneState; o: S.ObjectView; focused: boolean; viewState: ViewState }) {
  const serverId = pane.serverId;
  const [data, setData] = useState<DetailData | { error: string }>();
  const [described, setDescribed] = useState<DescribeResult | { error: string }>();
  const describe = o.view === "describe";
  const gen = o.describeGen ?? 0;
  const version = o.version;
  const [frozen, setFrozen] = useState(false);
  const follow = !!o.diff && !describe && version === undefined;
  const key = o.key;
  const st = usePaneStatus(serverId);
  // a source just (re)opened (back to a YAML a jump left) doesn't hold its objects yet: "not found" then is only "not yet"
  const synced = !!st?.synced;

  // another source: start over; another row (following) or version: keep showing the last one until it's there
  useEffect(() => setData(undefined), [serverId]);
  // Freeze belongs to this object/version; navigation starts following again.
  useEffect(() => setFrozen(false), [serverId, key, version, describe]);
  useEffect(() => {
    if (!serverId || describe || frozen) return;
    let live = true;
    const load = () =>
      (o.against && o.diff ? bridge().objectPair(serverId, key, o.against) : bridge().object(serverId, key, version))
        .then(
          (d) => {
            if (!live) return;
            setData((cur) => (cur && "yaml" in cur && same(cur, d) ? cur : d));
            // the tab and the history list name the object
            setUI((s) => (s.panes[pane.id]?.object?.key === key && s.panes[pane.id]?.object?.title !== d.name ? S.setObject(s, pane.id, (x) => ({ ...x, title: d.name })) : s));
          },
          // a row gone meanwhile (deleted while followed): its last state stays, with why
          (e: Error) => live && synced && setData((cur) => (cur && "yaml" in cur && cur.key === key ? cur : { error: e.message })),
        );
    void load();
    // the newest version moves on while the diff is open (the YAML too): follow it
    const t = follow || !o.diff ? setInterval(load, followEvery) : undefined;
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [key, serverId, version, o.against, follow, describe, !!o.diff, synced, frozen]);

  const info = data && "yaml" in data && o.diff ? data.diff : undefined;
  useEffect(() => {
    setDiffRange(pane.id, info ? { to: info.to, first: info.first, last: info.last, pinned: info.revisions } : undefined);
    return () => setDiffRange(pane.id, undefined);
  }, [pane.id, info?.to, info?.first, info?.last, info?.revisions]);
  // the loaded object is another one than asked for (following moved on): it's on its way
  const stale = data && "yaml" in data && data.key !== key;
  const canFreeze = !describe && !o.decode && !!data && "yaml" in data && !stale;
  useEffect(() => {
    if (!canFreeze) return;
    const toggle = () => setFrozen((v) => !v);
    objectFreezeControls.set(pane.id, toggle);
    return () => {
      if (objectFreezeControls.get(pane.id) === toggle) objectFreezeControls.delete(pane.id);
    };
  }, [pane.id, canFreeze]);

  // d toggles text ↔ diff without a new look; r (describeGen) takes one
  useEffect(() => {
    setDescribed(undefined);
    if (!describe || !serverId) return;
    let live = true;
    look(serverId, key, gen).then(
      (r) => {
        if (!live) return;
        shownDescribe.set(pane.id, r);
        setDescribed(r);
      },
      (e: Error) => live && setDescribed({ error: e.message }),
    );
    return () => {
      live = false;
      shownDescribe.delete(pane.id);
    };
  }, [describe, key, serverId, gen]);

  const fieldKey = useKey("travel.field");
  const decodeKey = useKey("detail.decode");
  const blameKey = useKey("detail.toggleBlame", "detail");
  const freezeKey = useKey("detail.toggleFreeze");
  const freezeHint = `${freezeKey ? `${prettyKey(freezeKey)}: ` : ""}${frozen ? "unfreeze" : "freeze"}`;
  const blaming = !!o.blame;
  const [blamed, setBlamed] = useState<BlameState>({});
  const diff = !!o.diff;
  // the pane's full-YAML search: its hits marked in the YAML
  const searching = !describe && !diff && !!pane.spec.find;
  // the field at the cursor: its values over time (needs recorded history)
  const field = !describe && hasHistory(st);
  const hints = [
    !describe && decodeKey ? `${prettyKey(decodeKey)}: ${diff ? "decode both sides" : "decode"}` : "",
    "⇧⏎: split",
    diff ? "j/k: changes" : "",
    searching ? "n/⇧N: hits" : "",
    diff && !describe && info ? "[/]: versions" : "",
    field && fieldKey ? `${prettyKey(fieldKey)}: field at cursor over time` : "",
    ...(describe ? ["d: diff", "r: re-run"] : ["d: diff", "⇧D: describe"]),
    "y: yaml",
    "e: edit",
    "w: wrap",
    !describe && !diff && blameKey ? `${prettyKey(blameKey)}: blame` : "",
    o.split ? "esc: close" : "esc: back",
  ]
    .filter(Boolean)
    .join(" · ");
  const decodeAction: ContextAction = { id: "kubewing.decode", label: diff ? "decode value (both versions)" : "decode value", key: decodeKey && prettyKey(decodeKey), run: () => dispatch("detail.decode") };
  const actions: ContextAction[] = field
    ? [{ id: "kubewing.fieldHistory", label: "history of this field", key: fieldKey && prettyKey(fieldKey), run: () => dispatch("travel.field") }, decodeAction]
    : [decodeAction];
  const focus = () => setUI((s) => S.focusPane(s, pane.id));
  const viewer = { slot: pane.id, autoFocus: focused, onFocus: focus };
  const refs = useFieldRefs(pane);
  return (
    <div role="region" aria-label="object detail" className="flex min-h-0 flex-1 flex-col">
      <div className="kw-hints flex items-center gap-3 whitespace-nowrap border-b border-border px-2 py-0.5 text-fg-muted" aria-busy={stale || undefined}>
        <span className="shrink-0">
          {describe
            ? diff
              ? `describe diff (look ${described && "prevAt" in described && described.prevAt ? `${ago(described.prevAt)} ago` : "–"} → now, times ignored)`
              : "describe"
            : diff
              ? info?.revisions
                ? "pod template diff (previous revision → this one)"
                : "diff (normalized)"
              : "yaml"}
        </span>
        {data && "deleted" in data && data.deleted ? <span className="shrink-0 text-deleted">deleted</span> : null}
        {blaming && !describe && !diff ? <BlameNote state={blamed} /> : null}
        {diff && !describe && info ? <VersionNav paneId={pane.id} info={info} /> : null}
        {diff && !describe && data && "yaml" in data && !info ? (
          <span className="shrink-0" title="record changes (status line, or ⇧R in the table) keeps this source's versions, within its memory budget, to step through with [ / ]">
            previous → current
          </span>
        ) : null}
        {diff ? <DiffNav paneId={pane.id} /> : null}
        {searching ? <FindNav paneId={pane.id} /> : null}
        <span className="ml-auto flex min-w-0 items-center gap-1">
          <span className="min-w-0 truncate" title={hints}>{hints}</span>
          {!describe ? (
            <>
              <span aria-hidden>·</span>
              <button
                type="button"
                aria-label="freeze updates"
                aria-pressed={frozen}
                title={frozen ? "unfreeze: resume live updates" : "freeze: pause live updates"}
                disabled={!canFreeze}
                className="shrink-0 enabled:hover:text-fg disabled:opacity-40"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  focus();
                  dispatch("detail.toggleFreeze");
                }}
              >
                {freezeHint}
              </button>
            </>
          ) : null}
        </span>
      </div>
      {diff && !describe && info?.changes?.length ? <Changes changes={info.changes} /> : null}
      <div className="kw-panel min-h-0 flex-1">
        {describe ? (
          !described ? (
            <div className="p-3">loading…</div>
          ) : "error" in described ? (
            <div className="p-3 text-deleted">{described.error}</div>
          ) : diff && !described.prevNorm ? (
            <div className="p-3 text-fg-muted">first describe of this object in this session: nothing to compare yet. r re-runs it; the diff then shows what changed since this look.</div>
          ) : diff ? (
            <Viewer key="describe-diff" label="describe diff" language="kubectl-describe" original={described.prevNorm} value={described.curNorm!} {...viewer} />
          ) : (
            <Viewer key="describe" label="describe" language="kubectl-describe" value={described.text} {...viewer} />
          )
        ) : !data ? (
          <div className="p-3">loading…</div>
        ) : "error" in data ? (
          <div className="p-3 text-deleted">{data.error}</div>
        ) : diff && !data.prevNorm ? (
          <div className="p-3 text-fg-muted">
            {info?.revisions
              ? `revision ${info.toRevision} is the oldest kept (the workload's revisionHistoryLimit): nothing before it to compare${info.to < info.last ? " (] newer)" : ""}`
              : !info || info.last === info.to
              ? "no previous version seen since watch start"
              : `version ${info.to} is the oldest${info.to > 1 ? " kept" : " seen since watch start"}: nothing before it to compare (] newer)`}
          </div>
        ) : diff ? (
          // one diff editor and its models across versions and followed rows
          <Viewer key="diff" label="diff" original={data.prevNorm} value={data.curNorm} contextActions={actions} refs={refs} {...viewer} />
        ) : (
          <Viewer key="yaml" initialLine={o.initialLine} label="yaml" value={data.yaml} find={pane.spec.find} viewState={viewState} contextActions={actions} refs={refs} blame={blaming && serverId ? { serverId, key: data.key, jump: (m, at) => openManagerJump(pane.id, data.key, m, at) } : undefined} onBlame={setBlamed} {...viewer} />
        )}
      </div>
    </div>
  );
}

/** Beside "yaml" while blame is on: what the gutter shows, or why it's empty. */
function BlameNote({ state, editing }: { state: BlameState; editing?: boolean }) {
  const what = state.error ? `blame: ${state.error}` : state.missing ? "blame: no managedFields on this object" : "blame";
  const title = editing
    ? "each line's field manager as it is on the server (from managedFields); a line typed in has none until applied; hover for all owners, click to find controller / pods"
    : "each line's field manager (from managedFields) and how long ago it wrote; hover for all owners, click to find controller / pods. The object as it is now, also while showing the past";
  return (
    <span role="status" aria-label="blame" title={title} className={`min-w-0 truncate ${state.error ? "text-deleted" : "text-accent"}`}>
      {what}
    </span>
  );
}

/** The pane's object YAML marks its references; ⌘-click jumps (see jumpToField). */
function useFieldRefs(pane: S.PaneState): FieldRefs | undefined {
  const serverId = pane.serverId;
  if (!serverId) return undefined;
  return { serverId, jump: (text, line, split) => void jumpToField(pane.id, text, line, split) };
}

/** A newer response that shows the same thing keeps the old object (no Monaco reload while following). */
function same(a: DetailData, b: DetailData) {
  return a.yaml === b.yaml && a.curNorm === b.curNorm && a.prevNorm === b.prevNorm && a.deleted === b.deleted && a.diff?.to === b.diff?.to && a.diff?.first === b.diff?.first && a.diff?.last === b.diff?.last;
}

/** The full-YAML search's hits in the YAML (n / ⇧N): which one the cursor is on, of how many. */
function FindNav({ paneId }: { paneId: string }) {
  const { index, total } = useFindNavOf(paneId);
  const btn = "rounded border border-border px-1.5 leading-tight text-fg enabled:hover:border-accent disabled:opacity-40";
  const go = (cmd: "detail.prevHit" | "detail.nextHit") => (e: React.MouseEvent) => {
    e.preventDefault(); // the viewer keeps the focus, so n goes on working
    setUI((s) => S.focusPane(s, paneId));
    dispatch(cmd);
  };
  return (
    <span className="flex shrink-0 items-center gap-1">
      <button type="button" aria-label="previous hit" title="previous hit of the YAML search (⇧N)" className={btn} disabled={!total} onMouseDown={go("detail.prevHit")}>
        ↑
      </button>
      <button type="button" aria-label="next hit" title="next hit of the YAML search (n)" className={btn} disabled={!total} onMouseDown={go("detail.nextHit")}>
        ↓
      </button>
      <span role="status" aria-label="hit position">
        {total ? `${index ? `hit ${index}` : "hits"} / ${total}` : "no hits"}
      </span>
    </span>
  );
}

/** Older/newer version ([ / ]): which two versions are diffed, when they were seen, how many are kept. */
function VersionNav({ paneId, info }: { paneId: string; info: DiffInfo }) {
  const btn = "rounded border border-border px-1.5 leading-tight text-fg enabled:hover:border-accent disabled:opacity-40";
  const go = (cmd: "diff.older" | "diff.newer") => (e: React.MouseEvent) => {
    e.preventDefault(); // the viewer keeps the focus
    setUI((s) => S.focusPane(s, paneId));
    dispatch(cmd);
  };
  const when = (iso?: string) => (iso ? `${ago(iso)} ago` : "");
  // a rollout history: revision numbers (with gaps: an undo renumbers), when they were created
  const name = (n: number, rev?: number) => (info.revisions ? `rev ${rev}` : `v${n}`);
  const noun = info.revisions ? "revision" : "version";
  return (
    <span className="flex shrink-0 items-center gap-1">
      <button type="button" aria-label={`older ${noun}`} title={`older ${noun} ([)`} className={btn} disabled={info.to <= info.first} onMouseDown={go("diff.older")}>
        ‹
      </button>
      <span role="status" aria-label="diff versions" title={info.revisions ? `${info.last} revisions kept` : `versions ${info.first}–${info.last} kept`}>
        {info.from
          ? `${name(info.from, info.fromRevision)} (${when(info.fromAt)}) → ${name(info.to, info.toRevision)} (${when(info.toAt)})`
          : `${name(info.to, info.toRevision)} (${when(info.toAt)})`}
        {info.to === info.last ? " · newest" : ` · ${info.last - info.to} newer`}
      </span>
      <button type="button" aria-label={`newer ${noun}`} title={`newer ${noun} (])`} className={btn} disabled={info.to >= info.last} onMouseDown={go("diff.newer")}>
        ›
      </button>
    </span>
  );
}

/** The field paths that changed, above the diff (the first few; the rest counted). */
function Changes({ changes }: { changes: string[] }) {
  const shown = changes.slice(0, 5);
  return (
    <ul aria-label="changed fields" className="kw-hints border-b border-border px-2 py-0.5 font-mono text-fg-muted">
      {shown.map((c) => (
        <li key={c} className="truncate" title={c}>
          {c}
        </li>
      ))}
      {changes.length > shown.length ? <li>… {changes.length - shown.length} more</li> : null}
    </ul>
  );
}

/** Previous/next change (k/j) and where the cursor is, like VS Code's diff toolbar. */
export function DiffNav({ paneId, slot = paneId }: { paneId: string; slot?: string }) {
  const { index, total } = useDiffNavOf(slot);
  const btn = "rounded border border-border px-1.5 leading-tight text-fg enabled:hover:border-accent disabled:opacity-40";
  // mousedown + preventDefault: the viewer keeps the focus, so j/k go on working
  const go = (cmd: "diff.prev" | "diff.next") => (e: React.MouseEvent) => {
    e.preventDefault();
    setUI((s) => S.focusPane(s, paneId));
    dispatch(cmd);
  };
  return (
    <span className="flex shrink-0 items-center gap-1">
      <button type="button" aria-label="previous change" title="previous change (k)" className={btn} disabled={!total} onMouseDown={go("diff.prev")}>
        ↑
      </button>
      <button type="button" aria-label="next change" title="next change (j)" className={btn} disabled={!total} onMouseDown={go("diff.next")}>
        ↓
      </button>
      <span role="status" aria-label="change position">
        {total ? `${Math.max(index, 1)} / ${total}` : "no changes"}
      </span>
    </span>
  );
}

function size(n: number) {
  return n < 1024 ? `${n} B` : n < 1 << 20 ? `${(n / 1024).toFixed(1)} KiB` : `${(n / (1 << 20)).toFixed(1)} MiB`;
}

/**
 * ⏎ in the object view: the field under its cursor decoded, in its place.
 * The breadcrumb has the field through the levels gone down; the chain (a
 * click on a step leaves it and those after out) is above the value. ⏎ in
 * decoded YAML goes a level deeper, Esc back up. In the object diff it's the
 * decoded diff: the field in both versions with the same chain, [ / ]
 * stepping versions. Go decodes from the object on every request: nothing
 * decoded is kept.
 */
function DecodeView({ pane, o, d, focused }: { pane: S.PaneState; o: S.ObjectView; d: S.DecodeState; focused: boolean }) {
  const serverId = pane.serverId;
  const [data, setData] = useState<Decoded | { error: string }>();
  // per level (its path through the levels), the viewer's cursor and scroll: back from a deeper one, it's where it was
  const views = useRef(new Map<string, ViewState>());
  const bound = useKey("detail.decode");
  const key = bound ? prettyKey(bound) : "";
  const editKey = useKey("object.edit");

  useEffect(() => {
    if (!serverId) return;
    let live = true;
    const paneId = pane.id;
    const refused = (why: string) => {
      // a new level that has nothing to decode on its line: back where it came from, the reason in the status line
      if (d.levels[d.levels.length - 1]!.path === undefined) {
        setUI((s) => S.decodeUp(s, paneId));
        return flash(paneId, why, true);
      }
      setData({ error: why });
    };
    bridge()
      .decode(serverId, { key: o.key, which: d.which, to: d.version ?? 0, diff: d.diff, against: d.diff && o.diff && d.version === undefined ? o.against : undefined, levels: d.levels })
      .then(
        (r) => {
          if (!live) return;
          if (r.refused) return refused(r.refused);
          shownDecode.set(paneId, r);
          // Go names the field through all the levels (a → doc 2: b): each crumb is its own level's
          setDecodePath(paneId, r.levels.length - 1, r.path.split(" → ").at(-1) ?? r.path, r.path);
          setData(r);
          // the levels as Go resolved them (paths, chains): other versions and toggles go by those
          setUI((x) => S.decodeResolved(x, paneId, r.levels));
        },
        (e: Error) => live && setData({ error: e.message }),
      );
    return () => {
      live = false;
    };
  }, [serverId, o.key, d.gen]);

  // the decoded diff's versions, for [ / ] (the object's stay its own, under it)
  const slot = viewSlot(pane.id, true);
  const info = data && "text" in data ? data.diff : undefined;
  useEffect(() => {
    if (!info) return;
    setDiffRange(slot, { to: info.to, first: info.first, last: info.last, pinned: info.revisions });
    return () => setDiffRange(slot, undefined);
  }, [slot, info?.to, info?.first, info?.last, info?.revisions]);

  useEffect(
    () => () => {
      shownDecode.delete(pane.id);
      views.current.clear();
    },
    [],
  );

  const viewOf = (k: string) => {
    let v = views.current.get(k);
    if (!v) views.current.set(k, (v = {}));
    return v;
  };
  const loaded = data && "text" in data ? data : undefined;
  const actions: ContextAction[] | undefined =
    !d.diff && fielded(loaded) ? [{ id: "kubewing.decodeDeeper", label: "decode value", key, run: () => dispatch("detail.decode") }] : undefined;
  const hints = [
    d.diff ? "j/k: changes" : "",
    d.diff && info ? "[/]: versions" : "",
    !d.diff && key && fielded(loaded) ? `${key}: decode deeper` : "",
    !d.diff && editKey ? `${prettyKey(editKey)}: edit` : "",
    "⇧⏎: split",
    "w: wrap",
    d.levels.length > 1 ? "esc: up" : "esc: back",
  ]
    .filter(Boolean)
    .join(" · ");
  const focus = () => setUI((s) => S.focusPane(s, pane.id));
  const viewer = { slot, autoFocus: focused, onFocus: focus };

  return (
    <div role="region" aria-label="decoded value" className="flex min-h-0 flex-1 flex-col">
      <div className="kw-hints flex items-center gap-3 whitespace-nowrap border-b border-border px-2 py-0.5 text-fg-muted">
        {loaded ? <Chain paneId={pane.id} data={loaded} toggled={!!d.toggled} /> : <span>decoding…</span>}
        {d.diff && info ? <VersionNav paneId={pane.id} info={info} /> : null}
        {d.diff && loaded ? <DiffNav slot={slot} paneId={pane.id} /> : null}
        <span className="ml-auto min-w-0 truncate" title={hints}>
          {hints}
        </span>
      </div>
      <div className="kw-panel min-h-0 flex-1">
        {!data ? (
          <div className="p-3">decoding…</div>
        ) : "error" in data ? (
          <div className="p-3 text-deleted">{data.error}</div>
        ) : d.diff && data.prev?.error ? (
          <div className="p-3 text-deleted">the version before: {data.prev.error}</div>
        ) : d.diff && !data.prev ? (
          <div className="p-3 text-fg-muted">no version before this one to compare with ([ ] other versions)</div>
        ) : d.diff ? (
          <Viewer key="decode-diff" label="decoded diff" language={lang(data)} original={data.prev!.text} value={data.text} {...viewer} />
        ) : (
          <Viewer key={levelKey(data)} label="decoded" language={lang(data)} value={data.text} contextActions={actions} viewState={viewOf(levelKey(data))} {...viewer} />
        )}
      </div>
    </div>
  );
}

const lang = (d: Decoded) => (d.language === "yaml" || d.language === "json" ? d.language : "plaintext");
/** A decoded level with fields to go deeper into (YAML or JSON). */
const fielded = (d: Decoded | undefined) => d?.language === "yaml" || d?.language === "json";

/** A loaded level, by its path through the levels and how it's decoded: its viewer, and the cursor kept for it. */
const levelKey = (d: Decoded) => `decode ${d.levels.map((l) => `${JSON.stringify(l.path)}|${l.doc ?? 0}|${(l.steps ?? []).join(",")}|${l.raw ? 1 : 0}`).join(" > ")}`;

/** The chain: base64 → brotli → yaml · 14.2 KiB; a click on a step leaves it (and what follows) out, on the rendering shows the raw text. */
function Chain({ paneId, data, toggled }: { paneId: string; data: Decoded; toggled: boolean }) {
  const steps = data.steps ?? [];
  const last = data.levels[data.levels.length - 1];
  const reset = (e: React.MouseEvent) => {
    e.preventDefault();
    setUI((s) => S.decodeAuto(S.focusPane(s, paneId), paneId));
  };
  const toggle = (step: number | "render") => (e: React.MouseEvent) => {
    e.preventDefault(); // the viewer keeps the focus
    setUI((x) => S.decodeToggle(S.focusPane(x, paneId), paneId, data.levels, step));
  };
  const btn = "rounded px-1 font-mono hover:bg-bg-hover hover:text-fg";
  if (data.absent) return <span className="shrink-0 italic">not set in this version</span>;
  return (
    <span role="group" aria-label="decode steps" className="flex shrink-0 items-center gap-0.5">
      {steps.map((s, i) => (
        <span key={i} className="flex items-center gap-0.5">
          {i > 0 ? <span aria-hidden>→</span> : null}
          <button type="button" className={`${btn} text-fg`} title={`decode without ${s}${i < steps.length - 1 ? " and what follows" : ""}`} onMouseDown={toggle(i)}>
            {s}
          </button>
        </span>
      ))}
      {steps.length ? <span aria-hidden>→</span> : null}
      <button
        type="button"
        aria-pressed={!last?.raw}
        className={`${btn} ${last?.raw ? "line-through" : "text-accent"}`}
        title={last?.raw ? "render it again" : "show the decoded bytes as they are (the PEM text, the JWT itself)"}
        onMouseDown={toggle("render")}
      >
        {data.kind}
      </button>
      <span className="ml-1">· {size(data.size)}</span>
      {toggled ? (
        <button type="button" className={`${btn} ml-1`} title="the detected chain again" onMouseDown={reset}>
          ↺ auto
        </button>
      ) : null}
    </span>
  );
}

/**
 * e (as kubectl edit), in the object view: the object's YAML in the editor;
 * ⌘S dry-runs it on the server and shows what would change, ⏎ there writes
 * it. The pane's frame has the context's color, as always.
 */
function EditView({ pane, e, focused, sharedViewState }: { pane: S.PaneState; e: S.EditState; focused: boolean; sharedViewState: ViewState }) {
  const preview = e.preview;
  // the editor's cursor and scroll, back from the preview
  const view = useRef<{ session: string; state: ViewState }>(undefined);
  if (view.current?.session !== e.session) view.current = { session: e.session, state: {} };
  const focus = () => setUI((s) => S.focusPane(s, pane.id));
  const refs = useFieldRefs(pane);
  const blameKey = useKey("detail.toggleBlame", "edit");
  const decodeKey = useKey("edit.decode");
  const wrapKey = useKey("detail.toggleWrap", "edit");
  const blaming = !!pane.object?.blame;
  const [blamed, setBlamed] = useState<BlameState>({});
  const levels = e.levels ?? [];
  const top = levels.at(-1);
  const changed = S.unsaved(pane);
  const decodeHint = decodeKey ? `${prettyKey(decodeKey)}: edit decoded` : "";
  const hints = preview
    ? "⏎ / ⌘⏎: apply · j/k: changes · w: wrap · esc: back to editing"
    : top
      ? [`⌘S / ⌘⏎: preview`, top.field.language === "plaintext" ? "" : decodeHint ? `${decodeHint} (deeper)` : "", "esc: encode back, up"].filter(Boolean).join(" · ")
      : [`⌘S / ⌘⏎: preview`, decodeHint, "⌘J: jump (split right)", wrapKey ? `${prettyKey(wrapKey)}: wrap` : "", blameKey ? `${prettyKey(blameKey)}: blame` : "", "esc: close"].filter(Boolean).join(" · ");
  const decodeAction: ContextAction[] | undefined = decodeKey && (!top || top.field.language !== "plaintext") ? [{ id: "kubewing.editDecoded", label: "edit decoded value", key: prettyKey(decodeKey), run: () => dispatch("edit.decode") }] : undefined;
  return (
    <div role="region" aria-label="edit object" className="flex min-h-0 flex-1 flex-col">
      <div className="kw-hints flex items-center gap-3 whitespace-nowrap border-b border-border px-2 py-0.5 text-fg-muted">
        <span className="text-fg">{e.title}</span>
        <span>{preview ? "preview (server dry run: current → after the edit)" : changed ? "edit (changed)" : "edit"}</span>
        {top && !preview ? <EditLevels pane={pane} levels={levels} /> : null}
        {blaming && !preview && !top ? <BlameNote state={blamed} editing /> : null}
        {preview ? <DiffNav paneId={pane.id} slot={`${pane.id}/edit`} /> : null}
        <span className="ml-auto min-w-0 truncate" title={hints}>
          {hints}
        </span>
      </div>
      <div className="kw-panel relative min-h-0 flex-1">
        {preview ? (
          <Viewer key="edit-preview" label="edit preview" original={preview.prevNorm} value={preview.curNorm} slot={`${pane.id}/edit`} autoFocus={focused} onFocus={focus} />
        ) : (
          <>
            {/* the levels below the shown one stay mounted: an encoded level goes into them as an edit ⌘Z takes back */}
            <div className={top ? "hidden" : "h-full"}>
              {/* the key remounts the editor with the current text when it comes back from the preview */}
              <Editor
                key={`edit-${e.session}`}
                label="edit YAML"
                initial={e.yaml}
                value={e.yaml}
                at={e.at}
                viewState={view.current.state}
                sharedViewState={sharedViewState}
                autoFocus={focused && !top}
                onFocus={focus}
                slot={`${pane.id}/edit`}
                refs={refs}
                blame={blaming && pane.serverId ? { serverId: pane.serverId, key: e.key, jump: (m, at) => openManagerJump(pane.id, e.key, m, at) } : undefined}
                onBlame={setBlamed}
                contextActions={decodeAction}
                onChange={(yaml) => setUI((x) => S.setEditText(x, pane.id, yaml))}
              />
            </div>
            {levels.map((l, i) => (
              <div key={`level-${e.session}-${i}-${JSON.stringify(l.field.path)}-${l.field.doc}`} className={i === levels.length - 1 ? "h-full" : "hidden"} data-edit-level={i + 1}>
                <Editor
                  label="edit decoded value"
                  language={l.field.language === "" ? "plaintext" : l.field.language}
                  initial={l.text}
                  value={l.text}
                  autoFocus={focused && i === levels.length - 1}
                  onFocus={focus}
                  slot={editSlot(pane.id, i + 1)}
                  contextActions={i === levels.length - 1 ? decodeAction : undefined}
                  onChange={(text) => setUI((x) => (x.panes[pane.id]?.object?.edit?.levels?.length === i + 1 ? S.setEditText(x, pane.id, text) : x))}
                />
              </div>
            ))}
          </>
        )}
      </div>
      {e.discarding ? (
        <div role="status" className="border-t border-border px-2 py-1 text-changed">
          unsaved changes: esc again discards them
        </div>
      ) : e.error ? (
        <div role="alert" className="border-t border-border px-2 py-1 whitespace-pre-wrap text-deleted select-text">
          {e.error}
        </div>
      ) : null}
    </div>
  );
}
