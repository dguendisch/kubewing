package bridge

import (
	"testing"
	"time"

	"github.com/dguendisch/kubewing/internal/source"
	"github.com/dguendisch/kubewing/internal/view"
)

// Time-travel through the bridge: entering starts recording, steps move
// between changes; stopped, the recording stays to look at, a new one or
// discarding it goes back to live.
func TestTimeTravel(t *testing.T) {
	svc := New(source.NewRegistry(stormOpener{n: 3}), &recorder{}, Options{})
	res, err := svc.Open("source: {resource: pods, namespace: ns}")
	if err != nil {
		t.Fatal(err)
	}
	defer svc.Close(res.Pane)
	pn, _ := svc.pane(res.Pane)
	if _, err := svc.Timeline(res.Pane); err == nil {
		t.Fatal("timeline without recording")
	}
	start := time.Now().UTC()
	tl, err := svc.SetTime(res.Pane, start.Format(time.RFC3339Nano))
	if err != nil {
		t.Fatal(err)
	}
	if !pn.sub.History.Recording() || tl.At == "" {
		t.Fatalf("not recording or not in the past: %+v", tl)
	}
	time.Sleep(50 * time.Millisecond) // the storm goes on behind
	st, err := svc.Step(res.Pane, 1)
	if err != nil || !st.Moved || !parsed(t, st.Timeline.At).After(parsed(t, tl.At)) || len(st.Timeline.Changes) == 0 {
		t.Fatalf("step: %+v %v", st, err)
	}
	// entered before the first list: the step went to the recording's start, where nothing changed yet
	if st.Timeline.At == st.Timeline.Horizon {
		if st, err = svc.Step(res.Pane, 1); err != nil || !st.Moved {
			t.Fatalf("step from the start: %+v %v", st, err)
		}
	}
	if st.Timeline.Step == nil || st.Timeline.Step.Rows == 0 {
		t.Fatalf("the change shown: %+v", st.Timeline.Step)
	}
	key := st.Timeline.Step.Key
	if ch, err := svc.RowChanges(res.Pane, key); err != nil || len(ch) == 0 {
		t.Fatalf("row changes: %v %v", ch, err)
	}
	if st, err := svc.StepRow(res.Pane, key, 1); err != nil || !st.Moved || st.Timeline.Step == nil {
		t.Fatalf("step row: %+v %v", st, err)
	}
	if _, err := svc.FieldHistory(res.Pane, "u1", 0, 0, "yaml"); err != nil {
		t.Fatal(err)
	}
	if err := svc.SetRecording(res.Pane, false); err != nil {
		t.Fatal(err)
	}
	live := func() bool {
		pn.mu.Lock()
		defer pn.mu.Unlock()
		return pn.view.At().IsZero()
	}
	if live() {
		t.Fatal("stopping left the past")
	}
	// entering the past again doesn't start another recording
	if tl, err := svc.SetTimeAbout(res.Pane, time.Now().UTC().Format(time.RFC3339Nano), key); err != nil || tl.Stopped == "" || pn.sub.History.Recording() {
		t.Fatalf("the kept recording: %v, stopped %q", err, tl.Stopped)
	}
	log, err := svc.ChangeLog(res.Pane, view.LogRequest{Limit: 10})
	if err != nil || len(log.Entries) != 10 || log.Total < 10 {
		t.Fatalf("change log: %d of %d, %v", len(log.Entries), log.Total, err)
	}
	if err := svc.SetRecording(res.Pane, true); err != nil || !live() || !pn.sub.History.Recording() {
		t.Fatalf("a new recording: %v, live %v", err, live())
	}
	if _, err := svc.SetTime(res.Pane, time.Now().UTC().Format(time.RFC3339Nano)); err != nil || live() {
		t.Fatalf("into the past: %v", err)
	}
	if err := svc.DiscardRecording(res.Pane); err != nil || !live() {
		t.Fatalf("discarded: %v, live %v", err, live())
	}
	if l, err := svc.ChangeLog(res.Pane, view.LogRequest{Limit: 10, Rev: log.Rev}); err != nil || l.Same || l.Total != 0 || l.Recording || l.KeptFrom != "" || l.At != "" {
		t.Fatalf("change log with nothing recorded: %+v %v", l, err)
	}
	if _, err := svc.SetTime(res.Pane, ""); err != nil {
		t.Fatalf("back to live without recording: %v", err)
	}
	if _, err := svc.SetTime(res.Pane, "soon"); err == nil {
		t.Fatal("bad time accepted")
	}
}

// parsed: RFC 3339 drops a fraction's trailing zeros, so the strings don't sort by time.
func parsed(t *testing.T, at string) time.Time {
	t.Helper()
	p, err := time.Parse(time.RFC3339Nano, at)
	if err != nil {
		t.Fatal(err)
	}
	return p
}
