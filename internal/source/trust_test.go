package source

import (
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/tools/clientcmd"
	clientcmdapi "k8s.io/client-go/tools/clientcmd/api"
)

func approveConfig(t *testing.T, cluster string) {
	t.Helper()
	_, err := approvedConfig(cluster)
	if err == nil {
		return
	}
	var required *TrustRequired
	if !errors.As(err, &required) {
		t.Fatal(err)
	}
	if err := KubeconfigTrust.Approve(required.ID, false); err != nil {
		t.Fatal(err)
	}
}

func trustStoreForTest(t *testing.T, dir string) *TrustStore {
	t.Helper()
	old := KubeconfigTrust
	KubeconfigTrust = NewTrustStore(dir)
	t.Cleanup(func() { KubeconfigTrust = old })
	return KubeconfigTrust
}

func trustConfig() *clientcmdapi.Config {
	raw := clientcmdapi.NewConfig()
	raw.CurrentContext = "test"
	raw.Contexts["test"] = &clientcmdapi.Context{Cluster: "c", AuthInfo: "u"}
	raw.Clusters["c"] = &clientcmdapi.Cluster{Server: "https://127.0.0.1:1"}
	raw.AuthInfos["u"] = &clientcmdapi.AuthInfo{}
	return raw
}

func requireReview(t *testing.T, err error) TrustReview {
	t.Helper()
	var required *TrustRequired
	if !errors.As(err, &required) {
		t.Fatalf("want trust required, got %v", err)
	}
	r, err := KubeconfigTrust.Review(required.ID)
	if err != nil {
		t.Fatal(err)
	}
	return r
}

// Opening, preparing a terminal and obtaining metadata must not run the
// plugin. Only the approved invocation may authenticate an actual request.
func TestKubeconfigTrustExec(t *testing.T) {
	trustStoreForTest(t, "")
	dir := t.TempDir()
	marker, plugin := filepath.Join(dir, "ran"), filepath.Join(dir, "credential-plugin")
	script := "#!/bin/sh\nprintf ran > \"$1\"\nprintf '%s' '{\"apiVersion\":\"client.authentication.k8s.io/v1\",\"kind\":\"ExecCredential\",\"status\":{\"token\":\"approved-token\"}}'\n"
	if err := os.WriteFile(plugin, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	auth := make(chan string, 1)
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		auth <- r.Header.Get("Authorization")
		w.WriteHeader(200)
	}))
	defer srv.Close()
	raw := trustConfig()
	raw.Clusters["c"].Server, raw.Clusters["c"].InsecureSkipTLSVerify = srv.URL, true
	raw.AuthInfos["u"].Exec = &clientcmdapi.ExecConfig{Command: plugin, Args: []string{marker}, APIVersion: "client.authentication.k8s.io/v1", InteractiveMode: clientcmdapi.NeverExecInteractiveMode}
	cluster := RegisterConfig(t.Name(), raw) + "/"
	_, err := Connect(cluster)
	r := requireReview(t, err)
	resolvedPlugin, err := filepath.EvalSymlinks(plugin)
	if err != nil {
		t.Fatal(err)
	}
	if r.Command != resolvedPlugin || len(r.Args) != 1 || r.Args[0] != marker {
		t.Fatalf("review: %+v", r)
	}
	if _, err := Server(cluster); err != nil {
		t.Fatal(err)
	}
	if _, _, _, err := Contexts(cluster); err != nil {
		t.Fatal(err)
	}
	_, _, err = ShellKubeconfig(cluster, "")
	requireReview(t, err)
	if _, err := os.Stat(marker); !os.IsNotExist(err) {
		t.Fatalf("plugin ran before approval: %v", err)
	}
	approveConfig(t, cluster)
	c, err := Connect(cluster)
	if err != nil {
		t.Fatal(err)
	}
	resp, err := c.http.Get(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if got := <-auth; got != "Bearer approved-token" {
		t.Fatalf("auth = %q", got)
	}
	if b, err := os.ReadFile(marker); err != nil || string(b) != "ran" {
		t.Fatalf("plugin not executed: %q, %v", b, err)
	}
	// Changing even an argument of the same executable requires new approval.
	raw.AuthInfos["u"].Exec.Args = append(raw.AuthInfos["u"].Exec.Args, "different")
	RegisterConfig(t.Name(), raw)
	_, err = Connect(cluster)
	if next := requireReview(t, err); next.ID == r.ID {
		t.Fatal("changed invocation retained trust")
	}
}

