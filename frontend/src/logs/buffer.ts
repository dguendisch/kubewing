/**
 * Multi-pod log buffers, outside React (high-frequency, like term/sessions).
 * The bridge pushes line batches and stream-set changes per session; a log
 * pane keeps a bounded history of lines so the live filter and the timestamp
 * toggle can re-render from it, and so a pane that remounts (StrictMode, a
 * pane moving) shows the same backlog instead of an empty screen.
 */
import type { LogLine, LogStream } from "../transport/types";

/** Default retained target per log pane; compacts at twice this size. */
export const DEFAULT_LOG_BUFFER = 50_000;

type Listener = () => void;

interface Buf {
  lines: LogLine[];
  streams: LogStream[];
  /** The container names of the tail's pods (followed or not), as Go last sent them. */
  containers: string[];
  dropped: number;
  /** Sequence bumped on every change, so a pane knows to re-render. */
  seq: number;
}

class LogBuffers {
  private bufs = new Map<string, Buf>();
  private listeners = new Map<string, Set<Listener>>();
  private target = DEFAULT_LOG_BUFFER;

  setTarget(lines: number) {
    const target = Math.max(1, lines);
    if (target === this.target) return;
    this.target = target;
    // A lower target applies to quiet/ended panes too. Notify even without
    // compaction so the status snapshot takes the new maximum.
    for (const [id, b] of this.bufs) {
      this.compact(b);
      b.seq++;
      this.emit(id);
    }
  }

  maxLines(): number {
    return this.target * 2;
  }

  /** Remove history in batches, leaving room for another target's worth of
   * appends before the terminal needs to rebuild again. */
  private compact(b: Buf) {
    if (b.lines.length >= this.maxLines()) b.lines.splice(0, b.lines.length - this.target);
  }

  private buf(id: string): Buf {
    let b = this.bufs.get(id);
    if (!b) {
      b = { lines: [], streams: [], containers: [], dropped: 0, seq: 0 };
      this.bufs.set(id, b);
    }
    return b;
  }

  /** Append until twice the target, then keep just the newest target lines. */
  pushLines(id: string, lines: LogLine[], dropped = 0) {
    const b = this.buf(id);
    b.lines.push(...lines);
    this.compact(b);
    b.dropped += dropped;
    b.seq++;
    this.emit(id);
  }

  /** Replaces the stream set (Go sends the whole set on every change). */
  setStreams(id: string, streams: LogStream[]) {
    const b = this.buf(id);
    b.streams = streams;
    b.seq++;
    this.emit(id);
  }

  /** Replaces the container names (Go sends them when they change). */
  setContainers(id: string, containers: string[]) {
    const b = this.buf(id);
    b.containers = containers;
    b.seq++;
    this.emit(id);
  }

  /** Clears the lines (⌘K), keeping the streams. */
  clear(id: string) {
    const b = this.buf(id);
    b.lines = [];
    b.dropped = 0;
    b.seq++;
    this.emit(id);
  }

  get(id: string): Buf {
    return this.buf(id);
  }

  subscribe(id: string, l: Listener): () => void {
    let set = this.listeners.get(id);
    if (!set) {
      set = new Set();
      this.listeners.set(id, set);
    }
    set.add(l);
    return () => set!.delete(l);
  }

  private emit(id: string) {
    this.listeners.get(id)?.forEach((l) => l());
  }

  /**
   * A pane came from another window: its backlog there goes before what
   * already arrived here (after the move), its streams unless newer ones came.
   */
  prepend(id: string, from: { lines: LogLine[]; streams: LogStream[]; containers?: string[]; dropped: number }) {
    const b = this.buf(id);
    const fresh = b.seq > 0;
    b.lines = [...from.lines, ...b.lines];
    this.compact(b);
    if (!fresh || b.streams.length === 0) b.streams = from.streams;
    if (!fresh || b.containers.length === 0) b.containers = from.containers ?? [];
    b.dropped += from.dropped;
    b.seq++;
    this.emit(id);
  }

  /** Forgets a session (its pane is gone). */
  drop(id: string) {
    this.bufs.delete(id);
    this.listeners.delete(id);
  }
}

export const logBuffers = new LogBuffers();
