import type * as Monaco from "monaco-editor/editor/editor.api.js";
import { tone, type Tone } from "../grid/tones";

type Field = { key: string; indent: number };
type Column = { name: string; start: number };
type Table = { columns: Column[]; indent: number };

/** Immutable line state: Monaco may reuse it when tokenizing a refreshed model. */
class DescribeState implements Monaco.languages.IState {
  private readonly signature: string;
  constructor(readonly path: readonly Field[] = [], readonly table?: Table) {
    this.signature = JSON.stringify([path, table]);
  }
  clone() { return this; }
  equals(other: Monaco.languages.IState) {
    return other instanceof DescribeState && other.signature === this.signature;
  }
}

const cellTone = (name: string, value: string) => tone([value], 0, [{ name }]);
const containers = /^(Init |Ephemeral )?Containers$/;
const entries = /^(Labels|Annotations|Node-Selectors|Environment|Environment Variables from)$/;
// Kubernetes numbers and quantities are one visual type, irrespective of unit
// (kubecolor's theme.data.quantity defaults to theme.data.number).
const quantity = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[numkMGTPE]|[KMGTPE]i|[eE][+-]?\d+)?$/;
const duration = /^(?:\d+(?:\.\d+)?(?:ns|us|µs|ms|s|m|h|d|w|y))+$/;

/** One status vocabulary for fields, container reasons and event reasons. */
function statusTone(value: string): Tone | undefined {
  if (/^(BackOff|Failed\w*|.*Error|NetworkNotReady|Unhealthy|InspectFailed)$/.test(value)) return "bad";
  if (["Killing", "Preempting", "Pulling", "Starting", "ProbeWarning", "ScalingReplicaSet"].includes(value)) return "warn";
  if (["Pulled", "Created", "Started", "Scheduled", "SuccessfulCreate", "NodeReady", "Rebooted"].includes(value)) return "ok";
  return cellTone("STATUS", value);
}

/** Health is contextual, as in kubecolor's describe printer: never infer it from arbitrary text. */
function fieldTone(path: readonly Field[], value: string): Tone | undefined {
  const names = path.map((p) => p.key);
  const key = names.at(-1)?.toLowerCase();
  if ((names.length === 1 || (names.length === 2 && names[0] === "Status")) && (key === "status" || key === "phase" || key === "reason")) {
    return statusTone(value);
  }
  if (!containers.test(names[0] ?? "")) return undefined;
  if (names.length === 3) {
    if (key === "ready") return cellTone("READY", value);
    if (key === "restart count" && /^\d+$/.test(value)) return Number(value) > 0 ? "warn" : undefined;
    if (key === "state" || key === "last state") return value === "Waiting" ? "warn" : statusTone(value);
  }
  if (names.length === 4 && /^(Last )?State$/.test(names[2]!)) {
    if (key === "reason") return statusTone(value);
    if (key === "exit code" && /^\d+$/.test(value)) return Number(value) === 0 ? "ok" : "bad";
    if (key === "signal" && /^\d+$/.test(value)) return Number(value) === 0 ? undefined : "bad";
  }
  return undefined;
}

/**
 * Follows kubecolor's printer/kubectl_describe.go and printer/util.go: field
 * keys cycle by indent; label/annotation keys and delimiters stay neutral;
 * values share one type palette, with contextual health taking precedence.
 * https://github.com/kubecolor/kubecolor
 *
 * Describe isn't YAML: values include URLs, embedded JSON, shell arguments and
 * aligned tables (some, like pod conditions, have no dashed separator). Keep
 * the original text and only emit token boundaries. Table columns come from
 * the header, so blank ages in normalized describe diffs don't shift cells.
 */
