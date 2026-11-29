import { useEffect, useRef, useState } from "react";
import { Combobox } from "../complete/Combobox";
import { bridge } from "../store/store";
import type { NodeExporterCatalog } from "../transport/types";
import { metricCandidates, metricLabelCandidates, metricValueCandidates, type MetricDraft } from "./nodeExporterForm";

/** Fetch once per dialog, on demand. Typing only filters the local catalog. */
export function useNodeExporterCatalog(pane: string, enabled: boolean) {
  const request = useRef<{ pane: string; promise: Promise<NodeExporterCatalog> } | undefined>(undefined);
  const [generation, setGeneration] = useState(0);
  const [catalog, setCatalog] = useState<NodeExporterCatalog>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    setLoading(true);
    setError(undefined);
    if (!request.current || request.current.pane !== pane) request.current = { pane, promise: bridge().nodeExporterCatalog(pane) };
    request.current.promise.then((c) => { if (live) setCatalog(c); }, (e: unknown) => { if (live) { setCatalog(undefined); setError(String((e as Error).message ?? e)); } }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [pane, enabled, generation]);
  return { catalog, error, loading, refresh: () => { request.current = undefined; setGeneration((x) => x + 1); } };
}

type Discovery = ReturnType<typeof useNodeExporterCatalog>;
const field = "rounded border border-border bg-bg px-2 py-1 text-fg outline-none focus:border-accent";
const button = "rounded border border-border px-2 py-0.5 text-fg-muted hover:border-accent hover:text-fg";

export function NodeExporterFields({ value, onChange, discovery, autoFocus }: { value: MetricDraft; onChange: (d: MetricDraft) => void; discovery: Discovery; autoFocus?: boolean }) {
  const { catalog, loading, error } = discovery;
  const selected = catalog?.metrics.find((m) => m.name === value.metric.trim());
  const status = loading ? "loading exporter metrics…" : error ? `Completion unavailable: ${error}. You can enter a metric manually.` : catalog ? `Sampled ${catalog.sampled} of ${catalog.available} exporters${catalog.truncated ? " · suggestions limited" : ""}${catalog.warning ? ` · ${catalog.warning}` : ""}` : "";
  const label = (i: number, change: Partial<MetricDraft["labels"][number]>) => onChange({ ...value, labels: value.labels.map((l, j) => i === j ? { ...l, ...change } : l) });
  return (
    <div className="flex flex-col gap-2">
      <div className="flex gap-2">
        <div className="min-w-0 flex-1">
          <Combobox label="exporter metric" autoFocus={autoFocus} value={value.metric} onChange={(metric) => onChange({ ...value, metric })} candidates={metricCandidates(catalog)} enterAccepts placeholder="e.g. node_load1" className={`w-full ${field}`} />
        </div>
        <select aria-label="metric column type" className={field} value={value.type} onChange={(e) => onChange({ ...value, type: e.target.value as MetricDraft["type"] })}>
          <option value="number">number</option>
          <option value="bytes">bytes</option>
        </select>
      </div>
      {selected?.help ? <div className="text-small">{selected.help}</div> : null}
      {selected?.type === "counter" ? <div className="text-small">Counter: displays the cumulative total.</div> : null}
      {value.labels.map((l, i) => (
        <div className="flex items-center gap-2" key={i}>
          <div className="min-w-0 flex-1"><Combobox label={`metric label ${i + 1}`} value={l.name} onChange={(name) => label(i, { name })} candidates={metricLabelCandidates(catalog, value, i)} enterAccepts placeholder="label" className={`w-full ${field}`} /></div>
          <span>=</span>
          <div className="min-w-0 flex-1"><Combobox label={`metric label value ${i + 1}`} value={l.value} onChange={(v) => label(i, { value: v })} candidates={metricValueCandidates(catalog, value, l.name)} enterAccepts placeholder="value (may be empty)" className={`w-full ${field}`} /></div>
          <button type="button" aria-label={`remove metric label ${i + 1}`} className={button} onClick={() => onChange({ ...value, labels: value.labels.filter((_, j) => i !== j) })}>✕</button>
        </div>
      ))}
      <div className="flex items-center gap-2">
        <button type="button" className={button} onClick={() => onChange({ ...value, labels: [...value.labels, { name: "", value: "" }] })}>add label filter</button>
        <span className="text-small">select exactly one value per node</span>
      </div>
      <div className="flex items-center gap-2">
        <span className="text-small">collector (optional)</span>
        <div className="min-w-0 flex-1"><Combobox label="metric collector" value={value.collector} onChange={(collector) => onChange({ ...value, collector })} candidates={(catalog?.collectors ?? []).map((c) => ({ value: c, label: c }))} enterAccepts placeholder="all enabled collectors" className={`w-full ${field}`} /></div>
        <button type="button" disabled={loading} className={button} onClick={discovery.refresh}>refresh metrics</button>
      </div>
      {status ? <div role="status" aria-label="metric completion status" className="text-small">{status}</div> : null}
    </div>
  );
}
