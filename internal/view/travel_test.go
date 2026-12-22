package view

import (
	"maps"
	"slices"
	"strings"
	"testing"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/dguendisch/kubewing/internal/fieldpath"
	"github.com/dguendisch/kubewing/internal/history"
	"github.com/dguendisch/kubewing/internal/pipeline"
	"github.com/dguendisch/kubewing/internal/source"
)

// travelView: pods a (0 restarts), b (Pending) at t0; a restarts at +1s,
// b goes Running at +2s, c is added at +3s, a is deleted at +4s.
func travelView(t *testing.T, stages ...pipeline.Stage) (*View, *recorder) {
	t.Helper()
	r := &recorder{Store: history.New(history.Limits{}), on: true}
	v, err := New(pipeline.Pipeline{
		Source: pipeline.Source{Resource: "pods"},
		Stages: stages,
		Render: pipeline.Render{Columns: []pipeline.Column{{Name: "NAME", Path: "metadata.name"}, {Name: "PHASE", Path: "status.phase"}, {Name: "RESTARTS", Path: "status.containerStatuses[0].restartCount"}}},
	}, Options{History: r})
	if err != nil {
		t.Fatal(err)
	}
	apply := func(typ source.EventType, it source.Item, at time.Duration) {
		now := t0.Add(at)
		if typ == source.Deleted {
			r.Delete(key(it), now)
		} else {
			it = r.item(it, now)
		}
		v.Apply(source.Event{Type: typ, Item: it}, now)
	}
	v.Apply(source.Event{Type: source.Relist, Items: []source.Item{
		r.item(stagePod("a", "api-0", "Running", "api", 0), t0),
		r.item(stagePod("b", "api-1", "Pending", "api", 0), t0),
	}}, t0)
	apply(source.Modified, stagePod("a", "api-0", "Running", "api", 1), time.Second)
	apply(source.Modified, stagePod("b", "api-1", "Running", "api", 0), 2*time.Second)
	apply(source.Added, stagePod("c", "etcd-0", "Running", "etcd", 0), 3*time.Second)
	apply(source.Deleted, stagePod("a", "api-0", "Running", "api", 1), 4*time.Second)
	return v, r
}

func cells(v *View) map[string][]string {
	out := map[string][]string{}
	for _, e := range v.rows() {
		out[e.key] = e.cells
	}
	return out
}

func frameAt(t *testing.T, v *View) Frame {
	t.Helper()
	v.Resync()
	f, ok := v.Frame(t0.Add(time.Hour))
	if !ok {
		t.Fatal("no frame")
	}
	return f
}

func row(f Frame, k string) (RowData, bool) {
	for _, r := range f.Rows {
		if r.Key == k {
			return r, true
		}
	}
	return RowData{}, false
}

// The table as it was: objects not there yet left out, deleted ones back,
// every cell from the version then.
func TestTravelShowsThePast(t *testing.T) {
	v, _ := travelView(t)
	if err := v.SetTime(t0.Add(1500 * time.Millisecond)); err != nil {
		t.Fatal(err)
	}
	got := cells(v)
	if len(got) != 2 || !slices.Equal(got["a"], []string{"api-0", "Running", "1"}) || !slices.Equal(got["b"], []string{"api-1", "Pending", "0"}) {
		t.Fatalf("at +1.5s: %v", got)
	}
	f := frameAt(t, v)
	if f.Status == nil || f.Status.At != rfc(t0.Add(1500*time.Millisecond)) || f.Status.Objects != 2 {
		t.Fatalf("status = %+v", f.Status)
	}
	if err := v.SetTime(t0.Add(3 * time.Second)); err != nil {
		t.Fatal(err)
	}
	if got := cells(v); len(got) != 3 || got["c"] == nil {
		t.Fatalf("at +3s: %v", got)
	}
	// before the horizon: the starting state
	_ = v.SetTime(t0.Add(-time.Hour))
	if got := cells(v); len(got) != 2 || got["a"][2] != "0" || !v.At().Equal(t0) {
		t.Fatalf("before the start: %v at %v", got, v.At())
	}
}

