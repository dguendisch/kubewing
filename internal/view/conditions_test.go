package view

import (
	"slices"
	"strings"
	"testing"
	"time"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"

	"github.com/dguendisch/kubewing/internal/history"
	"github.com/dguendisch/kubewing/internal/pipeline"
	"github.com/dguendisch/kubewing/internal/source"
)

func conditionItem(name string, conditions, constraints []any) source.Item {
	return source.Item{Object: &unstructured.Unstructured{Object: map[string]any{
		"metadata": map[string]any{"name": name, "uid": name},
		"status":   map[string]any{"conditions": conditions, "constraints": constraints},
	}}}
}

func statusCondition(typ, status string) any {
	return map[string]any{"type": typ, "status": status}
}

func TestGardenerConditionColumns(t *testing.T) {
	for _, kind := range []string{"Shoot", "Seed"} {
		t.Run(kind, func(t *testing.T) {
			v, err := New(pipeline.Pipeline{Source: pipeline.Source{Resource: "test"}}, Options{Kind: kind, Group: "core.gardener.cloud"})
			if err != nil {
				t.Fatal(err)
			}
			v.Apply(source.Event{Type: source.Relist, Items: []source.Item{
				conditionItem("a", []any{statusCondition("Ready", "True"), statusCondition("Healthy", "False")}, []any{statusCondition("Ready", "Unknown")}),
				conditionItem("b", []any{statusCondition("Healthy", "Progressing"), statusCondition("Ready", "False"), statusCondition("Extra", "True"), nil, "invalid", map[string]any{}}, nil),
				conditionItem("empty", nil, nil),
			}}, t0)
			// Discovery includes rows a filter hides. Defaults stay unchanged.
			if err := v.SetStages([]pipeline.Stage{{Filter: `o.metadata.name == "a"`}}); err != nil {
				t.Fatal(err)
			}
			choices := v.ColumnChoices()
			if !slices.Equal(choices.ConditionGroups, []string{"conditions", "constraints"}) || !slices.Equal(choices.Defaults, []string{"NAME", "AGE"}) {
				t.Fatalf("choices = %+v", choices)
			}
			var found []string
			for _, c := range choices.Options {
				if c.ConditionGroup != "" {
					found = append(found, c.Name)
					if c.Shown || c.Missing {
						t.Fatalf("condition initially shown or missing: %+v", c)
					}
				}
			}
			if !slices.Equal(found, []string{"CONDITION: Extra", "CONDITION: Healthy", "CONDITION: Ready", "CONSTRAINT: Ready"}) {
				t.Fatalf("discovered = %v", found)
			}
			render := pipeline.Render{Columns: []pipeline.Column{{Name: "NAME"}, {Name: "CONDITION: Ready"}, {Name: "CONSTRAINT: Ready"}, {Name: "CONDITION: Healthy"}, {Name: "CONDITION: Absent"}}}
			if err := v.SetRender(render); err != nil {
				t.Fatal(err)
			}
			for key, want := range map[string][]string{
				"a":     {"a", "True", "Unknown", "False", ""},
				"b":     {"b", "False", "", "Progressing", ""},
				"empty": {"empty", "", "", "", ""},
			} {
				if got := v.entries[key].cells; !slices.Equal(got, want) {
					t.Errorf("%s cells = %v, want %v", key, got, want)
				}
			}
			// Reordered arrays and changed statuses keep the same column identity.
			v.Apply(source.Event{Type: source.Modified, Item: conditionItem("a", []any{statusCondition("Healthy", "True"), statusCondition("Ready", "False")}, nil)}, t0.Add(time.Second))
			if e := v.entries["a"]; !slices.Equal(e.cells, []string{"a", "False", "", "True", ""}) || e.changedAt[1].IsZero() {
				t.Fatalf("updated cells = %v, markers = %v", e.cells, e.changedAt)
			}
			// Restoring saved columns on an empty cluster still offers their groups.
			restored, err := New(pipeline.Pipeline{Source: pipeline.Source{Resource: "test"}, Render: render}, v.opts)
			if err != nil {
				t.Fatal(err)
			}
			if !slices.Equal(colNames(restored), colNames(v)) {
				t.Fatalf("restored = %v", colNames(restored))
			}
			for _, c := range restored.ColumnChoices().Options[1:len(render.Columns)] {
				if c.Missing || c.ConditionGroup == "" || !c.Shown {
					t.Fatalf("restored option = %+v", c)
				}
			}
		})
	}
}

func TestConditionColumnsOnlyForGardenerShootsAndSeeds(t *testing.T) {
	for _, opts := range []Options{{Kind: "Pod"}, {Kind: "Shoot", Group: "other.example"}, {Kind: "Seed"}, {Kind: "BackupEntry", Group: "core.gardener.cloud"}} {
		v, err := New(pipeline.Pipeline{Source: pipeline.Source{Resource: "test"}}, opts)
		if err != nil {
			t.Fatal(err)
		}
		v.Apply(source.Event{Type: source.Relist, Items: []source.Item{conditionItem("a", []any{statusCondition("Ready", "True")}, nil)}}, t0)
		if choices := v.ColumnChoices(); len(choices.ConditionGroups) != 0 || slices.ContainsFunc(choices.Options, func(c ColumnOption) bool { return c.ConditionGroup != "" }) {
			t.Fatalf("%s/%s: %+v", opts.Group, opts.Kind, choices)
		}
	}
}