export const describeTokens: Monaco.languages.TokensProvider = {
  getInitialState: () => new DescribeState(),
  tokenize(line, previous) {
    const state = previous as DescribeState;
    let path = state.path;
    let table = state.table;
    const tokens: Monaco.languages.IToken[] = [{ startIndex: 0, scopes: "describe.plain" }];
    const paint = (start: number, end: number, scope: string) => {
      if (end <= start) return;
      tokens.push({ startIndex: start, scopes: "describe." + scope }, { startIndex: end, scopes: "describe.plain" });
    };
    const scalar = (start: number, end: number, health?: Tone, age = false) => {
      const raw = line.slice(start, end);
      const value = raw.trim();
      start += raw.length - raw.trimStart().length;
      // Node allocation tables put a quantity and a percentage in one cell.
      // Both numbers get the same color as CPU/memory in Requests and Limits.
      const allocation = /^(\S+)(\s+\()(\d+(?:\.\d+)?%)(\))$/.exec(value);
      if (!health && allocation && quantity.test(allocation[1]!)) {
        paint(start, start + allocation[1]!.length, "number");
        const pct = start + allocation[1]!.length + allocation[2]!.length;
        paint(pct, pct + allocation[3]!.length, "number");
        return;
      }
      const scope = health ?? (/^(null|<(none|unset|nil|unknown|invalid)>)$/.test(value) ? "muted"
        : /^true$/i.test(value) ? "true" : /^false$/i.test(value) ? "false"
        : age ? "duration" : quantity.test(value) ? "number"
        : duration.test(value) ? "duration" : "string");
      paint(start, start + value.length, scope);
    };
    const entry = (start: number) => {
      const pair = /^(\S+?)(=|:\s+)/.exec(line.slice(start));
      if (pair) {
        paint(start, start + pair[1]!.length, "entry-key");
        scalar(start + pair[0].length, line.length);
      } else scalar(start, line.length);
    };
    const result = () => {
      // Last boundary at a position wins; omit redundant boundaries and EOL.
      const sorted = tokens.sort((a, b) => a.startIndex - b.startIndex);
      const compact: Monaco.languages.IToken[] = [];
      for (let i = 0; i < sorted.length; i++) {
        const t = sorted[i]!;
        if (sorted[i + 1]?.startIndex === t.startIndex || (t.startIndex >= line.length && t.startIndex !== 0)) continue;
        if (compact.at(-1)?.scopes !== t.scopes) compact.push(t);
      }
      return { tokens: compact, endState: new DescribeState(path, table) };
    };
    const indent = line.search(/\S/);
    if (indent < 0) {
      table = undefined;
      return result();
    }
    if (table && indent < table.indent) table = undefined;

    // Labels/annotations and command bodies are data, including lines that
    // happen to look like a health field or table header.
    const parent = path.findLast((p) => p.indent < indent);
    if (parent && entries.test(parent.key)) {
      entry(indent);
      return result();
    }
    if (parent && /^(Command|Args)$/.test(parent.key)) {
      // kubecolor leaves flag names neutral and colors their assigned value.
      if (/^--?\S/.test(line.slice(indent))) {
        if (line.includes("=")) entry(indent);
      } else scalar(indent, line.length);
      return result();
    }
    if (/^\s*-+(?:\s+-+)*\s*$/.test(line)) {
      paint(indent, line.trimEnd().length, "muted");
      return result();
    }
    if (table) {
      const cells = table.columns.map((c, i) => line.slice(c.start, table!.columns[i + 1]?.start).trim());
      const type = cells[table.columns.findIndex((c) => c.name === "Type")];
      const conditions = path.findLast((p) => /^(Conditions|Constraints)$/.test(p.key));
      const events = path.some((p) => p.key === "Events");
      for (let i = 0; i < table.columns.length; i++) {
        const col = table.columns[i]!;
        let health: Tone | undefined;
        if (conditions && col.name === "Status" && type) health = cellTone((conditions.key === "Constraints" ? "CONSTRAINT: " : "CONDITION: ") + type, cells[i]!);
        else if (events && col.name === "Type") health = cellTone("TYPE", cells[i]!);
        else if (events && col.name === "Reason") health = statusTone(cells[i]!);
        else if (/^(Status|Phase)$/.test(col.name)) health = statusTone(cells[i]!);
        else if (col.name === "Ready") health = cellTone("READY", cells[i]!);
        scalar(col.start, table.columns[i + 1]?.start ?? line.length, health, /^(Age|Last Seen|First Seen)$/.test(col.name));
      }
      return result();
    }

    const field = /^(\s*)([^\s:][^:\t]*?):(?:[ \t]+(.*)|$)/.exec(line);
    if (field) {
      const key = field[2]!;
      const value = field[3] ?? "";
      path = [...path.filter((p) => p.indent < indent), { key, indent }];
      const depth = Math.floor(indent / 2) % 2 ? "-alt" : "";
      paint(indent, indent + key.length, (value.trim() ? "key" : "heading") + depth);
      const start = line.length - value.length;
      if (entries.test(key)) entry(start);
      else scalar(start, line.length, fieldTone(path, value.trim()));
      return result();
    }

    // Only recognizable column headings start a table. Free text with extra
    // spaces (a message or command) mustn't turn subsequent lines into cells.
    const columns = [...line.matchAll(/\S(?:.*?\S)?(?= {2,}|\t+|$)/g)].map((m) => ({ name: m[0], start: m.index }));
    if (columns.length >= 2 && /^(Type|Resources?|Namespace|Name|Port|Host|Verb|API Group|Non-Resource URLs)$/.test(columns[0]!.name)) {
      table = { columns, indent };
      for (const col of columns) paint(col.start, col.start + col.name.length, "table-heading");
    } else scalar(indent, line.length);
    return result();
  },
};
