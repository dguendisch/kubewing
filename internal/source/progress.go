package source

import (
	"context"
	"net/http"
	"net/url"
	"path/filepath"
	"strings"
	"sync"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"
	utilnet "k8s.io/apimachinery/pkg/util/net"
	"k8s.io/client-go/discovery"
	"k8s.io/client-go/rest"
	clientcmdapi "k8s.io/client-go/tools/clientcmd/api"
)

// ConnectStep is what a new connection is busy with.
type ConnectStep string

const (
	// StepLogin: the credential plugin runs (it may wait for a browser login).
	StepLogin ConnectStep = "login"
	// StepConnect: no answer from the API server yet.
	StepConnect ConnectStep = "connect"
	// StepLoad: the API server answers; what's asked of it is on its way.
	StepLoad ConnectStep = "load"
)

// ConnectProgress is how far a context's connection got.
type ConnectProgress struct {
	Step ConnectStep `json:"step"`
	// Plugin names the credential plugin ("kubectl-gardenlogin"); empty
	// without one: there's no login step then.
	Plugin string `json:"plugin,omitempty"`
	// Host is the API server's.
	Host string `json:"host,omitempty"`
	// LoginMs and ConnectMs are how long the step has been running, or took.
	LoginMs   int64 `json:"loginMs,omitempty"`
	ConnectMs int64 `json:"connectMs,omitempty"`
	// Groups of GroupsTotal API group versions were fetched. Both are 0 when
	// the server sends all of them in one answer (aggregated discovery).
	Groups      int `json:"groups,omitempty"`
	GroupsTotal int `json:"groupsTotal,omitempty"`
	// ReceivedBytes on the connection so far.
	ReceivedBytes int64 `json:"receivedBytes,omitempty"`
}

// cachedLogin: a login step shorter than this used cached credentials.
const cachedLogin = 100 * time.Millisecond

// connectProgress tracks one connection; its zero value is ready to use.
type connectProgress struct {
	plugin, host string

	mu sync.Mutex
	// logins: requests waiting for credentials, since when
	logins     int
	loginSince time.Time
	loginTook  time.Duration
	// requests on their way before the first answer, since when
	requests     int
	connectSince time.Time
	connectTook  time.Duration
	connected    bool

	groups, groupsTotal int
}

func newConnectProgress(cfg *rest.Config) *connectProgress {
	p := &connectProgress{plugin: pluginName(cfg.ExecProvider)}
	if u, err := url.Parse(cfg.Host); err == nil {
		p.host = u.Hostname()
	}
	return p
}

// pluginName is the credential plugin as a user knows it; kubectl's own
// plugins by their subcommand ("kubectl oidc-login").
func pluginName(e *clientcmdapi.ExecConfig) string {
	if e == nil {
		return ""
	}
	name := filepath.Base(e.Command)
	if name == "kubectl" && len(e.Args) > 0 && !strings.HasPrefix(e.Args[0], "-") {
		name += " " + e.Args[0]
	}
	return name
}

func (p *connectProgress) snapshot(received int64) *ConnectProgress {
	p.mu.Lock()
	defer p.mu.Unlock()
	s := &ConnectProgress{Step: StepLoad, Plugin: p.plugin, Host: p.host, Groups: p.groups, GroupsTotal: p.groupsTotal, ReceivedBytes: received}
	login, connect := p.loginTook, p.connectTook
	running := time.Duration(0)
	if p.logins > 0 {
		running = time.Since(p.loginSince)
		login = max(login, running)
	}
	switch {
	// every request passes the login step: once connected, only a real one counts
	case p.logins > 0 && (!p.connected || running >= cachedLogin):
		s.Step = StepLogin
	case !p.connected:
		s.Step = StepConnect
		if p.requests > 0 {
			connect = time.Since(p.connectSince)
		}
	}
	s.LoginMs, s.ConnectMs = login.Milliseconds(), connect.Milliseconds()
	return s
}

// wrap puts the tracking around the authentication client-go adds: the time
// between the two transports is the credential plugin's. Only the client
// made from the returned config is tracked, not others derived from cfg.
func (p *connectProgress) wrap(cfg *rest.Config) *rest.Config {
	cfg = rest.CopyConfig(cfg)
	cfg.Wrap(func(rt http.RoundTripper) http.RoundTripper { return &requestTransport{base: rt, p: p} })
	return cfg
}

