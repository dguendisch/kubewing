package source

import (
	"context"
	"fmt"
	"slices"
	"sync"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/dguendisch/kubewing/internal/fieldpath"
	"github.com/dguendisch/kubewing/internal/history"
	"github.com/dguendisch/kubewing/internal/normalize"
)

// Key identifies a shared watch.
type Key struct {
	Cluster, Resource, Namespace, LabelSelector, FieldSelector string
}

// Opener starts a watch for a key, sending events to out until ctx ends.
// It is implemented by real clusters and by tape replays.
type Opener interface {
	Resolve(cluster, resource string) (Resolved, error)
	Watch(ctx context.Context, cluster string, res Resolved, k Key, out chan<- Event)
}

// Reconnector is an Opener that can drop a context's connection, so the
// next request connects anew. Reconnect returns every cluster name that
// shared the connection ("" and the current context's name are one).
type Reconnector interface {
	Reconnect(cluster string) []string
}

// Registry shares one watch per key between all subscribers (splits on the
// same source), ref-counted: the watch stops when the last subscriber leaves.
// A watch can record history (off by default, it costs per event): it then
// normalizes its objects once for all subscribers and keeps their recent
// versions (History).
type Registry struct {
	opener Opener
	mu     sync.Mutex
	shared map[Key]*shared

	// Now stamps recorded versions; tests replace it.
	Now func() time.Time
}

// NewRegistry creates a registry.
func NewRegistry(o Opener) *Registry {
	return &Registry{opener: o, shared: map[Key]*shared{}, Now: time.Now}
}

type shared struct {
	key Key
	// cluster as the first subscriber named it (key has the resolved resource)
	cluster string
	res     Resolved
	cancel  context.CancelFunc
	refs    int
	subs    map[int]chan Event
	nextSub int

	// norm is fixed for the watch's life, so its history never mixes two
	// rule sets; hmu guards hist (read by subscribers, written by fanout
	// outside the registry lock); hist nil = nothing recorded; stopped: since
	// when hist is only kept, no longer added to (zero = recording)
	norm    *normalize.Normalizer
	hmu     sync.Mutex
	hist    *history.Store
	stopped time.Time

	// current state, replayed to late subscribers
	synced  bool
	loading bool
	items   map[string]Item
	columns []metav1.TableColumnDefinition
	lastErr string
	// listing: a snapshot's last progress (nil for watches)
	listing *Listing
	// loaded: a running list's last progress (nil when none runs, or it
	// doesn't report any)
	loaded *Loaded
}

// Subscription receives events for one subscriber.
type Subscription struct {
	Events   <-chan Event
	Resolved Resolved
	History  *History
	close    func()
	restart  func()
}

// History reads a shared watch's versions and switches its recording;
// safe for concurrent use.
type History struct {
	sh  *shared
	reg *Registry
	now func() time.Time
}

// Range returns the oldest and newest kept version of key (0, 0 if none).
func (h *History) Range(key string) (first, last int) {
	h.sh.hmu.Lock()
	defer h.sh.hmu.Unlock()
	if h.sh.hist == nil {
		return 0, 0
	}
	return h.sh.hist.Range(key)
}

// Pair reconstructs version to of key and the one before it (see history.Store.Pair).
func (h *History) Pair(key string, to int) (history.Pair, bool) {
	h.sh.hmu.Lock()
	defer h.sh.hmu.Unlock()
	if h.sh.hist == nil {
		return history.Pair{}, false
	}
	return h.sh.hist.Pair(key, to)
}

// At is every object as it was at t (see history.Store.At); nil if not recording.
func (h *History) At(t time.Time) map[string]history.Version {
	h.sh.hmu.Lock()
	defer h.sh.hmu.Unlock()
	if h.sh.hist == nil {
		return nil
	}
	return h.sh.hist.At(t)
}

// Span is the recorded time span; ok false if not recording.
func (h *History) Span() (history.Span, bool) {
	h.sh.hmu.Lock()
	defer h.sh.hmu.Unlock()
	if h.sh.hist == nil {
		return history.Span{}, false
	}
	return h.sh.hist.Span(), true
}

