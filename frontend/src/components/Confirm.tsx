import { useState } from "react";
import { dispatch } from "../commands";
import { paneIds } from "../store/layout";
import { setUI, useUI } from "../store/store";
import * as S from "../store/state";
import type { DeleteOptions } from "../transport/types";
import { ruleColor } from "./safetyStyle";
import { debugSummary } from "./debugForm";
import { drainFlags } from "./drainForm";
import { SafetyLabel } from "./SafetyLabel";

/**
 * Confirmation for a prepared mutation (the safety rule asked for it).
 * ⏎ confirms, Esc cancels and restores focus. Strict rules require typing
 * the object name first.
 */
export function Confirm() {
  const overlay = useUI((s) => s.overlay);
  if (overlay?.kind !== "confirm") return null;
  if (overlay.batch) return <ConfirmBatch key={overlay.batch.pending[0]!.token} />;
  if (!overlay.pending) return null;
  return <ConfirmDialog key={overlay.pending.token} />;
}

/** A delete's confirmation: wide enough for the names, large and bold, on one line (longer ones wrap, never cut off). */
const wide = "w-[48rem] max-w-[calc(100vw-2rem)]";

/** Listed in a batch's confirmation; the rest are counted. */
const listed = 12;

/** Tab and ⇧Tab cycle through the dialog's controls instead of leaving it. */
function keepTab(e: React.KeyboardEvent<HTMLElement>) {
  if (e.key !== "Tab" || e.metaKey || e.ctrlKey || e.altKey) return;
  // a radio group is one stop: its checked radio
  const stops = [...e.currentTarget.querySelectorAll<HTMLElement>("input, button, select, textarea, [tabindex]")].filter(
    (el) => el.tabIndex >= 0 && !(el as HTMLInputElement).disabled && !(el instanceof HTMLInputElement && el.type === "radio" && !el.checked),
  );
  if (!stops.length) return;
  const at = document.activeElement as HTMLElement | null;
  const inside = !!at && stops.includes(at);
  const wrapTo = e.shiftKey ? (!inside || at === stops[0] ? stops.at(-1) : undefined) : !inside || at === stops.at(-1) ? stops[0] : undefined;
  if (!wrapTo) return;
  e.preventDefault();
  wrapTo.focus();
}

/** kubectl delete's --cascade values, with what each does. */
const cascades = [
  { value: "background", hint: "the object goes now, its dependents after it" },
  { value: "foreground", hint: "its dependents go first; it stays, deleting, until they're gone" },
  { value: "orphan", hint: "its dependents stay, without it as their owner" },
] as const;

/**
 * A delete's options, fresh for every confirmation: kubectl delete's
 * --cascade (background, its default) and --force, and the finalizers
 * patched out first. ⏎ on any of them deletes, as on the button.
 */
function DeleteChoices({ ok }: { ok: boolean }) {
  const d = useUI((s) => s.overlay?.deletion) ?? {};
  const set = (change: DeleteOptions) =>
    setUI((x) => (x.overlay?.kind === "confirm" ? { ...x, overlay: { ...x.overlay, deletion: { ...x.overlay.deletion, ...change } } } : x));
  const enterDeletes = (e: React.KeyboardEvent) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    if (ok) dispatch("confirm.accept");
  };
  const cascade = d.cascade ?? "background";
  return (
    <fieldset aria-label="delete options" className="flex flex-col gap-1">
      <div role="radiogroup" aria-label="cascade" className="flex items-center gap-4">
        <span className="text-fg-muted">cascade</span>
        {cascades.map((c) => (
          <label key={c.value} className="flex items-center gap-1.5 text-fg">
            <input type="radio" name="cascade" checked={cascade === c.value} onChange={() => set({ cascade: c.value })} onKeyDown={enterDeletes} className="accent-accent" />
            {c.value}
          </label>
        ))}
      </div>
      <span className="text-small text-fg-muted">{cascades.find((c) => c.value === cascade)!.hint}</span>
      <label className="flex items-center gap-1.5 text-fg">
        <input type="checkbox" aria-label="force" checked={!!d.force} onChange={(e) => set({ force: e.target.checked })} onKeyDown={enterDeletes} className="accent-deleted" />
        force <span className="text-small text-fg-muted">grace period 0, no waiting for termination</span>
      </label>
      <label className="flex items-center gap-1.5 text-deleted">
        <input
          type="checkbox"
          aria-label="remove finalizers first"
          checked={!!d.removeFinalizers}
          onChange={(e) => set({ removeFinalizers: e.target.checked })}
          onKeyDown={enterDeletes}
          className="accent-deleted"
        />
        ⚠️ remove finalizers first
      </label>
      {d.removeFinalizers ? (
        <span className="text-small text-deleted">their controllers' cleanup is skipped: what they guard (volumes, cloud resources …) can be left behind</span>
      ) : null}
    </fieldset>
  );
}