func (p *connectProgress) wrapLogin(rt http.RoundTripper) http.RoundTripper {
	if p.plugin == "" {
		return rt
	}
	return &loginTransport{base: rt, p: p}
}

// login is one request's stay in the login step.
type login struct {
	p  *connectProgress
	in bool // p.mu
}

type loginKey struct{}

func (l *login) set(in bool) {
	if l == nil {
		return
	}
	p := l.p
	p.mu.Lock()
	defer p.mu.Unlock()
	if l.in == in {
		return
	}
	l.in = in
	if in {
		if p.logins++; p.logins == 1 {
			p.loginSince = time.Now()
		}
		return
	}
	if p.logins--; p.logins == 0 {
		p.loginTook = max(p.loginTook, time.Since(p.loginSince))
	}
}

// loginTransport sits outside authentication: a request starts in the login step.
type loginTransport struct {
	base http.RoundTripper
	p    *connectProgress
}

func (t *loginTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	l := &login{p: t.p}
	l.set(true)
	defer l.set(false) // the plugin failed: it never got to requestTransport
	return t.base.RoundTrip(req.WithContext(context.WithValue(req.Context(), loginKey{}, l)))
}

func (t *loginTransport) WrappedRoundTripper() http.RoundTripper { return t.base }

func (t *loginTransport) CloseIdleConnections() { utilnet.CloseIdleConnectionsFor(t.base) }

// requestTransport sits inside authentication: the request has its credentials.
type requestTransport struct {
	base http.RoundTripper
	p    *connectProgress
}

func (t *requestTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	l, _ := req.Context().Value(loginKey{}).(*login)
	l.set(false)
	t.p.sent()
	res, err := t.base.RoundTrip(req)
	t.p.answered(err == nil)
	if err == nil && res.StatusCode == http.StatusUnauthorized {
		l.set(true) // client-go runs the plugin again before it returns
	}
	return res, err
}

func (t *requestTransport) WrappedRoundTripper() http.RoundTripper { return t.base }

func (t *requestTransport) CloseIdleConnections() { utilnet.CloseIdleConnectionsFor(t.base) }

func (p *connectProgress) sent() {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.requests++; p.requests == 1 && !p.connected {
		p.connectSince = time.Now()
	}
}

func (p *connectProgress) answered(ok bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.requests--
	if ok && !p.connected {
		p.connected, p.connectTook = true, time.Since(p.connectSince)
	}
}

// progressDiscovery counts the API groups fetched one by one, from servers
// without aggregated discovery (before Kubernetes 1.27).
type progressDiscovery struct {
	*discovery.DiscoveryClient
	p *connectProgress
}

func (d *progressDiscovery) GroupsAndMaybeResourcesWithContext(ctx context.Context) (*metav1.APIGroupList, map[schema.GroupVersion]*metav1.APIResourceList, map[schema.GroupVersion]error, error) {
	d.p.setGroups(0)
	groups, resources, failed, err := d.DiscoveryClient.GroupsAndMaybeResourcesWithContext(ctx)
	if err == nil && resources == nil {
		n := 0
		for _, g := range groups.Groups {
			n += len(g.Versions)
		}
		d.p.setGroups(n)
	}
	return groups, resources, failed, err
}

func (d *progressDiscovery) ServerResourcesForGroupVersionWithContext(ctx context.Context, gv string) (*metav1.APIResourceList, error) {
	defer d.p.groupDone()
	return d.DiscoveryClient.ServerResourcesForGroupVersionWithContext(ctx, gv)
}

func (p *connectProgress) setGroups(total int) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.groups, p.groupsTotal = 0, total
}

func (p *connectProgress) groupDone() {
	p.mu.Lock()
	defer p.mu.Unlock()
	// a single group fetched again later (it had failed) isn't progress
	if p.groups < p.groupsTotal {
		p.groups++
	}
}

// ConnectProgress is how far the context's connection got; nil without one
// (it never connects).
func (o *ClusterOpener) ConnectProgress(cluster string) *ConnectProgress {
	c := o.existing(cluster)
	if c == nil || c.progress == nil {
		return nil
	}
	var received int64
	if s := c.traffic.snapshot(); s != nil {
		received = s.ReceivedBytes
	}
	return c.progress.snapshot(received)
}
