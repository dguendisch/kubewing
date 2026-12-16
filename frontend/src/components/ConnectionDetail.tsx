import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { reconnect, toggleConnection } from "../commands";
import { formatAge, syncProgress } from "../grid/cells";
import type { PaneData } from "../grid/rowcache";
import { prettyKey } from "../keys/keymap";
import { card, cardBody, cardButton, cardHead } from "../grid/card";
import * as S from "../store/state";
import { bridge, setUI, useUI } from "../store/store";
import type { ConnectionStats } from "../transport/types";
import { useKey, usePaneStatus } from "./Travel";
import { Spinner } from "./Spinner";

type Status = PaneData["status"] | undefined;

function stateName(st: Status, error?: string) {
  return error || st?.error ? "disconnected" : st?.loading || !st?.synced ? "syncing" : "connected";
}

/** The same entry opens details during the initial list and after it. */
export function ConnectionStatus({ pane, st }: { pane: S.PaneState; st: Status }) {
  const open = useUI((s) => s.overlay?.kind === "connection" && s.overlay.pane === pane.id);
  const key = useKey("source.connection");
  const error = pane.error || st?.error;
  const name = stateName(st, error);
  const loading = name === "syncing" && !error;
  const progress = loading && st?.loadTotal ? syncProgress(st.loaded ?? 0, st.loadTotal) : "";
  return (
    <button
      type="button"
      aria-label="connection details"
      aria-haspopup="dialog"
      aria-expanded={open}
      data-connection-anchor={pane.id}
      title={`Connection details, transferred data and reconnect${key ? ` (${prettyKey(key)})` : ""}`}
      className="shrink-0 cursor-pointer hover:text-fg"
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => {
        const b = e.currentTarget.getBoundingClientRect();
        toggleConnection(pane.id, { x: b.left, y: b.top });
      }}
    >
      <span aria-label={name}>
        {loading ? <Spinner /> : <span className={error ? "text-deleted" : "text-connected"}>{st?.synced ? "●" : "○"}</span>} {name}{progress ? ` ${progress}` : ""}
      </span>
    </button>
  );
}

function bytes(n: number) {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let u = 0;
  while (n >= 1024 && u < units.length - 1) { n /= 1024; u++; }
  return `${u ? n.toFixed(1) : n} ${units[u]}`;
}

export function ConnectionDetail() {
  const o = useUI((s) => s.overlay);
  const pane = useUI((s) => o?.kind === "connection" ? s.panes[o.pane] : undefined);
  if (o?.kind !== "connection" || !pane) return null;
  return <Detail key={`${pane.id}:${pane.spec.context}`} pane={pane} at={o.at} />;
}

