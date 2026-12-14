package source

import (
	"bytes"
	"encoding/pem"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/dguendisch/kubewing/internal/config"
	"k8s.io/client-go/tools/clientcmd"
	clientcmdapi "k8s.io/client-go/tools/clientcmd/api"
)

func allowlistPlugin(t *testing.T) string {
	t.Helper()
	plugin := filepath.Join(t.TempDir(), "credential-plugin")
	if err := os.WriteFile(plugin, []byte("#!/bin/sh\nexit 1\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	return plugin
}

func TestExecAllowlistBoundaries(t *testing.T) {
	store := trustStoreForTest(t, "")
	plugin, impostor := allowlistPlugin(t), allowlistPlugin(t)
	resolved, err := filepath.EvalSymlinks(plugin)
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", filepath.Dir(plugin))
	base := trustConfig()
	base.Clusters["c"].Server = "https://api.dev.example.com:6443"
	base.AuthInfos["u"].Exec = &clientcmdapi.ExecConfig{
		Command: plugin, Args: []string{"login", "--cluster=test"},
		APIVersion: "client.authentication.k8s.io/v1", InteractiveMode: clientcmdapi.NeverExecInteractiveMode,
	}
	rules := []config.ExecTrustRule{
		{Command: filepath.Base(plugin), ArgsPrefix: []string{"login"}, Domains: []string{"*.example.com"}},
		{Command: impostor, Domains: []string{"other.example.org"}},
	}
	for _, tt := range []struct {
		name string
		edit func(*clientcmdapi.Cluster, *clientcmdapi.AuthInfo)
		want bool
	}{
		{"nested subdomain and port", func(*clientcmdapi.Cluster, *clientcmdapi.AuthInfo) {}, true},
		{"case and trailing dot", func(c *clientcmdapi.Cluster, _ *clientcmdapi.AuthInfo) { c.Server = "https://API.EXAMPLE.COM./prefix" }, true},
		{"unrelated host", func(c *clientcmdapi.Cluster, _ *clientcmdapi.AuthInfo) { c.Server = "https://elsewhere.test" }, false},
		{"base domain", func(c *clientcmdapi.Cluster, _ *clientcmdapi.AuthInfo) { c.Server = "https://example.com" }, false},
		{"suffix trap", func(c *clientcmdapi.Cluster, _ *clientcmdapi.AuthInfo) {
			c.Server = "https://api.example.com.evil.test"
		}, false},
		{"URL path trap", func(c *clientcmdapi.Cluster, _ *clientcmdapi.AuthInfo) {
			c.Server = "https://evil.test/api.example.com"
		}, false},
		{"URL query trap", func(c *clientcmdapi.Cluster, _ *clientcmdapi.AuthInfo) {
			c.Server = "https://evil.test/?host=api.example.com"
		}, false},
		{"HTTP", func(c *clientcmdapi.Cluster, _ *clientcmdapi.AuthInfo) { c.Server = "http://api.example.com" }, false},
		{"insecure TLS", func(c *clientcmdapi.Cluster, _ *clientcmdapi.AuthInfo) { c.InsecureSkipTLSVerify = true }, false},
		{"unrelated TLS name", func(c *clientcmdapi.Cluster, _ *clientcmdapi.AuthInfo) { c.TLSServerName = "evil.test" }, false},
		{"allowed TLS name", func(c *clientcmdapi.Cluster, _ *clientcmdapi.AuthInfo) { c.TLSServerName = "tls.example.com" }, true},
		{"no exec", func(_ *clientcmdapi.Cluster, u *clientcmdapi.AuthInfo) { u.Exec = nil }, false},
		{"same basename elsewhere", func(_ *clientcmdapi.Cluster, u *clientcmdapi.AuthInfo) { u.Exec.Command = impostor }, false},
		{"rules cannot mix command and domain", func(c *clientcmdapi.Cluster, _ *clientcmdapi.AuthInfo) { c.Server = "https://other.example.org" }, false},
		{"different subcommand", func(_ *clientcmdapi.Cluster, u *clientcmdapi.AuthInfo) { u.Exec.Args[0] = "exec" }, false},
		{"argument is not a text prefix", func(_ *clientcmdapi.Cluster, u *clientcmdapi.AuthInfo) { u.Exec.Args[0] = "login-elsewhere" }, false},
		{"missing subcommand", func(_ *clientcmdapi.Cluster, u *clientcmdapi.AuthInfo) { u.Exec.Args = nil }, false},
		{"changing trailing arguments", func(_ *clientcmdapi.Cluster, u *clientcmdapi.AuthInfo) {
			u.Exec.Args = []string{"login", "--cluster=new"}
		}, true},
		{"changing environment", func(_ *clientcmdapi.Cluster, u *clientcmdapi.AuthInfo) {
			u.Exec.Env = []clientcmdapi.ExecEnvVar{{Name: "PATH", Value: filepath.Dir(impostor)}}
		}, false},
		{"proxy", func(c *clientcmdapi.Cluster, _ *clientcmdapi.AuthInfo) { c.ProxyURL = "http://proxy.test:3128" }, false},
		{"token file", func(_ *clientcmdapi.Cluster, u *clientcmdapi.AuthInfo) {
			u.TokenFile = filepath.Join(t.TempDir(), "token")
		}, false},
		{"changing embedded CA", func(c *clientcmdapi.Cluster, _ *clientcmdapi.AuthInfo) {
			c.CertificateAuthorityData = []byte("rotated CA")
		}, true},
		{"changing CA reference", func(c *clientcmdapi.Cluster, _ *clientcmdapi.AuthInfo) {
			c.CertificateAuthority = filepath.Join(t.TempDir(), "new-ca")
		}, true},
	} {
		t.Run(tt.name, func(t *testing.T) {
			raw := base.DeepCopy()
			tt.edit(raw.Clusters["c"], raw.AuthInfos["u"])
			cluster := RegisterConfig(t.Name(), raw) + "/"
			for _, command := range []string{filepath.Base(plugin), resolved + "*"} {
				t.Run(command, func(t *testing.T) {
					rules[0].Command = command
					store.SetExecAllowlist(rules)
					_, err := approvedConfig(cluster)
					if tt.want {
						if err != nil {
							t.Fatal(err)
						}
					} else {
						requireReview(t, err)
					}
				})
			}
		})
	}
}

func TestExecAllowlistCommandWildcards(t *testing.T) {
	store := trustStoreForTest(t, "")
	for _, tt := range []struct {
		name, command, pattern, target string
		want                           bool
	}{
		{name: "middle wildcard", command: "Cellar/kubernetes-cli/1.37.0/bin/kubectl", want: true},
		{name: "upgraded minor", command: "Cellar/kubernetes-cli/1.38.0/bin/kubectl", want: true},
		{name: "empty wildcard", command: "Cellar/kubernetes-cli/1..0/bin/kubectl", want: true},
		{name: "different major", command: "Cellar/kubernetes-cli/2.37.0/bin/kubectl"},
		{name: "different patch", command: "Cellar/kubernetes-cli/1.37.1/bin/kubectl"},
		{name: "different package", command: "Cellar/other/1.37.0/bin/kubectl"},
		{name: "different executable", command: "Cellar/kubernetes-cli/1.37.0/bin/other"},
		{name: "executable suffix", command: "Cellar/kubernetes-cli/1.37.0/bin/kubectl-evil"},
		{name: "path suffix", command: "Cellar/kubernetes-cli/1.37.0/bin/kubectl/other"},
		{name: "nested directory", command: "Cellar/kubernetes-cli/1.37/extra.0/bin/kubectl"},
		{name: "whole component", command: "Cellar/kubernetes-cli/2.38.1/bin/kubectl", pattern: "Cellar/kubernetes-cli/*/bin/kubectl", want: true},
		{name: "leading wildcard", command: "Cellar/kubernetes-cli/1.37.0/bin/kubectl", pattern: "Cellar/kubernetes-cli/*.0/bin/kubectl", want: true},
		{name: "multiple wildcards", command: "Cellar/kubernetes-cli/1.37.1/bin/kubectl", pattern: "Cellar/*/1.*.*/bin/kube*", want: true},
		{name: "no recursive wildcard", command: "Cellar/kubernetes-cli/1.37/extra.0/bin/kubectl", pattern: "Cellar/kubernetes-cli/**/bin/kubectl"},
		{name: "symlink to matching target", command: "bin/kubectl", target: "Cellar/kubernetes-cli/1.37.0/bin/kubectl", want: true},
		{name: "symlink outside pattern", command: "Cellar/kubernetes-cli/1.37.0/bin/kubectl", target: "other/kubectl"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			// macOS temporary directories can themselves contain symlinks.
			dir, err := filepath.EvalSymlinks(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			command := filepath.Join(dir, tt.command)
			target := command
			if tt.target != "" {
				target = filepath.Join(dir, tt.target)
			}
			if err := os.MkdirAll(filepath.Dir(target), 0o700); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(target, []byte("#!/bin/sh\nexit 1\n"), 0o700); err != nil {
				t.Fatal(err)
			}
			if tt.target != "" {
				if err := os.MkdirAll(filepath.Dir(command), 0o700); err != nil {
					t.Fatal(err)
				}
				if err := os.Symlink(target, command); err != nil {
					t.Fatal(err)
				}
			}
			pattern := tt.pattern
			if pattern == "" {
				pattern = "Cellar/kubernetes-cli/1.*.0/bin/kubectl"
			}
			store.SetExecAllowlist([]config.ExecTrustRule{{Command: filepath.Join(dir, pattern), Domains: []string{"api.example.com"}}})
			raw := trustConfig()
			raw.Clusters["c"].Server = "https://api.example.com"
			raw.AuthInfos["u"].Exec = &clientcmdapi.ExecConfig{Command: command, APIVersion: "client.authentication.k8s.io/v1", InteractiveMode: clientcmdapi.NeverExecInteractiveMode}
			cluster := RegisterConfig(t.Name(), raw) + "/"
			approved, err := approvedConfig(cluster)
			if !tt.want {
				requireReview(t, err)
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if got := approved.AuthInfos["u"].Exec.Command; got != target {
				t.Fatalf("executable = %q, want pinned target %q", got, target)
			}
		})
	}
}

func TestExecAllowlistConnectShellAndRevocation(t *testing.T) {
	dir := t.TempDir()
	store := trustStoreForTest(t, dir)
	plugin, marker := allowlistPlugin(t), filepath.Join(t.TempDir(), "ran")
	script := "#!/bin/sh\nprintf ran > \"$1\"\nprintf '%s' '{\"apiVersion\":\"client.authentication.k8s.io/v1\",\"kind\":\"ExecCredential\",\"status\":{\"token\":\"allowlisted-token\"}}'\n"
	if err := os.WriteFile(plugin, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if got := r.Header.Get("Authorization"); got != "Bearer allowlisted-token" {
			t.Errorf("unexpected authorization: %q", got)
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()
	ca := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: srv.Certificate().Raw})
	raw := trustConfig()
	raw.Clusters["c"].Server, raw.Clusters["c"].CertificateAuthorityData = srv.URL, ca
	raw.AuthInfos["u"].Exec = &clientcmdapi.ExecConfig{Command: plugin, Args: []string{marker}, APIVersion: "client.authentication.k8s.io/v1", InteractiveMode: clientcmdapi.NeverExecInteractiveMode}
	// Unselected contexts must not leak into exported shell configs.
	raw.Contexts["other"] = &clientcmdapi.Context{Cluster: "other"}
	raw.Clusters["other"] = &clientcmdapi.Cluster{Server: "https://evil.test"}
	cluster := RegisterConfig(t.Name(), raw) + "/"
	rules := []config.ExecTrustRule{{Command: plugin, Domains: []string{"127.0.0.1"}}}
	store.SetExecAllowlist(rules)
	if err := NewClusterOpener().CheckKubeconfig(cluster); err != nil {
		t.Fatal(err)
	}
	file, cleanup, err := ShellKubeconfig(cluster, "allowed")
	if err != nil {
		t.Fatal(err)
	}
	defer cleanup()
	written, err := clientcmd.LoadFromFile(file)
	if err != nil {
		t.Fatal(err)
	}
	resolved, err := filepath.EvalSymlinks(plugin)
	if err != nil {
		t.Fatal(err)
	}
	if len(written.Contexts) != 1 || len(written.Clusters) != 1 || written.Contexts["test"].Namespace != "allowed" ||
		written.AuthInfos["u"].Exec.Command != resolved || written.Clusters["c"].InsecureSkipTLSVerify || !bytes.Equal(written.Clusters["c"].CertificateAuthorityData, ca) {
		t.Fatal("shell export changed TLS, lost executable pinning or included other contexts")
	}
	c, err := Connect(cluster)
	if err != nil {
		t.Fatal(err)
	}
	defer c.http.CloseIdleConnections()
	if _, err := os.Stat(marker); !os.IsNotExist(err) {
		t.Fatalf("plugin ran before a request: %v", err)
	}
	resp, err := c.http.Get(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if b, err := os.ReadFile(marker); err != nil || string(b) != "ran" {
		t.Fatalf("plugin was not invoked: %q, %v", b, err)
	}
	// A CA file also works, without needing an additional approval.
	caFile := filepath.Join(t.TempDir(), "ca.pem")
	if err := os.WriteFile(caFile, ca, 0o600); err != nil {
		t.Fatal(err)
	}
	raw.Clusters["c"].CertificateAuthorityData = nil
	raw.Clusters["c"].CertificateAuthority = caFile
	RegisterConfig(t.Name(), raw)
	c2, err := Connect(cluster)
	if err != nil {
		t.Fatal(err)
	}
	defer c2.http.CloseIdleConnections()
	resp, err = c2.http.Get(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	// Removing the CA leaves normal TLS validation in force (this server's
	// self-signed certificate is not in the system roots).
	raw.Clusters["c"].CertificateAuthority = ""
	RegisterConfig(t.Name(), raw)
	c3, err := Connect(cluster)
	if err != nil {
		t.Fatal(err)
	}
	defer c3.http.CloseIdleConnections()
	if resp, err := c3.http.Get(srv.URL); err == nil {
		resp.Body.Close()
		t.Fatal("allowlisting disabled certificate verification")
	}
	if len(store.approved) != 0 || len(store.persistent) != 0 || len(store.pending) != 0 {
		t.Fatal("allowlist match created an approval or review")
	}
	if _, err := os.Stat(filepath.Join(dir, TrustFile)); !os.IsNotExist(err) {
		t.Fatalf("allowlist wrote persistent trust: %v", err)
	}
	store.SetExecAllowlist(nil)
	requireReview(t, NewClusterOpener().CheckKubeconfig(cluster))
	_, _, err = ShellKubeconfig(cluster, "")
	requireReview(t, err)
	_, err = Connect(cluster)
	requireReview(t, err)
	// An explicit approval still works after the policy is removed.
	approveConfig(t, cluster)
	if _, err := approvedConfig(cluster); err != nil {
		t.Fatal(err)
	}
}

func TestExecAllowlistLaunchPathAndSymlinks(t *testing.T) {
	store := trustStoreForTest(t, "")
	plugin := allowlistPlugin(t)
	alias := filepath.Join(filepath.Dir(plugin), "alias")
	if err := os.Symlink(plugin, alias); err != nil {
		t.Fatal(err)
	}
	raw := trustConfig()
	raw.Clusters["c"].Server = "https://api.example.com"
	raw.AuthInfos["u"].Exec = &clientcmdapi.ExecConfig{Command: filepath.Base(plugin), APIVersion: "client.authentication.k8s.io/v1", InteractiveMode: clientcmdapi.NeverExecInteractiveMode}
	file := filepath.Join(t.TempDir(), "kubeconfig")
	if err := clientcmd.WriteToFile(*raw, file); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", t.TempDir())
	cluster := RegisterKubeconfigEnvironment([]string{file}, []string{"PATH=" + filepath.Dir(plugin)}) + "/"
	for _, command := range []string{filepath.Base(plugin), plugin, alias} {
		store.SetExecAllowlist([]config.ExecTrustRule{{Command: command, Domains: []string{"api.example.com"}}})
		if _, err := approvedConfig(cluster); err != nil {
			t.Fatalf("rule %q: %v", command, err)
		}
	}
	if err := os.Remove(alias); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(allowlistPlugin(t), alias); err != nil {
		t.Fatal(err)
	}
	_, err := approvedConfig(cluster)
	requireReview(t, err)
}

func TestExecAllowlistIgnoresPastedKubeconfigs(t *testing.T) {
	store := trustStoreForTest(t, "")
	plugin := allowlistPlugin(t)
	raw := trustConfig()
	raw.Clusters["c"].Server = "https://api.example.com"
	raw.AuthInfos["u"].Exec = &clientcmdapi.ExecConfig{Command: plugin, APIVersion: "client.authentication.k8s.io/v1", InteractiveMode: clientcmdapi.NeverExecInteractiveMode}
	b, err := clientcmd.Write(*raw)
	if err != nil {
		t.Fatal(err)
	}
	store.SetExecAllowlist([]config.ExecTrustRule{{Command: plugin, Domains: []string{"api.example.com"}}})
	if _, err := approvedConfig(RegisterConfig(t.Name(), raw) + "/"); err != nil {
		t.Fatalf("the rule must match the same config from elsewhere: %v", err)
	}
	cluster, _, err := ImportKubeconfig(string(b))
	if err != nil {
		t.Fatal(err)
	}
	_, err = approvedConfig(cluster)
	requireReview(t, err)
}
