package bridge

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/dguendisch/kubewing/internal/config"
	"github.com/dguendisch/kubewing/internal/gardener"
	"github.com/dguendisch/kubewing/internal/source"
)

func TestImportKubeconfigTrustAndLifetime(t *testing.T) {
	previous := source.KubeconfigTrust
	source.KubeconfigTrust = source.NewTrustStore("")
	t.Cleanup(func() { source.KubeconfigTrust = previous })
	dir := t.TempDir()
	const text = `apiVersion: v1
kind: Config
current-context: clipboard-test
clusters: [{name: c, cluster: {server: "https://clipboard.example"}}]
users: [{name: u, user: {token: clipboard-secret}}]
contexts: [{name: clipboard-test, context: {cluster: c, user: u, namespace: imported-ns}}]
`
	opener := source.NewClusterOpener()
	svc := New(source.NewRegistry(opener), &recorder{}, Options{
		Clusters: config.OpenClusters(dir, config.DefaultRecentClusters),
		// An unrelated broken Gardener config must not block reconnecting an import.
		Gardener: &Gardener{Paths: gardener.Paths{Config: dir}},
	})
	opened, err := svc.ImportKubeconfig(text)
	var required *source.TrustRequired
	if !errors.As(err, &required) || opened.Cluster != "" {
		t.Fatalf("import must wait for trust: %+v %v", opened, err)
	}
	review, err := source.KubeconfigTrust.Review(required.ID)
	if err != nil || review.Context != "clipboard-test" || review.Server != "https://clipboard.example" || len(review.Sources) != 1 || review.Sources[0] != "clipboard (this session)" {
		t.Fatalf("review: %+v %v", review, err)
	}
	// Cancelling the review gives no approval: another attempt still blocks.
	if _, err := svc.ImportKubeconfig(text); !errors.As(err, &required) || required.ID != review.ID {
		t.Fatalf("unapproved retry: %v", err)
	}
	if err := source.KubeconfigTrust.Approve(review.ID, false); err != nil {
		t.Fatal(err)
	}
	opened, err = svc.ImportKubeconfig(text)
	if err != nil || !strings.HasSuffix(opened.Cluster, "/clipboard-test") || opened.Namespace != "imported-ns" {
		t.Fatalf("approved import: %+v %v", opened, err)
	}
	if again, err := svc.ImportKubeconfig(text); err != nil || again.Cluster != opened.Cluster {
		t.Fatalf("approved retry: %+v %v", again, err)
	}
	if _, err := svc.Reconnect(opened.Cluster); err != nil {
		t.Fatalf("reconnect: %v", err)
	}
	svc.recordCluster(opened.Cluster, "clipboard-test")
	if recent := svc.opts.Clusters.List(); len(recent) != 0 {
		t.Fatalf("session-only config recorded in persistent history: %+v", recent)
	}
	if _, err := svc.PaneFavorite(opened.Cluster, "clipboard-test", "imported-ns", "pods"); err == nil || !strings.Contains(err.Error(), "can't be starred") {
		t.Fatalf("session-only config starred: %v", err)
	}
	if files, err := os.ReadDir(dir); err != nil || len(files) != 0 {
		t.Fatalf("session-only import wrote state: %v %v", files, err)
	}
	if _, paths, err := source.Kubeconfig(opened.Cluster); err != nil || len(paths) != 0 {
		t.Fatalf("import is not in memory: %v %v", paths, err)
	}
	// With no source file, relative credential paths have no valid base directory.
	relative := strings.ReplaceAll(text, "token: clipboard-secret", "tokenFile: relative-token")
	if _, err := svc.ImportKubeconfig(relative); err == nil || !strings.Contains(err.Error(), "absolute path") {
		t.Fatalf("relative token file: %v", err)
	}
	// Absolute credential references can be reviewed without reading the file.
	absent := filepath.Join(dir, "absent-token")
	external := strings.ReplaceAll(text, "token: clipboard-secret", "tokenFile: "+absent)
	if _, err := svc.ImportKubeconfig(external); !errors.As(err, &required) {
		t.Fatalf("external token file must be reviewed before access: %v", err)
	}
}
