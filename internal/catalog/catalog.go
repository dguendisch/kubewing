// Package catalog keeps a per-context snapshot of what a cluster offers
// (resource types, namespaces) for completion. Snapshots are fetched in the
// background and kept fresh by change watches plus a periodic refresh.
//
// A context is only tracked after a pane opens on it or the user explicitly
// opens a cluster and its trust check succeeds. Browsing contexts never starts
// connections or exec-plugin logins (gardenlogin, OIDC).
package catalog

import (
	"context"
	"slices"
	"sort"
	"sync"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"

	"github.com/dguendisch/kubewing/internal/source"
)

// Snapshot is the catalog of one context as sent to the frontend. It is
// small (a few hundred types, ≤ thousands of namespaces) and sent whole.
type Snapshot struct {
	Context    string                `json:"context"`
	Resources  []source.ResourceType `json:"resources"`
	Namespaces []string              `json:"namespaces"`
	// Loading is true until both lists were fetched at least once; each is
	// usable as soon as it's no longer Pending ("resources", "namespaces").
	Loading bool     `json:"loading"`
	Pending []string `json:"pending,omitempty"`
	// Progress is how far the connection got while Loading; nil if unknown.
	// It changes without Gen.
	Progress *source.ConnectProgress `json:"progress,omitempty"`
	// Partial lists API groups whose discovery failed; the rest is usable.
	Partial bool `json:"partial,omitempty"`
	// Errors per list ("resources", "namespaces"), e.g. forbidden.
	Errors map[string]string `json:"errors,omitempty"`
	// Gen increases with every change, so clients can skip identical refetches.
	Gen uint64 `json:"gen"`

	errs map[string]error // the errors behind Errors
}

// lists are the keys of Snapshot.Errors and Pending.
var lists = []string{"resources", "namespaces"}

// Options configure the catalog.
type Options struct {
	// Refresh is the periodic refetch interval (change watches may be
	// forbidden or miss aggregated APIs coming up). Default 5m.
	Refresh time.Duration
	// Debounce coalesces bursts of change signals. Default 500ms.
	Debounce time.Duration
	// Idle drops contexts nobody asked about for this long. Default 30m.
	Idle time.Duration
	// RetryMin and RetryMax bound the backoff for retrying a list that
	// failed with nothing to show (e.g. while offline). Default 1s, 30s.
	RetryMin, RetryMax time.Duration
	Now                func() time.Time
}

// Catalog tracks contexts.
type Catalog struct {
	lister source.Lister
	opts   Options

	mu      sync.Mutex
	entries map[string]*entry
	closed  bool
}

type entry struct {
	snap   Snapshot
	cancel context.CancelFunc
	kick   chan source.Change
	used   time.Time
}

// New creates a catalog.
func New(l source.Lister, opts Options) *Catalog {
	if opts.Refresh <= 0 {
		opts.Refresh = 5 * time.Minute
	}
	if opts.Debounce <= 0 {
		opts.Debounce = 500 * time.Millisecond
	}
	if opts.Idle <= 0 {
		opts.Idle = 30 * time.Minute
	}
	if opts.RetryMin <= 0 {
		opts.RetryMin = time.Second
	}
	if opts.RetryMax < opts.RetryMin {
		opts.RetryMax = max(30*time.Second, opts.RetryMin)
	}
	if opts.Now == nil {
		opts.Now = time.Now
	}
	return &Catalog{lister: l, opts: opts, entries: map[string]*entry{}}
}

// Get returns the snapshot for a context and marks it used. An untracked
// context starts being tracked only if track is set; otherwise the result is
// empty and not loading. Never blocks on the network.
func (c *Catalog) Get(cluster string, track bool) Snapshot {
	s := c.get(cluster, track)
	if p, ok := c.lister.(interface {
		ConnectProgress(string) *source.ConnectProgress
	}); ok && s.Loading {
		s.Progress = p.ConnectProgress(cluster)
	}
	return s
}

func (c *Catalog) get(cluster string, track bool) Snapshot {
	c.mu.Lock()
	defer c.mu.Unlock()
	e, ok := c.entries[cluster]
	if !ok {
		if !track || c.closed {
			return Snapshot{Context: cluster, Resources: []source.ResourceType{}, Namespaces: []string{}}
		}
		e = c.start(cluster, nil)
	}
	e.used = c.opts.Now()
	c.gc()
	return e.snap.clone()
}

