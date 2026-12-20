package fetch

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type clock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *clock) now() time.Time      { c.mu.Lock(); defer c.mu.Unlock(); return c.t }
func (c *clock) add(d time.Duration) { c.mu.Lock(); c.t = c.t.Add(d); c.mu.Unlock() }

// settle polls Get until no fetch runs for k.
func settle[K comparable, T any](t *testing.T, c *Cache[K, T], k K) State[T] {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		c.mu.Lock()
		e := c.entries[k]
		running := e != nil && e.running
		c.mu.Unlock()
		if !running {
			c.mu.Lock()
			defer c.mu.Unlock()
			return e.st
		}
		time.Sleep(time.Millisecond)
	}
	t.Fatal("fetch did not finish")
	return State[T]{}
}

func TestGetFetchesOnceAndServesUntilStale(t *testing.T) {
	clk := &clock{t: time.Unix(0, 0)}
	var calls atomic.Int32
	release := make(chan struct{})
	c := New(func(ctx context.Context, k string) (int, error) {
		calls.Add(1)
		<-release
		return len(k), nil
	}, Options{TTL: time.Minute, Now: clk.now})
	defer c.Close()

	if st := c.Get("abc"); !st.Loading {
		t.Fatalf("first Get: %+v, want loading", st)
	}
	// single flight: asking again while it runs starts nothing
	c.Get("abc")
	close(release)
	if st := settle(t, c, "abc"); st.Value != 3 || st.Err != nil {
		t.Fatalf("settled: %+v", st)
	}
	if st := c.Get("abc"); st.Loading || st.Value != 3 {
		t.Fatalf("fresh Get: %+v", st)
	}
	if n := calls.Load(); n != 1 {
		t.Fatalf("calls = %d, want 1", n)
	}
	// stale: the old value is served while it refetches
	clk.add(time.Minute)
	if st := c.Get("abc"); st.Loading || st.Value != 3 {
		t.Fatalf("stale Get: %+v", st)
	}
	settle(t, c, "abc")
	if n := calls.Load(); n != 2 {
		t.Fatalf("calls = %d, want 2", n)
	}
}

func TestErrorKeepsLastValueAndWaitsForTTL(t *testing.T) {
	clk := &clock{t: time.Unix(0, 0)}
	var fail atomic.Bool
	var calls atomic.Int32
	c := New(func(ctx context.Context, k string) (string, error) {
		calls.Add(1)
		if fail.Load() {
			return "", errors.New("forbidden")
		}
		return "v", nil
	}, Options{TTL: time.Minute, Now: clk.now})
	defer c.Close()
	c.Get("k")
	settle(t, c, "k")
	fail.Store(true)
	clk.add(time.Minute)
	c.Get("k")
	st := settle(t, c, "k")
	if st.Value != "v" || st.Err == nil {
		t.Fatalf("after error: %+v", st)
	}
	// not retried on every poll
	c.Get("k")
	c.Get("k")
	settle(t, c, "k")
	if n := calls.Load(); n != 2 {
		t.Fatalf("calls = %d, want 2", n)
	}
}

func TestFirstErrorIsNotLoading(t *testing.T) {
	c := New(func(ctx context.Context, k string) (int, error) { return 0, errors.New("nope") }, Options{})
	defer c.Close()
	c.Get("k")
	settle(t, c, "k")
	if st := c.Get("k"); st.Loading || st.Err == nil {
		t.Fatalf("%+v", st)
	}
}

func TestTrimDropsLeastRecentlyAsked(t *testing.T) {
	clk := &clock{t: time.Unix(0, 0)}
	c := New(func(ctx context.Context, k int) (int, error) { return k, nil }, Options{Max: 2, Now: clk.now})
	defer c.Close()
	for _, k := range []int{1, 2} {
		c.Get(k)
		settle(t, c, k)
		clk.add(time.Second)
	}
	c.Get(1) // 2 is now the least recently asked
	clk.add(time.Second)
	c.Get(3)
	settle(t, c, 3)
	c.mu.Lock()
	_, has1 := c.entries[1]
	_, has2 := c.entries[2]
	c.mu.Unlock()
	if !has1 || has2 {
		t.Fatalf("kept 1=%v 2=%v, want 1 only", has1, has2)
	}
}

func TestCloseCancelsAndStops(t *testing.T) {
	started := make(chan struct{})
	c := New(func(ctx context.Context, k string) (int, error) {
		close(started)
		<-ctx.Done()
		return 0, ctx.Err()
	}, Options{})
	c.Get("k")
	<-started
	c.Close()
	if st := c.Get("other"); st.Loading || st.At != (time.Time{}) {
		t.Fatalf("after close: %+v", st)
	}
}
