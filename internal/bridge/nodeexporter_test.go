package bridge

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/dguendisch/kubewing/internal/config"

	"github.com/dguendisch/kubewing/internal/nodeexporter"
	"github.com/dguendisch/kubewing/internal/pipeline"
	"github.com/dguendisch/kubewing/internal/source"
	"github.com/dguendisch/kubewing/internal/view"
)

type exporterRequest struct {
	cluster string
	nodes   []string
	cols    []nodeexporter.Column
}

type exporterOpener struct {
	allocOpener
	requestMu sync.Mutex
	requests  []exporterRequest
	block     bool
	cancelled chan struct{}
}

func (o *exporterOpener) Watch(ctx context.Context, _ string, _ source.Resolved, k source.Key, out chan<- source.Event) {
	items := []source.Item{node("n1"), node("n2")}
	if n, ok := strings.CutPrefix(k.FieldSelector, "metadata.name="); ok {
		items = []source.Item{node(n)}
	}
	select {
	case out <- source.Event{Type: source.Relist, Items: items}:
	case <-ctx.Done():
	}
	<-ctx.Done()
}

func (o *exporterOpener) NodeMetrics(ctx context.Context, cluster string, _ nodeexporter.Config, nodes []string, cols []nodeexporter.Column) (map[string]nodeexporter.Values, error) {
	o.requestMu.Lock()
	o.requests = append(o.requests, exporterRequest{cluster, slices.Clone(nodes), slices.Clone(cols)})
	o.requestMu.Unlock()
	if o.block {
		<-ctx.Done()
		close(o.cancelled)
		return nil, ctx.Err()
	}
	values := map[string]nodeexporter.Values{}
	for _, n := range nodes {
		values[n] = nodeexporter.Values{}
		for _, c := range cols {
			x := 7.97
			if c.Metric == "node_load5" {
				x = 8.92
			}
			values[n][strings.ToUpper(c.Name)] = x
		}
	}
	return values, fmt.Errorf("an unrelated metric is unavailable\nHTTP 403 Forbidden\nCheck access to pods/proxy")
}

func (o *exporterOpener) snapshot() []exporterRequest {
	o.requestMu.Lock()
	defer o.requestMu.Unlock()
	return slices.Clone(o.requests)
}

