package view

import (
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/dguendisch/kubewing/internal/pipeline"
	"github.com/dguendisch/kubewing/internal/source"
)

func logLines(l ChangeLog) []string {
	var out []string
	for _, e := range l.Entries {
		at, _ := time.Parse(time.RFC3339Nano, e.At)
		out = append(out, strings.TrimSpace(fmt.Sprintf("+%s %s %s %s", at.Sub(t0), e.Name, e.What, strings.Join(e.Changes, ", "))))
	}
	return out
}

// The log lists the changes of the pane's rows, newest first: which object,
// what happened to it.
func TestChangeLog(t *testing.T) {
	v, r := travelView(t)
	get := func(req LogRequest) ChangeLog {
		t.Helper()
		if req.Limit == 0 {
			req.Limit = 100
		}
		l, err := v.ChangeLog(req)
		if err != nil {
			t.Fatal(err)
		}
		return l
	}
	all := []string{
		"+4s api-0 deleted",
		"+3s etcd-0 added",
		`+2s api-1 changed status.phase: "Pending" → "Running"`,
		"+1s api-0 changed status.containerStatuses[name=c].restartCount: 0 → 1",
	}
	l := get(LogRequest{})
	if got := logLines(l); !slices.Equal(got, all) || l.Total != 4 {
		t.Fatalf("%d: %q", l.Total, got)
	}
	// nothing new: only that is said; other questions are answered
	if s := get(LogRequest{Rev: l.Rev}); !s.Same || s.Rev != l.Rev || len(s.Entries) != 0 {
		t.Fatalf("same: %+v", s)
	}
	if s := get(LogRequest{Rev: l.Rev, Limit: 2}); s.Same || !slices.Equal(logLines(s), all[:2]) || s.Total != 4 {
		t.Fatalf("limited: %+v", s)
	}
	if s := get(LogRequest{Rev: l.Rev, Key: "a"}); !slices.Equal(logLines(s), []string{all[0], all[3]}) {
		t.Fatalf("one object: %q", logLines(s))
	}
	// the moment shown doesn't change the list
	_ = v.SetTime(t0.Add(time.Second))
	if s := get(LogRequest{Rev: l.Rev}); !s.Same || s.At != rfc(t0.Add(time.Second)) || s.StepAt != s.At || s.StepKey != "a" || !s.Recording || s.KeptFrom != "" {
		t.Fatalf("in the past: %+v", s)
	}
	r.item(stagePod("b", "api-1", "Failed", "api", 0), t0.Add(5*time.Second))
	if s := get(LogRequest{Rev: l.Rev}); s.Same || s.Total != 5 || s.Entries[0].Name != "api-1" {
		t.Fatalf("a new change: %+v", s)
	}
	_ = v.SetTime(time.Time{})
	// the pane's filter
	l = get(LogRequest{})
	if err := v.SetStages([]pipeline.Stage{{Grep: "etcd"}}); err != nil {
		t.Fatal(err)
	}
	if s := get(LogRequest{Rev: l.Rev}); s.Same || slices.ContainsFunc(s.Entries, func(e LogEntry) bool { return e.Key == "b" }) {
		t.Fatalf("filtered: %q", logLines(s))
	}
}

// Going to a moment for a row describes that row, not the first that changed.
func TestTravelAbout(t *testing.T) {
	v, r := changesView(t, true)
	at := t0.Add(time.Second)
	apply := func(typ source.EventType, n int64, at time.Time) {
		v.Apply(source.Event{Type: typ, Items: []source.Item{
			r.item(stagePod("a", "api-0", "Running", "api", n), at), r.item(stagePod("b", "api-1", "Running", "api", n), at),
		}}, at)
	}
	apply(source.Relist, 0, t0)
	apply(source.Relist, 1, at)
	for key, want := range map[string]string{"": "api-0", "b": "api-1", "gone": "api-0"} {
		if err := v.SetTimeAbout(at, key); err != nil {
			t.Fatal(err)
		}
		tl, _ := v.Timeline()
		if tl.Step == nil || tl.Step.Name != want || tl.Step.Rows != 2 || v.rows()[tl.Step.Row].name != want {
			t.Fatalf("about %q: %+v", key, tl.Step)
		}
	}
	_ = v.SetTime(time.Time{})
	if ok, err := v.StepRow("b", -1); !ok || err != nil {
		t.Fatal(err)
	}
	if tl, _ := v.Timeline(); tl.Step.Name != "api-1" {
		t.Fatalf("a row's step: %+v", tl.Step)
	}
}

