import { useEffect, useImperativeHandle, useRef, useState, type Ref, type RefObject } from "react";
import { createPortal } from "react-dom";
import { bridge } from "../store/store";

/** Where a pinned card's text comes from: a cell, by row key and column name (rows and columns move). */
export interface PinSource { key: string; column: string }

interface Pin extends PinSource {
  id: number;
  title: string;
  text: string;
  /** the row or column is out of the loaded window (scrolled far, deleted): the last text stays */
  gone: boolean;
  /** when the text last changed, for watching a message that changes */
  changed: number;
  x: number;
  y: number;
  width: number;
}

export interface PinnedCardsHandle {
  pin(source: PinSource, title: string, text: string, at: DOMRect): void;
  /** read: the cell's current text, undefined when it's not in the loaded window */
  refresh(read: (source: PinSource) => string | undefined): void;
  clear(): void;
}

/** A push pin in the text's color: outlined to pin, filled (and upright) while pinned. Inline, so its button is a text line high, as Copy all. */
export function PinIcon({ pinned = false }: { pinned?: boolean }) {
  return (
    <svg aria-hidden viewBox="0 0 24 24" width="13" height="13" fill={pinned ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ display: "inline-block", verticalAlign: "-0.15em", transform: pinned ? undefined : "rotate(45deg)" }}>
      <path d="M12 17v5" />
      <path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z" />
    </svg>
  );
}

let nextId = 1;
const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const clampX = (x: number, width: number) => Math.max(8, Math.min(x, window.innerWidth - Math.min(width, 120)));
const clampY = (y: number) => Math.max(8, Math.min(y, window.innerHeight - 40));

/**
 * Hover cards pinned from a table: they stay where they were, over the table, until closed, and
 * keep showing their cell's live text. Hidden while their table is, at once: they're mounted in the
 * table's tab (hidden with it), covered says an object is open over the table, and an observer
 * catches the rest (another pane maximized: dockview hides this one).
 */
export function PinnedCards({ ref, anchor, covered }: { ref: Ref<PinnedCardsHandle>; anchor: RefObject<HTMLElement | null>; covered: boolean }) {
  const [pins, setPins] = useState<Pin[]>([]);
  const [visible, setVisible] = useState(true);
  useImperativeHandle(ref, () => ({
    pin(source, title, text, at) {
      setPins((ps) => {
        const same = ps.find((p) => p.key === source.key && p.column === source.column);
        const rest = ps.filter((p) => p !== same);
        // pinning the same cell again moves its card to where the hover card was
        const pin = { ...source, id: same?.id ?? nextId++, title, text, gone: false, changed: same?.changed ?? Date.now(), x: at.x, y: at.y, width: Math.max(at.width, 288) }; // room for the title beside the time and Copy all
        return [...rest, pin];
      });
    },
    refresh(read) {
      setPins((ps) => {
        let changed = false;
        const next = ps.map((p) => {
          const text = read(p);
          if (text === undefined) {
            if (p.gone) return p;
            changed = true;
            return { ...p, gone: true };
          }
          if (text === p.text && !p.gone) return p;
          changed = true;
          return { ...p, text, gone: false, changed: text === p.text ? p.changed : Date.now() };
        });
        return changed ? next : ps;
      });
    },
    clear: () => setPins([]),
  }), []);
  const some = pins.length > 0;
  useEffect(() => {
    const el = anchor.current;
    if (!some || !el) return;
    // display: none (here or above) leaves the table no box: never intersecting
    const observer = new IntersectionObserver((entries) => setVisible(entries[entries.length - 1]!.isIntersecting));
    observer.observe(el);
    return () => { observer.disconnect(); setVisible(true); };
  }, [some, anchor]);
  if (!pins.length) return null;
  const close = (id: number) => setPins((ps) => ps.filter((p) => p.id !== id));
  const raise = (id: number) => setPins((ps) => (ps[ps.length - 1]?.id === id ? ps : [...ps.filter((p) => p.id !== id), ...ps.filter((p) => p.id === id)]));
  const move = (id: number, x: number, y: number) => setPins((ps) => ps.map((p) => (p.id === id ? { ...p, x, y } : p)));
  return createPortal(
    <>{pins.map((p) => <PinnedCard key={p.id} pin={p} hidden={covered || !visible} onClose={() => close(p.id)} onRaise={() => raise(p.id)} onMove={(x, y) => move(p.id, x, y)} />)}</>,
    anchor.current?.closest("[data-tab-area]") ?? document.body,
  );
}