func TestConditionTooltips(t *testing.T) {
	for _, kind := range []string{"Shoot", "Seed"} {
		t.Run(kind, func(t *testing.T) {
			v, err := New(pipeline.Pipeline{Source: pipeline.Source{Resource: "test"}, Render: pipeline.Render{Columns: []pipeline.Column{
				{Name: "NAME"}, {Name: "CONDITION: Ready"}, {Name: "CONSTRAINT: Ready"}, {Name: "CONDITION: Absent"},
			}}}, Options{Kind: kind, Group: "core.gardener.cloud"})
			if err != nil {
				t.Fatal(err)
			}
			item := func(probe string) source.Item {
				return conditionItem("a", []any{statusCondition("Other", "False"), map[string]any{
					"type": "Ready", "status": "True", "reason": "HealthzRequestSucceeded",
					"message":            "API server is healthy.\nAll checks passed.",
					"lastTransitionTime": "2026-01-01T10:00:00Z", "lastUpdateTime": "2026-01-01T11:00:00Z",
					"lastProbeTime": probe, "observedGeneration": int64(42),
				}}, []any{map[string]any{"type": "Ready", "status": "False", "reason": "ConstraintBlocked"}})
			}
			v.Apply(source.Event{Type: source.Relist, Items: []source.Item{item("old"), conditionItem("empty", nil, nil)}}, t0)
			f, _ := v.Frame(t0)
			r, _ := row(f, "a")
			want := "type: Ready\nstatus: True\nreason: HealthzRequestSucceeded\nmessage: API server is healthy.\nAll checks passed.\nlastTransitionTime: 2026-01-01T10:00:00Z\nlastUpdateTime: 2026-01-01T11:00:00Z\nlastProbeTime: old\nobservedGeneration: 42"
			if r.Tooltips[1] != want || r.Tooltips[2] != "type: Ready\nstatus: False\nreason: ConstraintBlocked" || len(r.Tooltips) != 2 {
				t.Fatalf("tooltips = %+v", r.Tooltips)
			}
			if empty, _ := row(f, "empty"); len(empty.Tooltips) != 0 {
				t.Fatalf("empty row tooltips: %+v", empty)
			}
			if _, changed := v.Frame(t0); changed {
				t.Fatal("unchanged tooltips sent again")
			}
			// lastProbeTime is normalized away: even without any diff marker or
			// changed status cell the client must receive the fresh details.
			v.Apply(source.Event{Type: source.Modified, Item: item("new")}, t0.Add(time.Second))
			f, changed := v.Frame(t0.Add(time.Second))
			updated, _ := row(f, "a")
			if !changed || len(f.Rows) != 1 || !slices.Equal(r.Cells, updated.Cells) || !strings.Contains(updated.Tooltips[1], "lastProbeTime: new") {
				t.Fatalf("tooltip-only update: %+v", f)
			}
			if updated.Hidden || len(updated.Changed) != 0 {
				t.Fatalf("noise marked changed: %+v", updated)
			}
			v.Apply(source.Event{Type: source.Modified, Item: conditionItem("a", nil, nil)}, t0.Add(2*time.Second))
			f, _ = v.Frame(t0.Add(2 * time.Second))
			removed, _ := row(f, "a")
			if len(removed.Tooltips) != 0 {
				t.Fatalf("stale tooltips: %+v", removed.Tooltips)
			}
		})
	}
}

func TestConditionTooltipsTimeTravel(t *testing.T) {
	r := &recorder{Store: history.New(history.Limits{}), on: true}
	v, err := New(pipeline.Pipeline{Source: pipeline.Source{Resource: "test"}, Render: pipeline.Render{Columns: []pipeline.Column{{Name: "CONDITION: Ready"}}}}, Options{Kind: "Shoot", Group: "core.gardener.cloud", History: r})
	if err != nil {
		t.Fatal(err)
	}
	item := func(reason string) source.Item {
		return conditionItem("a", []any{map[string]any{"type": "Ready", "status": "True", "reason": reason}}, nil)
	}
	v.Apply(source.Event{Type: source.Relist, Items: []source.Item{r.item(item("PastReason"), t0)}}, t0)
	v.Apply(source.Event{Type: source.Modified, Item: r.item(item("CurrentReason"), t0.Add(time.Second))}, t0.Add(time.Second))
	if err := v.SetTime(t0); err != nil {
		t.Fatal(err)
	}
	past, _ := row(frameAt(t, v), "a")
	if !strings.Contains(past.Tooltips[0], "PastReason") {
		t.Fatalf("past tooltip: %+v", past)
	}
	if err := v.SetTime(time.Time{}); err != nil {
		t.Fatal(err)
	}
	live, _ := row(frameAt(t, v), "a")
	if !strings.Contains(live.Tooltips[0], "CurrentReason") {
		t.Fatalf("live tooltip: %+v", live)
	}
}
