import { useRef, useSyncExternalStore } from "react";
import { logBuffers } from "./buffer";
import { filterTerms, lineMatches, lineParts, streamShown } from "./render";

export interface LogStatus {
  /** Lines in the buffer (before the filter). */
  total: number;
  /** Lines the filter and the picked containers show. */
  shown: number;
  /** Compaction threshold (twice the retained target). */
  max: number;
  /** Lines dropped (batch overflow). */
  dropped: number;
  /** Streams being followed (not ended, not over the cap). */
  following: number;
  /** Distinct pods among the followed streams. */
  pods: number;
  /** Streams refused by the cap. */
  limited: number;
  /** Streams whose pod/container ended. */
  ended: number;
  /** The container names of the tail's pods, followed or not (Go's, in their order). */
  containers: string[];
}

/**
 * Subscribes a log pane's header to its buffer's counts. The status is the
 * store snapshot itself (cached per seq, filter and containers): the buffer is mutated in
 * place, so a value computed beside the hook would be memoized stale by the
 * React Compiler.
 */
export function useLogStatus(session: string, filter: string, containers?: string[]): LogStatus {
  const cache = useRef<{ session: string; seq: number; filter: string; containers?: string[]; status: LogStatus }>(undefined);
  return useSyncExternalStore(
    (cb) => logBuffers.subscribe(session, cb),
    () => {
      const seq = logBuffers.get(session).seq;
      const c = cache.current;
      if (c && c.session === session && c.seq === seq && c.filter === filter && c.containers === containers) return c.status;
      const status = logStatus(session, filter, containers);
      cache.current = { session, seq, filter, containers, status };
      return status;
    },
  );
}

function logStatus(session: string, filter: string, containers: string[] | undefined): LogStatus {
  const b = logBuffers.get(session);
  const terms = filterTerms(filter);
  const byId = new Map(b.streams.map((s) => [s.id, s]));
  let shown = 0;
  for (const l of b.lines) {
    const s = byId.get(l.stream);
    if (!streamShown(s, containers)) continue;
    if (l.text.startsWith("—")) {
      shown++;
      continue;
    }
    if (lineMatches(lineParts(s, l.stream, l.text), terms)) shown++;
  }
  const pods = new Set<string>();
  let following = 0, limited = 0, ended = 0;
  for (const s of b.streams) {
    if (s.state === "following") {
      following++;
      pods.add(s.pod);
    } else if (s.state === "limited") limited++;
    else if (s.state === "ended") ended++;
  }
  return { total: b.lines.length, shown, max: logBuffers.maxLines(), dropped: b.dropped, following, pods: pods.size, limited, ended, containers: b.containers };
}