// Track starts tracking a context after an explicit, trusted cluster or pane open.
func (c *Catalog) Track(cluster string) { c.Get(cluster, true) }

// TrackAfter is Track for a context being opened: it's loading from now on,
// but nothing is fetched before ready closes.
func (c *Catalog) TrackAfter(cluster string, ready <-chan struct{}) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if e, ok := c.entries[cluster]; ok {
		e.used = c.opts.Now()
	} else if !c.closed {
		c.start(cluster, ready).used = c.opts.Now()
	}
}

// Invalidate requests a refetch of resource types, e.g. after a resolve miss
// (a new CRD). No-op for untracked contexts.
func (c *Catalog) Invalidate(cluster string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if e, ok := c.entries[cluster]; ok {
		select {
		case e.kick <- source.ResourcesChanged:
		default:
		}
	}
}

// Restart refetches a tracked context and restarts its change watches
// (after a reconnect); the last snapshot stays until the new one arrives.
// A list that had failed is loading again.
// No-op for untracked contexts.
func (c *Catalog) Restart(cluster string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	e, ok := c.entries[cluster]
	if !ok || c.closed {
		return
	}
	e.cancel()
	ctx, cancel := context.WithCancel(context.Background())
	ne := &entry{snap: e.snap.clone(), cancel: cancel, kick: make(chan source.Change, 1), used: e.used}
	for _, list := range lists {
		if _, failed := ne.snap.Errors[list]; failed {
			ne.snap.Pending, ne.snap.Loading = append(ne.snap.Pending, list), true
			ne.snap.Gen++
		}
	}
	ne.snap.Errors = nil
	c.entries[cluster] = ne
	go c.run(ctx, cluster, ne)
}

// Close stops all background work.
func (c *Catalog) Close() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.closed = true
	for k, e := range c.entries {
		e.cancel()
		delete(c.entries, k)
	}
}

// start must be called with c.mu held; it fetches once ready closes (nil: at once).
func (c *Catalog) start(cluster string, ready <-chan struct{}) *entry {
	ctx, cancel := context.WithCancel(context.Background())
	e := &entry{
		snap:   Snapshot{Context: cluster, Resources: []source.ResourceType{}, Namespaces: []string{}, Loading: true, Pending: slices.Clone(lists), Gen: 1},
		cancel: cancel,
		kick:   make(chan source.Change, 1),
	}
	c.entries[cluster] = e
	go func() {
		if ready != nil {
			select {
			case <-ready:
			case <-ctx.Done():
				return
			}
		}
		c.run(ctx, cluster, e)
	}()
	return e
}

// gc drops idle entries; must be called with c.mu held.
func (c *Catalog) gc() {
	now := c.opts.Now()
	for k, e := range c.entries {
		if now.Sub(e.used) > c.opts.Idle {
			e.cancel()
			delete(c.entries, k)
		}
	}
}

func (c *Catalog) run(ctx context.Context, cluster string, e *entry) {
	changes := make(chan source.Change, 16)
	// watchDone closes when the change watches end early (the context didn't
	// connect); they're restarted after the next successful fetch
	var watchDone chan struct{}
	watch := func() {
		done := make(chan struct{})
		watchDone = done
		go func() {
			defer close(done)
			c.lister.Changes(ctx, cluster, changes)
		}()
	}
	watchDown := false

	// a list that failed with nothing to show (network down, cluster
	// unreachable) is retried with backoff instead of waiting for the refresh
	backoff := c.opts.RetryMin
	var retry <-chan time.Time
	afterFetch := func() {
		failed, ok := c.failed(e)
		if failed != 0 {
			retry = time.After(backoff)
			backoff = min(2*backoff, c.opts.RetryMax)
		} else {
			retry, backoff = nil, c.opts.RetryMin
		}
		if watchDown && ok {
			watchDown = false
			watch()
		}
	}

	c.fetch(ctx, cluster, e, source.ResourcesChanged|source.NamespacesChanged, false)
	watch()
	afterFetch()

	refresh := time.NewTicker(c.opts.Refresh)
	defer refresh.Stop()
	var pending source.Change
	var debounce <-chan time.Time
	for {
		select {
		case <-ctx.Done():
			return
		case <-watchDone:
			watchDone, watchDown = nil, true
			continue
		case ch := <-changes:
			pending |= ch
		case ch := <-e.kick:
			pending |= ch
		case <-refresh.C:
			pending |= source.ResourcesChanged | source.NamespacesChanged
		case <-retry:
			retry = nil
			failed, _ := c.failed(e)
			pending |= failed
		case <-debounce:
			what := pending
			pending, debounce = 0, nil
			c.fetch(ctx, cluster, e, what, true)
			afterFetch()
			continue
		}
		if debounce == nil && pending != 0 {
			debounce = time.After(c.opts.Debounce)
		}
	}
}

