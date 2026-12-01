import type { DrainOptions } from "../transport/types";

/** The drain dialog's fields: kubectl drain's flags, the numbers as typed. */
export interface DrainForm {
  ignoreDaemonSets: boolean;
  deleteEmptyDirData: boolean;
  force: boolean;
  disableEviction: boolean;
  /** Seconds; "" = each pod's own. */
  gracePeriod: string;
  /** Seconds or 90s, 5m, 1h; "" = none. */
  timeout: string;
}

/** --ignore-daemonsets and --delete-emptydir-data on: without them most nodes don't drain. */
export const initialDrain: DrainForm = { ignoreDaemonSets: true, deleteEmptyDirData: true, force: false, disableEviction: false, gracePeriod: "", timeout: "" };

const seconds = { s: 1, m: 60, h: 3600 } as const;

/** The form as DrainOptions, or what's wrong with it. */
export function checkDrain(f: DrainForm): { opts: DrainOptions } | { error: string } {
  const opts: DrainOptions = { ignoreDaemonSets: f.ignoreDaemonSets, deleteEmptyDirData: f.deleteEmptyDirData, force: f.force, disableEviction: f.disableEviction };
  const g = f.gracePeriod.trim();
  if (g) {
    if (!/^\d+$/.test(g)) return { error: `grace period: whole seconds (0 or more), not "${g}"` };
    opts.gracePeriod = Number(g);
  }
  const t = f.timeout.trim();
  if (t) {
    const m = /^(\d+)([smh]?)$/.exec(t);
    if (!m) return { error: `timeout: seconds, or e.g. 90s, 5m, 1h, not "${t}"` };
    opts.timeout = Number(m[1]) * seconds[(m[2] || "s") as keyof typeof seconds];
  }
  return { opts };
}

/** The options as kubectl drain's flags ("" = its defaults). */
export function drainFlags(o: DrainOptions): string {
  return [
    o.ignoreDaemonSets && "--ignore-daemonsets",
    o.deleteEmptyDirData && "--delete-emptydir-data",
    o.force && "--force",
    o.disableEviction && "--disable-eviction",
    o.gracePeriod !== undefined && `--grace-period=${o.gracePeriod}`,
    !!o.timeout && `--timeout=${o.timeout}s`,
  ]
    .filter(Boolean)
    .join(" ");
}

/** Output appended to a drain's lines: the complete ones, the rest kept until its newline comes. */
export function appendOutput(lines: string[], partial: string, text: string): { lines: string[]; partial: string } {
  const parts = (partial + text).split("\n");
  const rest = parts.pop()!;
  return { lines: parts.length ? [...lines, ...parts.map((l) => l.replace(/\r$/, ""))] : lines, partial: rest };
}