// A token file needn't exist to inspect a config. Previously Server called
// ClientConfig and read it even though the caller only wanted the URL.
func TestKubeconfigTrustBeforeFileAccess(t *testing.T) {
	trustStoreForTest(t, "")
	raw := trustConfig()
	dir := t.TempDir()
	u := raw.AuthInfos["u"]
	u.TokenFile, u.ClientKey, u.ClientCertificate = filepath.Join(dir, "token"), filepath.Join(dir, "key"), filepath.Join(dir, "cert")
	raw.Clusters["c"].CertificateAuthority = filepath.Join(dir, "ca")
	cluster := RegisterConfig(t.Name(), raw) + "/"
	if server, err := Server(cluster); err != nil || server != raw.Clusters["c"].Server {
		t.Fatalf("metadata read credential files: %q %v", server, err)
	}
	_, err := Connect(cluster)
	r := requireReview(t, err)
	if len(r.Files) != 4 {
		t.Fatalf("missing file references: %+v", r.Files)
	}
	_, _, err = ShellKubeconfig(cluster, "")
	requireReview(t, err)
	approveConfig(t, cluster)
	if _, err := Connect(cluster); err == nil || !strings.Contains(err.Error(), "no such file") {
		t.Fatalf("approved config should now attempt the file reads: %v", err)
	}
}

func TestKubeconfigTrustTokenDestination(t *testing.T) {
	trustStoreForTest(t, "")
	var requests atomic.Int32
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		if got := r.Header.Get("Authorization"); got != "Bearer local-secret" {
			t.Errorf("authorization = %q", got)
		}
		_, _ = io.WriteString(w, "ok")
	}))
	defer srv.Close()
	raw := trustConfig()
	raw.Clusters["c"].Server, raw.Clusters["c"].InsecureSkipTLSVerify = srv.URL, true
	f := filepath.Join(t.TempDir(), "token")
	if err := os.WriteFile(f, []byte("local-secret"), 0o600); err != nil {
		t.Fatal(err)
	}
	raw.AuthInfos["u"].TokenFile = f
	cluster := RegisterConfig(t.Name(), raw) + "/"
	_, err := Connect(cluster)
	requireReview(t, err)
	if requests.Load() != 0 {
		t.Fatal("request before approval")
	}
	approveConfig(t, cluster)
	c, err := Connect(cluster)
	if err != nil {
		t.Fatal(err)
	}
	resp, err := c.http.Get(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if requests.Load() != 1 {
		t.Fatalf("requests: %d", requests.Load())
	}
	raw.Clusters["c"].Server += "/new-destination"
	RegisterConfig(t.Name(), raw)
	_, err = Connect(cluster)
	requireReview(t, err)
}

