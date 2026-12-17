package source

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/pem"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"k8s.io/client-go/rest"
)

func compressedTraffic(t *testing.T, payload string) []byte {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	if _, err := gz.Write([]byte(payload)); err != nil {
		t.Fatal(err)
	}
	if err := gz.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

// Exact stream sizes, including HTTP headers, counted before gzip expands the
// response. Even a GET with no body must have nonzero sent bytes.
func TestConnectionTrafficHTTP(t *testing.T) {
	payload := strings.Repeat("an object with repetitive fields\n", 10000)
	compressed := compressedTraffic(t, payload)
	wire := fmt.Sprintf("HTTP/1.1 200 OK\r\nContent-Encoding: gzip\r\nContent-Length: %d\r\nConnection: close\r\nX-Test: counted header\r\n\r\n", len(compressed)) + string(compressed)
	client, server := net.Pipe()
	defer client.Close()
	defer server.Close()
	type result struct {
		request string
		err     error
	}
	done := make(chan result, 1)
	go func() {
		defer server.Close()
		r := bufio.NewReader(server)
		var request strings.Builder
		for {
			line, err := r.ReadString('\n')
			request.WriteString(line)
			if err != nil {
				done <- result{err: err}
				return
			}
			if line == "\r\n" {
				break
			}
		}
		_, err := io.WriteString(server, wire)
		done <- result{request: request.String(), err: err}
	}()
	c, err := newCluster("", "test", &rest.Config{Host: "http://example.test", Timeout: 5 * time.Second, Proxy: http.ProxyURL(nil),
		Dial: func(ctx context.Context, network, address string) (net.Conn, error) {
			if network != "tcp" || address != "example.test:80" {
				t.Errorf("dial = %s %s", network, address)
			}
			return client, nil
		},
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer c.http.CloseIdleConnections()
	initial := c.traffic.snapshot()
	if initial.ReceivedBytes != 0 || initial.ReceivedUncompressedBytes != 0 || initial.SentBytes != 0 || initial.LastReceivedAt != "" || initial.StartedAt == "" {
		t.Fatalf("initial = %+v", initial)
	}
	res, err := c.http.Get("http://example.test/api/v1/pods?watch=true")
	if err != nil {
		t.Fatal(err)
	}
	body, err := io.ReadAll(res.Body)
	res.Body.Close()
	if err != nil || string(body) != payload || !res.Uncompressed {
		t.Fatalf("decoded %d bytes, uncompressed %v, error %v", len(body), res.Uncompressed, err)
	}
	got := <-done
	if got.err != nil {
		t.Fatal(got.err)
	}
	if !strings.HasPrefix(got.request, "GET /api/v1/pods?watch=true HTTP/1.1\r\n") {
		t.Fatalf("request = %q", got.request)
	}
	final := c.traffic.snapshot()
	if final.SentBytes != int64(len(got.request)) || final.SentBytes == 0 || final.ReceivedBytes != int64(len(wire)) {
		t.Fatalf("stats = %+v; request %d, response %d", final, len(got.request), len(wire))
	}
	if final.ReceivedUncompressedBytes != int64(len(payload)) {
		t.Fatalf("stats = %+v; uncompressed body %d", final, len(payload))
	}
	if final.LastReceivedAt == "" || final.StartedAt != initial.StartedAt || initial.ReceivedBytes != 0 {
		t.Fatalf("snapshots: initial %+v, final %+v", initial, final)
	}
}

// Real TLS and HTTP/2, with the connection reused: counters include handshake
// and protocol bytes, with decompressed bodies counted separately.
func TestConnectionTrafficTLS(t *testing.T) {
	payload := strings.Repeat("large compressible API object\n", 20000)
	compressed := compressedTraffic(t, payload)
	var connections atomic.Int32
	srv := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.ProtoMajor != 2 {
			t.Errorf("protocol = %s, want HTTP/2", r.Proto)
		}
		w.Header().Set("Content-Encoding", "gzip")
		w.Header().Set("Content-Length", fmt.Sprint(len(compressed)))
		w.Write(compressed)
	}))
	srv.EnableHTTP2 = true
	srv.Config.ConnState = func(_ net.Conn, state http.ConnState) {
		if state == http.StateNew {
			connections.Add(1)
		}
	}
	srv.StartTLS()
	defer srv.Close()
	cfg := &rest.Config{Host: srv.URL, Timeout: 5 * time.Second, Proxy: http.ProxyURL(nil), TLSClientConfig: rest.TLSClientConfig{
		CAData: pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: srv.Certificate().Raw}),
	}}
	c, err := newCluster("", "tls", cfg, nil)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Dial != nil {
		t.Fatal("changed the caller's config")
	}
	defer c.http.CloseIdleConnections()
	previous := c.traffic.snapshot()
	for range 2 {
		res, err := c.http.Get(srv.URL + "/api/v1/pods")
		if err != nil {
			t.Fatal(err)
		}
		body, err := io.ReadAll(res.Body)
		res.Body.Close()
		if err != nil || string(body) != payload {
			t.Fatalf("decoded %d bytes, error %v", len(body), err)
		}
		next := c.traffic.snapshot()
		if next.SentBytes <= previous.SentBytes || next.ReceivedBytes <= previous.ReceivedBytes+int64(len(compressed)) || next.ReceivedBytes >= int64(len(payload)) {
			t.Fatalf("previous %+v, next %+v, compressed %d, decompressed %d", previous, next, len(compressed), len(payload))
		}
		if next.ReceivedUncompressedBytes != previous.ReceivedUncompressedBytes+int64(len(payload)) {
			t.Fatalf("previous %+v, next %+v, decompressed %d", previous, next, len(payload))
		}
		previous = next
	}
	if connections.Load() != 1 {
		t.Fatalf("connections = %d; expected pooled HTTP/2", connections.Load())
	}
}

