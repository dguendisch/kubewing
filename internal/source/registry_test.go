package source

import (
	"context"
	"slices"
	"sync/atomic"
	"testing"
	"time"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	k8stypes "k8s.io/apimachinery/pkg/types"

	"github.com/dguendisch/kubewing/internal/normalize"
)

type fakeOpener struct {
	watches atomic.Int32
	running atomic.Int32
	feed    chan Event
}

func (f *fakeOpener) Resolve(_, _ string) (Resolved, error) { return Resolved{Namespaced: true}, nil }

func (f *fakeOpener) Watch(ctx context.Context, _ string, _ Resolved, _ Key, out chan<- Event) {
	f.watches.Add(1)
	f.running.Add(1)
	defer f.running.Add(-1)
	for {
		select {
		case <-ctx.Done():
			return
		case ev := <-f.feed:
			out <- ev
		}
	}
}

func pod(name string) Item {
	u := &unstructured.Unstructured{}
	u.SetName(name)
	u.SetUID(k8stypes.UID("uid-" + name))
	return Item{Object: u}
}

func recv(t *testing.T, ch <-chan Event) Event {
	t.Helper()
	select {
	case ev := <-ch:
		return ev
	case <-time.After(2 * time.Second):
		t.Fatal("timeout")
		return Event{}
	}
}

func expectLoading(t *testing.T, ch <-chan Event) {
	t.Helper()
	if ev := recv(t, ch); ev.Type != Loading {
		t.Fatalf("expected loading, got %+v", ev)
	}
}

func TestRegistrySharesAndRefCounts(t *testing.T) {
	f := &fakeOpener{feed: make(chan Event)}
	r := NewRegistry(f)
	k := Key{Cluster: "c", Resource: "pods"}

	a, err := r.Subscribe(k)
	if err != nil {
		t.Fatal(err)
	}
	expectLoading(t, a.Events)
	f.feed <- Event{Type: Relist, Items: []Item{pod("x")}}
	if ev := recv(t, a.Events); ev.Type != Relist || len(ev.Items) != 1 {
		t.Fatalf("%+v", ev)
	}
	f.feed <- Event{Type: Added, Item: pod("y")}
	recv(t, a.Events)

	// late subscriber shares the watch and gets the current state
	b, _ := r.Subscribe(k)
	if ev := recv(t, b.Events); ev.Type != Relist || len(ev.Items) != 2 {
		t.Fatalf("late subscriber snapshot: %+v", ev)
	}
	if f.watches.Load() != 1 {
		t.Fatalf("watches = %d, want 1", f.watches.Load())
	}

	a.Close()
	a.Close() // idempotent
	if r.Active() != 1 {
		t.Fatal("watch stopped while still referenced")
	}
	b.Close()
	if r.Active() != 0 {
		t.Fatal("watch not released")
	}
	deadline := time.Now().Add(2 * time.Second)
	for f.running.Load() != 0 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if f.running.Load() != 0 {
		t.Fatal("watch goroutine still running after last unsubscribe")
	}
}

// resolvingOpener resolves short names to one GVR, as discovery does.
type resolvingOpener struct{ fakeOpener }

func (f *resolvingOpener) Resolve(_, resource string) (Resolved, error) {
	if resource == "no" || resource == "node" || resource == "nodes" {
		return Resolved{GVR: nsGVR.GroupVersion().WithResource("nodes"), Kind: "Node"}, nil
	}
	return Resolved{GVR: nsGVR.GroupVersion().WithResource(resource), Namespaced: true}, nil
}

func TestRegistrySharesByResolvedResource(t *testing.T) {
	f := &resolvingOpener{fakeOpener{feed: make(chan Event)}}
	r := NewRegistry(f)
	// a nodes pane opened as "no" in namespace shop, the ops pod dialog's "nodes" watch
	a, _ := r.Subscribe(Key{Cluster: "c", Resource: "no", Namespace: "shop"})
	b, _ := r.Subscribe(Key{Cluster: "c", Resource: "nodes"})
	defer a.Close()
	defer b.Close()
	if r.Active() != 1 {
		t.Fatalf("active = %d: no and nodes must share a watch", r.Active())
	}
	// namespaced types still watch per namespace
	c, _ := r.Subscribe(Key{Cluster: "c", Resource: "pods", Namespace: "a"})
	d, _ := r.Subscribe(Key{Cluster: "c", Resource: "pods", Namespace: "b"})
	defer c.Close()
	defer d.Close()
	if r.Active() != 3 {
		t.Fatalf("active = %d, want 3", r.Active())
	}
}