// Stopped, the recording stays: the past, the counts and the versions, with
// what a row did since as one more version.
func TestStoppedRecording(t *testing.T) {
	v, r := changesView(t, true)
	v.Apply(source.Event{Type: source.Relist, Items: []source.Item{
		r.item(stagePod("a", "api-0", "Running", "api", 0), t0), r.item(stagePod("b", "api-1", "Running", "api", 0), t0),
	}}, t0)
	updatePod(v, r, "a", "api-0", 1, time.Second)
	updatePod(v, r, "b", "api-1", 1, time.Second)
	r.stoppedAt = t0.Add(5 * time.Second)
	updatePod(v, r, "a", "api-0", 2, 10*time.Second)
	updatePod(v, r, "a", "api-0", 3, 11*time.Second)

	f := changesFrame(t, v, 12*time.Second)
	a, _ := row(f, "a")
	if f.Status.Recording || f.Status.KeptFrom != rfc(t0) || f.Status.KeptTo != rfc(r.stoppedAt) || a.Cells[1] != "1" || !strings.HasPrefix(a.Tooltips[1], "1 change from ") {
		t.Fatalf("%+v %+v", f.Status, a)
	}
	restarts := func(yaml string) string {
		_, s, _ := strings.Cut(yaml, "restartCount: ")
		return s[:min(1, len(s))]
	}
	for _, c := range []struct {
		key       string
		to        int
		from, was string
		want      DiffInfo
	}{
		{"a", 0, "2", "3", DiffInfo{To: 3, First: 1, Last: 3}},
		{"a", 3, "2", "3", DiffInfo{To: 3, First: 1, Last: 3}},
		{"a", 2, "0", "1", DiffInfo{From: 1, To: 2, First: 1, Last: 3}},
		{"b", 0, "0", "1", DiffInfo{From: 1, To: 2, First: 1, Last: 2}}, // unchanged since
	} {
		d, _ := v.ObjectAt(c.key, c.to)
		if d.Diff == nil || d.Diff.From != c.want.From || d.Diff.To != c.want.To || d.Diff.First != c.want.First || d.Diff.Last != c.want.Last ||
			restarts(d.PrevNorm) != c.from || restarts(d.CurNorm) != c.was || len(d.Diff.Changes) != 1 {
			t.Errorf("%s to %d: %+v, %s → %s", c.key, c.to, d.Diff, restarts(d.PrevNorm), restarts(d.CurNorm))
		}
	}
	if n := v.Changes("a"); n != 2 {
		t.Errorf("a's changes to step through = %d", n)
	}
	// the past ends where the recording did
	if err := v.SetTime(t0.Add(time.Hour)); err != nil || !v.At().Equal(r.stoppedAt) {
		t.Fatalf("at %v, %v", v.At(), err)
	}
	if tl, _ := v.Timeline(); tl.Stopped != rfc(r.stoppedAt) || len(tl.Changes) != 1 {
		t.Fatalf("%+v", tl)
	}
	if d, _ := v.Object("a"); d.Diff == nil || d.Diff.To != 2 || d.Diff.Last != 2 {
		t.Fatalf("the version then: %+v", d.Diff)
	}
}

// Deleted long ago, an object still counts only if the pane's filter shows its
// last state: on the timeline, in the log and in the steps.
func TestFilterDeleted(t *testing.T) {
	v, r := travelView(t)
	v.prune(t0.Add(time.Hour)) // the table no longer has a (api-0)
	counts := func(grep string, steps ...time.Duration) {
		t.Helper()
		if err := v.SetStages([]pipeline.Stage{{Grep: grep}}); err != nil {
			t.Fatal(err)
		}
		l, err := v.ChangeLog(LogRequest{Limit: 100})
		if err != nil {
			t.Fatal(err)
		}
		tl, _ := v.Timeline()
		var got []time.Duration
		for ok := true; ok; ok, _ = v.Step(-1) {
			if !v.At().IsZero() && v.At().After(t0) {
				got = append(got, v.At().Sub(t0))
			}
		}
		if l.Total != len(steps) || len(tl.Changes) != len(steps) || !slices.Equal(got, steps) {
			t.Fatalf("%q: log %q, %d ticks, steps %v; want %v", grep, logLines(l), len(tl.Changes), got, steps)
		}
		_ = v.SetTime(time.Time{})
	}
	counts("etcd", 3*time.Second)
	counts("api-0", 4*time.Second, time.Second)
	counts("api", 4*time.Second, 2*time.Second, time.Second)
	// one deleted later is matched too
	r.item(stagePod("d", "etcd-1", "Running", "etcd", 0), t0.Add(6*time.Second))
	r.Delete("d", t0.Add(7*time.Second))
	counts("etcd", 7*time.Second, 6*time.Second, 3*time.Second)
}
