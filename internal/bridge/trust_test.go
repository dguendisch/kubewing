package bridge

import (
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/dguendisch/kubewing/internal/config"
	"github.com/dguendisch/kubewing/internal/pipeline"
	"github.com/dguendisch/kubewing/internal/source"
	"k8s.io/client-go/tools/clientcmd"
	clientcmdapi "k8s.io/client-go/tools/clientcmd/api"
)

func TestKubeconfigExecAllowlistSettings(t *testing.T) {
	previous := source.KubeconfigTrust
	source.KubeconfigTrust = source.NewTrustStore("")
	t.Cleanup(func() { source.KubeconfigTrust = previous })
	dir := t.TempDir()
	plugin := filepath.Join(dir, "credential-plugin")
	if err := os.WriteFile(plugin, []byte("#!/bin/sh\nexit 1\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir)
	raw := clientcmdapi.NewConfig()
	raw.CurrentContext = "test"
	raw.Contexts["test"] = &clientcmdapi.Context{Cluster: "c", AuthInfo: "u"}
	raw.Clusters["c"] = &clientcmdapi.Cluster{Server: "https://api.example.com"}
	raw.AuthInfos["u"] = &clientcmdapi.AuthInfo{Exec: &clientcmdapi.ExecConfig{Command: plugin, APIVersion: "client.authentication.k8s.io/v1", InteractiveMode: clientcmdapi.NeverExecInteractiveMode}}
	cluster := source.RegisterConfig(t.Name(), raw) + "/"
	text := "kubeconfigTrust:\n  execAllowlist:\n    - command: credential-plugin\n      domains: [\"*.example.com\"]\n"
	if err := config.WriteFile(dir, config.File, text); err != nil {
		t.Fatal(err)
	}
	opener := source.NewClusterOpener()
	svc := New(source.NewRegistry(opener), &recorder{}, Options{Actor: opener, ConfigDir: dir})
	if err := opener.CheckKubeconfig(cluster); err != nil {
		t.Fatalf("startup did not apply allowlist: %v", err)
	}
	if _, err := svc.PrepareTerminal(cluster, ""); err != nil {
		t.Fatalf("terminal required review: %v", err)
	}
	if _, err := svc.SaveConfig(config.File, "kubeconfigTrust: {execAllowlist: []}\n"); err != nil {
		t.Fatal(err)
	}
	var required *source.TrustRequired
	if err := opener.CheckKubeconfig(cluster); !errors.As(err, &required) {
		t.Fatalf("removing rule did not restore review: %v", err)
	}
	if cfg, err := svc.SaveConfig(config.File, text); err != nil || len(cfg.Errors) != 0 {
		t.Fatalf("save: %v, errors %v", err, cfg.Errors)
	}
	if err := opener.CheckKubeconfig(cluster); err != nil {
		t.Fatalf("save did not reapply allowlist: %v", err)
	}
	// A typo in settings cannot silently grant broader trust.
	if _, err := svc.SaveConfig(config.File, text+"unknown: true\n"); err != nil {
		t.Fatal(err)
	}
	if err := opener.CheckKubeconfig(cluster); !errors.As(err, &required) {
		t.Fatalf("invalid settings retained allowlist: %v", err)
	}
}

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
