package source

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"

	"github.com/dguendisch/kubewing/internal/config"

	"k8s.io/client-go/tools/clientcmd"
	clientcmdapi "k8s.io/client-go/tools/clientcmd/api"
)

// TrustFile contains only fingerprints, never credentials or plugin arguments.
const TrustFile = "kubeconfig-trust.json"

// KubeconfigTrust is process-wide, like the kubeconfig registry. Without a
// persistent store it still fails closed and remembers approvals for this run.
var KubeconfigTrust = NewTrustStore("")

// TrustReview describes exactly the selected configuration awaiting approval.
// Arguments and environment overrides are intentionally visible to the user,
// but are never included in errors or persisted in the trust file.
type TrustReview struct {
	ID             string                    `json:"id"`
	Context        string                    `json:"context"`
	Sources        []string                  `json:"sources"`
	Server         string                    `json:"server"`
	Proxy          string                    `json:"proxy,omitempty"`
	TLSName        string                    `json:"tlsName,omitempty"`
	Insecure       bool                      `json:"insecure"`
	Authentication []string                  `json:"authentication"`
	User           string                    `json:"user,omitempty"`
	UserSource     string                    `json:"userSource,omitempty"`
	CAFingerprint  string                    `json:"caFingerprint,omitempty"`
	Files          []TrustFileRef            `json:"files"`
	Command        string                    `json:"command,omitempty"`
	Args           []string                  `json:"args,omitempty"`
	Env            []clientcmdapi.ExecEnvVar `json:"env,omitempty"`
	PluginConfig   string                    `json:"pluginConfig,omitempty"`
	Warnings       []string                  `json:"warnings"`
}

type TrustFileRef struct {
	Kind string `json:"kind"`
	Path string `json:"path"`
}

// TrustRequired can pass through both RPC transports without exposing secrets.
// Review details must be fetched from the backend's pending review registry;
// a remote server cannot manufacture a review by returning this error text.
type TrustRequired struct{ ID string }

func (e *TrustRequired) Error() string { return "kubeconfig trust required [" + e.ID + "]" }

type TrustStore struct {
	mu            sync.Mutex
	dir           string
	approved      map[string]bool
	persistent    map[string]bool
	pending       map[string]TrustReview
	execAllowlist []config.ExecTrustRule
}

func NewTrustStore(dir string) *TrustStore {
	s := &TrustStore{dir: dir, approved: map[string]bool{}, persistent: map[string]bool{}, pending: map[string]TrustReview{}}
	if dir != "" {
		b, err := os.ReadFile(filepath.Join(dir, TrustFile))
		var ids []string
		if err == nil && json.Unmarshal(b, &ids) == nil {
			for _, id := range ids {
				if b, err := hex.DecodeString(id); err == nil && len(b) == sha256.Size {
					s.approved[id], s.persistent[id] = true, true
				}
			}
		}
	}
	return s
}

func (s *TrustStore) require(r TrustReview) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.approved[r.ID] {
		return nil
	}
	if len(s.pending) >= 128 {
		clear(s.pending)
	}
	s.pending[r.ID] = r
	return &TrustRequired{ID: r.ID}
}

func (s *TrustStore) Review(id string) (TrustReview, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	r, ok := s.pending[id]
	if !ok {
		return TrustReview{}, fmt.Errorf("kubeconfig review expired; retry opening the cluster")
	}
	return r, nil
}

// Approve grants only the fingerprint previously presented for review. A
// retry parses again and checks its own fingerprint before any side effect.
func (s *TrustStore) Approve(id string, remember bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.pending[id]; !ok {
		return fmt.Errorf("kubeconfig review expired; retry opening the cluster")
	}
	if remember && s.dir != "" {
		ids := []string{id}
		for key := range s.persistent {
			if key != id {
				ids = append(ids, key)
			}
		}
		slices.Sort(ids)
		b, err := json.MarshalIndent(ids, "", "  ")
		if err != nil {
			return err
		}
		if err := os.MkdirAll(s.dir, 0o700); err != nil {
			return err
		}
		f, err := os.CreateTemp(s.dir, ".kubeconfig-trust-*")
		if err != nil {
			return err
		}
		defer os.Remove(f.Name())
		if _, err := f.Write(b); err != nil {
			f.Close()
			return err
		}
		if err := f.Close(); err != nil {
			return err
		}
		if err := os.Rename(f.Name(), filepath.Join(s.dir, TrustFile)); err != nil {
			return err
		}
		s.persistent[id] = true
	}
	s.approved[id] = true
	return nil
}