// failed returns the lists that have an error worth retrying soon, and
// whether any list was fetched fine (so the cluster is reachable).
func (c *Catalog) failed(e *entry) (what source.Change, ok bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for list, ch := range map[string]source.Change{"resources": source.ResourcesChanged, "namespaces": source.NamespacesChanged} {
		_, bad := e.snap.Errors[list]
		switch {
		case !bad:
			ok = true
		case !permanent(e.snap.errs[list]):
			what |= ch
		}
	}
	return what, ok
}

// permanent reports errors a quick retry won't fix (no permission); the
// periodic refresh still picks up a granted one.
func permanent(err error) bool {
	return apierrors.IsForbidden(err) || apierrors.IsUnauthorized(err)
}

// fetch gets the lists at once and publishes each as it arrives: a slow
// namespace list doesn't hold back the resource types.
func (c *Catalog) fetch(ctx context.Context, cluster string, e *entry, what source.Change, refresh bool) {
	var wg sync.WaitGroup
	if what&source.ResourcesChanged != 0 {
		wg.Go(func() {
			res, err := c.lister.ResourceTypes(ctx, cluster, refresh)
			partial := err != nil && source.PartialDiscovery(err)
			if partial {
				err = nil
			}
			c.publish(ctx, e, "resources", err, func(s *Snapshot) {
				s.Resources, s.Partial = append([]source.ResourceType{}, res...), partial
			})
		})
	}
	if what&source.NamespacesChanged != 0 {
		wg.Go(func() {
			ns, err := c.lister.Namespaces(ctx, cluster)
			sort.Strings(ns)
			c.publish(ctx, e, "namespaces", err, func(s *Snapshot) {
				s.Namespaces = append([]string{}, ns...)
			})
		})
	}
	wg.Wait()
}

// publish puts a fetched list (set) or its error into the snapshot. A failed
// refresh keeps the last good list, without an error.
func (c *Catalog) publish(ctx context.Context, e *entry, list string, err error, set func(*Snapshot)) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if ctx.Err() != nil {
		return // restarted or closed meanwhile
	}
	s := &e.snap
	have := len(s.Resources)
	if list == "namespaces" {
		have = len(s.Namespaces)
	}
	switch {
	case err == nil:
		set(s)
		delete(s.Errors, list)
		delete(s.errs, list)
	case have == 0:
		if s.Errors == nil {
			s.Errors, s.errs = map[string]string{}, map[string]error{}
		}
		s.Errors[list], s.errs[list] = err.Error(), err
	}
	if len(s.Errors) == 0 {
		s.Errors, s.errs = nil, nil
	}
	s.Pending = slices.DeleteFunc(s.Pending, func(l string) bool { return l == list })
	s.Loading = len(s.Pending) > 0
	s.Gen++
}

func (s Snapshot) clone() Snapshot {
	out := s
	// never nil: JSON's null would reach the dialog as no list at all
	out.Resources = append([]source.ResourceType{}, s.Resources...)
	out.Namespaces = append([]string{}, s.Namespaces...)
	if s.Errors != nil {
		out.Errors = make(map[string]string, len(s.Errors))
		for k, v := range s.Errors {
			out.Errors[k] = v
		}
	}
	out.Pending = slices.Clone(s.Pending)
	out.errs = nil // backend-only; the snapshot is a copy for clients
	return out
}

// Tracked reports whether a context is tracked: a pane opened on it or it was
// explicitly opened and trusted. Other background fetches follow the same rule.
func (c *Catalog) Tracked(cluster string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	_, ok := c.entries[cluster]
	return ok && !c.closed
}