// Markers say what the change shown did, whichever way it was reached, and
// they stay until the next step.
func TestTravelMarksTheChange(t *testing.T) {
	v, _ := travelView(t)
	check := func(how string, at time.Duration, want map[string]RowData) {
		t.Helper()
		if v.At() != t0.Add(at) {
			t.Fatalf("%s: at %v", how, v.At().Sub(t0))
		}
		f := frameAt(t, v)
		for _, r := range f.Rows {
			w := want[r.Key]
			if r.Mark != w.Mark || !slices.Equal(r.Changed, w.Changed) || r.Hidden != w.Hidden {
				t.Errorf("%s: %+v, want %+v", how, r, w)
			}
			delete(want, r.Key)
		}
		if len(want) > 0 {
			t.Errorf("%s: missing %v", how, want)
		}
	}
	deleted := map[string]RowData{"a": {Mark: MarkDeleted}}
	added := map[string]RowData{"c": {Mark: MarkAdded}}
	running := map[string]RowData{"b": {Changed: []int{1}}}
	// back from live, then forward again: the same marks
	_, _ = v.Step(-1)
	check("back", 4*time.Second, maps.Clone(deleted))
	_, _ = v.Step(-1)
	check("back", 3*time.Second, maps.Clone(added))
	_, _ = v.Step(-1)
	check("back", 2*time.Second, maps.Clone(running))
	_, _ = v.Step(1)
	check("forward", 3*time.Second, maps.Clone(added))
	// several at once (quick presses, merged): the change landed on
	_, _ = v.Step(-2)
	check("a jump", time.Second, map[string]RowData{"a": {Changed: []int{2}}})
	// still marked a while later (the frame's clock doesn't expire them)
	check("later", time.Second, map[string]RowData{"a": {Changed: []int{2}}})
	// between changes: the last one before the moment
	_ = v.SetTime(t0.Add(2500 * time.Millisecond))
	check("between", 2500*time.Millisecond, maps.Clone(running))
	// the start: nothing changed yet
	_ = v.SetTime(t0)
	check("the start", 0, map[string]RowData{})
	// other columns and stages keep the marks
	_ = v.SetTime(t0.Add(2 * time.Second))
	if err := v.SetRender(pipeline.Render{Columns: []pipeline.Column{{Name: "PHASE", Path: "status.phase"}}}); err != nil {
		t.Fatal(err)
	}
	check("other columns", 2*time.Second, map[string]RowData{"b": {Changed: []int{0}}})
	if err := v.SetRender(pipeline.Render{Columns: []pipeline.Column{{Name: "NAME", Path: "metadata.name"}}}); err != nil {
		t.Fatal(err)
	}
	check("outside the columns", 2*time.Second, map[string]RowData{"b": {Hidden: true}})
	if err := v.SetStages([]pipeline.Stage{{Grep: "api"}}); err != nil {
		t.Fatal(err)
	}
	check("a filter", 2*time.Second, map[string]RowData{"b": {Hidden: true}})
}

