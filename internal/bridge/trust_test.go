package bridge

import (
	"errors"
	"path/filepath"
	"testing"

	"github.com/dguendisch/kubewing/internal/config"
	"github.com/dguendisch/kubewing/internal/pipeline"
	"github.com/dguendisch/kubewing/internal/source"
	"k8s.io/client-go/tools/clientcmd"
	clientcmdapi "k8s.io/client-go/tools/clientcmd/api"
)

// These paths may otherwise start discovery or a shell asynchronously, losing
// the review error. All must return it to the initiating frontend request.
func TestKubeconfigTrustBeforeBackgroundWork(t *testing.T) {
	raw := clientcmdapi.NewConfig()
	raw.CurrentContext = "review"
	raw.Contexts["review"] = &clientcmdapi.Context{Cluster: "c", AuthInfo: "u"}
	raw.Clusters["c"] = &clientcmdapi.Cluster{Server: "https://127.0.0.1:1"}
	raw.AuthInfos["u"] = &clientcmdapi.AuthInfo{TokenFile: filepath.Join(t.TempDir(), "must-not-read")}
	f := filepath.Join(t.TempDir(), "kubeconfig")
	if err := clientcmd.WriteToFile(*raw, f); err != nil {
		t.Fatal(err)
	}
	cluster := source.RegisterKubeconfig([]string{f}) + "/review"
	opener := source.NewClusterOpener()
	svc := New(source.NewRegistry(opener), &recorder{}, Options{Actor: opener})
	check := func(err error) {
		t.Helper()
		var required *source.TrustRequired
		if !errors.As(err, &required) {
			t.Fatalf("want trust review before any work, got %v", err)
		}
	}
	_, err := svc.OpenPipeline(pipeline.Pipeline{Source: pipeline.Source{Cluster: cluster, Resource: source.AllResources, Namespace: "default"}})
	check(err)
	_, err = svc.OpenCluster(ClusterEntry{Cluster: config.Cluster{Kubeconfig: []string{f}, Context: "review"}})
	check(err)
	_, err = svc.Reconnect(cluster)
	check(err)
	_, err = svc.PrepareTerminal(cluster, "")
	check(err)
	if opener.Connected(cluster) {
		t.Fatal("unapproved connection was cached")
	}
}
