package source

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"k8s.io/client-go/tools/clientcmd"
	clientcmdapi "k8s.io/client-go/tools/clientcmd/api"
)

func TestLaunchPathUsedForTrustAndShell(t *testing.T) {
	trustStoreForTest(t, "")
	dir := t.TempDir()
	plugin := filepath.Join(dir, "terminal-credential-plugin")
	if err := os.WriteFile(plugin, []byte("#!/bin/sh\nexit 1\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	raw := trustConfig()
	raw.AuthInfos["u"].Exec = &clientcmdapi.ExecConfig{
		Command: filepath.Base(plugin), APIVersion: "client.authentication.k8s.io/v1",
		InteractiveMode: clientcmdapi.NeverExecInteractiveMode,
	}
	file := filepath.Join(dir, "config")
	if err := clientcmd.WriteToFile(*raw, file); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", t.TempDir())
	cluster := RegisterKubeconfigEnvironment([]string{file}, []string{"PATH=" + dir, "CLOUDSDK_AUTH_ACCESS_TOKEN=private-launch-token"}) + "/"
	_, err := Connect(cluster)
	review := requireReview(t, err)
	resolved, err := filepath.EvalSymlinks(plugin)
	if err != nil || review.Command != resolved {
		t.Fatalf("did not review the terminal's executable: %q, %v", review.Command, err)
	}
	if data, err := json.Marshal(review); err != nil || strings.Contains(string(data), "private-launch-token") {
		t.Fatal("inherited credentials leaked into trust review")
	}
	if err := KubeconfigTrust.Approve(review.ID, false); err != nil {
		t.Fatal(err)
	}
	file, cleanup, err := ShellKubeconfig(cluster, "")
	if err != nil {
		t.Fatal(err)
	}
	defer cleanup()
	data, err := os.ReadFile(file)
	if err != nil || strings.Contains(string(data), "private-launch-token") {
		t.Fatal("launch environment leaked into shell kubeconfig")
	}
	written, err := clientcmd.Load(data)
	if err != nil || written.AuthInfos["u"].Exec.Command != resolved {
		t.Fatal("shell did not retain the reviewed executable")
	}
	if _, err := credentialExecutable(filepath.Base(plugin), os.Environ()); err == nil {
		t.Fatal("launch changed the process PATH")
	}
}
