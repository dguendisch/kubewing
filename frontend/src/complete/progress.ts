import { formatBytes, syncProgress } from "../grid/cells";
import type { Catalog } from "../transport/types";

/** One step on the way to a cluster's completion data, as listed while it loads. */
export interface LoadStep {
  key: "login" | "connect" | "resources" | "namespaces";
  state: "done" | "active" | "waiting" | "failed";
  text: string;
  /** Behind the text, muted: how long, how much. */
  detail?: string;
  /** 0–99, only where the server's answers can be counted. */
  percent?: number;
  /** What the user may have to do for it to go on. */
  note?: string;
}

/** A login running this long probably waits for the user. */
const WAITING_LOGIN_MS = 4000;

const seconds = (ms = 0) => (ms >= 1000 ? `${Math.floor(ms / 1000)}s` : undefined);

/** The steps of a loading catalog; the login only where a credential plugin does it. */
export function loadSteps(cat: Catalog): LoadStep[] {
  const p = cat.progress;
  const step = p?.step ?? "connect";
  const steps: LoadStep[] = [];
  if (p?.plugin) {
    const active = step === "login";
    steps.push({
      key: "login",
      state: active ? "active" : "done",
      text: active ? `logging in with ${p.plugin}` : `logged in with ${p.plugin}`,
      detail: seconds(p.loginMs),
      note: active && (p.loginMs ?? 0) >= WAITING_LOGIN_MS ? "it may be waiting for a login in your browser" : undefined,
    });
  }
  const host = p?.host ? ` to ${p.host}` : "";
  steps.push({
    key: "connect",
    state: step === "load" ? "done" : step === "connect" ? "active" : "waiting",
    text: step === "load" ? `connected${host}` : `${step === "connect" ? "connecting" : "connect"}${host}`,
    detail: step === "login" ? undefined : seconds(p?.connectMs),
  });
  const list = (key: "resources" | "namespaces", what: string, n: number): LoadStep => {
    if (cat.pending?.includes(key)) return step === "load" ? { key, state: "active", text: `fetching ${what}` } : { key, state: "waiting", text: `fetch ${what}` };
    // why is said at the field
    if (cat.errors?.[key]) return { key, state: "failed", text: `${what} unavailable` };
    return { key, state: "done", text: `${n.toLocaleString("en-US")} ${n === 1 ? what.slice(0, -1) : what}` };
  };
  const types = list("resources", "resource types", cat.resources.length);
  if (types.state === "active" && p) {
    if (p.groupsTotal) {
      types.detail = `${syncProgress(p.groups ?? 0, p.groupsTotal)} API groups`;
      types.percent = Math.min(99, Math.floor(((p.groups ?? 0) / p.groupsTotal) * 100));
    } else if (p.receivedBytes) types.detail = `${formatBytes(p.receivedBytes)} received`;
  }
  return [...steps, types, list("namespaces", "namespaces", cat.namespaces.length)];
}

/** The step it's at in one line, where there's no room for all. */
export function loadLine(cat: Catalog): string {
  const s = loadSteps(cat).find((x) => x.state === "active");
  return s ? `${s.text}… ${s.detail ?? ""}`.trimEnd() : "loading…";
}