// The timeline describes the change shown.
func TestTravelStepInfo(t *testing.T) {
	v, _ := travelView(t)
	step := func(at time.Duration) *StepInfo {
		t.Helper()
		if err := v.SetTime(t0.Add(at)); err != nil {
			t.Fatal(err)
		}
		tl, err := v.Timeline()
		if err != nil {
			t.Fatal(err)
		}
		return tl.Step
	}
	if s := step(2500 * time.Millisecond); s == nil || s.At != rfc(t0.Add(2*time.Second)) || s.Rows != 1 || s.Name != "api-1" || s.Row != 1 || s.What != "changed" ||
		s.Fields != 1 || !slices.Equal(s.Changes, []string{`status.phase: "Pending" → "Running"`}) {
		t.Fatalf("changed: %+v", s)
	}
	if s := step(3 * time.Second); s == nil || s.What != "added" || s.Key != "c" || s.Row != 2 || s.Changes != nil {
		t.Fatalf("added: %+v", s)
	}
	if s := step(4 * time.Second); s == nil || s.What != "deleted" || s.Name != "api-0" || s.Row != 0 {
		t.Fatalf("deleted: %+v", s)
	}
	if s := step(0); s != nil {
		t.Fatalf("the start: %+v", s)
	}
	// the filter hides the row at this moment, live it shows: it ticks, but has no place
	if err := v.SetStages([]pipeline.Stage{{Filter: `o.status.phase == "Running"`}}); err != nil {
		t.Fatal(err)
	}
	_ = v.SetTime(time.Time{})
	if s := step(2 * time.Second); s == nil || s.Row != 1 {
		t.Fatalf("shown: %+v", s)
	}
	_ = v.SetTime(time.Time{})
	if tl, _ := v.Timeline(); tl.Step != nil {
		t.Fatalf("live: %+v", tl.Step)
	}
}

// Fields that only follow along (timestamps, generations) come last.
func TestTellingChangesFirst(t *testing.T) {
	ch := fieldpath.Diff(
		map[string]any{"metadata": map[string]any{"generation": int64(1)}, "status": map[string]any{"lastUpdateTime": "1", "phase": "a"}},
		map[string]any{"metadata": map[string]any{"generation": int64(2)}, "status": map[string]any{"lastUpdateTime": "2", "phase": "b"}},
	)
	var got []string
	for _, c := range telling(ch) {
		got = append(got, c.Path.String())
	}
	if !slices.Equal(got, []string{"status.phase", "metadata.generation", "status.lastUpdateTime"}) {
		t.Fatalf("%v", got)
	}
}

// StepRow stops only at one row's changes.
func TestTravelStepRow(t *testing.T) {
	v, _ := travelView(t)
	step := func(key string, n int, moved bool, at time.Duration) {
		t.Helper()
		ok, err := v.StepRow(key, n)
		if err != nil || ok != moved || v.At() != t0.Add(at) {
			t.Fatalf("%s %+d: moved %v to %v, %v", key, n, ok, v.At().Sub(t0), err)
		}
	}
	step("a", -1, true, 4*time.Second) // deleted
	step("a", -1, true, time.Second)
	step("a", -1, true, 0) // there from the start
	step("a", -1, false, 0)
	step("a", 1, true, time.Second)
	step("c", -1, false, time.Second) // only changed later: nothing that way
	step("c", 1, true, 3*time.Second)
	step("c", 1, false, 3*time.Second)
	if ch, err := v.RowChanges("a"); err != nil || !slices.Equal(ch, []string{rfc(t0.Add(time.Second)), rfc(t0.Add(4 * time.Second))}) {
		t.Fatalf("a's changes: %v %v", ch, err)
	}
}

// Step goes from change to change of the pane's rows; from live, back goes
// to the newest change, and before the first one to the starting state.
func TestTravelStep(t *testing.T) {
	v, _ := travelView(t)
	var at []time.Duration
	for {
		ok, err := v.Step(-1)
		if err != nil {
			t.Fatal(err)
		}
		if !ok {
			break
		}
		at = append(at, v.At().Sub(t0))
	}
	if want := []time.Duration{4 * time.Second, 3 * time.Second, 2 * time.Second, time.Second, 0}; !slices.Equal(at, want) {
		t.Fatalf("back: %v", at)
	}
	if ok, _ := v.Step(1); !ok || v.At() != t0.Add(time.Second) {
		t.Fatalf("forward: %v", v.At())
	}
	if ok, _ := (func() (bool, error) { _ = v.SetTime(t0.Add(4 * time.Second)); return v.Step(1) })(); ok {
		t.Fatal("past the newest change")
	}
}

