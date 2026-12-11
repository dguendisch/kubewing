package source

import (
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"k8s.io/apimachinery/pkg/util/httpstream"
	httpstreamspdy "k8s.io/apimachinery/pkg/util/httpstream/spdy"
	constants "k8s.io/apimachinery/pkg/util/portforward"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/portforward"
	"k8s.io/client-go/transport/websocket"
)

// forwardDeadAfter: a forward's tunnel that read nothing for this long is
// closed as lost. Its SPDY connection pings every portforward.PingPeriod and
// the kubelet answers each, so a healthy tunnel, even an idle one, reads at
// least that often; client-go itself never times a ping out, so a dead
// network (sleep, a dropped VPN) would otherwise go unnoticed until TCP gives up.
const forwardDeadAfter = 3 * portforward.PingPeriod

// liveTunnelDialer is client-go's SPDY-over-WebSocket dialer
// (portforward.NewSPDYOverWebsocketDialer) with the tunnel watched for
// reads: one silent for forwardDeadAfter is closed, which ends the forward
// as client-go ends one whose connection closed (ErrLostConnectionToPod).
type liveTunnelDialer struct {
	url       *url.URL
	transport http.RoundTripper
	holder    websocket.ConnectionHolder
	// silent is set once the watch closed the tunnel.
	silent atomic.Bool
}

func newLiveTunnelDialer(u *url.URL, config *rest.Config) (*liveTunnelDialer, error) {
	transport, holder, err := websocket.RoundTripperFor(config)
	if err != nil {
		return nil, err
	}
	return &liveTunnelDialer{url: u, transport: transport, holder: holder}, nil
}

// Dial implements httpstream.Dialer.
func (d *liveTunnelDialer) Dial(protocols ...string) (httpstream.Connection, string, error) {
	req, err := http.NewRequest("GET", d.url.String(), nil) // WebSockets need GET (RFC 6455 4.1)
	if err != nil {
		return nil, "", err
	}
	tunneling := make([]string, len(protocols))
	for i, p := range protocols {
		tunneling[i] = constants.WebsocketsSPDYTunnelingPrefix + p
	}
	conn, err := websocket.Negotiate(d.transport, d.holder, req, tunneling...)
	if err != nil {
		return nil, "", err
	}
	if conn == nil {
		return nil, "", errors.New("negotiated websocket connection is nil")
	}
	protocol := strings.TrimPrefix(conn.Subprotocol(), constants.WebsocketsSPDYTunnelingPrefix)
	live := watchReads(portforward.NewTunnelingConnection("client", conn), forwardDeadAfter, func() { d.silent.Store(true) })
	spdyConn, err := httpstreamspdy.NewClientConnectionWithPings(live, portforward.PingPeriod)
	if err != nil {
		live.Close()
		return nil, "", err
	}
	return spdyConn, protocol, nil
}

// lostErr is why a forward through this dialer ended: the silence, if the
// watch closed it, else err (client-go's own).
func (d *liveTunnelDialer) lostErr(err error) error {
	if err != nil && d.silent.Load() {
		return fmt.Errorf("lost connection to pod: no response for %s", forwardDeadAfter)
	}
	return err
}

// readWatch closes its connection once no Read has returned for deadAfter.
type readWatch struct {
	net.Conn
	start     time.Time
	last      atomic.Int64 // time.Since(start) of the last Read's return (monotonic)
	closeOnce sync.Once
	closed    chan struct{}
}

func watchReads(c net.Conn, deadAfter time.Duration, onSilent func()) net.Conn {
	w := &readWatch{Conn: c, start: time.Now(), closed: make(chan struct{})}
	go func() {
		t := time.NewTicker(deadAfter / 4)
		defer t.Stop()
		for {
			select {
			case <-w.closed:
				return
			case <-t.C:
				if time.Since(w.start)-time.Duration(w.last.Load()) > deadAfter {
					onSilent()
					w.Close()
					return
				}
			}
		}
	}()
	return w
}

func (w *readWatch) Read(b []byte) (int, error) {
	n, err := w.Conn.Read(b)
	w.last.Store(int64(time.Since(w.start)))
	return n, err
}

func (w *readWatch) Close() error {
	w.closeOnce.Do(func() { close(w.closed) })
	return w.Conn.Close()
}
