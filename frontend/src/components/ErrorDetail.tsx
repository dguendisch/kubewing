import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { bridge, setUI, useUI } from "../store/store";
import * as S from "../store/state";
import { card, cardBody, cardButton, cardHead } from "../grid/card";
import { clock } from "../store/travel";

const labels = { source: "pane error", filter: "filter errors", flash: "message", skipped: "skipped types", metrics: "metrics hint", allocation: "requests/limits hint", message: "message", past: "past errors", apply: "apply error" };
const titles = { source: "error", filter: "filter error", flash: "error", skipped: "not listed", metrics: "metrics error", allocation: "requests/limits error", message: "message", past: "past errors", apply: "apply error" };

/** Names the entry a popover belongs to (its data-error-anchor). */
const anchorOf = (o: Pick<S.Overlay, "pane" | "view" | "key">) => `${o.pane}:${o.view}${o.key === undefined ? "" : `:${o.key}`}`;

/**
 * A status entry: a short summary, or its first line (up to two lines, wrapped).
 * The full message stays selectable and copyable in the popover beside it.
 * entryKey tells several entries of one kind in a pane apart (an apply's objects).
 */
export function StatusError({
  paneId,
  which,
  entryKey,
  text,
  prefix = "",
  summary,
  className = "",
}: {
  paneId: string;
  which: NonNullable<S.Overlay["view"]>;
  entryKey?: string;
  text: string;
  prefix?: string;
  summary?: string;
  className?: string;
}) {
  const first = text.split("\n", 1)[0];
  const anchor = anchorOf({ pane: paneId, view: which, key: entryKey });
  const open = useUI((s) => s.overlay?.kind === "error" && anchorOf(s.overlay) === anchor);
  return (
    <button
      type="button"
      aria-label={labels[which]}
      aria-haspopup="dialog"
      aria-expanded={open}
      data-error-anchor={anchor}
      title="click for the full message"
      className={`min-w-0 cursor-pointer text-left ${which === "message" ? "text-fg" : "text-deleted"} underline decoration-dotted underline-offset-2 ${summary ? "shrink-0 whitespace-nowrap" : ""} ${className}`}
      // the table keeps the keyboard focus until the popover takes it
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => {
        if (open) return setUI(S.closeOverlay);
        const b = e.currentTarget.getBoundingClientRect();
        setUI((s) => S.openOverlay(S.closeOverlay(S.focusPane(s, paneId)), { kind: "error", pane: paneId, view: which, key: entryKey, text, at: { x: b.left, y: b.top } }));
      }}
    >
      <span className="line-clamp-2 break-words">
        {prefix}
        {summary ?? first}
      </span>
    </button>
  );
}

/**
 * The pane's message (an action's result, see flash) in a status line: up to
 * two lines; a click shows all of it, including ordinary action messages.
 */
export function StatusMessage({ pane, className = "" }: { pane: S.PaneState; className?: string }) {
  const switching = pane.planeSwitch;
  if (switching) {
    if (switching.error === undefined) return (
      <span aria-label="message" className={`min-w-0 text-fg ${className}`}>
        resolving the other plane… (the garden may ask to log in)
      </span>
    );
    return (
      <span className={`flex min-w-0 items-start gap-2 ${className}`}>
        <StatusError paneId={pane.id} which="flash" text={switching.error} prefix="switch failed: " />
        <button
          type="button"
          aria-label="dismiss switch error"
          title="dismiss switch error"
          className="shrink-0 text-fg-muted hover:text-fg"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setUI((s) => S.updatePane(s, pane.id, (p) => p.planeSwitch === switching ? { ...p, planeSwitch: undefined } : p))}
        >
          ×
        </button>
      </span>
    );
  }
  const f = pane.flash;
  if (!f) return null;
  return <StatusError paneId={pane.id} which={f.error ? "flash" : "message"} text={f.text} className={className} />;
}

/** The pane's past errors, counted, at the end of a status line: a click lists them, to read again or dismiss. */
export function PastErrors({ pane, className = "" }: { pane: S.PaneState; className?: string }) {
  const n = pane.errors?.length ?? 0;
  const open = useUI((s) => s.overlay?.kind === "error" && s.overlay.pane === pane.id && s.overlay.view === "past");
  if (!n) return null;
  const what = `${n} past error${n === 1 ? "" : "s"}`;
  return (
    <button
      type="button"
      aria-label={what}
      aria-haspopup="dialog"
      aria-expanded={open}
      data-error-anchor={`${pane.id}:past`}
      title={`${what}: click to read or dismiss`}
      className={`shrink-0 cursor-pointer whitespace-nowrap text-deleted hover:opacity-80 ${className}`}
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => {
        if (open) return setUI(S.closeOverlay);
        const b = e.currentTarget.getBoundingClientRect();
        setUI((s) => S.openOverlay(S.closeOverlay(S.focusPane(s, pane.id)), { kind: "error", pane: pane.id, view: "past", at: { x: b.left, y: b.top } }));
      }}
    >
      <span aria-hidden>⚠︎</span> {n}
    </button>
  );
}

/** The pane's message and its past errors on a line of their own, in footers that hold other things too. */
export function StatusLineMessages({ pane }: { pane: S.PaneState }) {
  if (!pane.flash && !pane.planeSwitch && !pane.errors) return null;
  return (
    <div className="flex items-start gap-3">
      <StatusMessage pane={pane} />
      <PastErrors pane={pane} className="ml-auto" />
    </div>
  );
}

