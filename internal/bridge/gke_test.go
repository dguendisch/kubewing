package bridge

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/dguendisch/kubewing/internal/config"
	"github.com/dguendisch/kubewing/internal/gardener"
	"github.com/dguendisch/kubewing/internal/source"
)

func TestGKESeedSettingsAndTrust(t *testing.T) {
	previous := source.KubeconfigTrust
	source.KubeconfigTrust = source.NewTrustStore("")
	t.Cleanup(func() { source.KubeconfigTrust = previous })
	dir := t.TempDir()
	write := func(name, text string, mode os.FileMode) string {
		t.Helper()
		file := filepath.Join(dir, name)
		if err := os.WriteFile(file, []byte(text), mode); err != nil {
			t.Fatal(err)
		}
		return file
	}
	write("gcloud", `#!/bin/sh
set -eu
printf '%s' "$4" > "$GKE_TEST_CLUSTER"
cat > "$KUBECONFIG" <<EOF
apiVersion: v1
kind: Config
current-context: gke
clusters: [{name: gke, cluster: {server: 'https://$4.example'}}]
contexts: [{name: gke, context: {cluster: gke, user: gke}}]
users: [{name: gke, user: {exec: {command: gke-gcloud-auth-plugin, apiVersion: client.authentication.k8s.io/v1beta1}}}]
EOF
`, 0o700)
	write("gke-gcloud-auth-plugin", "#!/bin/sh\nprintf invoked > \"$GKE_TEST_INVOKED\"\nexit 1\n", 0o700)
	t.Setenv("PATH", dir+string(os.PathListSeparator)+"/bin")
	t.Setenv("GKE_TEST_CLUSTER", filepath.Join(dir, "cluster"))
	t.Setenv("GKE_TEST_INVOKED", filepath.Join(dir, "invoked"))
	kc := write("garden", "apiVersion: v1\nkind: Config\ncurrent-context: garden\nclusters: [{name: garden, cluster: {server: https://garden.example}}]\ncontexts: [{name: garden, context: {cluster: garden}}]\n", 0o600)
	gc := write("gardenctl-v2.yaml", fmt.Sprintf("gardens:\n- identity: %s\n  kubeconfig: %q\n", t.Name(), kc), 0o600)
	settings := func(cluster string) {
		t.Helper()
		write(config.File, fmt.Sprintf("gardener:\n  unmanagedSeeds:\n  - garden: %s\n    seed: soil\n    gke: {cluster: %s, region: europe-west1, project: project-c}\n", t.Name(), cluster), 0o600)
	}
	settings("old-cluster")
	svc := New(source.NewRegistry(source.NewClusterOpener()), &recorder{}, Options{
		ConfigDir: dir,
		Gardener:  &Gardener{Paths: gardener.Paths{Config: gc}, Lookup: &reconnectGarden{}},
	})
	review := func(err error, cluster string) source.TrustReview {
		t.Helper()
		var required *source.TrustRequired
		if !errors.As(err, &required) {
			t.Fatalf("want trust review, got %v", err)
		}
		r, err := source.KubeconfigTrust.Review(required.ID)
		if err != nil || r.Server != "https://"+cluster+".example" {
			t.Fatalf("review: %+v, %v", r, err)
		}
		b, err := os.ReadFile(filepath.Join(dir, "cluster"))
		if err != nil || string(b) != cluster {
			t.Fatalf("configured cluster = %q, %v", b, err)
		}
		if _, err := os.Stat(filepath.Join(dir, "invoked")); !os.IsNotExist(err) {
			t.Fatal("credential plugin ran before review")
		}
		return r
	}
	entry := ClusterEntry{Cluster: config.Cluster{Garden: t.Name(), Seed: "soil"}}
	_, err := svc.OpenCluster(entry)
	r := review(err, "old-cluster")
	if err := source.KubeconfigTrust.Approve(r.ID, false); err != nil {
		t.Fatal(err)
	}
	o, err := svc.OpenCluster(entry)
	if err != nil || !strings.HasSuffix(o.Cluster, "/"+t.Name()+"/seed--soil") {
		t.Fatalf("open: %+v, %v", o, err)
	}
	// Saving a new mapping takes effect on reconnect and changed cluster
	// details still need review before the existing connection is reset.
	settings("new-cluster")
	if cfg := svc.ReloadConfig(); len(cfg.Errors) != 0 {
		t.Fatal(cfg.Errors)
	}
	_, err = svc.Reconnect(o.Cluster)
	review(err, "new-cluster")
}
