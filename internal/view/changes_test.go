package view

import (
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/dguendisch/kubewing/internal/history"
	"github.com/dguendisch/kubewing/internal/pipeline"
	"github.com/dguendisch/kubewing/internal/source"
)

func changesView(t *testing.T, on bool, stages ...pipeline.Stage) (*View, *recorder) {
	t.Helper()
	r := &recorder{Store: history.New(history.Limits{}), on: on}
	v, err := New(pipeline.Pipeline{
		Source: pipeline.Source{Resource: "pods"},
		Stages: stages,
		Render: pipeline.Render{Columns: []pipeline.Column{{Name: "NAME"}}},
	}, Options{History: r, ShowChanges: true})
	if err != nil {
		t.Fatal(err)
	}
	return v, r
}

func updatePod(v *View, r *recorder, uid, name string, restarts int64, at time.Duration) {
	now := t0.Add(at)
	v.Apply(source.Event{Type: source.Modified, Item: r.item(stagePod(uid, name, "Running", "api", restarts), now)}, now)
}

func changesFrame(t *testing.T, v *View, at time.Duration) Frame {
	t.Helper()
	v.Resync()
	f, ok := v.Frame(t0.Add(at))
	if !ok {
		t.Fatal("no frame")
	}
	return f
}

// CHANGES counts a row's updates, says when they came and which fields
// changed, sorts by the count and never counts as a change itself.
func TestChangesColumn(t *testing.T) {
	v, r := changesView(t, true, pipeline.Stage{Sort: []string{"-CHANGES"}})
	v.Apply(source.Event{Type: source.Relist, Items: []source.Item{
		r.item(stagePod("a", "api-0", "Running", "api", 0), t0),
		r.item(stagePod("b", "api-1", "Running", "api", 0), t0),
	}}, t0)
	if f := changesFrame(t, v, 0); !slices.Equal(f.Order, []string{"a", "b"}) || f.Rows[0].Cells[1] != "0" || f.Rows[0].Activity != nil || !strings.HasPrefix(f.Rows[0].Tooltips[1], "no changes since ") || !f.Columns[1].Changes {
		t.Fatalf("before any change: %+v", f)
	}
	updatePod(v, r, "b", "api-1", 1, 1*time.Second)
	updatePod(v, r, "b", "api-1", 2, 9*time.Second)
	updatePod(v, r, "b", "api-1", 3, 10*time.Second)
	f := changesFrame(t, v, 10*time.Second)
	b := f.Rows[0]
	if !slices.Equal(f.Order, []string{"b", "a"}) || b.Cells[1] != "3" || !slices.Equal(b.Activity, []int{0, 4, 0, 0, 0, 0, 0, 0, 0, 8}) {
		t.Fatalf("after three: %+v", f)
	}
	if tip := b.Tooltips[1]; !strings.HasPrefix(tip, "3 changes since ") || !strings.Contains(tip, "\ntallest bar: 2 in 1s\n") || !strings.HasSuffix(tip, "\n3× status.containerStatuses[name=c].restartCount") {
		t.Fatalf("tooltip: %q", tip)
	}
	if len(b.Changed) != 0 || !b.Hidden {
		t.Fatalf("the count marked as a change: %+v", b)
	}
	// in the past it's still the whole recording's
	if err := v.SetTime(t0.Add(time.Second)); err != nil {
		t.Fatal(err)
	}
	if f := changesFrame(t, v, 12*time.Second); !slices.Equal(f.Order, []string{"b", "a"}) || f.Rows[0].Cells[1] != "3" {
		t.Fatalf("in the past: %+v", f)
	}
}

// The column comes and goes with the recording, kept ones included, whatever
// the configured columns: right after NAME, or where it was put; hidden, not
// at all. MATCH goes in after it.
func TestChangesFollowRecording(t *testing.T) {
	names := func(f Frame) string {
		var out []string
		for _, c := range f.Columns {
			out = append(out, c.Name)
		}
		return strings.Join(out, " ")
	}
	age, first := "AGE", ""
	for _, c := range []struct {
		name    string
		listed  []string
		o       Options
		find    string
		off, on string
	}{
		{"defaults", nil, Options{ShowChanges: true}, "", "NAME AGE", "NAME CHANGES AGE"},
		{"configured", []string{"AGE", "NAME"}, Options{ShowChanges: true}, "", "AGE NAME", "AGE NAME CHANGES"},
		{"placed", nil, Options{ShowChanges: true, ChangesAfter: &age}, "", "NAME AGE", "NAME AGE CHANGES"},
		{"first", nil, Options{ShowChanges: true, ChangesAfter: &first}, "", "NAME AGE", "CHANGES NAME AGE"},
		{"with MATCH", nil, Options{ShowChanges: true}, "api", "NAME MATCH AGE", "NAME MATCH CHANGES AGE"},
		{"hidden", nil, Options{}, "", "NAME AGE", "NAME AGE"},
		{"next to the resource's own", []string{"NAME", "CHANGES"}, Options{ShowChanges: true}, "", "NAME", "NAME CHANGES"},
	} {
		r := &recorder{Store: history.New(history.Limits{})}
		c.o.History = r
		p := pipeline.Pipeline{Source: pipeline.Source{Resource: "pods"}, Stages: []pipeline.Stage{{Sort: []string{"-CHANGES"}}}}
		if c.find != "" {
			p.Stages = append(p.Stages, pipeline.Stage{Find: c.find})
		}
		for _, n := range c.listed {
			p.Render.Columns = append(p.Render.Columns, pipeline.Column{Name: n})
		}
		v, err := New(p, c.o)
		if err != nil {
			t.Fatal(err)
		}
		it := source.Item{Object: stagePod("a", "api-0", "Running", "api", 0).Object}
		v.Apply(source.Event{Type: source.Relist, Items: []source.Item{it}}, t0)
		if got := names(changesFrame(t, v, 0)); got != c.off {
			t.Errorf("%s, not recording: %s", c.name, got)
		}
		r.on = true
		r.item(it, t0)
		f, ok := v.Frame(t0.Add(time.Millisecond)) // on its own, without a resync
		if c.on != c.off && (!ok || names(f) != c.on) {
			t.Errorf("%s, recording: %s", c.name, names(f))
		}
		if i := slices.Index(strings.Fields(c.on), "CHANGES"); i >= 0 && f.Rows[0].Cells[i] != "0" {
			t.Errorf("%s: cells %v", c.name, f.Rows[0].Cells)
		}
		r.stoppedAt = t0.Add(time.Second)
		if got := names(changesFrame(t, v, 2*time.Second)); got != c.on {
			t.Errorf("%s, stopped: %s", c.name, got)
		}
		r.on, r.stoppedAt = false, time.Time{}
		if got := names(changesFrame(t, v, 3*time.Second)); got != c.off {
			t.Errorf("%s, discarded: %s", c.name, got)
		}
	}
}