// Changes returns the moments in [from, to] the objects keep accepts changed.
func (h *History) Changes(from, to time.Time, keep func(key string) bool) []time.Time {
	h.sh.hmu.Lock()
	defer h.sh.hmu.Unlock()
	if h.sh.hist == nil {
		return nil
	}
	return h.sh.hist.Changes(from, to, keep)
}

// ChangedAt returns what happened at exactly t (see history.Store.ChangedAt).
func (h *History) ChangedAt(t time.Time) []history.Event {
	h.sh.hmu.Lock()
	defer h.sh.hmu.Unlock()
	if h.sh.hist == nil {
		return nil
	}
	return h.sh.hist.ChangedAt(t)
}

// Gone returns the deleted objects still kept (see history.Store.Gone).
func (h *History) Gone() []history.Gone {
	h.sh.hmu.Lock()
	defer h.sh.hmu.Unlock()
	if h.sh.hist == nil {
		return nil
	}
	return h.sh.hist.Gone()
}

// Counts returns how many updates of each object are kept; nil if not recording.
func (h *History) Counts() map[string]int {
	h.sh.hmu.Lock()
	defer h.sh.hmu.Unlock()
	if h.sh.hist == nil {
		return nil
	}
	return h.sh.hist.Counts()
}

// Updates returns when key's kept updates came, ascending.
func (h *History) Updates(key string) []time.Time {
	h.sh.hmu.Lock()
	defer h.sh.hmu.Unlock()
	if h.sh.hist == nil {
		return nil
	}
	return h.sh.hist.Updates(key)
}

// FieldCounts returns the fields key's kept updates changed, the most changed first.
func (h *History) FieldCounts(key string) []history.FieldCount {
	h.sh.hmu.Lock()
	defer h.sh.hmu.Unlock()
	if h.sh.hist == nil {
		return nil
	}
	return h.sh.hist.FieldCounts(key)
}

// VersionAt returns key's version current at t (0 = none).
func (h *History) VersionAt(key string, t time.Time) int {
	h.sh.hmu.Lock()
	defer h.sh.hmu.Unlock()
	if h.sh.hist == nil {
		return 0
	}
	return h.sh.hist.VersionAt(key, t)
}

// Field returns how one field of key went over its kept versions.
func (h *History) Field(key string, p fieldpath.Path) []history.FieldChange {
	h.sh.hmu.Lock()
	defer h.sh.hmu.Unlock()
	if h.sh.hist == nil {
		return nil
	}
	return h.sh.hist.Field(key, p)
}

// Usage is the recorded history's estimated size and limits; ok false if not recording.
func (h *History) Usage() (bytes int, limits history.Limits, ok bool) {
	h.sh.hmu.Lock()
	defer h.sh.hmu.Unlock()
	if h.sh.hist == nil {
		return 0, history.Limits{}, false
	}
	return h.sh.hist.Bytes(), h.sh.hist.Limits(), true
}

// SetLimits applies new limits to every recording watch now (config reload).
func (r *Registry) SetLimits(l history.Limits) {
	r.mu.Lock()
	shs := make([]*shared, 0, len(r.shared))
	for _, sh := range r.shared {
		shs = append(shs, sh)
	}
	r.mu.Unlock()
	for _, sh := range shs {
		sh.hmu.Lock()
		if sh.hist != nil {
			sh.hist.SetLimits(l)
		}
		sh.hmu.Unlock()
	}
}

// Opener is the registry's opener.
func (r *Registry) Opener() Opener { return r.opener }

// Same reports whether h and o read the same shared watch.
func (h *History) Same(o *History) bool { return o != nil && h.sh == o.sh }

// Recording reports whether the watch records history.
func (h *History) Recording() bool {
	h.sh.hmu.Lock()
	defer h.sh.hmu.Unlock()
	return h.sh.recording()
}

func (sh *shared) recording() bool { return sh.hist != nil && sh.stopped.IsZero() }