func labelled(name, v string) Item {
	it := pod(name)
	it.Object.SetLabels(map[string]string{"v": v})
	it.Object.SetResourceVersion(v)
	return it
}

// By default a watch records nothing: items pass through as they came.
func TestRegistryNotRecording(t *testing.T) {
	f := &fakeOpener{feed: make(chan Event)}
	r := NewRegistry(f)
	a, _ := r.Subscribe(Key{Cluster: "c", Resource: "pods"})
	defer a.Close()
	expectLoading(t, a.Events)
	f.feed <- Event{Type: Relist, Items: []Item{labelled("x", "1")}}
	f.feed <- Event{Type: Modified, Item: labelled("x", "2")}
	recv(t, a.Events)
	if ev := recv(t, a.Events); ev.Item.Norm != nil || ev.Item.Hash != "" || a.History.Recording() {
		t.Fatalf("recorded without being asked: %+v", ev.Item)
	}
	if _, last := a.History.Range("uid-x"); last != 0 {
		t.Fatal("history kept")
	}
}

// One watch, one history: both subscribers read the same versions, the
// items come normalized, and a noise-only change is no new version.
func TestRegistryHistory(t *testing.T) {
	f := &fakeOpener{feed: make(chan Event)}
	r := NewRegistry(f)
	k := Key{Cluster: "c", Resource: "pods"}
	a, _ := r.Subscribe(k)
	defer a.Close()
	expectLoading(t, a.Events)
	a.History.SetRecording(true)
	f.feed <- Event{Type: Relist, Items: []Item{labelled("x", "1")}}
	if ev := recv(t, a.Events); ev.Items[0].Norm == nil || ev.Items[0].Hash == "" || ev.Items[0].Norm.GetResourceVersion() != "" {
		t.Fatalf("relist item not normalized: %+v", ev.Items[0])
	}
	f.feed <- Event{Type: Modified, Item: labelled("x", "2")}
	recv(t, a.Events)
	b, _ := r.Subscribe(k)
	defer b.Close()
	recv(t, b.Events)
	if !b.History.Recording() {
		t.Fatal("recording is the watch's, not the subscriber's")
	}
	for _, s := range []*Subscription{a, b} {
		p, ok := s.History.Pair("uid-x", 0)
		if !ok || p.First != 1 || p.Last != 2 || p.Prev.Object.GetLabels()["v"] != "1" || p.Cur.Object.GetLabels()["v"] != "2" {
			t.Fatalf("%+v", p)
		}
	}
	// resourceVersion alone is noise
	x := labelled("x", "2")
	x.Object.SetResourceVersion("99")
	f.feed <- Event{Type: Modified, Item: x}
	recv(t, a.Events)
	if _, last := a.History.Range("uid-x"); last != 2 {
		t.Fatalf("noise recorded as version %d", last)
	}
}

// A watch keeps the rules it started with: a subscriber joining with other
// rules (a config reload in between) gets the running watch's.
func TestRegistryRulesFixedPerWatch(t *testing.T) {
	f := &fakeOpener{feed: make(chan Event)}
	r := NewRegistry(f)
	k := Key{Cluster: "c", Resource: "pods"}
	a, _ := r.SubscribeWith(k, normalize.New(normalize.Rule{Path: "metadata.labels"}))
	defer a.Close()
	expectLoading(t, a.Events)
	b, _ := r.SubscribeWith(k, normalize.New())
	defer b.Close()
	expectLoading(t, b.Events)
	b.History.SetRecording(true)
	f.feed <- Event{Type: Relist, Items: []Item{labelled("x", "1")}}
	recv(t, a.Events)
	if ev := recv(t, b.Events); ev.Items[0].Norm.GetLabels() != nil {
		t.Fatalf("joining subscriber changed the rules: %v", ev.Items[0].Norm.GetLabels())
	}
}