// selectedConfig only parses kubeconfig data. No credential files, plugin
// processes, auth-provider refreshes or network requests are permitted here.
func selectedConfig(cluster string) (*clientcmdapi.Config, error) {
	cc, err := clientConfig(cluster)
	if err != nil {
		return nil, err
	}
	raw, err := cc.RawConfig()
	if err != nil {
		return nil, err
	}
	raw = *raw.DeepCopy()
	_, name := SplitCluster(cluster)
	if name != "" {
		raw.CurrentContext = name
	}
	ctx := raw.Contexts[raw.CurrentContext]
	if ctx == nil {
		return nil, fmt.Errorf("kubeconfig has no context %q", raw.CurrentContext)
	}
	if raw.Clusters[ctx.Cluster] == nil {
		return nil, fmt.Errorf("kubeconfig has no cluster %q", ctx.Cluster)
	}
	if ctx.AuthInfo != "" && raw.AuthInfos[ctx.AuthInfo] == nil {
		return nil, fmt.Errorf("kubeconfig has no user %q", ctx.AuthInfo)
	}
	if err := clientcmdapi.MinifyConfig(&raw); err != nil {
		return nil, err
	}
	// In-memory configs loaded from a garden's file also retain their origins.
	if err := clientcmd.ResolveLocalPaths(&raw); err != nil {
		return nil, err
	}
	return &raw, nil
}

func approvedConfig(cluster string) (*clientcmdapi.Config, error) {
	raw, err := selectedConfig(cluster)
	if err != nil {
		return nil, err
	}
	r, err := inspectConfig(cluster, raw)
	if err != nil {
		return nil, err
	}
	// Pasted kubeconfigs come from untrusted places (chats, tickets); the
	// allowlist is meant for the user's own kubeconfig files.
	pasted := strings.HasPrefix(ConfigKey(cluster), "clipboard:")
	if pasted || !KubeconfigTrust.allowsExec(r, clusterEnvironment(cluster)) {
		if err := KubeconfigTrust.require(r); err != nil {
			return nil, err
		}
	}
	markTrusted(cluster)
	return raw, nil
}

// CheckKubeconfig lets reconnect and terminal preparation surface a review
// synchronously. Connect and ShellKubeconfig always check their own snapshot.
func (o *ClusterOpener) CheckKubeconfig(cluster string) error {
	_, err := approvedConfig(cluster)
	return err
}