// Stopped is when recording stopped; ok false while it's on, or with no
// history kept.
func (h *History) Stopped() (at time.Time, ok bool) {
	h.sh.hmu.Lock()
	defer h.sh.hmu.Unlock()
	return h.sh.stopped, h.sh.hist != nil && !h.sh.stopped.IsZero()
}

// Log returns the newest changes of the objects keep accepts and how many
// there are (see history.Store.Log).
func (h *History) Log(keep func(key string) bool, limit int) ([]history.LogEvent, int) {
	h.sh.hmu.Lock()
	defer h.sh.hmu.Unlock()
	if h.sh.hist == nil {
		return nil, 0
	}
	return h.sh.hist.Log(keep, limit)
}

// Rev identifies what the history holds (see history.Store.Rev); 0 = none.
func (h *History) Rev() int64 {
	h.sh.hmu.Lock()
	defer h.sh.hmu.Unlock()
	if h.sh.hist == nil {
		return 0
	}
	return h.sh.hist.Rev()
}

// SetRecording starts or stops recording for the watch (every subscriber
// on it) with the default limits; see Record.
func (h *History) SetRecording(on bool) {
	if on {
		h.Record(history.Limits{})
	} else {
		h.Stop()
	}
}

// Stop stops recording; what was recorded stays readable, until the next
// Record, Discard, or the watch ends.
func (h *History) Stop() {
	h.sh.hmu.Lock()
	defer h.sh.hmu.Unlock()
	if h.sh.recording() {
		h.sh.stopped = h.now()
	}
}

// Discard stops recording and drops the history.
func (h *History) Discard() {
	h.sh.hmu.Lock()
	defer h.sh.hmu.Unlock()
	h.sh.hist, h.sh.stopped = nil, time.Time{}
}

// Record starts recording for the watch (every subscriber on it) within
// limits; already recording, it changes nothing. A stopped recording is
// replaced, not continued: what changed in between would look like one
// change now. The current objects are
// the first versions, so the next change already diffs. Lock order: hmu,
// then the registry's mu (as fanout).
func (h *History) Record(limits history.Limits) {
	h.sh.hmu.Lock()
	defer h.sh.hmu.Unlock()
	if h.sh.recording() {
		return
	}
	h.sh.hist, h.sh.stopped = history.New(limits), time.Time{}
	now := h.now()
	h.reg.mu.Lock()
	items := make([]Item, 0, len(h.sh.items))
	for _, it := range h.sh.items {
		items = append(items, it)
	}
	h.reg.mu.Unlock()
	for _, it := range items {
		h.sh.recordItem(it, now)
	}
}

// Close unsubscribes.
func (s *Subscription) Close() { s.close() }

// Subscribe attaches to (or starts) the shared watch for k with the default
// noise rules; see SubscribeWith.
func (r *Registry) Subscribe(k Key) (*Subscription, error) { return r.SubscribeWith(k, nil) }

// SubscribeWith attaches to (or starts) the shared watch for k. A late
// subscriber first receives a Relist with the current state. Watches are
// shared by what they resolve to: "no", "node" and "nodes" are one watch,
// and a cluster-scoped type ignores the namespace. norm (nil = the default
// rules) only applies when this call starts the watch; joining one keeps
// its rules.
func (r *Registry) SubscribeWith(k Key, norm *normalize.Normalizer) (*Subscription, error) {
	res, err := r.resolve(k)
	if err != nil {
		return nil, err
	}
	id := shareKey(k, res)
	r.mu.Lock()
	defer r.mu.Unlock()
	sh, ok := r.shared[id]
	if !ok {
		if norm == nil {
			norm = normalize.New()
		}
		sh = &shared{key: id, cluster: k.Cluster, res: res, subs: map[int]chan Event{}, items: map[string]Item{}, norm: norm}
		r.shared[id] = sh
		r.start(sh, k)
	}
	sh.refs++
	sub := sh.nextSub
	sh.nextSub++
	// generous buffer; subscribers coalesce on their side
	ch := make(chan Event, 1024)
	sh.replay(ch)
	sh.subs[sub] = ch
	var once sync.Once
	return &Subscription{Events: ch, Resolved: sh.res, History: &History{sh: sh, reg: r, now: r.Now}, close: func() {
		once.Do(func() { r.unsubscribe(sh, sub) })
	}, restart: func() { r.restart(sh) }}, nil
}

