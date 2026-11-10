package view

import (
	"slices"
	"sort"
	"testing"

	"github.com/dguendisch/kubewing/internal/pipeline"
	"github.com/dguendisch/kubewing/internal/source"
)

func TestNaturalCompare(t *testing.T) {
	in := []string{"shoot-10", "shoot-2", "shoot-1", "shoot-11", "shoot-3"}
	want := []string{"shoot-1", "shoot-2", "shoot-3", "shoot-10", "shoot-11"}
	got := append([]string(nil), in...)
	sort.Slice(got, func(i, j int) bool { return naturalCompare(got[i], got[j]) < 0 })
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("natural sort = %v, want %v", got, want)
		}
	}
}

func TestNaturalCompareCases(t *testing.T) {
	cases := []struct {
		a, b string
		want int // sign
	}{
		{"a2", "a10", -1},
		{"a10", "a2", 1},
		{"a2", "a2", 0},
		{"abc", "abd", -1},
		{"item", "item1", -1}, // shorter (no digits) before one with a trailing number
		{"v1.9", "v1.10", -1}, // multiple digit runs
		{"x9y", "x10y", -1},   // digits in the middle
		{"01", "1", -1},       // equal magnitude, byte order breaks the tie
		{"01b", "1a", 1},      // padding only decides when the rest ties
		{"x01y2", "x1y10", -1},
		{"x01y10", "x1y2", 1},
		{"0", "00", -1},
		{"00", "1", -1},
		{"0a", "00a", -1},
		{"node-99999999999999999999", "node-100000000000000000000", -1}, // beyond uint64
		{"node-2", "node-10", -1},
		{"Node-2", "node-2", -1}, // case-sensitive
		{"", "", 0},
		{"", "a", -1},
	}
	for _, c := range cases {
		got := naturalCompare(c.a, c.b)
		sign := 0
		if got < 0 {
			sign = -1
		} else if got > 0 {
			sign = 1
		}
		if sign != c.want {
			t.Errorf("naturalCompare(%q, %q) sign = %d, want %d", c.a, c.b, sign, c.want)
		}
	}
}

func TestNaturalSortRows(t *testing.T) {
	v, err := New(pipeline.Pipeline{
		Source: pipeline.Source{Resource: "pods"},
		Render: pipeline.Render{Columns: []pipeline.Column{
			{Name: "NAME", Path: "metadata.name"},
			{Name: "NAMESPACE", Path: "metadata.namespace"},
			{Name: "APP", Path: "metadata.labels.app"},
		}},
	}, Options{Namespaced: true})
	if err != nil {
		t.Fatal(err)
	}
	var items []source.Item
	for _, row := range []struct{ key, namespace, name, app string }{
		{"a", "ns-10", "shoot-1", "app-2"},
		{"b", "ns-2", "shoot-10", "app-10"},
		{"c", "ns-2", "shoot-2", "app-2"},
		{"d", "ns-2", "shoot-02", "app-2"},
		{"e", "ns-2", "shoot-1", "app-1"},
	} {
		it := stagePod(row.key, row.name, "Running", row.app, 0)
		it.Object.SetNamespace(row.namespace)
		items = append(items, it)
	}
	v.Apply(source.Event{Type: source.Relist, Items: items}, t0)
	for _, c := range []struct {
		name string
		sort []string
		want []string
	}{
		{"default", nil, []string{"e", "d", "c", "b", "a"}},
		{"name ascending", []string{"NAME"}, []string{"e", "a", "d", "c", "b"}},
		{"name descending", []string{"-NAME"}, []string{"b", "c", "d", "e", "a"}},
		{"namespace descending", []string{"-NAMESPACE"}, []string{"a", "e", "d", "c", "b"}},
		{"custom text", []string{"APP"}, []string{"e", "d", "c", "a", "b"}},
		{"multiple columns", []string{"APP", "-NAME"}, []string{"e", "c", "d", "a", "b"}},
		{"reset to default", nil, []string{"e", "d", "c", "b", "a"}},
	} {
		t.Run(c.name, func(t *testing.T) {
			var stages []pipeline.Stage
			if len(c.sort) > 0 {
				stages = []pipeline.Stage{{Sort: c.sort}}
			}
			if err := v.SetStages(stages); err != nil {
				t.Fatal(err)
			}
			var got []string
			for _, row := range v.rows() {
				got = append(got, row.key)
			}
			if !slices.Equal(got, c.want) {
				t.Fatalf("sort %v = %v, want %v", c.sort, got, c.want)
			}
		})
	}
}