/**
 * An action on the marked rows: their names listed (the first ones, the
 * rest counted), with what changes; a strict rule (or a big delete) asks
 * for their count to be typed.
 */
function ConfirmBatch() {
  const b = useUI((s) => s.overlay!.batch!);
  const debug = useUI((s) => s.overlay!.debug);
  const meta = useUI((s) => s.overlay!.meta);
  const scale = useUI((s) => s.overlay!.scale);
  const [typed, setTyped] = useState("");
  const ok = !b.typeToConfirm || typed.trim() === b.typeToConfirm;
  const color = ruleColor(b.rule);
  // a delete names its objects in the list: above it only how many, of what, and where
  const resources = b.pending.map((x) => x.action.resource);
  const mixed = new Set(resources).size > 1;
  return (
    <form
      role="alertdialog"
      aria-label={`confirm ${b.kind}`}
      aria-describedby="confirm-summary"
      className={`absolute top-24 left-1/2 z-40 flex ${b.kind === "delete" ? wide : "w-[32rem]"} -translate-x-1/2 flex-col gap-3 border-2 bg-bg-elev p-3 shadow-dialog`}
      style={{ borderColor: color ?? "var(--color-deleted)" }}
      onKeyDown={keepTab}
      onSubmit={(e) => {
        e.preventDefault();
        if (ok) dispatch("confirm.accept");
      }}
    >
      <h2 className="kw-label flex items-baseline gap-2">
        <SafetyLabel rule={b.rule} named={false} />
        <span className="font-semibold text-deleted">{b.kind}?</span>
      </h2>
      {b.kind === "delete" ? (
        <p id="confirm-summary" className="text-fg-muted select-text">
          {b.rows.length} {mixed ? "objects" : resources[0]} on <span className="text-fg">{b.context || "(current context)"}</span>
        </p>
      ) : (
      <p id="confirm-summary" className="text-fg select-text">
        {b.summary}
        {debug ? ` (${debugSummary(debug)})` : null}
        {meta ? `: ${meta.text}` : null}
        {scale ? ` to ${scale.replicas}` : null}
      </p>
      )}
      <ul aria-label="objects" className="flex max-h-48 flex-col overflow-auto border border-border px-2 py-0.5 text-fg select-text">
        {b.rows.slice(0, listed).map((r, i) => (
          <li key={r.key} className="flex items-baseline gap-2">
            {b.kind === "delete" && mixed ? <span className="shrink-0 text-fg-muted">{resources[i]}</span> : null}
            <span className={b.kind === "delete" ? "text-large font-bold break-all" : "truncate"}>{r.name}</span>
            {r.namespace ? <span className="ml-auto shrink-0 whitespace-nowrap text-fg-muted">{r.namespace}</span> : null}
            {scale && r.replicas !== undefined ? <span className="ml-auto text-fg-muted">{r.replicas} → {scale.replicas}</span> : null}
          </li>
        ))}
        {b.rows.length > listed ? <li className="text-fg-muted">and {b.rows.length - listed} more</li> : null}
      </ul>
      {b.skipped?.length ? (
        b.kind === "apply" ? (
          // each with why its dry run fails, which can take several lines
          <div aria-label="skipped" className="max-h-48 overflow-auto whitespace-pre-wrap break-words text-fg-muted select-text">{`skipped:\n${b.skipped.join("\n")}`}</div>
        ) : (
          <p className="text-fg-muted">skipped: {b.skipped.join(", ")}</p>
        )
      ) : null}
      {b.kind === "delete" ? <DeleteChoices ok={ok} /> : null}
      {b.typeToConfirm ? (
        <label className="flex flex-col gap-1 text-fg-muted">
          type <span className="text-fg">{b.typeToConfirm}</span> (the number of objects) to confirm
          <input
            autoFocus
            aria-label="type to confirm"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            className="rounded border border-border bg-bg px-2 py-1 text-fg outline-none focus:border-accent"
          />
        </label>
      ) : (
        <button autoFocus type="submit" className="self-start rounded border border-deleted px-3 py-0.5 text-deleted outline-none focus:bg-deleted/15">
          {b.kind} {b.rows.length}
        </button>
      )}
      <div className="text-fg-muted">⏎ {b.kind} · esc cancel</div>
    </form>
  );
}