// resolve resolves k's resource: the snapshot of a namespace (AllResources)
// is the registry's own and needs a namespace; anything else the opener's.
func (r *Registry) resolve(k Key) (Resolved, error) {
	if IsAll(k.Resource) {
		if k.Namespace == "" || k.Namespace == "*" {
			return Resolved{}, fmt.Errorf("%q needs a namespace", AllResources)
		}
		if k.LabelSelector != "" || k.FieldSelector != "" {
			return Resolved{}, fmt.Errorf("%q takes no selectors", AllResources)
		}
		return Resolved{Kind: AllKind, Namespaced: true}, nil
	}
	res, err := r.opener.Resolve(k.Cluster, k.Resource)
	if err != nil {
		return Resolved{}, fmt.Errorf("resolve %q: %w", k.Resource, err)
	}
	return res, nil
}

// start runs the opener's watch for sh (a snapshot: the registry's own);
// r.mu held (or sh not shared yet).
func (r *Registry) start(sh *shared, k Key) {
	ctx, cancel := context.WithCancel(context.Background())
	sh.cancel = cancel
	in := make(chan Event, 256)
	// Include connection setup and snapshot discovery, before the first page.
	in <- Event{Type: Loading}
	if sh.res.Kind == AllKind {
		go r.snapshotWatch(ctx, k, in)
	} else {
		go r.opener.Watch(ctx, k.Cluster, sh.res, k, in)
	}
	go r.fanout(ctx, sh, in)
}

// Restart starts the subscription's shared source anew: a snapshot lists
// again (see Registry.Restart for what subscribers see).
func (s *Subscription) Restart() { s.restart() }

func (r *Registry) restart(sh *shared) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.shared[sh.key] != sh {
		return // stopped meanwhile
	}
	sh.cancel()
	k := sh.key
	k.Cluster = sh.cluster
	r.start(sh, k)
}

// Restart starts the running watches on the given clusters anew (after a
// reconnect): a fresh list, without the backoff of a failing watch.
// Subscribers stay attached and keep their objects (and history); the new
// list reaches them as a Relist, which they diff as usual. It returns how
// many watches restarted.
func (r *Registry) Restart(clusters ...string) int {
	r.mu.Lock()
	defer r.mu.Unlock()
	n := 0
	for _, sh := range r.shared {
		if !slices.Contains(clusters, sh.cluster) {
			continue
		}
		sh.cancel()
		k := sh.key
		k.Cluster = sh.cluster
		r.start(sh, k)
		n++
	}
	return n
}

// shareKey identifies the watch k resolves to. Openers without GVRs (tapes)
// share by the name as given.
func shareKey(k Key, res Resolved) Key {
	if res.Kind == AllKind {
		k.Resource = AllResources
		return k
	}
	if res.GVR.Resource == "" {
		return k
	}
	k.Resource = res.GVR.String()
	if !res.Namespaced {
		k.Namespace = ""
	}
	return k
}

func (r *Registry) unsubscribe(sh *shared, id int) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if ch, ok := sh.subs[id]; ok {
		delete(sh.subs, id)
		close(ch)
	}
	sh.refs--
	if sh.refs == 0 {
		sh.cancel()
		delete(r.shared, sh.key)
	}
}

// Active returns the number of running shared watches (for tests/status).
func (r *Registry) Active() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.shared)
}

func (sh *shared) snapshot() Event {
	items := make([]Item, 0, len(sh.items))
	for _, it := range sh.items {
		items = append(items, it)
	}
	return Event{Type: Relist, Items: items, Columns: sh.columns}
}

