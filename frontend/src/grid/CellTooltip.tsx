import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";
import { createPortal } from "react-dom";
import { placeMenu, type Box } from "../actions/anchor";
import { bridge } from "../store/store";
import { PinIcon } from "./PinnedCards";
import { tooltipKeys } from "./tooltipKeys";

interface TooltipOptions {
  /** false: a passive hint, without copy controls or persistence outside its source. */
  interactive?: boolean;
  /** Offers a pin button (with onPin): the card becomes a pinned one that stays and updates. */
  pinnable?: boolean;
}

export interface CellTooltipHandle {
  show(text: string, bounds: Box, options?: TooltipOptions): void;
  update(text: string, bounds: Box, options?: TooltipOptions): void;
  leave(): void;
  hide(): void;
  interacting(): boolean;
}

type Tip = { text: string; bounds: Box; interactive: boolean; pinnable: boolean };
const tipOf = (text: string, bounds: Box, options?: TooltipOptions): Tip => ({ text, bounds, interactive: options?.interactive !== false, pinnable: !!options?.pinnable });
const sameBox = (a: Box, b: Box) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
const inBox = (e: MouseEvent, b: Box) => e.clientX >= b.x && e.clientX < b.x + b.width && e.clientY >= b.y && e.clientY < b.y + b.height;

