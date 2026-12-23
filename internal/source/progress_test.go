package source

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	clientcmdapi "k8s.io/client-go/tools/clientcmd/api"
)

func waitProgress(t *testing.T, c *Cluster, what string, cond func(*ConnectProgress) bool) *ConnectProgress {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for {
		p := c.progress.snapshot(0)
		if cond(p) {
			return p
		}
		if time.Now().After(deadline) {
			t.Fatalf("never reached %s: %+v", what, p)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

// Every step of a first discovery, each held until it was seen: the plugin
// runs, the server hasn't answered, API groups arrive one by one.
func TestConnectProgressSteps(t *testing.T) {
	trustStoreForTest(t, "")
	answer, group := make(chan struct{}), make(chan struct{})
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api":
			<-answer
			fmt.Fprint(w, `{"kind":"APIVersions","versions":["v1"]}`)
		case "/apis":
			fmt.Fprint(w, `{"kind":"APIGroupList","groups":[{"name":"apps","versions":[{"groupVersion":"apps/v1","version":"v1"}],"preferredVersion":{"groupVersion":"apps/v1","version":"v1"}}]}`)
		case "/api/v1":
			fmt.Fprint(w, `{"kind":"APIResourceList","groupVersion":"v1","resources":[{"name":"pods","kind":"Pod","namespaced":true,"verbs":["list","watch"]}]}`)
		case "/apis/apps/v1":
			<-group
			fmt.Fprint(w, `{"kind":"APIResourceList","groupVersion":"apps/v1","resources":[{"name":"deployments","kind":"Deployment","namespaced":true,"verbs":["list","watch"]}]}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	loggedIn := filepath.Join(t.TempDir(), "logged-in")
	_, c := credentialCluster(t, srv.URL, `while [ ! -f "$1" ]; do sleep 0.05; done
printf '%s' '{"apiVersion":"client.authentication.k8s.io/v1","kind":"ExecCredential","status":{"token":"test-credential"}}'
`, loggedIn)
	if p := c.progress.snapshot(0); p.Step != StepConnect || p.Plugin != "gke-gcloud-auth-plugin" || p.Host != "127.0.0.1" {
		t.Fatalf("before any request: %+v", p)
	}
	type result struct {
		types []ResourceType
		err   error
	}
	done := make(chan result, 1)
	go func() {
		types, err := c.ResourceTypes(context.Background(), false)
		done <- result{types, err}
	}()
	waitProgress(t, c, "a running login", func(p *ConnectProgress) bool { return p.Step == StepLogin && p.LoginMs >= 100 })
	if err := os.WriteFile(loggedIn, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	p := waitProgress(t, c, "connecting", func(p *ConnectProgress) bool { return p.Step == StepConnect && p.ConnectMs > 0 })
	if p.LoginMs < 100 {
		t.Fatalf("the login's time is lost: %+v", p)
	}
	close(answer)
	waitProgress(t, c, "1 of 2 groups", func(p *ConnectProgress) bool { return p.Step == StepLoad && p.Groups == 1 && p.GroupsTotal == 2 })
	close(group)
	r := <-done
	if r.err != nil || len(r.types) != 2 {
		t.Fatalf("types = %+v, %v", r.types, r.err)
	}
	if p := c.progress.snapshot(7); p.Step != StepLoad || p.Groups != 2 || p.ReceivedBytes != 7 {
		t.Fatalf("done: %+v", p)
	}
}

// A failed plugin leaves the login step, and a server rejecting the
// credentials enters it again (client-go runs the plugin once more).
func TestConnectProgressLoginAgain(t *testing.T) {
	trustStoreForTest(t, "")
	_, failing := credentialCluster(t, "https://127.0.0.1:1", "exit 1\n")
	if _, err := failing.http.Get(failing.Config.Host); err == nil {
		t.Fatal("want a login failure")
	}
	if p := failing.progress.snapshot(0); p.Step != StepConnect {
		t.Fatalf("after a failed login: %+v", p)
	}

	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusUnauthorized) }))
	defer srv.Close()
	dir := t.TempDir()
	calls, release := filepath.Join(dir, "calls"), filepath.Join(dir, "release")
	_, c := credentialCluster(t, srv.URL, `if [ -f "$1" ]; then while [ ! -f "$2" ]; do sleep 0.05; done; fi
touch "$1"
printf '%s' '{"apiVersion":"client.authentication.k8s.io/v1","kind":"ExecCredential","status":{"token":"test-credential"}}'
`, calls, release)
	done := make(chan struct{})
	go func() {
		defer close(done)
		if res, err := c.http.Get(srv.URL); err == nil {
			res.Body.Close()
		}
	}()
	waitProgress(t, c, "the second login", func(p *ConnectProgress) bool { return p.Step == StepLogin && c.progress.isConnected() })
	if err := os.WriteFile(release, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	<-done
	if p := c.progress.snapshot(0); p.Step != StepLoad {
		t.Fatalf("after the second login: %+v", p)
	}
}

func (p *connectProgress) isConnected() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.connected
}

func TestPluginName(t *testing.T) {
	for want, e := range map[string]*clientcmdapi.ExecConfig{
		"":                    nil,
		"kubectl-gardenlogin": {Command: "/usr/local/bin/kubectl-gardenlogin", Args: []string{"get-client-certificate"}},
		"kubectl oidc-login":  {Command: "kubectl", Args: []string{"oidc-login", "get-token"}},
		"kubectl":             {Command: "/bin/kubectl", Args: []string{"--context=x"}},
	} {
		if got := pluginName(e); got != want {
			t.Errorf("pluginName(%+v) = %q, want %q", e, got, want)
		}
	}
}

// Asking how far a context is must never connect to it.
func TestConnectProgressNeverConnects(t *testing.T) {
	o := NewClusterOpener()
	if p := o.ConnectProgress("dev"); p != nil || len(o.clusters) != 0 {
		t.Fatalf("progress = %+v, clusters %v", p, o.clusters)
	}
	o.clusters["dev"] = &Cluster{Context: "dev", traffic: newTraffic(""), progress: &connectProgress{host: "api"}}
	if p := o.ConnectProgress("dev"); p == nil || !strings.Contains(p.Host, "api") {
		t.Fatalf("progress = %+v", p)
	}
}