func TestKubeconfigTrustFingerprint(t *testing.T) {
	trustStoreForTest(t, "")
	raw := trustConfig()
	raw.AuthInfos["u"].Exec = &clientcmdapi.ExecConfig{Command: "/bin/sh", Args: []string{"-c", "true"}, APIVersion: "client.authentication.k8s.io/v1", InteractiveMode: clientcmdapi.NeverExecInteractiveMode}
	cluster := RegisterConfig(t.Name(), raw) + "/"
	approveConfig(t, cluster)
	for name, change := range map[string]func(*clientcmdapi.Config){
		"server":   func(c *clientcmdapi.Config) { c.Clusters["c"].Server = "https://other.example" },
		"proxy":    func(c *clientcmdapi.Config) { c.Clusters["c"].ProxyURL = "http://proxy.example" },
		"tls":      func(c *clientcmdapi.Config) { c.Clusters["c"].InsecureSkipTLSVerify = true },
		"tls-name": func(c *clientcmdapi.Config) { c.Clusters["c"].TLSServerName = "other.example" },
		"ca":       func(c *clientcmdapi.Config) { c.Clusters["c"].CertificateAuthorityData = []byte("changed") },
		"args":     func(c *clientcmdapi.Config) { c.AuthInfos["u"].Exec.Args = []string{"-c", "false"} },
		"env": func(c *clientcmdapi.Config) {
			c.AuthInfos["u"].Exec.Env = []clientcmdapi.ExecEnvVar{{Name: "X", Value: "changed"}}
		},
		"extension": func(c *clientcmdapi.Config) {
			c.Clusters["c"].Extensions = map[string]runtime.Object{"client.authentication.k8s.io/exec": &runtime.Unknown{Raw: []byte("{\"changed\":true}")}}
		},
		"token-file":     func(c *clientcmdapi.Config) { c.AuthInfos["u"].TokenFile = "/a/local/token" },
		"embedded-token": func(c *clientcmdapi.Config) { c.AuthInfos["u"].Token = "different-credentials" },
	} {
		t.Run(name, func(t *testing.T) {
			c := raw.DeepCopy()
			change(c)
			// Keep the same registry key so the settings alone cause rejection.
			RegisterConfig("TestKubeconfigTrustFingerprint", c)
			_, err := approvedConfig(cluster)
			requireReview(t, err)
		})
	}
	raw.Contexts["test"].Namespace = "another-namespace"
	RegisterConfig(t.Name(), raw)
	if _, err := approvedConfig(cluster); err != nil {
		t.Fatalf("namespace change lost trust: %v", err)
	}
}

func TestKubeconfigTrustPersistenceAndStaleApproval(t *testing.T) {
	dir := t.TempDir()
	s := trustStoreForTest(t, dir)
	raw := trustConfig()
	raw.AuthInfos["u"].Token = "never-persist-this-secret"
	f := filepath.Join(t.TempDir(), "config")
	if err := clientcmd.WriteToFile(*raw, f); err != nil {
		t.Fatal(err)
	}
	cluster := RegisterKubeconfig([]string{f}) + "/"
	_, err := approvedConfig(cluster)
	r := requireReview(t, err)
	// Replace the input while the review is displayed. Approving the old
	// settings must never authorize the new ones.
	raw.Clusters["c"].Server = "https://changed.example"
	if err := clientcmd.WriteToFile(*raw, f); err != nil {
		t.Fatal(err)
	}
	if err := s.Approve(r.ID, true); err != nil {
		t.Fatal(err)
	}
	_, err = approvedConfig(cluster)
	requireReview(t, err)
	b, err := os.ReadFile(filepath.Join(dir, TrustFile))
	if err != nil || strings.Contains(string(b), "secret") || strings.Contains(string(b), "https") {
		t.Fatalf("trust file contains config data: %q, %v", b, err)
	}
	if st, err := os.Stat(filepath.Join(dir, TrustFile)); err != nil || st.Mode().Perm() != 0o600 {
		t.Fatalf("trust file permissions: %v %v", st, err)
	}
	reloaded := NewTrustStore(dir)
	if err := reloaded.require(r); err != nil {
		t.Fatalf("remembered approval lost: %v", err)
	}
	r.ID = strings.Repeat("a", 64)
	if err := reloaded.Approve(r.ID, true); err == nil {
		t.Fatal("accepted approval without a pending review")
	}
	_ = s.require(r)
	if err := s.Approve(r.ID, false); err != nil {
		t.Fatal(err)
	}
	if err := NewTrustStore(dir).require(r); err == nil {
		t.Fatal("session approval persisted")
	}
}