// The dialog lists it at its place, whether or not something is recorded; the
// defaults are the resource's without it. A grep doesn't match its counts.
func TestChangesOffered(t *testing.T) {
	str := func(s string) *string { return &s }
	for _, c := range []struct {
		name   string
		o      Options
		listed []string
		want   string // -: not shown
	}{
		{"by default", Options{ShowChanges: true}, nil, "NAME CHANGES AGE"},
		{"placed", Options{ShowChanges: true, ChangesAfter: str("age")}, nil, "NAME AGE CHANGES"},
		{"first", Options{ShowChanges: true, ChangesAfter: str("")}, nil, "CHANGES NAME AGE"},
		{"hidden, its place kept", Options{ChangesAfter: str("AGE")}, nil, "NAME AGE -CHANGES"},
		{"behind a hidden column", Options{ShowChanges: true, ChangesAfter: str("AGE")}, []string{"NAME"}, "NAME CHANGES -AGE"},
		{"listed by hand", Options{ShowChanges: true}, []string{"AGE", "CHANGES", "NAME"}, "AGE NAME CHANGES"},
	} {
		c.o.History = &recorder{Store: history.New(history.Limits{})}
		p := pipeline.Pipeline{Source: pipeline.Source{Resource: "x"}}
		for _, n := range c.listed {
			p.Render.Columns = append(p.Render.Columns, pipeline.Column{Name: n})
		}
		v, err := New(p, c.o)
		if err != nil {
			t.Fatal(err)
		}
		ch := v.ColumnChoices()
		var got []string
		for _, o := range ch.Options {
			n := o.Name
			if !o.Shown {
				n = "-" + n
			}
			if (o.Metric == "changes") != (o.Name == ChangesColumn) || o.Missing {
				t.Errorf("%s: %+v", c.name, o)
			}
			got = append(got, n)
		}
		if strings.Join(got, " ") != c.want || !slices.Equal(ch.Defaults, []string{"NAME", "AGE"}) {
			t.Errorf("%s: %v (defaults %v), want %s", c.name, got, ch.Defaults, c.want)
		}
	}
	v, err := New(pipeline.Pipeline{Source: pipeline.Source{Resource: "x"}}, Options{ShowChanges: true})
	if err != nil {
		t.Fatal(err)
	}
	if slices.ContainsFunc(v.ColumnChoices().Options, func(o ColumnOption) bool { return o.Name == ChangesColumn }) {
		t.Error("offered for a source that can't record")
	}
}

func TestGrepLeavesChangesOut(t *testing.T) {
	v, r := changesView(t, true)
	v.Apply(source.Event{Type: source.Relist, Items: []source.Item{r.item(stagePod("a", "api-x", "Running", "api", 0), t0)}}, t0)
	updatePod(v, r, "a", "api-x", 1, time.Second)
	if err := v.SetStages([]pipeline.Stage{{Grep: "1"}}); err != nil {
		t.Fatal(err)
	}
	if n := len(v.rows()); n != 0 {
		t.Fatalf("grep matched the count: %d rows", n)
	}
}

func TestActivityLevels(t *testing.T) {
	at := func(s ...int) (out []time.Time) {
		for _, x := range s {
			out = append(out, t0.Add(time.Duration(x)*time.Second))
		}
		return out
	}
	for name, c := range map[string]struct {
		at   []time.Time
		to   int
		want []int
	}{
		"none":               {nil, 100, nil},
		"one":                {at(55), 100, []int{0, 0, 0, 0, 0, 8, 0, 0, 0, 0}},
		"scaled, rounded up": {at(1, 95, 96, 97, 98, 99, 100, 100, 100, 100, 100), 100, []int{1, 0, 0, 0, 0, 0, 0, 0, 0, 8}},
		"no span":            {at(0), 0, []int{0, 0, 0, 0, 0, 0, 0, 0, 0, 8}},
		"after the span":     {at(200), 100, []int{0, 0, 0, 0, 0, 0, 0, 0, 0, 8}},
	} {
		if got, _ := activityLevels(c.at, t0, t0.Add(time.Duration(c.to)*time.Second)); !slices.Equal(got, c.want) {
			t.Errorf("%s: %v, want %v", name, got, c.want)
		}
	}
}
