import { useEffect, useRef, useState } from "react";
import { closeDrain, stopDrain, submitDrain } from "../commands";
import { useDrains } from "../store/drains";
import { useUI } from "../store/store";
import { useResizable } from "./Resizable";
import { checkDrain, initialDrain, type DrainForm } from "./drainForm";

const frame = "absolute z-30 flex flex-col gap-2 border border-accent bg-bg-elev p-3 shadow-dialog";
/** Where the dialog is until resized. */
const place = "top-16 left-1/2 w-[38rem] -translate-x-1/2";
const field = "w-full rounded border border-border bg-bg px-2 py-1 text-fg outline-none focus:border-accent";

/**
 * drain… on a node row: kubectl drain's flags (--ignore-daemonsets and
 * --delete-emptydir-data on), a confirmation after it if the rule asks for
 * one, then the drain's lines as they come. While it runs, Esc hides the
 * dialog (the drain goes on, its end is said in the status line; drain…
 * on the node shows it again) and stop ends it. Its edges and corners resize
 * the progress, the output taking the room (kept for the session).
 */
export function DrainDialog() {
  const o = useUI((s) => (s.overlay?.kind === "drain" ? s.overlay : undefined));
  if (o?.session) return <Progress key={o.session} session={o.session} />;
  if (!o?.pending) return null;
  // by row, not token: a failed start takes a fresh token, the form stays
  return <Options key={o.key} node={o.pending.action.name} />;
}

type Flag = "ignoreDaemonSets" | "deleteEmptyDirData" | "force" | "disableEviction";

const flags: { k: Flag; label: string; flag: string; hint: string }[] = [
  { k: "ignoreDaemonSets", label: "ignore DaemonSets", flag: "--ignore-daemonsets", hint: "their pods stay; else they stop the drain" },
  { k: "deleteEmptyDirData", label: "delete emptyDir data", flag: "--delete-emptydir-data", hint: "pods with an emptyDir go, its data with them; else they stop the drain" },
  { k: "force", label: "force", flag: "--force", hint: "pods no controller recreates go for good; else they stop the drain" },
  { k: "disableEviction", label: "disable eviction", flag: "--disable-eviction", hint: "deletes instead of evicting: PodDisruptionBudgets don't hold" },
];

function Options({ node }: { node: string }) {
  const [form, setForm] = useState<DrainForm>(initialDrain);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof DrainForm>(k: K, v: DrainForm[K]) => {
    setError(undefined);
    setForm((f) => ({ ...f, [k]: v }));
  };
  const submit = () => {
    const r = checkDrain(form);
    if ("error" in r) return setError(r.error);
    setBusy(true);
    void submitDrain(r.opts).then((err) => {
      setBusy(false);
      if (err) setError(err);
    });
  };
  // ⏎ starts from any field (two text fields: no implicit submission)
  const enterSubmits = (e: React.KeyboardEvent) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    submit();
  };

  return (
    <form
      role="dialog"
      aria-label="drain"
      className={`${frame} ${place}`}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") closeDrain();
      }}
    >
      <div className="text-fg">
        drain <span className="font-semibold">{node}</span>
        <span className="text-fg-muted"> · cordoned first, then its pods evicted</span>
      </div>
      {flags.map((f, i) => (
        <label key={f.k} className="flex flex-col text-fg">
          <span className="flex items-center gap-1.5">
            <input
              type="checkbox"
              aria-label={f.label}
              autoFocus={i === 0}
              checked={form[f.k]}
              onChange={(e) => set(f.k, e.target.checked)}
              onKeyDown={enterSubmits}
              className={f.k === "force" || f.k === "disableEviction" ? "accent-deleted" : "accent-accent"}
            />
            {f.label} <span className="text-fg-muted">{f.flag}</span>
          </span>
          <span className="pl-5 text-small text-fg-muted">{f.hint}</span>
        </label>
      ))}
      <div className="flex gap-2">
        <label className="flex flex-1 flex-col gap-1 text-fg-muted">
          grace period (seconds)
          <input aria-label="grace period" value={form.gracePeriod} onChange={(e) => set("gracePeriod", e.target.value)} onKeyDown={enterSubmits} placeholder="each pod's own" className={field} />
        </label>
        <label className="flex flex-1 flex-col gap-1 text-fg-muted">
          timeout
          <input aria-label="timeout" value={form.timeout} onChange={(e) => set("timeout", e.target.value)} onKeyDown={enterSubmits} placeholder="none (e.g. 90s, 5m)" className={field} />
        </label>
      </div>
      {error ? (
        <div role="alert" className="text-deleted select-text">
          {error}
        </div>
      ) : null}
      <div className="text-fg-muted">{busy ? "starting…" : "⏎ drain · esc cancel"}</div>
    </form>
  );
}

function Progress({ session }: { session: string }) {
  const d = useDrains((s) => s[session]);
  const { root: box, rect, style, grips } = useResizable("drain", { w: 384, h: 200 });
  const log = useRef<HTMLPreElement>(null);
  const stop = useRef<HTMLButtonElement>(null);
  // stop has the focus while it can be pressed, the dialog otherwise
  useEffect(() => (stop.current ?? box.current)?.focus(), []);
  const running = d?.exit === undefined;
  useEffect(() => {
    if (stop.current && !stop.current.disabled) return;
    // stop disabled or gone with the focus on it: back to the dialog, so esc still hides it
    const a = document.activeElement;
    if (!a || a === document.body || a === stop.current) box.current?.focus();
  }, [running, d?.stopped]);
  // follows the output
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [d?.lines.length]);
  if (!d) return null;
  const text = [...d.lines, ...(d.partial ? [d.partial] : [])].join("\n");
  return (
    <div
      ref={box}
      role="dialog"
      aria-label="drain"
      tabIndex={-1}
      className={`${frame} outline-none ${rect ? "" : place}`}
      style={style}
      onKeyDown={(e) => {
        if (e.key === "Escape") closeDrain();
      }}
    >
      {grips}
      <div className="text-fg">
        {running ? (d.stopped ? "stopping the drain of" : "draining") : "drain failed:"} <span className="font-semibold">{d.what}</span>
      </div>
      <pre aria-label="drain output" tabIndex={0} ref={log} className={`${rect ? "min-h-0 flex-1" : "max-h-72 min-h-16"} overflow-auto border border-border bg-bg px-2 py-1 whitespace-pre-wrap text-fg outline-none select-text focus:border-accent`}>
        {text || "…"}
      </pre>
      {running ? null : (
        <div role="alert" className="text-deleted select-text">
          {d.exit}
        </div>
      )}
      <div className="flex items-center gap-3 text-fg-muted">
        {running ? (
          <>
            <button ref={stop} type="button" disabled={d.stopped} onClick={() => stopDrain(session)} className="rounded border border-deleted px-3 py-0.5 text-deleted outline-none focus:bg-deleted/15 disabled:opacity-60">
              stop
            </button>
            <span>esc hide: the drain goes on</span>
          </>
        ) : (
          <span>esc close · the node stays cordoned</span>
        )}
      </div>
    </div>
  );
}
