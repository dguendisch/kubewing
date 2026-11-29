package config

import (
	"strings"
	"testing"
)

func TestNodeExporterConfig(t *testing.T) {
	dir := write(t, map[string]string{File: `metrics:
  nodeExporter:
    namespace: monitoring
    labelSelector: app=node-exporter
    port: 9100
    columns:
      - {name: FREE, metric: node_filesystem_avail_bytes, collector: filesystem, labels: {mountpoint: /}, type: bytes}
`})
	c := Load(dir)
	if len(c.Errors) != 0 {
		t.Fatal(c.Errors)
	}
	e := c.Config.Metrics.NodeExporter
	if e.Port != 9100 || e.Namespace != "monitoring" || e.Interval != "30s" || len(e.Columns) != 1 || e.Columns[0].Labels["mountpoint"] != "/" {
		t.Fatalf("config = %+v", e)
	}
	problems, _ := Check(dir, File, "metrics: {nodeExporter: {timeout: 0s}}")
	if len(problems) != 1 || !strings.Contains(problems[0], "timeout") {
		t.Fatalf("problems = %v", problems)
	}
	problems, empty := Check(dir, File, "metrics: {nodeExporter: {columns: []}}")
	if len(problems) != 0 || empty.Config.Metrics.NodeExporter.Columns == nil || len(empty.Config.Metrics.NodeExporter.Columns) != 0 {
		t.Fatalf("disabled = %+v, %v", empty.Config.Metrics, problems)
	}
}