// A deleted object's history stays, however long ago it was deleted, by an
// event or by missing from a relist.
func TestRegistryHistoryKeepsDeleted(t *testing.T) {
	f := &fakeOpener{feed: make(chan Event)}
	r := NewRegistry(f)
	now := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	r.Now = func() time.Time { return now }
	a, _ := r.Subscribe(Key{Cluster: "c", Resource: "pods"})
	defer a.Close()
	expectLoading(t, a.Events)
	a.History.SetRecording(true)
	send := func(ev Event) {
		t.Helper()
		now = now.Add(time.Hour)
		f.feed <- ev
		recv(t, a.Events)
	}
	send(Event{Type: Relist, Items: []Item{labelled("x", "1"), labelled("y", "1"), labelled("z", "1")}})
	send(Event{Type: Deleted, Item: pod("x")})
	send(Event{Type: Relist, Items: []Item{labelled("z", "1")}})
	send(Event{Type: Modified, Item: labelled("z", "2")})
	var gone []string
	for _, g := range a.History.Gone() {
		gone = append(gone, g.Key)
	}
	slices.Sort(gone)
	if !slices.Equal(gone, []string{"uid-x", "uid-y"}) {
		t.Fatalf("gone = %v", gone)
	}
}

// Switched on mid-watch, recording starts from the current objects (the
// next change already diffs); switched off, what was recorded is kept but
// not added to, until it's started anew or discarded.
func TestRegistryRecordingToggle(t *testing.T) {
	f := &fakeOpener{feed: make(chan Event)}
	r := NewRegistry(f)
	a, _ := r.Subscribe(Key{Cluster: "c", Resource: "pods"})
	defer a.Close()
	expectLoading(t, a.Events)
	f.feed <- Event{Type: Relist, Items: []Item{labelled("x", "1")}}
	recv(t, a.Events)
	a.History.SetRecording(true)
	if first, last := a.History.Range("uid-x"); first != 1 || last != 1 {
		t.Fatalf("not seeded: %d..%d", first, last)
	}
	f.feed <- Event{Type: Modified, Item: labelled("x", "2")}
	if ev := recv(t, a.Events); ev.Item.Norm == nil {
		t.Fatal("item not normalized while recording")
	}
	if p, ok := a.History.Pair("uid-x", 0); !ok || p.Prev == nil || p.Prev.Object.GetLabels()["v"] != "1" {
		t.Fatalf("%+v", p)
	}
	a.History.SetRecording(true) // again: no reset
	if _, last := a.History.Range("uid-x"); last != 2 {
		t.Fatal("switching on again reset the history")
	}
	a.History.SetRecording(false)
	if _, stopped := a.History.Stopped(); !stopped || a.History.Recording() {
		t.Fatal("not stopped")
	}
	f.feed <- Event{Type: Modified, Item: labelled("x", "3")}
	if ev := recv(t, a.Events); ev.Item.Norm != nil {
		t.Fatal("still normalizing after switching off")
	}
	if first, last := a.History.Range("uid-x"); first != 1 || last != 2 {
		t.Fatalf("kept: %d..%d", first, last)
	}
	// anew: from the current objects, not on from the old one
	a.History.SetRecording(true)
	if p, ok := a.History.Pair("uid-x", 0); !ok || p.Last != 1 || p.Cur.Object.GetLabels()["v"] != "3" || !a.History.Recording() {
		t.Fatalf("recording anew: %+v", p)
	}
	a.History.Discard()
	if _, kept := a.History.Span(); kept || a.History.Recording() {
		t.Fatal("history kept after discarding")
	}
	if _, stopped := a.History.Stopped(); stopped {
		t.Fatal("stopped without a history")
	}
}

// restartOpener starts one feed per watch, so a test sees which watch
// (the first or the restarted one) delivers.
type restartOpener struct{ feeds chan chan Event }

func (f *restartOpener) Resolve(_, _ string) (Resolved, error) {
	return Resolved{Namespaced: true}, nil
}

