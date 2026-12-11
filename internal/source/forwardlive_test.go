package source

import (
	"net"
	"sync/atomic"
	"testing"
	"time"
)

// a tunnel that reads (as the pongs to its pings arrive) stays open; once
// it goes silent, it's closed and reported
func TestWatchReads(t *testing.T) {
	a, b := net.Pipe()
	defer b.Close()
	var silent atomic.Bool
	w := watchReads(a, 200*time.Millisecond, func() { silent.Store(true) })
	go func() {
		buf := make([]byte, 8)
		for {
			if _, err := w.Read(buf); err != nil {
				return
			}
		}
	}()
	// a pong every 50ms for 600ms: three times the dead limit, still open
	for range 12 {
		if _, err := b.Write([]byte("pong")); err != nil {
			t.Fatalf("closed while reading: %v", err)
		}
		time.Sleep(50 * time.Millisecond)
	}
	if silent.Load() {
		t.Fatal("reported silent while reading")
	}
	// silence: closed within the limit and a tick
	deadline := time.Now().Add(time.Second)
	for !silent.Load() && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if !silent.Load() {
		t.Fatal("not reported silent")
	}
	// closed right after it's reported
	for {
		if _, err := b.Write([]byte("late")); err != nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("still open after the silence")
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// closing it stops the watch: no report afterwards
func TestWatchReadsClosed(t *testing.T) {
	a, b := net.Pipe()
	defer b.Close()
	var silent atomic.Bool
	w := watchReads(a, 50*time.Millisecond, func() { silent.Store(true) })
	w.Close()
	time.Sleep(150 * time.Millisecond)
	if silent.Load() {
		t.Error("reported silent after Close")
	}
}
