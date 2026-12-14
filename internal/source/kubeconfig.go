package source

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"

	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/tools/clientcmd"
	clientcmdapi "k8s.io/client-go/tools/clientcmd/api"
)

// A cluster names a kubeconfig context. A plain name ("dev"; "" for the
// current context) is one of kubewing's own kubeconfig ($KUBECONFIG, else
// ~/.kube/config, read anew each time as kubectl does). "@1/dev" is one of
// another kubeconfig, registered while kubewing runs (a terminal with its own
// $KUBECONFIG launched kubewing again, a file or Gardener target picked in
// the clusters dialog), "@1/" its current context. The references are
// process-local: another kubewing doesn't know them.
var kubeconfigs struct {
	mu      sync.Mutex
	entries []kubeconfigEntry // entries[i] is "@i+1"
}

// kubeconfigEntry is a registered kubeconfig: files read anew each time, or
// one built in memory (a Gardener target's), known by its key.
type kubeconfigEntry struct {
	files   []string
	key     string
	raw     *clientcmdapi.Config
	environ []string // nil: this process's environment; otherwise a launch snapshot
	// trusted: the config passed the trust check once (a pasted one may then
	// have open panes). released: a pasted config dropped unapproved; its
	// reference stays taken but resolves to nothing.
	trusted, released bool
}

// KubeconfigFiles lists the files kubectl reads with $KUBECONFIG = env in
// directory dir: env's entries, absolute and without repeats, else
// ~/.kube/config.
func KubeconfigFiles(env, dir string) []string {
	if env == "" {
		return []string{clientcmd.RecommendedHomeFile}
	}
	out := []string{}
	for _, f := range filepath.SplitList(env) {
		if f == "" {
			continue
		}
		if !filepath.IsAbs(f) {
			f = filepath.Join(dir, f)
		}
		if f = filepath.Clean(f); !slices.Contains(out, f) {
			out = append(out, f)
		}
	}
	return out
}

func ownKubeconfig() []string {
	wd, _ := os.Getwd()
	return KubeconfigFiles(os.Getenv(clientcmd.RecommendedConfigPathEnvVar), wd)
}

// RegisterKubeconfig returns the reference of the kubeconfig made of files:
// "" for kubewing's own, else "@n", the same n for the same files.
func RegisterKubeconfig(files []string) string {
	return RegisterKubeconfigEnvironment(files, nil)
}

// RegisterKubeconfigEnvironment keeps a later launch's environment with its
// kubeconfig. Different environments get separate connections and watches, even
// for the same files. nil retains the process environment (older launchers).
// Snapshots stay in memory; neither cluster references nor recent files hold them.
//
// Variables that differ between terminals and directories without changing
// what credentials resolve to (PWD, SHLVL, a terminal's session id …) are
// left out of the comparison: kw from another tab or directory reuses the
// same connections.
func RegisterKubeconfigEnvironment(files, environ []string) string {
	if environ != nil {
		environ = slices.Clone(environ)
		slices.Sort(environ)
		own := os.Environ()
		slices.Sort(own)
		if slices.Equal(stableEnvironment(environ), stableEnvironment(own)) {
			environ = nil
		}
	}
	if environ == nil && slices.Equal(files, ownKubeconfig()) {
		return ""
	}
	kubeconfigs.mu.Lock()
	defer kubeconfigs.mu.Unlock()
	stable := stableEnvironment(environ)
	i := slices.IndexFunc(kubeconfigs.entries, func(e kubeconfigEntry) bool {
		return !e.released && e.raw == nil && slices.Equal(e.files, files) && (e.environ == nil) == (environ == nil) && slices.Equal(stableEnvironment(e.environ), stable)
	})
	if i < 0 {
		kubeconfigs.entries = append(kubeconfigs.entries, kubeconfigEntry{files: slices.Clone(files), environ: environ})
		i = len(kubeconfigs.entries) - 1
	}
	return "@" + strconv.Itoa(i+1)
}

// volatileEnvironment are variables a shell or terminal sets per tab,
// directory or command.
var volatileEnvironment = map[string]bool{
	"PWD": true, "OLDPWD": true, "SHLVL": true, "_": true,
	"TERM_SESSION_ID": true, "ITERM_SESSION_ID": true, "WINDOWID": true,
	"TMUX_PANE": true, "KITTY_WINDOW_ID": true, "WEZTERM_PANE": true,
	"GHOSTTY_SURFACE_ID": true, "VSCODE_GIT_IPC_HANDLE": true,
}

// stableEnvironment is a sorted environment without its volatile variables.
func stableEnvironment(environ []string) []string {
	if environ == nil {
		return nil
	}
	return slices.DeleteFunc(slices.Clone(environ), func(v string) bool {
		name, _, _ := strings.Cut(v, "=")
		return volatileEnvironment[name]
	})
}