func (f *restartOpener) Watch(ctx context.Context, _ string, _ Resolved, _ Key, out chan<- Event) {
	feed := make(chan Event)
	f.feeds <- feed
	for {
		select {
		case <-ctx.Done():
			return
		case ev := <-feed:
			select {
			case out <- ev:
			case <-ctx.Done():
				return
			}
		}
	}
}

// A restart (reconnect) runs the watch anew under its subscribers: they
// stay attached, get the new list as a Relist, and nothing more from the
// old watch. Watches on other clusters keep running.
func TestRegistryRestart(t *testing.T) {
	f := &restartOpener{feeds: make(chan chan Event, 4)}
	r := NewRegistry(f)
	a, _ := r.Subscribe(Key{Cluster: "c", Resource: "pods"})
	defer a.Close()
	expectLoading(t, a.Events)
	first := <-f.feeds
	other, _ := r.Subscribe(Key{Cluster: "d", Resource: "pods"})
	defer other.Close()
	<-f.feeds // d's
	first <- Event{Type: Relist, Items: []Item{pod("x")}}
	recv(t, a.Events)
	first <- Event{Type: Error, Err: "connection refused"}
	recv(t, a.Events)

	if n := r.Restart("c"); n != 1 {
		t.Fatalf("restarted %d watches, want 1", n)
	}
	expectLoading(t, a.Events)
	// A split opened during reconnect gets the old rows and active loading,
	// without replaying the previous failure.
	joining, _ := r.Subscribe(Key{Cluster: "c", Resource: "pods"})
	defer joining.Close()
	if ev := recv(t, joining.Events); ev.Type != Relist || len(ev.Items) != 1 {
		t.Fatalf("cached rows during reconnect: %+v", ev)
	}
	expectLoading(t, joining.Events)
	var second chan Event
	select {
	case second = <-f.feeds:
	case <-time.After(2 * time.Second):
		t.Fatal("no new watch")
	}
	select {
	case first <- Event{Type: Added, Item: pod("stale")}:
		t.Fatal("the old watch still runs")
	case <-time.After(50 * time.Millisecond):
	}
	second <- Event{Type: Relist, Items: []Item{pod("x"), pod("y")}}
	if ev := recv(t, a.Events); ev.Type != Relist || len(ev.Items) != 2 {
		t.Fatalf("%+v", ev)
	}
	// a late subscriber sees the new state, without the old error
	b, _ := r.Subscribe(Key{Cluster: "c", Resource: "pods"})
	defer b.Close()
	if ev := recv(t, b.Events); ev.Type != Relist || len(ev.Items) != 2 {
		t.Fatalf("%+v", ev)
	}
	select {
	case ev := <-b.Events:
		t.Fatalf("unexpected %+v", ev)
	default:
	}
	if r.Active() != 2 {
		t.Fatalf("active = %d", r.Active())
	}
}

// A subscriber joining while the list runs gets its last progress; once
// listed, none.
func TestRegistryReplaysProgress(t *testing.T) {
	f := &fakeOpener{feed: make(chan Event)}
	r := NewRegistry(f)
	k := Key{Cluster: "c", Resource: "pods"}
	a, _ := r.Subscribe(k)
	defer a.Close()
	expectLoading(t, a.Events)
	f.feed <- Event{Type: Progress, Loaded: &Loaded{Items: 500, Total: 1200}}
	recv(t, a.Events)

	b, _ := r.Subscribe(k)
	expectLoading(t, b.Events)
	if ev := recv(t, b.Events); ev.Type != Progress || *ev.Loaded != (Loaded{Items: 500, Total: 1200}) {
		t.Fatalf("late subscriber: %+v", ev)
	}
	b.Close()

	f.feed <- Event{Type: Relist, Items: []Item{pod("x")}}
	recv(t, a.Events)
	c, _ := r.Subscribe(k)
	defer c.Close()
	if ev := recv(t, c.Events); ev.Type != Relist {
		t.Fatalf("after the list: %+v", ev)
	}
	select {
	case ev := <-c.Events:
		t.Fatalf("progress replayed after the list: %+v", ev)
	case <-time.After(50 * time.Millisecond):
	}
}