// replay restores both cached rows and current activity, for a new or lagging subscriber.
func (sh *shared) replay(ch chan<- Event) {
	if sh.synced {
		ch <- sh.snapshot()
	}
	if sh.listing != nil {
		ch <- Event{Type: Listed, Listing: sh.listing}
	}
	if sh.loading {
		ch <- Event{Type: Loading}
	}
	if sh.loaded != nil {
		ch <- Event{Type: Progress, Loaded: sh.loaded}
	}
	if sh.lastErr != "" {
		ch <- Event{Type: Error, Err: sh.lastErr}
	}
}

func itemKey(it Item) string {
	if uid := string(it.Object.GetUID()); uid != "" {
		return uid
	}
	return it.Object.GetNamespace() + "/" + it.Object.GetName()
}

func (r *Registry) fanout(ctx context.Context, sh *shared, in <-chan Event) {
	for {
		select {
		case <-ctx.Done():
			return
		case ev := <-in:
			// outside the registry lock: a 10k-object relist must not stall
			// subscribes on other watches. hmu (before r.mu) stays held until
			// the items are stored, so a recording that starts meanwhile
			// seeds from exactly what the history has seen.
			sh.hmu.Lock()
			if ctx.Err() != nil {
				sh.hmu.Unlock()
				return
			}
			ev = r.record(sh, ev)
			r.mu.Lock()
			if ctx.Err() != nil {
				// restarted (or stopped) meanwhile: only the new watch's
				// events reach subscribers
				r.mu.Unlock()
				sh.hmu.Unlock()
				return
			}
			switch ev.Type {
			case Loading:
				sh.loading, sh.lastErr, sh.loaded = true, "", nil
			case Relist:
				sh.items = make(map[string]Item, len(ev.Items))
				for _, it := range ev.Items {
					sh.items[itemKey(it)] = it
				}
				sh.columns, sh.synced, sh.lastErr, sh.loaded = ev.Columns, true, "", nil
				sh.loading = false
			case Added, Modified:
				sh.items[itemKey(ev.Item)] = ev.Item
			case Deleted:
				delete(sh.items, itemKey(ev.Item))
			case Error:
				// a failed list starts over
				sh.loading, sh.lastErr, sh.loaded = false, ev.Err, nil
			case Listed:
				sh.listing = ev.Listing
				sh.loading = ev.Listing.At == ""
			case Progress:
				sh.loading, sh.lastErr, sh.loaded = true, "", ev.Loaded
			}
			for _, ch := range sh.subs {
				select {
				case ch <- ev:
				default:
					// subscriber is far behind: drop the backlog and resend the
					// full state, which the view reconciles as a relist.
					drain(ch)
					sh.replay(ch)
				}
			}
			r.mu.Unlock()
			sh.hmu.Unlock()
		}
	}
}

// record normalizes the event's objects into the watch's history and
// returns the event with each item's Norm and Hash set; unchanged when the
// watch doesn't record. hmu must be held.
func (r *Registry) record(sh *shared, ev Event) Event {
	if !sh.recording() {
		return ev
	}
	now := r.Now()
	switch ev.Type {
	case Relist:
		items := make([]Item, len(ev.Items))
		seen := make(map[string]bool, len(ev.Items))
		for i, it := range ev.Items {
			items[i] = sh.recordItem(it, now)
			seen[itemKey(it)] = true
		}
		sh.hist.Keys(func(k string) {
			if !seen[k] {
				sh.hist.Delete(k, now)
			}
		})
		ev.Items = items
	case Added, Modified:
		ev.Item = sh.recordItem(ev.Item, now)
	case Deleted:
		sh.hist.Delete(itemKey(ev.Item), now)
	}
	return ev
}

// recordItem needs hmu held and hist set.
func (sh *shared) recordItem(it Item, now time.Time) Item {
	norm := sh.norm.Normalize(it.Object)
	hash, size := normalize.HashSize(norm)
	it.Norm, it.Hash = norm, hash
	sh.hist.RecordSized(itemKey(it), norm, hash, size, it.Cells, now)
	return it
}

func drain(ch chan Event) {
	for {
		select {
		case <-ch:
		default:
			return
		}
	}
}