func inspectConfig(cluster string, raw *clientcmdapi.Config) (TrustReview, error) {
	ctx := raw.Contexts[raw.CurrentContext]
	cl := raw.Clusters[ctx.Cluster]
	u := raw.AuthInfos[ctx.AuthInfo]
	if u == nil {
		u = &clientcmdapi.AuthInfo{}
	}
	if u.AuthProvider != nil {
		return TrustReview{}, fmt.Errorf("legacy auth-provider is not supported for kubeconfig trust review; use an exec credential plugin or embedded credentials")
	}
	r := TrustReview{Context: raw.CurrentContext, Server: cl.Server, TLSName: cl.TLSServerName, Insecure: cl.InsecureSkipTLSVerify, Authentication: []string{}, Files: []TrustFileRef{}, Warnings: []string{}}
	r.User, r.UserSource = ctx.AuthInfo, u.LocationOfOrigin
	if len(cl.CertificateAuthorityData) > 0 {
		ca := sha256.Sum256(cl.CertificateAuthorityData)
		r.CAFingerprint = hex.EncodeToString(ca[:])
	}
	_, files, err := Kubeconfig(cluster)
	if err != nil {
		return r, err
	}
	r.Sources = files
	if len(files) == 0 {
		r.Sources = []string{ConfigKey(cluster)}
		if strings.HasPrefix(ConfigKey(cluster), "clipboard:") {
			r.Sources = []string{"clipboard (this session)"}
		}
	}
	if len(files) > 1 {
		r.Warnings = append(r.Warnings, "Multiple kubeconfig files are merged. Check that the destination and credentials belong together.")
	}
	server, err := url.Parse(cl.Server)
	if err != nil || server.Host == "" || (server.Scheme != "https" && server.Scheme != "http") {
		return r, fmt.Errorf("kubeconfig server must be an absolute HTTP or HTTPS URL")
	}
	if server.User != nil {
		return r, fmt.Errorf("kubeconfig server URL must not contain credentials")
	}
	if server.Scheme == "http" {
		r.Warnings = append(r.Warnings, "The API connection is unencrypted (HTTP).")
	}
	if r.Insecure {
		r.Warnings = append(r.Warnings, "The API server's TLS certificate will not be verified.")
	}
	if cl.ProxyURL != "" {
		proxy, err := url.Parse(cl.ProxyURL)
		if err != nil {
			return r, fmt.Errorf("invalid kubeconfig proxy URL")
		}
		r.Proxy = proxy.Redacted()
	}
	for _, f := range []struct {
		kind string
		path *string
	}{
		{"tokenFile", &u.TokenFile}, {"client-key", &u.ClientKey}, {"client-certificate", &u.ClientCertificate}, {"certificate-authority", &cl.CertificateAuthority},
	} {
		if *f.path == "" {
			continue
		}
		if !filepath.IsAbs(*f.path) {
			return r, fmt.Errorf("%s must be an absolute path in a kubeconfig without a source file", f.kind)
		}
		*f.path = filepath.Clean(*f.path)
		// Pin existing symlinks without reading file contents. Rotation at the
		// approved path remains supported, but changing its target needs review.
		if resolved, err := filepath.EvalSymlinks(*f.path); err == nil {
			*f.path = resolved
		}
		r.Files = append(r.Files, TrustFileRef{f.kind, *f.path})
	}
	if len(r.Files) > 0 {
		r.Warnings = append(r.Warnings, "This configuration can read the local files listed below. A token file's contents are sent to the API server.")
	}
	if u.Token != "" || u.TokenFile != "" {
		r.Authentication = append(r.Authentication, "bearer token")
	}
	if u.ClientCertificate != "" || len(u.ClientCertificateData) > 0 {
		r.Authentication = append(r.Authentication, "client certificate")
	}
	if u.Username != "" || u.Password != "" {
		r.Authentication = append(r.Authentication, "username/password")
	}
	if e := u.Exec; e != nil {
		// Without a source file a relative path would resolve against
		// kubewing's working directory, which depends on how it was started.
		if len(files) == 0 && strings.ContainsRune(e.Command, filepath.Separator) && !filepath.IsAbs(e.Command) {
			return r, fmt.Errorf("credential executable must be an absolute path or a command name in a kubeconfig without a source file")
		}
		// Resolve once and use that very path after approval, including in shells.
		path, err := credentialExecutable(e.Command, clusterEnvironment(cluster))
		if err != nil {
			return r, fmt.Errorf("credential executable %q is unavailable: %w", e.Command, err)
		}
		path, err = filepath.Abs(path)
		if err != nil {
			return r, err
		}
		path, err = filepath.EvalSymlinks(path)
		if err != nil {
			return r, err
		}
		e.Command = path
		// Set by the application, never by kubeconfig input. The shared gate
		// must approve the entire invocation before this snapshot is used.
		e.PluginPolicy = clientcmdapi.PluginPolicy{PolicyType: clientcmdapi.PluginPolicyAllowlist, Allowlist: []clientcmdapi.AllowlistEntry{{Command: path}}}
		r.Command, r.Args, r.Env = path, e.Args, e.Env
		if e.ProvideClusterInfo {
			if ext := cl.Extensions["client.authentication.k8s.io/exec"]; ext != nil {
				b, err := json.MarshalIndent(ext, "", "  ")
				if err != nil {
					return r, err
				}
				r.PluginConfig = string(b)
			}
		}
		r.Authentication = append(r.Authentication, "local credential program")
	}
	if len(r.Authentication) == 0 {
		r.Authentication = append(r.Authentication, "anonymous")
	}
	// Approve the selected settings and credentials across source locations.
	// Sources are review metadata; LocationOfOrigin is excluded by its JSON tag.
	// Credential and executable paths are already resolved and still participate,
	// as do plugin arguments, environment and extensions. Only the namespace is
	// cleared from the selected config. No secrets are stored on disk.
	fingerprint := raw.DeepCopy()
	fingerprint.Contexts[fingerprint.CurrentContext].Namespace = ""
	b, err := json.Marshal(struct {
		Version int
		Config  *clientcmdapi.Config
	}{2, fingerprint})
	if err != nil {
		return r, err
	}
	sum := sha256.Sum256(b)
	r.ID = hex.EncodeToString(sum[:])
	return r, nil
}
