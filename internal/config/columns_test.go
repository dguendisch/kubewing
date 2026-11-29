package config

import (
	"maps"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/dguendisch/kubewing/internal/nodeexporter"

	"github.com/dguendisch/kubewing/internal/pipeline"
)

func TestColumns(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "kw") // created on first save
	s := OpenColumns(dir)
	if got := s.All(); len(got) != 0 {
		t.Fatalf("fresh: %v", got)
	}
	cols := []pipeline.Column{{Name: "NAME"}, {Name: "IP"}, {Name: "IMAGE", Path: "spec.containers[0].image"}}
	if err := s.SetColumns("pods", cols); err != nil {
		t.Fatal(err)
	}
	if err := s.SetWidths("pods", map[string]int{"NAME": 300}); err != nil {
		t.Fatal(err)
	}
	if err := s.SetWidths("deployments.apps", map[string]int{"READY": 80}); err != nil {
		t.Fatal(err)
	}
	// a new run reads what the last one wrote
	r := OpenColumns(dir)
	if got := r.Get("pods"); !slices.Equal(got.Columns, cols) || !maps.Equal(got.Widths, map[string]int{"NAME": 300}) {
		t.Errorf("reloaded pods: %+v", got)
	}
	if got := r.Get("deployments.apps"); got.Columns != nil || got.Widths["READY"] != 80 {
		t.Errorf("reloaded deployments: %+v", got)
	}
	b, _ := os.ReadFile(filepath.Join(dir, ColumnsFile))
	if !strings.HasPrefix(string(b), "# Written by kubewing") {
		t.Errorf("file: %q", b)
	}
	if left, _ := filepath.Glob(filepath.Join(dir, ".columns-*")); len(left) != 0 {
		t.Errorf("temp files left: %v", left)
	}
	// Get returns a copy
	g := s.Get("pods")
	g.Columns[0].Name, g.Widths["NAME"] = "X", 1
	if got := s.Get("pods"); got.Columns[0].Name != "NAME" || got.Widths["NAME"] != 300 {
		t.Errorf("Get shares state: %+v", got)
	}
	// resetting both drops the type
	_ = s.SetColumns("deployments.apps", nil)
	_ = s.SetWidths("deployments.apps", nil)
	if _, ok := OpenColumns(dir).All()["deployments.apps"]; ok {
		t.Error("reset type still in the file")
	}
	// config.Load doesn't trip over the file
	if errs := Load(dir).Errors; len(errs) != 0 {
		t.Errorf("Load errors: %v", errs)
	}
}

func TestColumnEditPersistsHiddenDefinitionsAndRollsBackFailedWrite(t *testing.T) {
	dir := t.TempDir()
	s := OpenColumns(dir)
	edit := ColumnEdit{
		NodeExporter: []nodeexporter.Column{{Name: "ROOT", Metric: "node_filesystem_avail_bytes", Labels: map[string]string{"mountpoint": "/"}}},
		Titles:       map[string]string{"ROOT": "Root space"},
		Places:       map[string]*MetricsPlace{GroupUsage: {After: "NAME", Order: []string{"ROOT"}}},
	}
	if err := s.SetWidths("nodes", map[string]int{"ROOT": 90}); err != nil {
		t.Fatal(err)
	}
	if err := s.SetEdit("nodes", edit); err != nil {
		t.Fatal(err)
	}
	want := s.Get("nodes")
	if got := OpenColumns(dir).Get("nodes"); !reflect.DeepEqual(got, want) || len(got.Columns) != 0 {
		t.Fatalf("reloaded = %+v", got)
	}
	edit.NodeExporter[0].Labels["mountpoint"] = "/changed"
	s.Get("nodes").NodeExporter[0].Labels["mountpoint"] = "/changed"
	s.All()["nodes"].NodeExporter[0].Labels["mountpoint"] = "/changed"
	if got := s.Get("nodes"); !reflect.DeepEqual(got, want) {
		t.Fatal("shared label map")
	}
	// Force a rename failure without depending on permissions (tests can run as root).
	if err := os.Rename(filepath.Join(dir, ColumnsFile), filepath.Join(dir, "previous")); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(dir, ColumnsFile), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := s.SetEdit("nodes", ColumnEdit{}); err == nil {
		t.Fatal("write should fail")
	}
	if got := s.Get("nodes"); !reflect.DeepEqual(got, want) {
		t.Fatalf("failed write changed state: %+v", got)
	}
}

func TestColumnTitles(t *testing.T) {
	dir := t.TempDir()
	s := OpenColumns(dir)
	titles := map[string]string{"name": "Cluster", "CONDITION: APIServerAvailable": " API server ", "AGE": " ", "IP": "IP"}
	if err := s.SetTitles("shoots.core.gardener.cloud", titles); err != nil {
		t.Fatal(err)
	}
	titles["name"] = "changed"
	want := map[string]string{"NAME": "Cluster", "CONDITION: APISERVERAVAILABLE": "API server"}
	// Saved even with default columns, and independent for each resource type.
	if got := OpenColumns(dir).Get("shoots.core.gardener.cloud"); !maps.Equal(got.Titles, want) || len(got.Columns) != 0 {
		t.Fatalf("reloaded titles: %+v", got)
	}
	if got := s.Get("seeds.core.gardener.cloud"); len(got.Titles) != 0 {
		t.Fatalf("other resource: %+v", got)
	}
	g := s.Get("shoots.core.gardener.cloud")
	g.Titles["NAME"] = "changed"
	all := s.All()
	all["shoots.core.gardener.cloud"].Titles["NAME"] = "changed too"
	// Column changes, including a reset, must preserve names of hidden columns.
	_ = s.SetColumns("shoots.core.gardener.cloud", []pipeline.Column{{Name: "NAME"}})
	_ = s.SetColumns("shoots.core.gardener.cloud", nil)
	if got := s.Get("shoots.core.gardener.cloud"); !maps.Equal(got.Titles, want) {
		t.Fatalf("titles changed: %+v", got)
	}
	if err := s.SetTitles("shoots.core.gardener.cloud", nil); err != nil {
		t.Fatal(err)
	}
	if len(OpenColumns(dir).All()) != 0 {
		t.Fatal("reset titles left an empty type")
	}
}

func TestColumnsInvalidFile(t *testing.T) {
	dir := t.TempDir()
	_ = os.WriteFile(filepath.Join(dir, ColumnsFile), []byte("types:\n  pods:\n    columns: [{name: A, path: a, expr: b}]\n    widths: {A: 10}\n"), 0o644)
	got := OpenColumns(dir).Get("pods")
	if got.Columns != nil || got.Widths["A"] != 10 {
		t.Fatalf("invalid columns kept or widths lost: %+v", got)
	}
	_ = os.WriteFile(filepath.Join(dir, ColumnsFile), []byte("{{"), 0o644)
	if len(OpenColumns(dir).All()) != 0 {
		t.Fatal("broken file")
	}
	if len(OpenColumns("").All()) != 0 {
		t.Fatal("in memory")
	}
}