func TestCustomNodeExporterColumns(t *testing.T) {
	dir := t.TempDir()
	o, rec := &exporterOpener{}, &recorder{}
	svc := New(source.NewRegistry(o), rec, Options{Actor: o, Columns: config.OpenColumns(dir)})
	t.Cleanup(svc.Shutdown)
	a, err := svc.Open("source: {resource: nodes}")
	if err != nil {
		t.Fatal(err)
	}
	own, err := svc.Open("source: {resource: nodes}\nrender: {columns: [{name: NAME}]}")
	if err != nil {
		t.Fatal(err)
	}
	edit := config.ColumnEdit{Columns: []pipeline.Column{{Name: "NAME"}, {Name: "CUSTOM"}}, NodeExporter: []nodeexporter.Column{{Name: "CUSTOM", Metric: "node_load1"}}}
	if err := svc.SaveColumns("nodes", edit); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool { c := paneCells(t, svc, rec, a.Pane)["n1"]; return len(c) == 2 && c[1] == "7.97" })
	if got := paneColumns(t, svc, own.Pane); !slices.Equal(got, []string{"NAME"}) {
		t.Fatalf("explicit columns changed: %v", got)
	}
	choices, _ := svc.ColumnChoices(own.Pane)
	if !choices.NodeExporter || !slices.ContainsFunc(choices.Options, func(c view.ColumnOption) bool { return c.NodeExporter != nil && c.Name == "CUSTOM" && !c.Shown }) {
		t.Fatalf("explicit pane catalog: %+v", choices)
	}
	// Editing the same identity must discard old samples and use a fresh feed.
	edit.NodeExporter[0].Metric = "node_load5"
	if err := svc.SaveColumns("nodes", edit); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool { c := paneCells(t, svc, rec, a.Pane)["n1"]; return len(c) == 2 && c[1] == "8.92" })
	saved := svc.ColumnConfigs()["nodes"]
	for _, bad := range []config.ColumnEdit{
		{NodeExporter: []nodeexporter.Column{{Name: "LOAD1", Metric: "node_load1"}}},
		{NodeExporter: []nodeexporter.Column{{Name: "CUSTOM", Metric: "bad{}"}}},
		{Columns: []pipeline.Column{{Name: "X", Expr: "o."}}, NodeExporter: edit.NodeExporter},
		{Columns: []pipeline.Column{{Name: "CUSTOM", Path: "spec.x"}}, NodeExporter: edit.NodeExporter},
	} {
		if err := svc.SaveColumns("nodes", bad); err == nil {
			t.Fatalf("accepted %+v", bad)
		}
		if !reflect.DeepEqual(saved, svc.ColumnConfigs()["nodes"]) {
			t.Fatal("invalid draft changed persistence")
		}
		if got := paneColumns(t, svc, a.Pane); !slices.Equal(got, []string{"NAME", "CUSTOM"}) {
			t.Fatalf("invalid draft changed pane: %v", got)
		}
	}
	if err := svc.SaveColumns("pods", edit); err == nil {
		t.Fatal("allowed exporter on pods")
	}
	// Hide via the ordinary toggle path; definitions survive a restart.
	if err := svc.SetTypeMetrics("nodes", "usage", []pipeline.Column{{Name: "NAME"}}, nil); err != nil {
		t.Fatal(err)
	}
	restarted := New(source.NewRegistry(o), &recorder{}, Options{Actor: o, Columns: config.OpenColumns(dir)})
	t.Cleanup(restarted.Shutdown)
	b, err := restarted.Open("source: {resource: nodes}")
	if err != nil {
		t.Fatal(err)
	}
	choices, _ = restarted.ColumnChoices(b.Pane)
	if !slices.ContainsFunc(choices.Options, func(c view.ColumnOption) bool {
		return c.NodeExporter != nil && c.NodeExporter.Metric == "node_load5" && !c.Shown
	}) {
		t.Fatalf("restart lost definition: %+v", choices)
	}
	if err := svc.SaveColumns("nodes", config.ColumnEdit{}); err != nil {
		t.Fatal(err)
	}
	choices, _ = svc.ColumnChoices(a.Pane)
	if slices.ContainsFunc(choices.Options, func(c view.ColumnOption) bool { return c.Name == "CUSTOM" }) {
		t.Fatal("deleted definition remains available")
	}
}

