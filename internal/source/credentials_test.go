package source

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/dguendisch/kubewing/internal/credentialexec"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/tools/clientcmd"
	clientcmdapi "k8s.io/client-go/tools/clientcmd/api"
)

// Reproduce launching without working GKE credentials, then handing the same
// kubeconfig to that process from a terminal with different cloud settings.
func TestLaunchEnvironmentIsolatesCredentialCaches(t *testing.T) {
	trustStoreForTest(t, "")
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer good-token" {
			w.WriteHeader(http.StatusUnauthorized)
		}
	}))
	defer srv.Close()
	dir := t.TempDir()
	plugin := filepath.Join(dir, "gke-gcloud-auth-plugin")
	script := `#!/bin/sh
if [ "$PLUGIN_OVERRIDE" != kubeconfig ]; then echo 'lost kubeconfig override' >&2; exit 1; fi
case "$KUBERNETES_EXEC_INFO" in *'"interactive":false'*) ;;
  *) echo 'lost exec info' >&2; exit 1 ;;
esac
if [ -n "$CLOUDSDK_AUTH_ACCESS_TOKEN" ]; then
  token="$CLOUDSDK_AUTH_ACCESS_TOKEN"
else
  if [ "${FIRST_TERMINAL_ONLY+x}" = x ]; then echo 'inherited first terminal variable' >&2; exit 1; fi
  token="$CLOUDSDK_CONFIG"
fi
printf '{"apiVersion":"client.authentication.k8s.io/v1","kind":"ExecCredential","status":{"token":"%s"}}' "$token"
`
	if err := os.WriteFile(plugin, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	raw := trustConfig()
	raw.Clusters["c"].Server, raw.Clusters["c"].InsecureSkipTLSVerify = srv.URL, true
	raw.AuthInfos["u"].Exec = &clientcmdapi.ExecConfig{
		Command: filepath.Base(plugin), APIVersion: "client.authentication.k8s.io/v1",
		InteractiveMode: clientcmdapi.NeverExecInteractiveMode,
		Env:             []clientcmdapi.ExecEnvVar{{Name: "PLUGIN_OVERRIDE", Value: "kubeconfig"}},
	}
	file := filepath.Join(dir, "config")
	if err := clientcmd.WriteToFile(*raw, file); err != nil {
		t.Fatal(err)
	}
	t.Setenv("KUBECONFIG", file)
	t.Setenv("PATH", dir)
	t.Setenv("CLOUDSDK_AUTH_ACCESS_TOKEN", "bad-token")
	t.Setenv("FIRST_TERMINAL_ONLY", "must-be-absent")
	t.Setenv("PLUGIN_OVERRIDE", "terminal")
	first := JoinCluster(RegisterKubeconfig([]string{file}), raw.CurrentContext)
	approveConfig(t, first)
	old, err := Connect(first)
	if err != nil {
		t.Fatal(err)
	}
	defer old.http.CloseIdleConnections()
	get := func(c *Cluster, want int) {
		t.Helper()
		res, err := c.http.Get(srv.URL)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		if res.StatusCode != want {
			t.Fatalf("status = %d, want %d", res.StatusCode, want)
		}
	}
	get(old, http.StatusUnauthorized)
	environ := slices.DeleteFunc(os.Environ(), func(kv string) bool {
		return strings.HasPrefix(kv, "CLOUDSDK_") || strings.HasPrefix(kv, "FIRST_TERMINAL_ONLY=")
	})
	environ = append(environ, "CLOUDSDK_CONFIG=good-token", "KUBERNETES_EXEC_INFO=stale")
	ref := RegisterKubeconfigEnvironment([]string{file}, environ)
	if ref == "" {
		t.Fatal("different credentials reused the first cluster")
	}
	slices.Reverse(environ)
	if RegisterKubeconfigEnvironment([]string{file}, environ) != ref {
		t.Fatal("environment order changed connection identity")
	}
	// another tab or directory: the same connection
	if RegisterKubeconfigEnvironment([]string{file}, append(slices.Clone(environ), "PWD=/elsewhere", "SHLVL=7", "TERM_SESSION_ID=w1t2")) != ref {
		t.Fatal("a terminal's volatile variables changed connection identity")
	}
	if RegisterKubeconfigEnvironment([]string{file}, append(slices.Clone(environ), "CLOUDSDK_CORE_PROJECT=other")) == ref {
		t.Fatal("a different credential variable reused the connection")
	}
	cluster := JoinCluster(ref, raw.CurrentContext)
	for range 2 { // also exercise reconnect's credential cache
		c, err := Connect(cluster)
		if err != nil {
			t.Fatalf("inherited environment should not change trust approval: %v", err)
		}
		get(c, http.StatusOK)
		c.http.CloseIdleConnections()
	}
	get(old, http.StatusUnauthorized)
	if os.Getenv("CLOUDSDK_AUTH_ACCESS_TOKEN") != "bad-token" {
		t.Fatal("handoff changed the process environment")
	}
}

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
	// Waiting for a gcloud login, requests don't run the plugin again
	// until a login or reconnect resumes it.
	if err := get(c); err == nil || !strings.Contains(err.Error(), loginDiagnostic) {
		t.Fatalf("held login failure: %v", err)
	}
	credentialexec.ResumeLogins()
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
	credentialexec.ResumeLogins()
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