// A pane's timeline only ticks for the rows it shows: c (etcd) is filtered out.
func TestTimelineFollowsTheFilter(t *testing.T) {
	v, _ := travelView(t, pipeline.Stage{Filter: `o.metadata.labels.app == "api"`})
	tl, err := v.Timeline()
	if err != nil {
		t.Fatal(err)
	}
	want := []string{rfc(t0.Add(time.Second)), rfc(t0.Add(2 * time.Second)), rfc(t0.Add(4 * time.Second))}
	if !slices.Equal(tl.Changes, want) || tl.Horizon != rfc(t0) || tl.Newest != rfc(t0.Add(4*time.Second)) || tl.At != "" {
		t.Fatalf("%+v", tl)
	}
	// in the past the filter applies to the objects then
	_ = v.SetTime(t0.Add(3 * time.Second))
	if got := cells(v); len(got) != 2 || got["c"] != nil {
		t.Fatalf("filtered past: %v", got)
	}
}

// Live events keep updating behind the past (counted); back to live shows
// them at once, with what the filter bar changed meanwhile.
func TestTravelBackToLive(t *testing.T) {
	v, r := travelView(t)
	_ = v.SetTime(t0.Add(time.Second))
	upd := r.item(stagePod("b", "api-1", "Failed", "api", 3), t0.Add(5*time.Second))
	v.Apply(source.Event{Type: source.Modified, Item: upd}, t0.Add(5*time.Second))
	if got := cells(v); got["b"][1] != "Pending" {
		t.Fatalf("the past moved: %v", got)
	}
	if f := frameAt(t, v); f.Status.Behind != 1 {
		t.Fatalf("behind = %+v", f.Status)
	}
	if err := v.SetStages([]pipeline.Stage{{Filter: `o.status.phase != "Running"`}}); err != nil {
		t.Fatal(err)
	}
	if got := cells(v); len(got) != 1 || got["b"] == nil { // b was Pending then
		t.Fatalf("past filtered: %v", got)
	}
	_ = v.SetTime(time.Time{})
	got := cells(v)
	if len(got) != 1 || !slices.Equal(got["b"], []string{"api-1", "Failed", "3"}) || !v.At().IsZero() {
		t.Fatalf("live: %v", got)
	}
	if f := frameAt(t, v); f.Status.At != "" || f.Status.Behind != 0 {
		t.Fatalf("status = %+v", f.Status)
	}
}

// The detail view in the past shows the version then.
func TestTravelDetail(t *testing.T) {
	v, _ := travelView(t)
	_ = v.SetTime(t0.Add(1500 * time.Millisecond))
	d, ok := v.Object("b")
	if !ok || !strings.Contains(d.YAML, "phase: Pending") || !strings.Contains(d.CurNorm, "phase: Pending") {
		t.Fatalf("%v\n%s", ok, d.YAML)
	}
}

// Without recording there's no past.
func TestTravelNeedsHistory(t *testing.T) {
	v := stageView(t)
	if err := v.SetTime(t0); err != ErrNoHistory {
		t.Fatalf("err = %v", err)
	}
	if _, err := v.Timeline(); err != ErrNoHistory {
		t.Fatalf("timeline err = %v", err)
	}
}

// When did this field flip: a field on a line of the YAML, over time.
func TestFieldAt(t *testing.T) {
	v, _ := travelView(t)
	d, _ := v.Object("b")
	line := -1
	for i, l := range strings.Split(d.CurNorm, "\n") {
		if strings.TrimSpace(l) == "phase: Running" {
			line = i
		}
	}
	fh, err := v.FieldAt("b", 0, line, "norm")
	if err != nil {
		t.Fatal(err)
	}
	if fh.Path != "status.phase" || len(fh.Changes) != 2 || fh.Changes[0].Value != "Pending" || fh.Changes[1].Value != "Running" || fh.Changes[1].At != rfc(t0.Add(2*time.Second)) {
		t.Fatalf("%+v", fh)
	}
}