func clusterEnvironment(cluster string) []string {
	if e, ok := entry(cluster); ok && e.environ != nil {
		return slices.Clone(e.environ)
	}
	return os.Environ()
}

// RegisterConfig returns the reference of a kubeconfig built in memory,
// known by key: the same "@n" for the same key, its config replaced by raw
// (a target refreshed or picked again gets fresh addresses and CA; its open
// connections stay as they are until a reconnect).
func RegisterConfig(key string, raw *clientcmdapi.Config) string {
	kubeconfigs.mu.Lock()
	defer kubeconfigs.mu.Unlock()
	i := slices.IndexFunc(kubeconfigs.entries, func(e kubeconfigEntry) bool { return e.raw != nil && e.key == key })
	if i < 0 {
		kubeconfigs.entries = append(kubeconfigs.entries, kubeconfigEntry{key: key})
		i = len(kubeconfigs.entries) - 1
	}
	kubeconfigs.entries[i].raw = raw.DeepCopy()
	return "@" + strconv.Itoa(i+1)
}

// ImportKubeconfig keeps clipboard contents in memory for this process only.
// The content key makes retries reuse the same configuration without replacing
// an already open cluster when another kubeconfig has the same context name.
// It only parses data; the caller must check trust before using the result.
func ImportKubeconfig(text string) (cluster, namespace string, err error) {
	text = strings.TrimSpace(text)
	if text == "" {
		return "", "", fmt.Errorf("clipboard is empty; copy a kubeconfig first")
	}
	raw, err := clientcmd.Load([]byte(text))
	if err != nil {
		// Parser errors can quote input, including credentials.
		return "", "", fmt.Errorf("clipboard does not contain a valid kubeconfig (YAML or JSON)")
	}
	if len(raw.Contexts) == 0 {
		return "", "", fmt.Errorf("clipboard kubeconfig has no contexts")
	}
	if raw.CurrentContext == "" && len(raw.Contexts) == 1 {
		for name := range raw.Contexts {
			raw.CurrentContext = name
		}
	}
	if raw.CurrentContext == "" {
		return "", "", fmt.Errorf("clipboard kubeconfig has several contexts; set current-context before importing")
	}
	ctx := raw.Contexts[raw.CurrentContext]
	if ctx == nil {
		return "", "", fmt.Errorf("clipboard kubeconfig has no context %q", raw.CurrentContext)
	}
	if cl := raw.Clusters[ctx.Cluster]; cl == nil || cl.Server == "" {
		return "", "", fmt.Errorf("clipboard kubeconfig context %q has no cluster with an API server", raw.CurrentContext)
	}
	if ctx.AuthInfo != "" && raw.AuthInfos[ctx.AuthInfo] == nil {
		return "", "", fmt.Errorf("clipboard kubeconfig has no user %q", ctx.AuthInfo)
	}
	key := fmt.Sprintf("clipboard:%x", sha256.Sum256([]byte(text)))
	releasePasted(key)
	ref := RegisterConfig(key, raw)
	return JoinCluster(ref, raw.CurrentContext), ctx.Namespace, nil
}

// releasePasted drops the credentials of earlier pastes that never passed the
// trust check (rejected or abandoned reviews), so they don't pile up in memory.
// Approved pastes stay: panes may use them.
func releasePasted(keep string) {
	kubeconfigs.mu.Lock()
	defer kubeconfigs.mu.Unlock()
	for i, e := range kubeconfigs.entries {
		if e.raw != nil && !e.trusted && e.key != keep && strings.HasPrefix(e.key, "clipboard:") {
			kubeconfigs.entries[i] = kubeconfigEntry{released: true}
		}
	}
}

// markTrusted records that cluster's kubeconfig passed the trust check.
func markTrusted(cluster string) {
	ref, _ := SplitCluster(cluster)
	if ref == "" {
		return
	}
	n, _ := strconv.Atoi(ref[1:])
	kubeconfigs.mu.Lock()
	defer kubeconfigs.mu.Unlock()
	if n >= 1 && n <= len(kubeconfigs.entries) {
		kubeconfigs.entries[n-1].trusted = true
	}
}

// ConfigKey returns the key of a cluster's in-memory kubeconfig ("" for
// one of files, or kubewing's own).
func ConfigKey(cluster string) string {
	e, ok := entry(cluster)
	if !ok || e.raw == nil {
		return ""
	}
	return e.key
}

func entry(cluster string) (kubeconfigEntry, bool) {
	ref, _ := SplitCluster(cluster)
	if ref == "" {
		return kubeconfigEntry{}, false
	}
	n, _ := strconv.Atoi(ref[1:])
	kubeconfigs.mu.Lock()
	defer kubeconfigs.mu.Unlock()
	if n < 1 || n > len(kubeconfigs.entries) || kubeconfigs.entries[n-1].released {
		return kubeconfigEntry{}, false
	}
	return kubeconfigs.entries[n-1], true
}