function PinnedCard({ pin, hidden, onClose, onRaise, onMove }: { pin: Pin; hidden: boolean; onClose(): void; onRaise(): void; onMove(x: number, y: number): void }) {
  const element = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [text, setText] = useState(pin.text);
  const [copyStatus, setCopyStatus] = useState("");
  const copyTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const selecting = useRef(false);
  const inside = useRef(false);
  // a new text replaces the DOM and with it a selection: not while selecting or a selection is pointed at
  const holding = () => {
    if (selecting.current) return true;
    const s = window.getSelection();
    return inside.current && !!s && !s.isCollapsed && !!s.anchorNode && !!body.current?.contains(s.anchorNode);
  };
  const latest = useRef(pin.text);
  latest.current = pin.text;
  const release = () => { if (!holding()) setText(latest.current); };
  useEffect(() => { if (!holding()) setText(pin.text); }, [pin.text]);
  useEffect(() => {
    const up = () => { if (!selecting.current) return; selecting.current = false; release(); };
    window.addEventListener("mouseup", up);
    return () => { window.removeEventListener("mouseup", up); clearTimeout(copyTimer.current); };
  }, []);
  const copy = () => {
    void bridge().copyText(text).then(() => {
      setCopyStatus("Copied");
      clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopyStatus(""), 1500);
    }, () => setCopyStatus("Copy failed"));
  };
  const drag = (e: React.MouseEvent) => {
    if (e.button !== 0 || (e.target instanceof Element && e.target.closest("button"))) return;
    e.preventDefault(); // no text selection while dragging the card
    const dx = e.clientX - pin.x, dy = e.clientY - pin.y;
    const moveTo = (m: MouseEvent) => onMove(clampX(m.clientX - dx, pin.width), clampY(m.clientY - dy));
    const stop = () => { window.removeEventListener("mousemove", moveTo, true); window.removeEventListener("mouseup", stop, true); };
    window.addEventListener("mousemove", moveTo, true);
    window.addEventListener("mouseup", stop, true);
  };
  return (
    <div
      ref={element}
      role="dialog"
      data-hover-card
      data-pinned-card
      aria-label={`pinned ${pin.title}`}
      tabIndex={-1}
      className="fixed z-40 flex max-w-[calc(100vw-16px)] min-w-48 flex-col overflow-hidden rounded border border-border bg-bg-elev text-small text-fg shadow-dialog outline-none"
      style={{ left: clampX(pin.x, pin.width), top: clampY(pin.y), width: pin.width, maxHeight: `calc(100vh - ${clampY(pin.y) + 8}px)`, resize: "both", visibility: hidden ? "hidden" : undefined }}
      onMouseEnter={() => { inside.current = true; }}
      onMouseLeave={() => { inside.current = false; release(); }}
      onMouseMove={(e) => e.stopPropagation()}
      onMouseDown={(e) => {
        e.stopPropagation(); // a portal still bubbles through the table
        onRaise();
        if (e.button === 0) selecting.current = true;
      }}
      onWheel={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }}
    >
      <div className="kw-cardhead flex shrink-0 cursor-move items-center gap-3 border-b border-border px-3 py-1" onMouseDown={drag}>
        <button type="button" aria-label="Unpin" title="Unpin (Esc)" className="kw-button shrink-0 text-fg-muted hover:text-fg focus-visible:outline focus-visible:outline-accent" onClick={onClose}><PinIcon pinned /></button>
        <span className="min-w-0 flex-1 truncate font-medium" title={pin.title}>{pin.title}</span>
        <span role="status" className="shrink-0 text-fg-muted" title={pin.gone ? "The row is out of view: this is its last text" : "When the text last changed (or was pinned)"}>
          {copyStatus || (pin.gone ? "not in view" : clock(pin.changed))}
        </span>
        <button type="button" className="kw-button shrink-0 text-fg-muted hover:text-fg focus-visible:outline focus-visible:outline-accent" onClick={copy}>Copy all</button>
      </div>
      <div ref={body} className={`min-h-0 flex-1 cursor-text overflow-auto overscroll-contain px-3 py-2 whitespace-pre-wrap break-words select-text ${pin.gone ? "opacity-60" : ""}`}>{text}</div>
    </div>
  );
}
