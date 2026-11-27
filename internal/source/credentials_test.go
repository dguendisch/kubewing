package source

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/dguendisch/kubewing/internal/credentialexec"
	"k8s.io/apimachinery/pkg/runtime/schema"
	clientcmdapi "k8s.io/client-go/tools/clientcmd/api"
)

func TestMain(m *testing.M) {
	credentialexec.RunHelper()
	code := m.Run()
	credentialexec.Cleanup()
	os.Exit(code)
}

const loginDiagnostic = "Reauthentication failed. cannot prompt during non-interactive execution.\nPlease run:\n\n  $ gcloud auth login\n\nto obtain new credentials."

func credentialCluster(t *testing.T, server, script string, args ...string) (string, *Cluster) {
	t.Helper()
	plugin := filepath.Join(t.TempDir(), "gke-gcloud-auth-plugin")
	if err := os.WriteFile(plugin, []byte("#!/bin/sh\n"+script), 0o700); err != nil {
		t.Fatal(err)
	}
	raw := trustConfig()
	raw.Clusters["c"].Server, raw.Clusters["c"].InsecureSkipTLSVerify = server, true
	raw.AuthInfos["u"].Exec = &clientcmdapi.ExecConfig{
		Command: plugin, Args: args, APIVersion: "client.authentication.k8s.io/v1",
		InteractiveMode: clientcmdapi.NeverExecInteractiveMode, ProvideClusterInfo: true,
		Env: []clientcmdapi.ExecEnvVar{{Name: "LOGIN_DIAGNOSTIC", Value: loginDiagnostic}},
	}
	cluster := RegisterConfig(t.Name(), raw) + "/"
	approveConfig(t, cluster)
	c, err := Connect(cluster)
	if err != nil {
		t.Fatal(err)
	}
	return cluster, c
}

func TestCredentialPluginFailureReachesDiscoveryAndWatch(t *testing.T) {
	trustStoreForTest(t, "")
	_, c := credentialCluster(t, "https://127.0.0.1:1", `printf '%s\n' "$LOGIN_DIAGNOSTIC" >&2
printf '%s' 'stdout-must-not-appear-in-errors'
exit 1
`)
	_, err := c.Resolve("pods")
	if err == nil || !strings.Contains(err.Error(), loginDiagnostic) || !strings.Contains(err.Error(), "gke-gcloud-auth-plugin") {
		t.Fatalf("discovery lost plugin diagnostics: %v", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	events := make(chan Event, 2)
	done := make(chan struct{})
	go func() {
		defer close(done)
		c.Watch(ctx, Resolved{GVR: schema.GroupVersionResource{Version: "v1", Resource: "pods"}}, "", "", "", events)
	}()
	expectLoading(t, events)
	select {
	case ev := <-events:
		if ev.Type != Error || !strings.Contains(ev.Err, loginDiagnostic) || strings.Contains(ev.Err, "stdout-must-not-appear") {
			t.Fatalf("watch lost plugin diagnostics or exposed stdout: %+v", ev)
		}
	case <-ctx.Done():
		t.Fatal("watch did not report authentication failure")
	}
	cancel()
	<-done
}

func TestCredentialPluginRecoveryCachingAndRefresh(t *testing.T) {
	trustStoreForTest(t, "")
	var reject atomic.Bool
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if got := r.Header.Get("Authorization"); got != "Bearer test-credential" {
			t.Errorf("authorization = %q", got)
		}
		if reject.Load() {
			w.WriteHeader(http.StatusUnauthorized)
		}
	}))
	defer srv.Close()
	dir := t.TempDir()
	loggedIn, calls := filepath.Join(dir, "logged-in"), filepath.Join(dir, "calls")
	cluster, c := credentialCluster(t, srv.URL, `printf 'call\n' >> "$2"
if [ ! -f "$1" ]; then
  printf '%s\n' "$LOGIN_DIAGNOSTIC" >&2
  exit 1
fi
case "$KUBERNETES_EXEC_INFO" in *'"server":'*'"interactive":false'*) ;;
  *) printf 'missing cluster info or interactive mode' >&2; exit 2 ;;
esac
printf 'a harmless warning\n' >&2
printf '%s' '{"apiVersion":"client.authentication.k8s.io/v1","kind":"ExecCredential","status":{"token":"test-credential"}}'
`, loggedIn, calls)
	get := func(c *Cluster) error {
		res, err := c.http.Get(srv.URL)
		if res != nil {
			res.Body.Close()
		}
		return err
	}
	if err := get(c); err == nil || !strings.Contains(err.Error(), loginDiagnostic) {
		t.Fatalf("initial login failure: %v", err)
	}
	if err := os.WriteFile(loggedIn, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := get(c); err != nil {
		t.Fatalf("recovery: %v", err)
	}
	// A fresh client (reconnect/another pane) still uses the cached credential.
	next, err := Connect(cluster)
	if err != nil {
		t.Fatal(err)
	}
	if err := get(next); err != nil {
		t.Fatal(err)
	}
	if b, err := os.ReadFile(calls); err != nil || string(b) != "call\ncall\n" {
		t.Fatalf("credential cache lost: %q, %v", b, err)
	}
	// A 401 invokes refresh even with a cached token. Surface that failure now,
	// instead of reducing it to a generic Unauthorized response.
	if err := os.Remove(loggedIn); err != nil {
		t.Fatal(err)
	}
	reject.Store(true)
	if err := get(next); err == nil || !strings.Contains(err.Error(), loginDiagnostic) {
		t.Fatalf("refresh lost plugin diagnostics: %v", err)
	}
	if err := os.WriteFile(loggedIn, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := get(next); err != nil {
		t.Fatalf("successful refresh retained an old failure: %v", err)
	}
}

func TestCredentialPluginConcurrentConfigurationsKeepOwnDiagnostics(t *testing.T) {
	trustStoreForTest(t, "")
	clients := make([]*Cluster, 2)
	for i := range clients {
		_, clients[i] = credentialCluster(t, "https://127.0.0.1:1", `printf '%s' "$1" >&2
exit 1
`, fmt.Sprintf("login for cluster %d", i))
	}
	var wg sync.WaitGroup
	for i, c := range clients {
		wg.Go(func() {
			_, err := c.http.Get(c.Config.Host)
			if err == nil || !strings.Contains(err.Error(), fmt.Sprintf("login for cluster %d", i)) || strings.Contains(err.Error(), fmt.Sprintf("login for cluster %d", 1-i)) {
				t.Errorf("cluster %d: %v", i, err)
			}
		})
	}
	wg.Wait()
}