func TestNodeExporterSharedFeed(t *testing.T) {
	o := &exporterOpener{}
	rec := &recorder{}
	svc := New(source.NewRegistry(o), rec, Options{Actor: o, MetricsInterval: 20 * time.Millisecond})
	t.Cleanup(svc.Shutdown)
	a, err := svc.Open("source: {resource: nodes, fieldSelector: metadata.name=n1}")
	if err != nil {
		t.Fatal(err)
	}
	time.Sleep(40 * time.Millisecond)
	if len(o.snapshot()) != 0 {
		t.Fatal("polled while hidden")
	}
	if err := svc.SetTypeColumns("nodes", []pipeline.Column{{Name: "NAME"}, {Name: "LOAD1"}}); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool { c := paneCells(t, svc, rec, a.Pane)["n1"]; return len(c) == 2 && c[1] == "7.97" })
	if r := o.snapshot()[0]; !slices.Equal(r.nodes, []string{"n1"}) || len(r.cols) != 1 || r.cols[0].Name != "LOAD1" {
		t.Fatalf("request = %+v", r)
	}
	// The status popover needs the server's complete explanation, not just its first line.
	waitFor(t, func() bool {
		frames, _ := rec.snapshot()
		for _, f := range frames {
			if f.Pane == a.Pane && f.Frame.Status != nil && f.Frame.Status.MetricsError == "node-exporter: an unrelated metric is unavailable\nHTTP 403 Forbidden\nCheck access to pods/proxy" {
				return true
			}
		}
		return false
	})
	b, err := svc.Open("source: {resource: nodes, fieldSelector: metadata.name=n2}")
	if err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool { c := paneCells(t, svc, rec, b.Pane)["n2"]; return len(c) == 2 && c[1] == "7.97" })
	svc.mu.Lock()
	feeds := len(svc.feeds)
	svc.mu.Unlock()
	if feeds != 1 {
		t.Fatalf("%d feeds for one cluster, load-only started usage too", feeds)
	}
	requests := o.snapshot()
	if !slices.Equal(requests[len(requests)-1].nodes, []string{"n1", "n2"}) {
		t.Fatalf("union = %+v", requests)
	}
	// A different cluster with identically named nodes must have its own feed.
	c, err := svc.Open("source: {cluster: other, resource: nodes, fieldSelector: metadata.name=n1}")
	if err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool {
		return slices.ContainsFunc(o.snapshot(), func(r exporterRequest) bool { return r.cluster == "other" })
	})
	svc.mu.Lock()
	feeds = len(svc.feeds)
	svc.mu.Unlock()
	if feeds != 2 {
		t.Fatalf("%d feeds for two clusters", feeds)
	}
	svc.Close(c.Pane)
	svc.Close(a.Pane)
	waitFor(t, func() bool { rs := o.snapshot(); return slices.Equal(rs[len(rs)-1].nodes, []string{"n2"}) })
	if err := svc.SetTypeColumns("nodes", nil); err != nil {
		t.Fatal(err)
	}
	svc.mu.Lock()
	feeds = len(svc.feeds)
	svc.mu.Unlock()
	if feeds != 0 {
		t.Fatalf("%d feeds after hiding", feeds)
	}
	before := len(o.snapshot())
	time.Sleep(60 * time.Millisecond)
	if len(o.snapshot()) > before+1 {
		t.Fatal("still scraping after hiding")
	}
	svc.Close(b.Pane)
}

func TestNodeExporterCancelsOnClose(t *testing.T) {
	o := &exporterOpener{block: true, cancelled: make(chan struct{})}
	svc := New(source.NewRegistry(o), &recorder{}, Options{Actor: o})
	t.Cleanup(svc.Shutdown)
	a, err := svc.Open("source: {resource: nodes}\nrender: {columns: [{name: LOAD1}]}")
	if err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool { return len(o.snapshot()) > 0 })
	svc.Close(a.Pane)
	select {
	case <-o.cancelled:
	case <-time.After(2 * time.Second):
		t.Fatal("in-flight scrape didn't cancel")
	}
}

func TestNodeExporterConfigReload(t *testing.T) {
	dir := t.TempDir()
	o := &exporterOpener{}
	rec := &recorder{}
	svc := New(source.NewRegistry(o), rec, Options{Actor: o, ConfigDir: dir})
	t.Cleanup(svc.Shutdown)
	a, err := svc.Open("source: {resource: nodes}\nrender: {columns: [{name: NAME}, {name: LOAD1}]}")
	if err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool { c := paneCells(t, svc, rec, a.Pane)["n1"]; return len(c) == 2 && c[1] == "7.97" })
	if err := os.WriteFile(filepath.Join(dir, "config.yaml"), []byte("metrics: {nodeExporter: {columns: [{name: LOAD1, metric: node_load5, collector: loadavg}]}}\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if cfg := svc.ReloadConfig(); len(cfg.Errors) != 0 {
		t.Fatal(cfg.Errors)
	}
	waitFor(t, func() bool { c := paneCells(t, svc, rec, a.Pane)["n1"]; return len(c) == 2 && c[1] == "8.92" })
	svc.Close(a.Pane)
}