function Detail({ pane, at }: { pane: S.PaneState; at?: { x: number; y: number } }) {
  const el = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; bottom: number; maxHeight: number }>();
  const [stats, setStats] = useState<ConnectionStats | null>();
  const [error, setError] = useState("");
  const [now, setNow] = useState(Date.now());
  const st = usePaneStatus(pane.serverId);
  const sourceError = pane.error || st?.error;
  const key = useKey("source.reconnect");

  useLayoutEffect(() => {
    const place = () => {
      if (!el.current || !at) return;
      const bottom = Math.max(4, Math.min(window.innerHeight - 4, window.innerHeight - at.y + 2));
      setPos({ left: Math.max(4, Math.min(at.x, window.innerWidth - el.current.offsetWidth - 4)), bottom, maxHeight: window.innerHeight - bottom - 4 });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [at]);

  const placed = !!pos;
  useEffect(() => { if (placed) el.current?.focus(); }, [placed]);

  useEffect(() => {
    let live = true, busy = false;
    const poll = async () => {
      setNow(Date.now());
      if (busy) return;
      busy = true;
      try {
        const next = await bridge().connectionStats(pane.spec.context);
        if (live) { setStats(next); setError(""); }
      } catch (e) {
        if (live) { setStats(undefined); setError(String((e as Error).message ?? e)); }
      } finally { busy = false; }
    };
    void poll();
    const timer = setInterval(() => void poll(), 1000);
    return () => { live = false; clearInterval(timer); };
  }, [pane.spec.context]);

  useEffect(() => {
    const away = (e: MouseEvent) => {
      const t = e.target instanceof Element ? e.target : null;
      if (t && (el.current?.contains(t) || t.closest("[data-connection-anchor]"))) return;
      setUI((s) => s.overlay?.kind === "connection" ? S.closeOverlay(s) : s);
    };
    window.addEventListener("mousedown", away, { capture: true });
    return () => window.removeEventListener("mousedown", away, { capture: true });
  }, []);

  return (
    <div
      ref={el}
      role="dialog"
      data-hover-card
      aria-label="connection details"
      tabIndex={-1}
      className={`absolute z-40 w-[30rem] max-w-[calc(100vw-8px)] ${card}`}
      style={pos ?? { visibility: "hidden" }}
      onMouseDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setUI(S.closeOverlay); } }}
    >
      <div className={cardHead}>
        <span className="min-w-0 flex-1 truncate font-medium">Connection · {stateName(st, sourceError)}</span>
        <button type="button" aria-label="close connection details" title="Close (Esc)" className={cardButton} onClick={() => setUI(S.closeOverlay)}>×</button>
      </div>
      <div className={`${cardBody} space-y-3`}>
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-x-2">
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 select-text">
            <dt className="text-fg-muted">Context</dt><dd className="break-all">{S.clusterLabel(pane.context || pane.spec.context)}</dd>
            {stats && <>
              <dt className="text-fg-muted">API server</dt><dd className="break-all">{stats.server || "—"}</dd>
              <dt className="text-fg-muted">Received</dt><dd aria-label="data received" title={`${stats.receivedBytes.toLocaleString("en-US")} TCP stream bytes received, before TLS decoding and decompression`}>{bytes(stats.receivedBytes)} <span className="text-fg-muted" title={`${stats.receivedUncompressedBytes.toLocaleString("en-US")} response body bytes read after decompression, excluding headers and protocol overhead`}>({bytes(stats.receivedUncompressedBytes)} uncompressed)</span></dd>
              <dt className="text-fg-muted">Sent</dt><dd aria-label="data sent" title={`${stats.sentBytes.toLocaleString("en-US")} TCP stream bytes sent, including HTTP headers and TLS`}>{bytes(stats.sentBytes)}</dd>
              <dt className="text-fg-muted">Last data received</dt><dd aria-label="last data received" title={stats.lastReceivedAt ? new Date(stats.lastReceivedAt).toLocaleString() : undefined}>{stats.lastReceivedAt ? `${formatAge(stats.lastReceivedAt, now)} ago` : "No data received yet"}</dd>
              <dt className="text-fg-muted">Connected since</dt><dd title={new Date(stats.startedAt).toLocaleString()}>{formatAge(stats.startedAt, now)} ago</dd>
            </>}
            {!!st?.loadTotal && <>
              <dt className="text-fg-muted">{st.synced ? "Reload" : "Initial list"}</dt><dd>{syncProgress(st.loaded ?? 0, st.loadTotal)}</dd>
            </>}
          </dl>
          <Explanation label="About connection statistics">
            <p>Bytes read and written on this context’s API TCP connections, including HTTP headers, compressed payloads, and TLS handshakes and records. Totals include panes, navigation history, discovery and log tails. Reconnect resets them.</p>
            <p>The uncompressed value in parentheses counts response bodies as they are read after decompression, excluding headers and protocol overhead.</p>
            <p>TCP/IP packet headers, acknowledgements and retransmissions aren’t counted. Separate shell/exec and port-forward connections aren’t included.</p>
            <p>A quiet watch can be healthy. Last received includes all traffic on these API connections, including watch bookmarks and protocol traffic.</p>
          </Explanation>
        </div>
        {error ? <p role="alert" className="break-words text-deleted">Couldn’t read connection details: {error}</p> : stats === undefined ? <p className="text-fg-muted">Loading connection details…</p> : stats === null ? <p className="text-fg-muted">Transfer statistics aren’t available for this source yet.</p> : null}
        {sourceError && <div className="space-y-1">
          <p className="text-deleted">{pane.error ? "Couldn’t open this source. Use Reconnect to try again." : `${st?.synced ? "Updates stopped; showing the last received rows." : "The initial list is stalled."} Retrying automatically.`}</p>
          <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-words text-deleted select-text">{sourceError}</pre>
        </div>}
        <div className="flex items-center justify-between gap-2 border-t border-border pt-2">
          <button type="button" className="border border-border px-2 py-1 text-accent hover:bg-bg" onClick={() => { setUI(S.closeOverlay); void reconnect(pane.id); }}>
            Reconnect{key ? ` (${prettyKey(key)})` : ""}
          </button>
          <Explanation label="About reconnect">
            <p>Recreates the connection and reloads every pane on this context. Keeps rows, filters and history; shells, port-forwards and log tails stay as they are.</p>
          </Explanation>
        </div>
      </div>
    </div>
  );
}

/** Clickable help stays inside the connection dialog, floating above its scroll area. */
function Explanation({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number }>();

  useLayoutEffect(() => {
    if (!open) return setPos(undefined);
    const place = () => {
      if (!button.current || !panel.current) return;
      const b = button.current.getBoundingClientRect();
      const h = panel.current.offsetHeight;
      const top = b.top >= h + 8 ? b.top - h - 4 : b.bottom + 4;
      setPos({ left: Math.max(4, Math.min(b.left, window.innerWidth - panel.current.offsetWidth - 4)), top: Math.max(4, Math.min(top, window.innerHeight - h - 4)) });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    const away = (e: MouseEvent) => {
      if (e.target instanceof Node && !root.current?.contains(e.target)) setOpen(false);
    };
    window.addEventListener("mousedown", away, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("mousedown", away, true);
    };
  }, [open]);

  const placed = !!pos;
  useEffect(() => { if (open && placed) panel.current?.focus(); }, [open, placed]);

  return (
    <div ref={root} className="inline-flex"
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}
      onKeyDown={(e) => {
        if (open && e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          setOpen(false);
          button.current?.focus();
        }
      }}
    >
      <button ref={button} type="button" aria-label={label} title={label} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
        className="inline-flex size-5 cursor-pointer items-center justify-center rounded-full border border-border text-fg-muted hover:text-fg"
        // WebKit doesn't focus clicked buttons: its blur would close the panel
        // before click toggles it, reopening it. Keep focus until the toggle.
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          if (open) button.current?.focus();
          setOpen(!open);
        }}
      >?</button>
      {open && <div ref={panel} id={id} role="dialog" data-hover-card aria-label={label} tabIndex={-1}
        className={`fixed z-50 max-h-[calc(100vh-8px)] w-96 max-w-[calc(100vw-8px)] ${card}`}
        style={pos ?? { visibility: "hidden" }}
      ><div className={`${cardBody} space-y-2 text-fg-muted select-text`}>{children}</div></div>}
    </div>
  );
}
