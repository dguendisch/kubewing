package credentialexec

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"k8s.io/client-go/pkg/apis/clientauthentication"
	"k8s.io/client-go/rest"
	clientcmdapi "k8s.io/client-go/tools/clientcmd/api"
)

var captures = struct {
	sync.Mutex
	byConfig map[[32]byte]*Capture
}{byConfig: map[[32]byte]*Capture{}}

type Capture struct {
	dir, executable string
	// While gcloud waits for an interactive login, every request would run the
	// plugin again (several a second across watches) and fail the same way:
	// requests fail with held instead, until a login, a reconnect or holdUntil.
	mu        sync.Mutex
	held      string
	holdUntil time.Time
	// offered: the login was offered since the plugin last worked.
	offered atomic.Bool
}

// loginHold is how long a gcloud login failure is reused before the plugin
// runs again (a login in an outside terminal recovers by then).
var loginHold = 30 * time.Second

var loginHandler atomic.Pointer[func(cluster, message string)]

// GCloudLoginNeeded reports whether gcloud's diagnostic asks for an
// interactive `gcloud auth login`.
func GCloudLoginNeeded(diagnostic string) bool {
	return strings.Contains(diagnostic, "gcloud auth login")
}

// SetLoginHandler sets what learns of a credential plugin that needs a gcloud
// login: once per cluster connection until the plugin works again or
// ResumeLogins. It runs on its own goroutine; nil stops the notifications.
func SetLoginHandler(f func(cluster, message string)) {
	if f == nil {
		loginHandler.Store(nil)
		return
	}
	loginHandler.Store(&f)
}

// ResumeLogins lets every held plugin run again on the next request, and
// offer a login again if it still needs one: after a login or a reconnect.
func ResumeLogins() {
	captures.Lock()
	defer captures.Unlock()
	for _, c := range captures.byConfig {
		c.mu.Lock()
		c.held = ""
		c.mu.Unlock()
		c.offered.Store(false)
	}
}

func (c *Capture) heldError() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.held != "" && time.Now().After(c.holdUntil) {
		c.held = ""
	}
	return c.held
}

func (c *Capture) hold(cluster, message string) {
	c.mu.Lock()
	c.held, c.holdUntil = message, time.Now().Add(loginHold)
	c.mu.Unlock()
	if c.offered.Swap(true) {
		return
	}
	if h := loginHandler.Load(); h != nil {
		go (*h)(cluster, message)
	}
}

// Configure wraps an already approved invocation. It must never be used before
// kubeconfig trust review. Reusing the wrapper preserves client-go's credential
// cache across reconnects and clients derived from the same configuration.
func Configure(cfg *rest.Config, environ []string) (*Capture, error) {
	if cfg.ExecProvider == nil {
		return nil, nil
	}
	if environ == nil {
		environ = os.Environ()
	}
	// Pass a complete environment through the helper, not overrides layered on
	// this process's environment: a variable absent in a new terminal must stay
	// absent. Keep kubeconfig overrides last, as client-go normally does.
	environ = slices.Clone(environ)
	slices.Sort(environ)
	for _, v := range cfg.ExecProvider.Env {
		environ = append(environ, v.Name+"="+v.Value)
	}
	envJSON, err := json.Marshal(environ)
	if err != nil {
		return nil, err
	}
	var cluster *clientauthentication.Cluster
	if cfg.ExecProvider.ProvideClusterInfo {
		var err error
		cluster, err = rest.ConfigToExecCluster(cfg)
		if err != nil {
			return nil, err
		}
	}
	data, err := json.Marshal(struct {
		Exec        *clientcmdapi.ExecConfig
		Cluster     *clientauthentication.Cluster
		Environment string
	}{cfg.ExecProvider, cluster, string(envJSON)})
	if err != nil {
		return nil, err
	}
	key := sha256.Sum256(data)
	captures.Lock()
	defer captures.Unlock()
	c := captures.byConfig[key]
	if c == nil {
		executable, err := os.Executable()
		if err != nil {
			return nil, err
		}
		dir, err := os.MkdirTemp("", "kubewing-credential-")
		if err != nil {
			return nil, err
		}
		c = &Capture{dir: dir, executable: executable}
		captures.byConfig[key] = c
	}
	e := cfg.ExecProvider.DeepCopy()
	// Environment values travel only in the helper's environment, never argv,
	// diagnostics, the trust review or persistent files. They also isolate the
	// client-go authenticator cache for different terminal credentials.
	e.Env = []clientcmdapi.ExecEnvVar{{Name: helperEnvironment, Value: string(envJSON)}}
	e.Args = append([]string{helperFlag, filepath.Join(c.dir, "error"), e.Command}, e.Args...)
	e.Command = c.executable
	e.PluginPolicy = clientcmdapi.PluginPolicy{PolicyType: clientcmdapi.PluginPolicyAllowlist, Allowlist: []clientcmdapi.AllowlistEntry{{Command: c.executable}}}
	cfg.ExecProvider = e
	return c, nil
}

// Cleanup removes diagnostics when the application has stopped its clients.
func Cleanup() {
	captures.Lock()
	defer captures.Unlock()
	for _, c := range captures.byConfig {
		_ = os.RemoveAll(c.dir)
	}
	clear(captures.byConfig)
}

// Wrap sits outside client-go's authentication transport, so both initial login
// errors and failures to refresh credentials after a 401 reach the caller.
// cluster names the connection to SetLoginHandler.
func (c *Capture) Wrap(base http.RoundTripper, cluster string) http.RoundTripper {
	if c == nil {
		return base
	}
	return &diagnosticTransport{base: base, capture: c, cluster: cluster}
}

type diagnosticTransport struct {
	base    http.RoundTripper
	capture *Capture
	cluster string
}

func (t *diagnosticTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	if held := t.capture.heldError(); held != "" {
		if req != nil && req.Body != nil {
			req.Body.Close()
		}
		return nil, errors.New(held)
	}
	res, err := t.base.RoundTrip(req)
	// Other failures (TLS, connectivity, authorization) must keep their own
	// explanation, even if a previous credential attempt failed.
	failed := err != nil && strings.Contains(err.Error(), "exec: executable "+t.capture.executable+" failed with exit code ")
	if failed || (err == nil && res.StatusCode == http.StatusUnauthorized) {
		f, readErr := os.Open(filepath.Join(t.capture.dir, "error"))
		if readErr == nil {
			b, readErr := io.ReadAll(io.LimitReader(f, diagnosticLimit+4096))
			f.Close()
			if readErr == nil && len(b) > 0 {
				if res != nil {
					res.Body.Close()
				}
				// Only a plugin that just failed: a 401 may find an older diagnostic.
				if failed && GCloudLoginNeeded(string(b)) {
					t.capture.hold(t.cluster, string(b))
				}
				return nil, fmt.Errorf("%s", b)
			}
		}
	}
	if err == nil && res.StatusCode != http.StatusUnauthorized && t.capture.offered.Load() {
		t.capture.offered.Store(false)
	}
	return res, err
}

func (t *diagnosticTransport) WrappedRoundTripper() http.RoundTripper { return t.base }

func (t *diagnosticTransport) CloseIdleConnections() {
	if closer, ok := t.base.(interface{ CloseIdleConnections() }); ok {
		closer.CloseIdleConnections()
	}
}
