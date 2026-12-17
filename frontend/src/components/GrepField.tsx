import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { liveGrep } from "./grep";

interface Props {
  applied: string;
  focused: boolean;
  onApply: (value: string) => void;
  onDone: () => void;
  onFocus: () => void;
  onBlur: (e: React.FocusEvent) => void;
  /** Moving between a table's filter fields keeps the original value for Esc. */
  withinFilter?: (target: EventTarget | null) => boolean;
  /** Classes of the field's box in the header. */
  box: string;
  scope?: string;
  /** Defaults: the row grep's. */
  label?: string;
  placeholder?: string;
}

/** The live grep field shared by tables and relationship trees. */
export const GrepField = forwardRef<HTMLInputElement, Props>(function GrepField(
  { applied, focused, onApply, onDone, onFocus, onBlur, withinFilter, box, scope, label = "filter", placeholder = "/ grep" }, ref,
) {
  const input = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => input.current!);
  const [draft, setDraft] = useState(applied);
  const current = useRef(draft);
  current.current = draft;
  const before = useRef(applied);
  const latest = useRef({ applied, onApply });
  latest.current = { applied, onApply };
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [complete, setComplete] = useState(true);
  const live = liveGrep(draft);
  const held = live.pendingFrom >= 0 && !complete ? draft.slice(live.pendingFrom) : "";
  const now = held ? live.apply : draft;
  const apply = (value: string) => { if (value !== latest.current.applied) latest.current.onApply(value); };
  const commit = () => { clearTimeout(timer.current); setComplete(true); apply(current.current); };

  useEffect(() => {
    if (now === latest.current.applied) return;
    timer.current = setTimeout(() => apply(now), 150);
    return () => clearTimeout(timer.current);
  }, [now]);
  useEffect(() => {
    // Navigation replaces the field; a live apply must keep any unfinished term.
    if (applied !== current.current && applied !== now) { current.current = applied; setDraft(applied); setComplete(true); }
  }, [applied]);

  return <div className={"relative " + box}>
    <input ref={input} aria-label={label} placeholder={placeholder} autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
      title={(scope ? scope + " · " : "") + 'terms must all match · !x excludes · ^x starts, x$ ends a cell · a | b either · "a b" is one term'}
      value={draft}
      onChange={(e) => { current.current = e.target.value; setDraft(e.target.value); setComplete(false); }}
      onKeyDown={(e) => {
        if (e.key === "Enter") { e.preventDefault(); commit(); onDone(); }
        else if (e.key === "Escape") {
          e.preventDefault();
          clearTimeout(timer.current);
          current.current = before.current; // blur must not reapply the discarded draft
          setDraft(before.current); setComplete(true);
          apply(before.current); onDone();
        }
      }}
      data-revert
      onFocus={(e) => { if (!withinFilter?.(e.relatedTarget)) before.current = applied; onFocus(); }}
      onBlur={(e) => { commit(); onBlur(e); }}
      className={"kw-lcd w-full rounded border border-border bg-bg px-2 py-0.5 text-fg outline-none focus:border-accent " + (held ? "border-dashed" : "")}
    />
    {held && focused ? <div role="status" aria-label={`${label === "filter" ? "grep" : label} draft`} className="absolute top-full right-0 z-30 mt-px whitespace-nowrap border border-border bg-bg-elev px-1 text-fg-muted shadow-menu">{held} · ⏎ apply</div> : null}
  </div>;
});