// Backward, a row not there yet just goes, and one deleted later is a row
// like any other at that moment.
func TestTravelBackwardRows(t *testing.T) {
	v, _ := travelView(t)
	_ = v.SetTime(t0.Add(5 * time.Second)) // a gone, c there
	_ = v.SetTime(t0.Add(2 * time.Second)) // a back, c not yet
	f := frameAt(t, v)
	if _, ok := row(f, "c"); ok {
		t.Fatal("c shown before it existed")
	}
	if r, ok := row(f, "a"); !ok || r.Mark != MarkNone {
		t.Fatalf("a = %+v (%v)", r, ok)
	}
	if f.Status.Objects != 2 {
		t.Fatalf("objects = %d", f.Status.Objects)
	}
	if d, _ := v.Object("a"); d.Deleted {
		t.Fatal("a reported deleted while it exists then")
	}
}

// Several steps at once (quick presses, merged): one move; clamped at the ends.
func TestTravelMultiStep(t *testing.T) {
	v, _ := travelView(t)
	if ok, _ := v.Step(-3); !ok || !v.At().Equal(t0.Add(2*time.Second)) {
		t.Fatalf("3 back from live: %v", v.At())
	}
	if ok, _ := v.Step(-9); !ok || !v.At().Equal(t0) {
		t.Fatalf("clamped at the start: %v", v.At())
	}
	if ok, _ := v.Step(-1); ok {
		t.Fatal("before the start")
	}
	if ok, _ := v.Step(2); !ok || !v.At().Equal(t0.Add(2*time.Second)) {
		t.Fatalf("2 forward: %v", v.At())
	}
	if ok, _ := v.Step(9); !ok || !v.At().Equal(t0.Add(4*time.Second)) {
		t.Fatalf("clamped at the newest: %v", v.At())
	}
	if ok, _ := v.Step(1); ok {
		t.Fatal("past the newest")
	}
}

// Between changes (entering sets the moment to now, after the newest), back
// goes to the change before the moment, forward to the one after.
func TestTravelStepBetween(t *testing.T) {
	v, _ := travelView(t)
	_ = v.SetTime(t0.Add(10 * time.Second)) // after the newest change (+4s)
	if ok, _ := v.Step(-1); !ok || !v.At().Equal(t0.Add(4*time.Second)) {
		t.Fatalf("back from after the newest: %v", v.At())
	}
	_ = v.SetTime(t0.Add(2500 * time.Millisecond)) // between +2s and +3s
	if ok, _ := v.Step(-1); !ok || !v.At().Equal(t0.Add(2*time.Second)) {
		t.Fatalf("back from between: %v", v.At())
	}
	_ = v.SetTime(t0.Add(2500 * time.Millisecond))
	if ok, _ := v.Step(1); !ok || !v.At().Equal(t0.Add(3*time.Second)) {
		t.Fatalf("forward from between: %v", v.At())
	}
}

// A version without a changed field names the server column that changed; not
// shown, the row is marked for it.
func TestTravelCellsOnly(t *testing.T) {
	r := &recorder{Store: history.New(history.Limits{}), on: true}
	v, err := New(pipeline.Pipeline{
		Source: pipeline.Source{Resource: "pods"},
		Render: pipeline.Render{Columns: []pipeline.Column{{Name: "NAME"}}},
	}, Options{History: r})
	if err != nil {
		t.Fatal(err)
	}
	item := func(node string, at time.Time) source.Item {
		it := source.Item{Object: stagePod("a", "api-0", "Running", "api", 0).Object, Cells: []any{"api-0", node, at.Format("5s")}}
		return r.item(it, at)
	}
	v.Apply(source.Event{Type: source.Relist, Items: []source.Item{item("n1", t0)}, Columns: []metav1.TableColumnDefinition{
		{Name: "Name", Type: "string"}, {Name: "Node", Type: "string", Priority: 1}, {Name: "Age", Type: "string"},
	}}, t0)
	// a heartbeat (only the age moves), then the node column
	for i, node := range []string{"n1", "n2"} {
		at := t0.Add(time.Duration(i+1) * time.Second)
		v.Apply(source.Event{Type: source.Modified, Item: item(node, at)}, at)
	}
	if err := v.SetTime(t0.Add(2 * time.Second)); err != nil {
		t.Fatal(err)
	}
	tl, err := v.Timeline()
	if err != nil {
		t.Fatal(err)
	}
	if len(tl.Changes) != 1 || tl.Step == nil || !slices.Equal(tl.Step.Changes, []string{"NODE column: n1 → n2"}) {
		t.Fatalf("%+v, step %+v", tl, tl.Step)
	}
	if r, _ := row(frameAt(t, v), "a"); !r.Hidden {
		t.Fatalf("not marked: %+v", r)
	}
}