// SplitCluster returns a cluster's kubeconfig reference ("" = kubewing's
// own) and context name ("" = that kubeconfig's current context).
func SplitCluster(cluster string) (kubeconfig, context string) {
	if ref, ctx, ok := strings.Cut(cluster, "/"); ok && len(ref) > 1 && ref[0] == '@' {
		if _, err := strconv.Atoi(ref[1:]); err == nil {
			return ref, ctx
		}
	}
	return "", cluster
}

// JoinCluster is the cluster of a context in a kubeconfig (see SplitCluster).
func JoinCluster(kubeconfig, context string) string {
	if kubeconfig == "" {
		return context
	}
	return kubeconfig + "/" + context
}

// Kubeconfig returns the files of a cluster's kubeconfig (none for one built
// in memory).
func Kubeconfig(cluster string) (ref string, files []string, err error) {
	ref, _ = SplitCluster(cluster)
	if ref == "" {
		return "", ownKubeconfig(), nil
	}
	e, ok := entry(cluster)
	if !ok {
		return ref, nil, fmt.Errorf("unknown kubeconfig %s", ref)
	}
	return ref, slices.Clone(e.files), nil
}

// clientConfig loads a cluster's kubeconfig with its context as the current one.
func clientConfig(cluster string) (clientcmd.ClientConfig, error) {
	ref, ctx := SplitCluster(cluster)
	rules := clientcmd.NewDefaultClientConfigLoadingRules()
	if ref != "" {
		e, ok := entry(cluster)
		if !ok {
			return nil, fmt.Errorf("unknown kubeconfig %s", ref)
		}
		if e.raw != nil {
			if ctx == "" {
				ctx = e.raw.CurrentContext
			}
			return clientcmd.NewNonInteractiveClientConfig(*e.raw, ctx, &clientcmd.ConfigOverrides{}, nil), nil
		}
		rules = &clientcmd.ClientConfigLoadingRules{Precedence: e.files, WarnIfAllMissing: true}
	}
	return clientcmd.NewNonInteractiveDeferredLoadingClientConfig(rules, &clientcmd.ConfigOverrides{CurrentContext: ctx}), nil
}

// Server is the API server a cluster's kubeconfig points at. Reads the
// kubeconfig only: connects nowhere.
func Server(cluster string) (string, error) {
	raw, err := selectedConfig(cluster)
	if err != nil {
		return "", err
	}
	return raw.Clusters[raw.Contexts[raw.CurrentContext].Cluster].Server, nil
}

// Gardenlogin is what a gardenlogin kubeconfig's context says about its
// cluster: the shoot gardenlogin authenticates for (a seed's shoot, for a
// control plane), the garden's identity, and the context's namespace.
type Gardenlogin struct {
	Garden         string
	ShootNamespace string
	Shoot          string
	Namespace      string
}

// GardenloginOf reads a cluster's context: its cluster's
// client.authentication.k8s.io/exec extension (gardenctl's and kubewing's
// gardenlogin kubeconfigs have it) and its namespace. Reads the kubeconfig
// only. ok false: no such extension.
func GardenloginOf(cluster string) (Gardenlogin, bool) {
	cc, err := clientConfig(cluster)
	if err != nil {
		return Gardenlogin{}, false
	}
	raw, err := cc.RawConfig()
	if err != nil {
		return Gardenlogin{}, false
	}
	_, name := SplitCluster(cluster)
	if name == "" {
		name = raw.CurrentContext
	}
	ctx, ok := raw.Contexts[name]
	if !ok || ctx == nil {
		return Gardenlogin{}, false
	}
	cl, ok := raw.Clusters[ctx.Cluster]
	if !ok || cl == nil {
		return Gardenlogin{}, false
	}
	ext, ok := cl.Extensions["client.authentication.k8s.io/exec"]
	if !ok || ext == nil {
		return Gardenlogin{}, false
	}
	// loaded from a file: runtime.Unknown (raw JSON); built in memory: kubewing's own type
	b, err := json.Marshal(ext)
	if u, isUnknown := ext.(*runtime.Unknown); isUnknown {
		b, err = u.Raw, nil
	}
	if err != nil {
		return Gardenlogin{}, false
	}
	var e struct {
		ShootRef struct {
			Namespace string `json:"namespace"`
			Name      string `json:"name"`
		} `json:"shootRef"`
		GardenClusterIdentity string `json:"gardenClusterIdentity"`
	}
	if json.Unmarshal(b, &e) != nil || e.GardenClusterIdentity == "" || e.ShootRef.Name == "" {
		return Gardenlogin{}, false
	}
	return Gardenlogin{Garden: e.GardenClusterIdentity, ShootNamespace: e.ShootRef.Namespace, Shoot: e.ShootRef.Name, Namespace: ctx.Namespace}, true
}