function ConfirmDialog() {
  const p = useUI((s) => s.overlay!.pending!);
  const container = useUI((s) => s.overlay!.container);
  const debug = useUI((s) => s.overlay!.debug);
  const ops = useUI((s) => s.overlay!.ops);
  const meta = useUI((s) => s.overlay!.meta);
  const scale = useUI((s) => s.overlay!.scale);
  const drain = useUI((s) => s.overlay!.drain);
  const [typed, setTyped] = useState("");
  const ok = !p.typeToConfirm || typed === p.typeToConfirm;
  const color = ruleColor(p.rule);
  return (
    <form
      role="alertdialog"
      aria-label={`confirm ${p.action.kind}`}
      aria-describedby="confirm-summary"
      className={`absolute top-24 left-1/2 z-40 flex ${p.action.kind === "delete" ? wide : "w-[30rem]"} -translate-x-1/2 flex-col gap-3 border-2 bg-bg-elev p-3 shadow-dialog`}
      style={{ borderColor: color ?? "var(--color-deleted)" }}
      onKeyDown={keepTab}
      onSubmit={(e) => {
        e.preventDefault();
        if (ok) dispatch("confirm.accept");
      }}
    >
      <h2 className="kw-label flex items-baseline gap-2">
        <SafetyLabel rule={p.rule} named={false} />
        <span className="font-semibold text-deleted">{p.action.kind}?</span>
      </h2>
      {p.action.kind === "delete" ? (
        <p id="confirm-summary" className="text-fg-muted select-text">
          on <span className="text-fg">{p.action.context || "(current context)"}</span>
        </p>
      ) : (
      <p id="confirm-summary" className="text-fg select-text">
        {p.summary}
        {container ? ` (container ${container})` : null}
        {ops ? ` (image ${ops.image}, namespace ${ops.namespace || "default"}${ops.chroot ? ", chroot /host" : ops.hostRoot ? ", host root at /host" : ""}${ops.hostNetwork ? ", host network" : ""}${ops.pv ? `, ${ops.pv} at ${ops.mountPath}${ops.readOnly ? " (ro)" : ""}` : ""}${ops.yaml ? ", edited YAML" : ""})` : null}
        {debug ? ` (${debugSummary(debug)})` : null}
        {meta ? `: ${meta.text}` : null}
        {scale ? ` to ${scale.replicas}${scale.from !== undefined ? ` (from ${scale.from})` : ""}` : null}
        {drain ? ` (${drainFlags(drain) || "kubectl's defaults"})` : null}
      </p>
      )}
      {p.action.kind === "delete" ? (
        <p className="flex items-baseline gap-2 border border-border px-2 py-1 select-text">
          <span className="shrink-0 text-fg-muted">{p.action.resource}</span>
          <span className="text-large font-bold break-all text-fg">{p.action.name}</span>
          {p.action.namespace ? <span className="ml-auto shrink-0 whitespace-nowrap text-fg-muted">-n {p.action.namespace}</span> : null}
        </p>
      ) : null}
      {p.action.kind === "delete" ? <DeleteChoices ok={ok} /> : null}
      {p.typeToConfirm ? (
        <label className="flex flex-col gap-1 text-fg-muted">
          type <span className="text-fg">{p.typeToConfirm}</span> to confirm
          <input
            autoFocus
            aria-label="type to confirm"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            className="rounded border border-border bg-bg px-2 py-1 text-fg outline-none focus:border-accent"
          />
        </label>
      ) : (
        // focus target so ⏎ submits the form
        <button autoFocus type="submit" className="self-start rounded border border-deleted px-3 py-0.5 text-deleted outline-none focus:bg-deleted/15">
          {p.action.kind}
        </button>
      )}
      <div className="text-fg-muted">⏎ {p.action.kind} · esc cancel</div>
    </form>
  );
}