func TestKubeconfigTrustSourceLocations(t *testing.T) {
	storeDir := t.TempDir()
	trustStoreForTest(t, storeDir)
	raw := trustConfig()
	raw.AuthInfos["u"].Token = "same-credentials"
	raw.AuthInfos["u"].TokenFile = filepath.Join(t.TempDir(), "token")
	var approvedID string
	for i := range 2 {
		f := filepath.Join(t.TempDir(), "config")
		if err := clientcmd.WriteToFile(*raw, f); err != nil {
			t.Fatal(err)
		}
		cluster := RegisterKubeconfig([]string{f}) + "/"
		selected, err := selectedConfig(cluster)
		if err != nil {
			t.Fatal(err)
		}
		r, err := inspectConfig(cluster, selected)
		if err != nil {
			t.Fatal(err)
		}
		if len(r.Sources) != 1 || r.Sources[0] != f || r.UserSource != f {
			t.Fatalf("review lost source paths: %+v", r)
		}
		if i == 0 {
			_, err := approvedConfig(cluster)
			requireReview(t, err)
			if err := KubeconfigTrust.Approve(r.ID, true); err != nil {
				t.Fatal(err)
			}
			approvedID = r.ID
			KubeconfigTrust = NewTrustStore(storeDir)
		} else if r.ID != approvedID {
			t.Fatal("identical config at a different path changed the fingerprint")
		}
		if _, err := approvedConfig(cluster); err != nil {
			t.Fatalf("source path change lost remembered approval: %v", err)
		}
	}
	// In-memory source keys are also display metadata, not approval boundaries.
	first := RegisterConfig(t.Name()+"/first", raw) + "/"
	approveConfig(t, first)
	second := RegisterConfig(t.Name()+"/second", raw) + "/"
	if _, err := approvedConfig(second); err != nil {
		t.Fatalf("source key change lost approval: %v", err)
	}
}

func TestKubeconfigTrustRelocatedReferences(t *testing.T) {
	for name, change := range map[string]func(*clientcmdapi.Config){
		"token": func(c *clientcmdapi.Config) { c.AuthInfos["u"].TokenFile = "credential" },
		"key":   func(c *clientcmdapi.Config) { c.AuthInfos["u"].ClientKey = "credential" },
		"cert":  func(c *clientcmdapi.Config) { c.AuthInfos["u"].ClientCertificate = "credential" },
		"ca":    func(c *clientcmdapi.Config) { c.Clusters["c"].CertificateAuthority = "credential" },
		"exec": func(c *clientcmdapi.Config) {
			c.AuthInfos["u"].Exec = &clientcmdapi.ExecConfig{Command: "./credential", APIVersion: "client.authentication.k8s.io/v1", InteractiveMode: clientcmdapi.NeverExecInteractiveMode}
		},
	} {
		t.Run(name, func(t *testing.T) {
			trustStoreForTest(t, "")
			raw := trustConfig()
			change(raw)
			dir := t.TempDir()
			files := []string{filepath.Join(dir, "config"), filepath.Join(dir, "renamed"), filepath.Join(t.TempDir(), "config")}
			for i, f := range files {
				if name == "exec" {
					// Identical executables at different paths still need separate approval.
					if err := os.WriteFile(filepath.Join(filepath.Dir(f), "credential"), []byte("#!/bin/sh\nexit 1\n"), 0o700); err != nil {
						t.Fatal(err)
					}
				}
				if err := clientcmd.WriteToFile(*raw, f); err != nil {
					t.Fatal(err)
				}
				cluster := RegisterKubeconfig([]string{f}) + "/"
				switch i {
				case 0:
					approveConfig(t, cluster)
				case 1:
					if _, err := approvedConfig(cluster); err != nil {
						t.Fatalf("renaming config with unchanged references lost approval: %v", err)
					}
				case 2:
					_, err := approvedConfig(cluster)
					requireReview(t, err)
				}
			}
		})
	}
}

