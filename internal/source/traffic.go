package source

import (
	"context"
	"io"
	"net"
	"net/http"
	"net/url"
	"sync"
	"time"

	utilnet "k8s.io/apimachinery/pkg/util/net"
)

// ConnectionStats counts TCP stream bytes on a context's API connections,
// below TLS and decompression: headers, compressed bodies and TLS records.
// ReceivedUncompressedBytes separately counts response bodies after decompression.
// Kernel-level TCP/IP headers, ACKs and retransmissions aren't observable here.
// Separate streaming dialers (exec and port-forwards) aren't counted.
type ConnectionStats struct {
	Server                    string `json:"server"`
	StartedAt                 string `json:"startedAt"`
	ReceivedBytes             int64  `json:"receivedBytes"`
	ReceivedUncompressedBytes int64  `json:"receivedUncompressedBytes"`
	SentBytes                 int64  `json:"sentBytes"`
	LastReceivedAt            string `json:"lastReceivedAt,omitempty"`
}

type traffic struct {
	mu    sync.Mutex
	stats ConnectionStats
}

func newTraffic(server string) *traffic {
	// A kubeconfig URL can contain credentials; only show its destination.
	if u, err := url.Parse(server); err == nil {
		u.User, u.RawQuery, u.Fragment = nil, "", ""
		server = u.String()
	} else {
		server = ""
	}
	return &traffic{stats: ConnectionStats{Server: server, StartedAt: time.Now().UTC().Format(time.RFC3339Nano)}}
}

func (t *traffic) snapshot() *ConnectionStats {
	if t == nil {
		return nil
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	s := t.stats
	return &s
}

type dialContext func(context.Context, string, string) (net.Conn, error)

func (t *traffic) dialer(dial dialContext) dialContext {
	if dial == nil {
		dial = (&net.Dialer{Timeout: 30 * time.Second, KeepAlive: 30 * time.Second}).DialContext
	}
	return func(ctx context.Context, network, address string) (net.Conn, error) {
		c, err := dial(ctx, network, address)
		if err != nil {
			return nil, err
		}
		return &trafficConn{Conn: c, traffic: t}, nil
	}
}

// Embed only net.Conn: exposing ReaderFrom/WriterTo would let io.Copy bypass
// the counters. Deadlines, cancellation through Close and addresses delegate.
type trafficConn struct {
	net.Conn
	traffic *traffic
}

func (c *trafficConn) Read(p []byte) (int, error) {
	n, err := c.Conn.Read(p)
	if n > 0 {
		c.traffic.mu.Lock()
		c.traffic.stats.ReceivedBytes += int64(n)
		c.traffic.stats.LastReceivedAt = time.Now().UTC().Format(time.RFC3339Nano)
		c.traffic.mu.Unlock()
	}
	return n, err
}

func (c *trafficConn) Write(p []byte) (int, error) {
	n, err := c.Conn.Write(p)
	if n > 0 {
		c.traffic.mu.Lock()
		c.traffic.stats.SentBytes += int64(n)
		c.traffic.mu.Unlock()
	}
	return n, err
}

// The HTTP transport has already removed framing and applied decompression.
// Count as callers read, so watches and log tails update without buffering.
type trafficTransport struct {
	base    http.RoundTripper
	traffic *traffic
}

func (t *trafficTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	res, err := t.base.RoundTrip(req)
	if err == nil && res != nil && res.Body != nil {
		res.Body = &trafficBody{ReadCloser: res.Body, traffic: t.traffic}
	}
	return res, err
}

func (t *trafficTransport) WrappedRoundTripper() http.RoundTripper { return t.base }

func (t *trafficTransport) CloseIdleConnections() { utilnet.CloseIdleConnectionsFor(t.base) }

type trafficBody struct {
	io.ReadCloser
	traffic *traffic
}

func (b *trafficBody) Read(p []byte) (int, error) {
	n, err := b.ReadCloser.Read(p)
	if n > 0 {
		b.traffic.mu.Lock()
		b.traffic.stats.ReceivedUncompressedBytes += int64(n)
		b.traffic.mu.Unlock()
	}
	return n, err
}

// ConnectionStats observes only an existing client: opening a status pop-up
// must never connect or trigger an exec-plugin login. Aliases share counters.
func (o *ClusterOpener) ConnectionStats(cluster string) *ConnectionStats {
	o.mu.Lock()
	defer o.mu.Unlock()
	if c := o.clusters[cluster]; c != nil {
		return c.traffic.snapshot()
	}
	for _, c := range o.clusters {
		if c.is(cluster) {
			return c.traffic.snapshot()
		}
	}
	return nil
}
