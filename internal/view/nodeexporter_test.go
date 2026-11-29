package view

import (
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/dguendisch/kubewing/internal/history"
	"github.com/dguendisch/kubewing/internal/nodeexporter"
	"github.com/dguendisch/kubewing/internal/pipeline"
	"github.com/dguendisch/kubewing/internal/source"
)

func TestNodeExporterColumns(t *testing.T) {
	r := &recorder{Store: history.New(history.Limits{}), on: true}
	v, err := New(pipeline.Pipeline{Source: pipeline.Source{Resource: "nodes"}, Render: pipeline.Render{Columns: []pipeline.Column{{Name: "NAME"}, {Name: "LOAD1"}, {Name: "LOAD5"}, {Name: "LOAD15"}}}}, Options{Kind: "Node", History: r})
	if err != nil {
		t.Fatal(err)
	}
	for _, opt := range v.ColumnChoices().Options {
		if strings.HasPrefix(opt.Name, "LOAD") && opt.Metric != "usage" {
			t.Fatalf("not toggled with metrics: %+v", opt)
		}
	}
	if v.ShowsUsage() || !v.ShowsNodeExporter() {
		t.Fatal("wrong feed dependencies")
	}
	v.Apply(source.Event{Type: source.Relist, Columns: podDefs[:1], Items: []source.Item{r.item(allocNode("n1", nil), t0), r.item(allocNode("n2", nil), t0), r.item(allocNode("n3", nil), t0)}}, t0)
	m := Metrics{Exporter: map[string]nodeexporter.Values{"n1": {"LOAD1": 10.5, "LOAD5": 8.92, "LOAD15": 9.37}, "n2": {"LOAD1": 2}}, ExporterErr: "node-exporter: n3: no ready exporter pod"}
	v.SetMetrics(m)
	if want := []string{"n1", "10.5", "8.92", "9.37"}; !slices.Equal(cells(v)["n1"], want) {
		t.Fatalf("cells = %v", cells(v))
	}
	if got := cells(v)["n3"][1]; got != "" {
		t.Fatalf("missing = %q", got)
	}
	if err := v.SetStages([]pipeline.Stage{{Sort: []string{"LOAD1"}}}); err != nil {
		t.Fatal(err)
	}
	if got := names(v); !slices.Equal(got, []string{"n2", "n1", "n3"}) {
		t.Fatalf("sort = %v", got)
	}
	if err := v.SetStages([]pipeline.Stage{{Grep: "10.5"}}); err != nil {
		t.Fatal(err)
	}
	if got := names(v); !slices.Equal(got, []string{"n1"}) {
		t.Fatalf("grep = %v", got)
	}
	// Rows filtered by their current metrics must still be polled.
	nodes, cols := v.NodeExporterRequest()
	if !slices.Equal(nodes, []string{"n1", "n2", "n3"}) || len(cols) != 3 {
		t.Fatalf("request = %v, %v", nodes, cols)
	}
	v.Frame(t0)
	v.SetMetrics(Metrics{Exporter: map[string]nodeexporter.Values{"n2": {"LOAD1": 10.5}}})
	if got := names(v); !slices.Equal(got, []string{"n2"}) {
		t.Fatalf("grep after poll = %v", got)
	}
	f, _ := v.Frame(t0)
	for _, row := range f.Rows {
		if len(row.Changed) > 0 || row.Hidden || row.Mark != MarkNone {
			t.Fatalf("metrics marked a change: %+v", row)
		}
	}
	v.SetStages(nil)
	v.SetTime(t0)
	v.SetMetrics(m)
	if got := cells(v)["n1"][1]; got != "" {
		t.Fatalf("metric in history = %s", got)
	}
	v.SetTime(time.Time{})
	if got := cells(v)["n1"][1]; got != "10.5" {
		t.Fatalf("metric after history = %s", got)
	}
	// Partial and provider-level errors don't affect ordinary usage values.
	v.SetRender(pipeline.Render{Columns: []pipeline.Column{{Name: "NAME"}, {Name: "CPU"}, {Name: "LOAD1"}}})
	v.SetMetrics(Metrics{Usage: map[string]source.Usage{"/n1": {CPU: 123}}, ExporterErr: "node-exporter: forbidden"})
	f, _ = v.Frame(t0)
	if f.Status == nil || f.Status.MetricsError != "node-exporter: forbidden" || !reflect.DeepEqual(cells(v)["n1"], []string{"n1", "123m", ""}) {
		t.Fatalf("partial failure = %+v, %v", f.Status, cells(v))
	}
}

func TestConfiguredNodeExporterColumn(t *testing.T) {
	v, err := New(pipeline.Pipeline{Source: pipeline.Source{Resource: "nodes"}, Render: pipeline.Render{Columns: []pipeline.Column{{Name: "FREE"}}}}, Options{Kind: "Node", NodeExporter: []nodeexporter.Column{{Name: "FREE", Metric: "node_memory_MemAvailable_bytes", Type: pipeline.TypeBytes}}})
	if err != nil {
		t.Fatal(err)
	}
	v.Apply(source.Event{Type: source.Relist, Items: []source.Item{allocNode("n1", nil)}}, t0)
	v.SetMetrics(Metrics{Exporter: map[string]nodeexporter.Values{"n1": {"FREE": 1 << 30}}})
	if got := cells(v)["n1"]; !slices.Equal(got, []string{"1.0Gi"}) {
		t.Fatalf("bytes = %v", got)
	}
	v.SetRender(pipeline.Render{})
	if v.ShowsNodeExporter() {
		t.Fatal("still polling after hiding")
	}
	if !slices.ContainsFunc(v.ColumnChoices().Options, func(c ColumnOption) bool { return c.Name == "FREE" && !c.Shown }) {
		t.Fatal("definition lost when hidden")
	}
}