// Without recording, a heartbeat after a change (only the age moves) leaves
// the change diffable.
func TestPrevKeptOnCellsOnly(t *testing.T) {
	v, err := New(pipeline.Pipeline{Source: pipeline.Source{Resource: "pods"}}, Options{})
	if err != nil {
		t.Fatal(err)
	}
	for i, x := range []struct {
		phase, age string
	}{{"Pending", "1s"}, {"Running", "2s"}, {"Running", "3s"}} {
		typ := source.Modified
		if i == 0 {
			typ = source.Added
		}
		v.Apply(source.Event{Type: typ, Item: source.Item{Object: stagePod("a", "api-0", x.phase, "api", 0).Object, Cells: []any{x.age}}}, t0.Add(time.Duration(i)*time.Second))
	}
	if d, _ := v.Object("a"); !strings.Contains(d.PrevNorm, "phase: Pending") {
		t.Fatalf("the last change is gone:\n%s", d.PrevNorm)
	}
}

// "+n since" counts what ticks on the timeline: no heartbeats, no rows the
// filter hides, each changed object of a relist.
func TestTravelBehind(t *testing.T) {
	v, r := travelView(t, pipeline.Stage{Filter: `o.metadata.labels.app == "api"`})
	_ = v.SetTime(t0.Add(3 * time.Second))
	sec := 5
	at := func() time.Time { sec++; return t0.Add(time.Duration(sec) * time.Second) }
	send := func(typ source.EventType, pod source.Item, age string) {
		now := at()
		pod.Cells = []any{age}
		if typ == source.Deleted {
			r.Delete(key(pod), now)
		} else {
			pod = r.item(pod, now)
		}
		v.Apply(source.Event{Type: typ, Item: pod}, now)
	}
	want := func(what string, n int) {
		t.Helper()
		if v.behind != n {
			t.Fatalf("%s: behind = %d, want %d", what, v.behind, n)
		}
	}
	send(source.Modified, stagePod("b", "api-1", "Running", "api", 1), "5s")
	want("a restart", 1)
	for _, age := range []string{"6s", "7s", "8s"} {
		send(source.Modified, stagePod("b", "api-1", "Running", "api", 1), age)
	}
	want("heartbeats", 1)
	send(source.Modified, stagePod("c", "etcd-0", "Running", "etcd", 1), "5s")
	want("a hidden row", 1)
	send(source.Added, stagePod("d", "api-2", "Running", "api", 0), "0s")
	want("added", 2)
	now := at()
	items := []source.Item{stagePod("b", "api-1", "Failed", "api", 1), stagePod("d", "api-2", "Running", "api", 0)}
	for i := range items {
		items[i].Cells = []any{"9s"}
		items[i] = r.item(items[i], now)
	}
	v.Apply(source.Event{Type: source.Relist, Items: items}, now) // c is gone, hidden
	want("a relist", 3)
	send(source.Deleted, stagePod("d", "api-2", "Running", "api", 0), "9s")
	want("deleted", 4)
	v.Apply(source.Event{Type: source.Loading}, at())
	want("progress", 4)
}