/** ⌘W on a tab holding more than one pane, or an edit not written yet. ⏎ closes it, Esc keeps it. */
export function ConfirmCloseTab() {
  const tabId = useUI((s) => (s.overlay?.kind === "closeTab" ? s.overlay.tabId : undefined));
  const panes = useUI((s) => {
    const t = s.tabs.find((x) => x.id === tabId);
    return t ? paneIds(t.layout).length : 0;
  });
  const edits = useUI((s) => {
    const t = s.tabs.find((x) => x.id === tabId);
    return t ? paneIds(t.layout).filter((id) => S.unsaved(s.panes[id])).length : 0;
  });
  if (!tabId) return null;
  return (
    <form
      role="alertdialog"
      aria-label="confirm close tab"
      className="absolute top-24 left-1/2 z-40 flex w-[30rem] -translate-x-1/2 flex-col gap-3 border-2 border-accent bg-bg-elev p-3 shadow-dialog"
      onSubmit={(e) => {
        e.preventDefault();
        dispatch("confirm.accept");
      }}
    >
      <h2 className="kw-label font-semibold text-fg">close tab?</h2>
      <p className="text-fg">
        {panes > 1 ? `It holds ${panes} panes.` : null}
        {edits ? ` ${edits === 1 ? "An edit" : `${edits} edits`} not applied yet would be lost.` : null}
      </p>
      <button autoFocus type="submit" className="self-start rounded border border-accent px-3 py-0.5 text-accent outline-none focus:bg-accent/15">
        close tab
      </button>
      <div className="text-fg-muted">⏎ close · esc cancel</div>
    </form>
  );
}

/** ⌥⌘W or a group's ✕ on a group of several tabs. ⏎ closes them all, Esc keeps them. */
export function ConfirmCloseGroup() {
  const groupId = useUI((s) => (s.overlay?.kind === "closeGroup" ? s.overlay.groupId : undefined));
  const tabs = useUI((s) => s.tabs.filter((t) => t.group === groupId).length);
  const name = useUI((s) => (groupId ? s.groups?.[groupId]?.name : undefined));
  const panes = useUI((s) => s.tabs.filter((t) => t.group === groupId).reduce((n, t) => n + paneIds(t.layout).length, 0));
  const edits = useUI((s) => s.tabs.filter((t) => t.group === groupId).flatMap((t) => paneIds(t.layout)).filter((id) => S.unsaved(s.panes[id])).length);
  if (!groupId) return null;
  return (
    <form
      role="alertdialog"
      aria-label="confirm close group"
      className="absolute top-24 left-1/2 z-40 flex w-[30rem] -translate-x-1/2 flex-col gap-3 border-2 border-accent bg-bg-elev p-3 shadow-dialog"
      onSubmit={(e) => {
        e.preventDefault();
        dispatch("confirm.accept");
      }}
    >
      <h2 className="kw-label font-semibold text-fg">close the group{name ? ` ${name}` : ""}?</h2>
      <p className="text-fg">
        {`Its ${tabs} tabs close, with ${panes} ${panes === 1 ? "pane" : "panes"}.`}
        {edits ? ` ${edits === 1 ? "An edit" : `${edits} edits`} not applied yet would be lost.` : null}
      </p>
      <button autoFocus type="submit" className="self-start rounded border border-accent px-3 py-0.5 text-accent outline-none focus:bg-accent/15">
        close group
      </button>
      <div className="text-fg-muted">⏎ close · esc cancel</div>
    </form>
  );
}

/** Closing a pane (⌃D, a split object view's Esc) whose editor has changes not applied. ⏎ closes it, Esc keeps it. */
export function ConfirmClosePane() {
  const paneId = useUI((s) => (s.overlay?.kind === "closePane" ? s.overlay.pane : undefined));
  if (!paneId) return null;
  return (
    <form
      role="alertdialog"
      aria-label="confirm close pane"
      className="absolute top-24 left-1/2 z-40 flex w-[30rem] -translate-x-1/2 flex-col gap-3 border-2 border-accent bg-bg-elev p-3 shadow-dialog"
      onSubmit={(e) => {
        e.preventDefault();
        dispatch("confirm.accept");
      }}
    >
      <h2 className="kw-label font-semibold text-fg">close pane?</h2>
      <p className="text-fg">Its edit isn't applied yet and would be lost.</p>
      <button autoFocus type="submit" className="self-start rounded border border-accent px-3 py-0.5 text-accent outline-none focus:bg-accent/15">
        close pane
      </button>
      <div className="text-fg-muted">⏎ close · esc cancel</div>
    </form>
  );
}
