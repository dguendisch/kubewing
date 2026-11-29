import type { Candidate } from "../complete/complete";
import type { NodeExporterCatalog, NodeExporterColumn } from "../transport/types";

export interface MetricDraft {
  metric: string;
  collector: string;
  type: "number" | "bytes";
  labels: { name: string; value: string }[];
}

export const emptyMetric: MetricDraft = { metric: "", collector: "", type: "number", labels: [] };

export function metricDraft(c: NodeExporterColumn): MetricDraft {
  return { metric: c.metric, collector: c.collector ?? "", type: c.type ?? "number", labels: Object.entries(c.labels ?? {}).map(([name, value]) => ({ name, value })) };
}

export function metricDraftError(d: MetricDraft): string | undefined {
  if (!/^[a-zA-Z_:][a-zA-Z0-9_:]*$/.test(d.metric.trim())) return "a metric name is required, e.g. node_load1";
  if (d.collector.trim() && !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(d.collector.trim())) return "invalid collector name";
  const names = new Set<string>();
  for (const l of d.labels) {
    const name = l.name.trim();
    if (!name && !l.value) continue;
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) return "a label name is required for each filter";
    if (names.has(name)) return `duplicate label ${name}`;
    names.add(name);
  }
}

export function metricDraftColumn(name: string, d: MetricDraft): NodeExporterColumn {
  const labels = Object.fromEntries(d.labels.filter((l) => l.name.trim()).map((l) => [l.name.trim(), l.value]));
  return { name, metric: d.metric.trim(), type: d.type, ...(d.collector.trim() ? { collector: d.collector.trim() } : {}), ...(Object.keys(labels).length ? { labels } : {}) };
}

export function metricCandidates(c?: NodeExporterCatalog): Candidate[] {
  return (c?.metrics ?? []).map((m) => ({ value: m.name, label: m.name, detail: [m.type, m.help].filter(Boolean).join(" · ") }));
}

export function metricLabelCandidates(c: NodeExporterCatalog | undefined, d: MetricDraft, index: number): Candidate[] {
  const labels = c?.metrics.find((m) => m.name === d.metric.trim())?.labels ?? {};
  const used = new Set(d.labels.filter((_, i) => i !== index).map((l) => l.name.trim()));
  return Object.keys(labels).filter((k) => !used.has(k)).sort().map((key) => ({ value: key, label: key }));
}

export function metricValueCandidates(c: NodeExporterCatalog | undefined, d: MetricDraft, label: string): Candidate[] {
  return (c?.metrics.find((m) => m.name === d.metric.trim())?.labels?.[label.trim()] ?? []).map((v) => ({ value: v, label: v || '(empty)' }));
}

export function metricSummary(c: NodeExporterColumn): string {
  const labels = Object.entries(c.labels ?? {}).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(",");
  return c.metric + (labels ? `{${labels}}` : "");
}
