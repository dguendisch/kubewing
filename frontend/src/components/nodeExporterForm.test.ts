import { describe, expect, it } from "vitest";
import { addColumn, initialColumns, remove, resetColumns, toConfig, toNodeExporter, toggle, toggleMetrics } from "./columnsForm";
import { emptyMetric, metricCandidates, metricDraft, metricDraftColumn, metricDraftError, metricLabelCandidates, metricValueCandidates } from "./nodeExporterForm";
import type { NodeExporterCatalog } from "../transport/types";

const catalog: NodeExporterCatalog = {
  metrics: [{ name: "node_fs_bytes", type: "gauge", help: "Space", labels: { mountpoint: ["/", "/tmp"], device: ["", "sda"] } }],
  collectors: ["filesystem"], sampled: 1, available: 1,
};

describe("node-exporter column drafts", () => {
  it("validates names and duplicate filters while preserving exact label values", () => {
    const draft = { ...emptyMetric, metric: " node_fs_bytes ", collector: " filesystem ", labels: [{ name: "mountpoint", value: " / " }, { name: "device", value: "" }] };
    expect(metricDraftError(draft)).toBeUndefined();
    const col = metricDraftColumn("FREE", draft);
    expect(col.labels).toEqual({ mountpoint: " / ", device: "" });
    expect(metricDraftColumn("FREE", metricDraft(col))).toEqual(col);
    expect(metricDraftError({ ...draft, metric: "sum(node_fs_bytes)" })).toBeDefined();
    expect(metricDraftError({ ...draft, labels: [{ name: "mountpoint", value: "/" }, { name: " mountpoint ", value: "/tmp" }] })).toContain("duplicate");
    expect(metricDraftError({ ...draft, labels: [{ name: "", value: "/" }] })).toBeDefined();
  });

  it("completes labels for the selected metric and leaves manual definitions usable", () => {
    const d = { ...emptyMetric, metric: "node_fs_bytes", labels: [{ name: "mountpoint", value: "/" }, { name: "", value: "" }] };
    expect(metricCandidates(catalog)[0]).toMatchObject({ value: "node_fs_bytes", detail: "gauge · Space" });
    expect(metricLabelCandidates(catalog, d, 1).map((x) => x.value)).toEqual(["device"]);
    expect(metricValueCandidates(catalog, d, "device").map((x) => x.value)).toEqual(["", "sda"]);
    expect(metricCandidates(undefined)).toEqual([]);
    expect(metricDraftError({ ...emptyMetric, metric: "node_manual" })).toBeUndefined();
  });

  it("keeps hidden definitions separate from shown columns, until removed or reset", () => {
    const result = addColumn([{ name: "NAME", shown: true }], { name: "free", mode: "nodeExporter", value: "", type: "", nodeExporter: { ...emptyMetric, metric: "node_fs_bytes", type: "bytes" } });
    if (!("rows" in result)) throw new Error(result.error);
    const rows = result.rows;
    expect(toConfig(rows, ["NAME"])).toEqual([{ name: "NAME" }, { name: "FREE" }]);
    const hidden = toggle(rows, 1);
    expect(toConfig(hidden, ["NAME"])).toBeNull();
    expect(toNodeExporter(hidden)).toEqual(toNodeExporter(rows));
    const reopened = initialColumns(hidden);
    expect(toggleMetrics(reopened, "usage").rows.find((r) => r.name === "FREE")?.shown).toBe(true);
    expect(toNodeExporter(remove(reopened, 1))).toEqual([]);
    expect(toNodeExporter(resetColumns(reopened, ["NAME"]))).toEqual([]);
    expect(addColumn(rows, { name: "free", mode: "nodeExporter", value: "", type: "", nodeExporter: { ...emptyMetric, metric: "node_load1" } })).toHaveProperty("error");
  });
});