/**
 * The full message, above its status line entry (below one near the top of
 * the window, where it wouldn't fit above): selectable (⌘C copies the
 * selection, as in a text field), "copy" takes all of it. Esc, a click
 * elsewhere or on the entry again closes it. For the ⚠ it's the pane's past
 * errors, the newest first, each with a × to dismiss it.
 */
export function ErrorDetail() {
  const o = useUI((s) => s.overlay);
  const past = useUI((s) => (s.overlay?.kind === "error" && s.overlay.view === "past" ? s.panes[s.overlay.pane]?.errors : undefined));
  const el = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number; maxHeight: number }>();
  const [copyStatus, setCopyStatus] = useState("");
  const open = o?.kind === "error";

  useLayoutEffect(() => {
    if (!open || !o.at) return setPos(undefined);
    const place = () => {
      const m = el.current;
      if (!m) return;
      // Follow the entry when a window resize wraps the footer.
      const anchor = Array.from(document.querySelectorAll<HTMLElement>("[data-error-anchor]")).find((a) => a.dataset.errorAnchor === anchorOf(o))?.getBoundingClientRect();
      const x = anchor?.left ?? o.at!.x, y = anchor?.top ?? o.at!.y;
      const bottom = Math.max(4, Math.min(window.innerHeight - 4, window.innerHeight - y + 2));
      const left = Math.max(4, Math.min(x, window.innerWidth - m.offsetWidth - 4));
      const most = window.innerHeight * 0.6;
      const above = window.innerHeight - bottom - 4;
      // its whole height, also when a maxHeight already makes its body scroll
      const body = m.lastElementChild!;
      const whole = Math.min(most, m.offsetHeight - body.clientHeight + body.scrollHeight);
      const top = Math.max(4, (anchor?.bottom ?? y) + 2);
      const below = window.innerHeight - top - 4;
      if (above < whole && below > above) setPos({ left, top, maxHeight: Math.min(most, below) });
      else setPos({ left, bottom, maxHeight: Math.max(0, Math.min(most, above)) });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open, o?.at?.x, o?.at?.y, o?.pane, o?.view, o?.key, o?.text]);

  // once placed: a hidden element doesn't take the focus
  const placed = !!pos;
  useEffect(() => {
    if (open && placed) el.current?.focus();
  }, [open, placed, o?.text]);

  useEffect(() => {
    if (!open) return;
    setCopyStatus("");
    const away = (e: MouseEvent) => {
      const t = e.target instanceof Element ? e.target : null;
      if (t && (el.current?.contains(t) || t.closest("[data-error-anchor]"))) return;
      setUI((s) => (s.overlay?.kind === "error" ? S.closeOverlay(s) : s));
    };
    window.addEventListener("mousedown", away, { capture: true });
    return () => window.removeEventListener("mousedown", away, { capture: true });
  }, [open, o?.text]);

  const text = past ? past.map((e) => `${clock(new Date(e.at).toISOString())} ${e.text}`).reverse().join("\n\n") : o?.text;
  if (!open || !text) return null;
  const message = o.view === "message";
  const label = message ? "message" : "error";
  return (
    <div
      ref={el}
      role="dialog"
      data-hover-card
      aria-label={`${label} detail`}
      tabIndex={-1}
      className={`fixed z-40 w-[42rem] max-w-[calc(100vw-8px)] ${card}`}
      style={pos ?? { visibility: "hidden" }}
      onMouseDown={(e) => e.stopPropagation()} // a press here is a selection, not a pane focus
      onKeyDown={(e) => {
        if (e.key === "Escape") setUI(S.closeOverlay);
      }}
    >
      <div className={cardHead}>
        <span className={`min-w-0 flex-1 truncate font-medium ${message ? "" : "text-deleted"}`}>{titles[o.view ?? "source"]}</span>
        <span role="status" className="shrink-0 text-fg-muted">{copyStatus}</span>
        <button
          type="button"
          className={cardButton}
          onClick={() =>
            void bridge()
              .copyText(text)
              .then(() => setCopyStatus("Copied"), () => setCopyStatus("Copy failed"))
          }
        >
          Copy all
        </button>
        {past ? <button type="button" className={cardButton} onClick={() => setUI((s) => S.dismissErrors(s, o.pane))}>Dismiss all</button> : null}
        <button type="button" aria-label={`close ${label} detail`} title="Close (Esc)" className={cardButton} onClick={() => setUI(S.closeOverlay)}>×</button>
      </div>
      {o.view === "metrics" ? <p className="shrink-0 px-3 pt-2 text-fg-muted">Some metric values are unavailable. Reads retry automatically while metric columns are shown.</p> : null}
      {o.view === "allocation" ? <p className="shrink-0 px-3 pt-2 text-fg-muted">Requests and limits could not be read. The pod watch retries automatically.</p> : null}
      {past ? (
        <ul aria-label="past errors" className={`${cardBody} flex flex-col gap-1`}>
          {past.toReversed().map((e, i) => (
            <li key={past.length - i} className="flex shrink-0 items-start gap-3">
              <span className="shrink-0 text-fg-muted">{clock(new Date(e.at).toISOString())}</span>
              <span className="min-w-0 flex-1 whitespace-pre-wrap break-words text-fg select-text">{e.text}</span>
              <button
                type="button"
                aria-label="dismiss error"
                title="dismiss"
                className={cardButton}
                onClick={() => {
                  setUI((s) => S.dismissErrors(s, o.pane, e));
                  el.current?.focus(); // this button goes: Esc still closes the list
                }}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <pre aria-label={`${label} text`} className={`${cardBody} font-[inherit] whitespace-pre-wrap break-words text-fg select-text`}>
          {text}
        </pre>
      )}
    </div>
  );
}
