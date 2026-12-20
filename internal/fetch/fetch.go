// Package fetch runs keyed background fetches for completion: what a key
// last returned is served at once, never blocking the caller, and a fetch
// starts when nothing is known yet or what is known is older than the TTL.
// Callers poll while Loading, as for the catalog.
//
// One fetch per key at a time (single flight), bounded by a timeout; the
// least recently asked keys are dropped beyond a maximum. Pure of I/O
// itself: the fetch function does it.
package fetch

import (
	"context"
	"sync"
	"time"
)

// State is what is known of a key.
type State[T any] struct {
	Value T
	// Err is the last fetch's error; Value is the last good one (zero if none).
	Err error
	// Loading is true while a fetch runs and nothing newer is known.
	Loading bool
	// At is when the last fetch ended (zero: none has yet).
	At time.Time
}

// Options configure a cache.
type Options struct {
	// TTL after which a key is fetched again when asked for. Default 30s.
	TTL time.Duration
	// Timeout of one fetch. Default 20s.
	Timeout time.Duration
	// Max keys kept. Default 64.
	Max int
	Now func() time.Time
}

// Cache fetches values by key in the background.
type Cache[K comparable, T any] struct {
	fetch func(context.Context, K) (T, error)
	opts  Options

	mu      sync.Mutex
	entries map[K]*entry[T]
	closed  bool
	ctx     context.Context
	cancel  context.CancelFunc
	wg      sync.WaitGroup
}

type entry[T any] struct {
	st      State[T]
	running bool
	used    time.Time
}

// New creates a cache around fetch.
func New[K comparable, T any](fetch func(context.Context, K) (T, error), opts Options) *Cache[K, T] {
	if opts.TTL <= 0 {
		opts.TTL = 30 * time.Second
	}
	if opts.Timeout <= 0 {
		opts.Timeout = 20 * time.Second
	}
	if opts.Max <= 0 {
		opts.Max = 64
	}
	if opts.Now == nil {
		opts.Now = time.Now
	}
	ctx, cancel := context.WithCancel(context.Background())
	return &Cache[K, T]{fetch: fetch, opts: opts, entries: map[K]*entry[T]{}, ctx: ctx, cancel: cancel}
}

// Get returns what is known of k, starting a fetch if nothing is or it is stale.
func (c *Cache[K, T]) Get(k K) State[T] {
	c.mu.Lock()
	defer c.mu.Unlock()
	now := c.opts.Now()
	e, ok := c.entries[k]
	if !ok {
		if c.closed {
			return State[T]{}
		}
		e = &entry[T]{}
		c.entries[k] = e
		c.trim(k)
	}
	e.used = now
	stale := e.st.At.IsZero() || now.Sub(e.st.At) >= c.opts.TTL
	if stale && !e.running && !c.closed {
		c.start(k, e)
	}
	st := e.st
	st.Loading = e.running && e.st.At.IsZero() && e.st.Err == nil
	return st
}

// Forget drops k: the next Get fetches anew (after a change the caller knows of).
func (c *Cache[K, T]) Forget(k K) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if e, ok := c.entries[k]; ok && !e.running {
		delete(c.entries, k)
	}
}

// Close stops running fetches and waits for them; Get returns nothing afterwards.
func (c *Cache[K, T]) Close() {
	c.mu.Lock()
	c.closed = true
	c.mu.Unlock()
	c.cancel()
	c.wg.Wait()
}

// start runs a fetch for e (c.mu held).
func (c *Cache[K, T]) start(k K, e *entry[T]) {
	e.running = true
	c.wg.Add(1)
	go func() {
		defer c.wg.Done()
		ctx, cancel := context.WithTimeout(c.ctx, c.opts.Timeout)
		v, err := c.fetch(ctx, k)
		cancel()
		c.mu.Lock()
		defer c.mu.Unlock()
		e.running = false
		if err != nil {
			// the last good value stays; tried again after the TTL, not on the next poll
			// (a forbidden list stays forbidden for a while)
			e.st.Err, e.st.At = err, c.opts.Now()
			return
		}
		e.st = State[T]{Value: v, At: c.opts.Now()}
	}()
}

// trim drops the least recently asked keys beyond Max, never keep (c.mu held).
func (c *Cache[K, T]) trim(keep K) {
	for len(c.entries) > c.opts.Max {
		var oldest K
		var at time.Time
		found := false
		for k, e := range c.entries {
			if k == keep || e.running {
				continue
			}
			if !found || e.used.Before(at) {
				oldest, at, found = k, e.used, true
			}
		}
		if !found {
			return
		}
		delete(c.entries, oldest)
	}
}