/** A hover card outside the canvas: native text selection, without re-rendering the table. */
export function CellTooltip({ ref, label = "cell details", onPin }: { ref: Ref<CellTooltipHandle>; label?: string; onPin?: (at: DOMRect) => void }) {
  const [tip, setTip] = useState<Tip>();
  const [position, setPosition] = useState({ x: 0, y: 0, maxHeight: window.innerHeight - 16 });
  const [copyStatus, setCopyStatus] = useState("");
  const current = useRef<Tip>(undefined);
  const pending = useRef<Tip>(undefined);
  const element = useRef<HTMLDivElement>(null);
  const sourceInside = useRef(false);
  const cardInside = useRef(false);
  const dragging = useRef(false);
  const dismissed = useRef<Box>(undefined);
  const openTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const closeTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const copyTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const previousFocus = useRef<HTMLElement>(undefined);
  const interacting = () => !!current.current?.interactive && (cardInside.current || dragging.current);
  const cancelOpen = () => { clearTimeout(openTimer.current); openTimer.current = undefined; pending.current = undefined; };
  const cancelClose = () => { clearTimeout(closeTimer.current); closeTimer.current = undefined; };
  const selection = () => {
    const s = window.getSelection();
    return s?.anchorNode && s.focusNode && element.current?.contains(s.anchorNode) && element.current.contains(s.focusNode) ? s : undefined;
  };
  const hide = (suppress = false) => {
    dismissed.current = suppress ? (pending.current ?? current.current)?.bounds : undefined;
    cancelOpen();
    cancelClose();
    clearTimeout(copyTimer.current);
    selection()?.removeAllRanges();
    if (element.current?.contains(document.activeElement)) previousFocus.current?.focus({ preventScroll: true });
    previousFocus.current = undefined;
    current.current = undefined;
    sourceInside.current = cardInside.current = dragging.current = false;
    if (tooltipKeys.current === controls.current) tooltipKeys.current = undefined;
    setTip(undefined);
    setCopyStatus("");
  };
  const scheduleClose = () => {
    if (sourceInside.current || interacting()) return cancelClose();
    if (current.current && !current.current.interactive) return hide();
    if (current.current && !closeTimer.current) closeTimer.current = setTimeout(() => hide(), 250);
  };
  const copy = (text: string) => {
    const snapshot = current.current;
    void bridge().copyText(text).then(() => {
      if (!snapshot || current.current !== snapshot) return;
      setCopyStatus("Copied");
      clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopyStatus(""), 1500);
    }, () => {
      if (current.current === snapshot) setCopyStatus("Copy failed");
    });
  };
  const controls = useRef({ dismiss: () => hide(true), interacting, copy: () => {
    const text = selection()?.toString();
    if (text) copy(text);
  } });
  const update = (next: Tip) => {
    if (interacting()) return; // live frames must not replace the text being read or selected
    const prev = current.current;
    if (prev?.text === next.text && prev.interactive === next.interactive && prev.pinnable === next.pinnable && sameBox(prev.bounds, next.bounds)) return;
    current.current = next;
    setTip(current.current);
    setCopyStatus("");
  };
  useImperativeHandle(ref, () => ({
    show(text, bounds, options) {
      if (interacting()) return;
      if (dismissed.current && sameBox(dismissed.current, bounds)) return;
      const next = tipOf(text, bounds, options);
      if (current.current && current.current.interactive === next.interactive && sameBox(current.current.bounds, bounds)) {
        sourceInside.current = true;
        cancelClose();
        return update(next);
      }
      if (pending.current && sameBox(pending.current.bounds, bounds)) {
        pending.current = next;
        return;
      }
      hide();
      sourceInside.current = true;
      if (tooltipKeys.current !== controls.current) tooltipKeys.current?.dismiss();
      tooltipKeys.current = controls.current;
      pending.current = next;
      openTimer.current = setTimeout(() => {
        const next = pending.current;
        cancelOpen();
        if (next) update(next);
      }, 250);
    },
    update(text, bounds, options) {
      const next = tipOf(text, bounds, options);
      if (pending.current) pending.current = next;
      else if (current.current) update(next);
    },
    leave() {
      if (pending.current) hide();
      sourceInside.current = false;
      dismissed.current = undefined;
      scheduleClose();
    },
    hide,
    interacting,
  }), []);
  useEffect(() => {
    // Glide may not emit a new cell hover when returning from the portal to the same cell.
    const move = (e: MouseEvent) => {
      if (dismissed.current && !inBox(e, dismissed.current)) dismissed.current = undefined;
      if (pending.current && !inBox(e, pending.current.bounds)) hide();
      if (!current.current) return;
      sourceInside.current = inBox(e, current.current.bounds);
      cardInside.current = current.current.interactive && e.target instanceof Node && !!element.current?.contains(e.target);
      scheduleClose();
    };
    const up = () => { dragging.current = false; scheduleClose(); };
    const down = (e: MouseEvent) => {
      if ((current.current || pending.current) && e.target instanceof Node && !element.current?.contains(e.target)) hide();
    };
    window.addEventListener("mouseup", up);
    window.addEventListener("mousemove", move, true);
    window.addEventListener("mousedown", down, true);
    return () => {
      window.removeEventListener("mouseup", up);
      window.removeEventListener("mousemove", move, true);
      window.removeEventListener("mousedown", down, true);
      cancelOpen();
      cancelClose();
      clearTimeout(copyTimer.current);
      if (tooltipKeys.current === controls.current) tooltipKeys.current = undefined;
    };
  }, []);
  useLayoutEffect(() => {
    if (!tip || !element.current) return;
    const win = { width: window.innerWidth, height: window.innerHeight };
    const below = Math.max(0, win.height - 8 - tip.bounds.y - tip.bounds.height);
    const above = Math.max(0, tip.bounds.y - 8);
    const maxHeight = Math.max(below, above);
    const size = { width: element.current.offsetWidth, height: Math.min(element.current.offsetHeight, maxHeight) };
    setPosition({ ...placeMenu({ kind: "row", row: tip.bounds, viewport: { x: 0, y: 0, ...win } }, size, win, 8), maxHeight });
  }, [tip, position.maxHeight]);
  if (!tip) return null;
  return createPortal(
    <div
      ref={element}
      role={tip.interactive ? "dialog" : "tooltip"}
      data-hover-card
      aria-label={label}
      tabIndex={tip.interactive ? -1 : undefined}
      className="fixed z-50 flex max-w-[min(40rem,calc(100vw-16px))] flex-col overflow-hidden rounded border border-border bg-bg-elev text-small text-fg shadow-dialog outline-none"
      style={{ left: position.x, top: position.y, maxHeight: position.maxHeight, pointerEvents: tip.interactive ? undefined : "none" }}
      onMouseEnter={() => { cardInside.current = true; sourceInside.current = false; cancelClose(); }}
      onMouseLeave={() => { cardInside.current = false; scheduleClose(); }}
      onMouseMove={(e) => e.stopPropagation()}
      onMouseDown={(e) => {
        e.stopPropagation(); // a portal still bubbles through the table
        if (e.button !== 0) return;
        dragging.current = true;
        cancelClose();
        if (!element.current?.contains(document.activeElement)) {
          previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
          element.current?.focus({ preventScroll: true });
        }
      }}
      onWheel={(e) => e.stopPropagation()}
    >
      {tip.interactive && <div className="kw-cardhead flex shrink-0 items-center gap-3 border-b border-border px-3 py-1">
        {tip.pinnable && onPin && <button
          type="button"
          aria-label="Pin"
          title="Pin: keep this card open and updating"
          className="kw-button shrink-0 text-fg-muted hover:text-fg focus-visible:outline focus-visible:outline-accent"
          onClick={() => {
            const at = element.current?.getBoundingClientRect();
            hide();
            if (at) onPin(at);
          }}
        ><PinIcon /></button>}
        <span role="status" className="ml-auto text-fg-muted">{copyStatus}</span>
        <button type="button" className="kw-button shrink-0 text-fg-muted hover:text-fg focus-visible:outline focus-visible:outline-accent" onClick={() => copy(tip.text)}>Copy all</button>
      </div>}
      <div className={`min-h-0 overflow-auto overscroll-contain px-3 py-2 whitespace-pre-wrap break-words ${tip.interactive ? "select-text cursor-text" : "select-none"}`}>{tip.text}</div>
    </div>,
    document.body,
  );
}