// A long-running response updates while still open, counting only consumed
// body bytes even when more bytes have already arrived on the socket.
func TestConnectionTrafficStreamingBody(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, "first event\nsecond event\n")
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	}))
	defer srv.Close()
	c, err := newCluster("", "stream", &rest.Config{Host: srv.URL, Timeout: 5 * time.Second, Proxy: http.ProxyURL(nil)}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer c.http.CloseIdleConnections()
	res, err := c.http.Get(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if got := c.traffic.snapshot(); got.ReceivedUncompressedBytes != 0 {
		t.Fatalf("unread body counted: %+v", got)
	}
	if _, err := io.ReadFull(res.Body, make([]byte, len("first event\n"))); err != nil {
		t.Fatal(err)
	}
	before := c.traffic.snapshot()
	if before.ReceivedUncompressedBytes != int64(len("first event\n")) || before.ReceivedBytes <= before.ReceivedUncompressedBytes {
		t.Fatalf("stream stats = %+v", before)
	}
	res.Body.Close()
	if got := c.traffic.snapshot(); got.ReceivedUncompressedBytes != before.ReceivedUncompressedBytes || got.LastReceivedAt != before.LastReceivedAt {
		t.Fatalf("closing body changed receive stats: before %+v, after %+v", before, got)
	}
}

// Partial I/O can return bytes AND an error; only successful bytes count.
type partialTrafficConn struct{ net.Conn }

func (partialTrafficConn) Read(p []byte) (int, error)  { return copy(p, "abcd"), io.EOF }
func (partialTrafficConn) Write(p []byte) (int, error) { return min(3, len(p)), io.ErrShortWrite }

func TestConnectionTrafficConcurrentPartialIO(t *testing.T) {
	counts := newTraffic("https://user:password@example.test/prefix?token=secret#secret")
	var wg sync.WaitGroup
	for range 20 {
		wg.Go(func() {
			c := &trafficConn{Conn: partialTrafficConn{}, traffic: counts}
			c.Read(make([]byte, 8))
			c.Write([]byte("abcdef"))
			b := &trafficBody{ReadCloser: io.NopCloser(partialTrafficConn{}), traffic: counts}
			b.Read(make([]byte, 8))
			counts.snapshot()
		})
	}
	wg.Wait()
	final := counts.snapshot()
	if final.ReceivedBytes != 80 || final.ReceivedUncompressedBytes != 80 || final.SentBytes != 60 || final.Server != "https://example.test/prefix" {
		t.Fatalf("stats = %+v", final)
	}
	c := &trafficConn{Conn: partialTrafficConn{}, traffic: counts}
	c.Read(nil)
	c.Write(nil)
	b := &trafficBody{ReadCloser: io.NopCloser(partialTrafficConn{}), traffic: counts}
	b.Read(nil)
	if *counts.snapshot() != *final {
		t.Fatal("zero-byte I/O changed the stats")
	}
}

func TestConnectionTrafficFailedDial(t *testing.T) {
	counts := newTraffic("https://example.test")
	dial := counts.dialer(func(ctx context.Context, network, address string) (net.Conn, error) { return nil, ctx.Err() })
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if c, err := dial(ctx, "tcp", "example.test:443"); c != nil || err != context.Canceled {
		t.Fatalf("dial = %v, %v", c, err)
	}
	if s := counts.snapshot(); s.ReceivedBytes != 0 || s.SentBytes != 0 || s.LastReceivedAt != "" {
		t.Fatalf("stats = %+v", s)
	}
}

func TestConnectionStatsAliasesAndReconnect(t *testing.T) {
	o := NewClusterOpener()
	if o.ConnectionStats("unknown") != nil || len(o.clusters) != 0 {
		t.Fatal("stats created a connection")
	}
	c := &Cluster{Context: "dev", traffic: newTraffic("https://old.example.test")}
	c.traffic.stats.ReceivedBytes = 42
	c.traffic.stats.ReceivedUncompressedBytes = 100
	o.clusters[""] = c
	if *o.ConnectionStats("dev") != *o.ConnectionStats("") {
		t.Fatal("aliases did not share counters")
	}
	o.Reconnect("dev")
	if o.ConnectionStats("dev") != nil || o.ConnectionStats("") != nil {
		t.Fatal("reconnect kept old stats")
	}
	o.clusters["dev"] = &Cluster{Context: "dev", traffic: newTraffic("https://new.example.test")}
	if s := o.ConnectionStats("dev"); s.ReceivedBytes != 0 || s.ReceivedUncompressedBytes != 0 || s.Server != "https://new.example.test" {
		t.Fatalf("new stats = %+v", s)
	}
}