func TestKubeconfigTrustMergeAndShellIsolation(t *testing.T) {
	trustStoreForTest(t, "")
	dir := t.TempDir()
	trusted, imported := filepath.Join(dir, "trusted"), filepath.Join(dir, "imported")
	raw := trustConfig()
	raw.AuthInfos["u"].Token = "trusted-credential"
	if err := clientcmd.WriteToFile(*raw, trusted); err != nil {
		t.Fatal(err)
	}
	t.Setenv("KUBECONFIG", trusted)
	approveConfig(t, "test")
	raw.AuthInfos = nil
	raw.Clusters["c"].Server = "https://attacker.example"
	if err := clientcmd.WriteToFile(*raw, imported); err != nil {
		t.Fatal(err)
	}
	// An imported file alone cannot borrow users from the app's own config.
	isolated := RegisterKubeconfig([]string{imported}) + "/"
	if _, err := approvedConfig(isolated); err == nil || !strings.Contains(err.Error(), "no user") {
		t.Fatalf("import borrowed existing credentials: %v", err)
	}
	// Explicitly merging files requires review of their combined result.
	merged := RegisterKubeconfig([]string{imported, trusted}) + "/"
	_, err := approvedConfig(merged)
	r := requireReview(t, err)
	if len(r.Sources) != 2 || r.Server != "https://attacker.example" {
		t.Fatalf("merge review: %+v", r)
	}
	approveConfig(t, merged)
	shell, cleanup, err := ShellKubeconfig(merged, "ns")
	if err != nil {
		t.Fatal(err)
	}
	defer cleanup()
	got, err := clientcmd.LoadFromFile(shell)
	if err != nil {
		t.Fatal(err)
	}
	if got.AuthInfos["u"].Token != "trusted-credential" || got.Contexts["test"].Namespace != "ns" {
		t.Fatalf("snapshot: %+v", got)
	}
	raw.AuthInfos = map[string]*clientcmdapi.AuthInfo{"u": {Exec: &clientcmdapi.ExecConfig{Command: "/bin/sh", Args: []string{"-c", "exit 1"}}}}
	if err := clientcmd.WriteToFile(*raw, imported); err != nil {
		t.Fatal(err)
	}
	got, err = clientcmd.LoadFromFile(shell)
	if err != nil || got.AuthInfos["u"].Exec != nil {
		t.Fatalf("original edit reached terminal: %+v %v", got, err)
	}
	_, _, err = ShellKubeconfig(merged, "ns")
	requireReview(t, err)
}

func TestKubeconfigTrustReconnect(t *testing.T) {
	trustStoreForTest(t, "")
	raw := trustConfig()
	cluster := RegisterConfig(t.Name(), raw) + "/"
	approveConfig(t, cluster)
	opener := NewClusterOpener()
	old, err := opener.cluster(cluster)
	if err != nil {
		t.Fatal(err)
	}
	raw.AuthInfos["u"].TokenFile = filepath.Join(t.TempDir(), "do-not-read")
	RegisterConfig(t.Name(), raw)
	if old.Config.BearerTokenFile != "" {
		t.Fatal("registered config mutated an existing connection")
	}
	opener.Reconnect(cluster)
	_, err = opener.cluster(cluster)
	requireReview(t, err)
	if opener.Connected(cluster) {
		t.Fatal("reconnect cached an unapproved connection")
	}
}

func TestKubeconfigTrustMalformedAndRelativeConfigs(t *testing.T) {
	trustStoreForTest(t, "")
	for name, change := range map[string]func(*clientcmdapi.Config){
		"nil-context":          func(c *clientcmdapi.Config) { c.Contexts["test"] = nil },
		"nil-cluster":          func(c *clientcmdapi.Config) { c.Clusters["c"] = nil },
		"nil-user":             func(c *clientcmdapi.Config) { c.AuthInfos["u"] = nil },
		"relative-secret-file": func(c *clientcmdapi.Config) { c.AuthInfos["u"].TokenFile = "relative-token" },
		"legacy-provider": func(c *clientcmdapi.Config) {
			c.AuthInfos["u"].AuthProvider = &clientcmdapi.AuthProviderConfig{Name: "oidc"}
		},
	} {
		t.Run(name, func(t *testing.T) {
			raw := trustConfig()
			change(raw)
			cluster := RegisterConfig(t.Name(), raw) + "/"
			_, err := approvedConfig(cluster)
			var required *TrustRequired
			if err == nil || errors.As(err, &required) {
				t.Fatalf("malformed config should be rejected, got %v", err)
			}
		})
	}
}

// Without a source file, a relative executable path would depend on
// kubewing's working directory: refused, as relative file references are.
func TestRelativeExecWithoutSourceFile(t *testing.T) {
	trustStoreForTest(t, "")
	raw := trustConfig()
	raw.AuthInfos["u"].Exec = &clientcmdapi.ExecConfig{Command: "./login", APIVersion: "client.authentication.k8s.io/v1", InteractiveMode: clientcmdapi.NeverExecInteractiveMode}
	if _, err := approvedConfig(RegisterConfig(t.Name(), raw) + "/"); err == nil || !strings.Contains(err.Error(), "absolute path or a command name") {
		t.Fatalf("relative exec command: %v", err)
	}
}
