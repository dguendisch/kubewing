package gardener

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/dguendisch/kubewing/internal/config"
)

const gkeFixture = `apiVersion: v1
kind: Config
current-context: gke_project-c_europe-west1_cluster-a
clusters:
- name: gke
  cluster: {server: https://gke.example, certificate-authority-data: Q0E=}
contexts:
- name: gke_project-c_europe-west1_cluster-a
  context: {cluster: gke, user: gke, namespace: default}
users:
- name: gke
  user:
    exec:
      command: gke-gcloud-auth-plugin
      apiVersion: client.authentication.k8s.io/v1beta1
      provideClusterInfo: true
`

var testGKE = config.GKECluster{Cluster: "cluster-a", Region: "europe-west1", Project: "project-c"}

// Exercise the real subprocess boundary without a Cloud SDK install or login.
// Capture only the test's known variables, never the inherited environment.
func fakeGcloud(t *testing.T, script string) (capture, fixture string) {
	t.Helper()
	dir := t.TempDir()
	capture, fixture = filepath.Join(dir, "capture"), filepath.Join(dir, "fixture")
	if err := os.WriteFile(fixture, []byte(gkeFixture), 0o600); err != nil {
		t.Fatal(err)
	}
	body := `#!/bin/sh
set -eu
printf '%s\n' "$KUBECONFIG" "$@" > "$GKE_TEST_CAPTURE"
` + script
	if err := os.WriteFile(filepath.Join(dir, "gcloud"), []byte(body), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir)
	t.Setenv("GKE_TEST_CAPTURE", capture)
	t.Setenv("GKE_TEST_FIXTURE", fixture)
	return capture, fixture
}

const copyGKEFixture = `/bin/cp "$GKE_TEST_FIXTURE" "$KUBECONFIG"
`

func assertGKECleanup(t *testing.T, capture string) []string {
	t.Helper()
	b, err := os.ReadFile(capture)
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(string(b)), "\n")
	if !strings.HasPrefix(filepath.Base(filepath.Dir(lines[0])), "kubewing-gke-") {
		t.Fatalf("unexpected kubeconfig path %q", lines[0])
	}
	if _, err := os.Stat(filepath.Dir(lines[0])); !os.IsNotExist(err) {
		t.Fatalf("temporary kubeconfig remains: %v", err)
	}
	return lines[1:]
}

func TestGKEKubeconfig(t *testing.T) {
	capture, _ := fakeGcloud(t, `
[ "$CLOUDSDK_CORE_DISABLE_PROMPTS" = 1 ]
[ "$CLOUDSDK_CONTAINER_USE_APPLICATION_DEFAULT_CREDENTIALS" = false ]
[ "$CLOUDSDK_CONTAINER_USE_CLIENT_CERTIFICATE" = false ]
[ "$USE_GKE_GCLOUD_AUTH_PLUGIN" = True ]
[ "$CLOUDSDK_CONFIG" = "$GKE_TEST_CLOUD_CONFIG" ]
[ "$CLOUDSDK_ACTIVE_CONFIG_NAME" = test-config ]
`+copyGKEFixture)
	// A caller's KUBECONFIG list and ADC preferences must not affect this import.
	userConfig := filepath.Join(t.TempDir(), "config")
	const untouched = "original kubeconfig and current context"
	if err := os.WriteFile(userConfig, []byte(untouched), 0o600); err != nil {
		t.Fatal(err)
	}
	envConfig := userConfig + string(os.PathListSeparator) + userConfig + "-other"
	t.Setenv("KUBECONFIG", envConfig)
	t.Setenv("CLOUDSDK_CONTAINER_USE_APPLICATION_DEFAULT_CREDENTIALS", "true")
	t.Setenv("USE_GKE_GCLOUD_AUTH_PLUGIN", "False")
	t.Setenv("CLOUDSDK_CONFIG", t.TempDir())
	t.Setenv("GKE_TEST_CLOUD_CONFIG", os.Getenv("CLOUDSDK_CONFIG"))
	t.Setenv("CLOUDSDK_ACTIVE_CONFIG_NAME", "test-config")
	raw, err := gkeKubeconfig(t.Context(), testGKE)
	if err != nil {
		t.Fatal(err)
	}
	if raw.Clusters["gke"].Server != "https://gke.example" || string(raw.Clusters["gke"].CertificateAuthorityData) != "CA" || raw.AuthInfos["gke"].Exec.Command != "gke-gcloud-auth-plugin" {
		t.Fatalf("generated kubeconfig: %+v", raw)
	}
	wantArgs := []string{"container", "clusters", "get-credentials", "cluster-a", "--region=europe-west1", "--project=project-c", "--quiet"}
	if got := assertGKECleanup(t, capture); !slices.Equal(got, wantArgs) {
		t.Fatalf("arguments: %v", got)
	}
	b, err := os.ReadFile(userConfig)
	if err != nil || string(b) != untouched || os.Getenv("KUBECONFIG") != envConfig {
		t.Fatalf("user kubeconfig or environment changed: %q, %v", b, err)
	}
}

func TestGKEFailures(t *testing.T) {
	t.Run("login instructions", func(t *testing.T) {
		capture, _ := fakeGcloud(t, "echo 'Reauthentication failed. Please run: gcloud auth login' >&2\nexit 1\n")
		_, err := gkeKubeconfig(t.Context(), testGKE)
		if err == nil || !strings.Contains(err.Error(), "gcloud auth login") || !strings.Contains(err.Error(), "project-c") {
			t.Fatalf("login error: %v", err)
		}
		var login *GCloudLoginRequired
		if !errors.As(err, &login) {
			t.Fatalf("missing interactive recovery: %v", err)
		}
		assertGKECleanup(t, capture)
	})
	t.Run("permission failure does not ask for login", func(t *testing.T) {
		capture, _ := fakeGcloud(t, "echo 'PERMISSION_DENIED: missing container.clusters.get' >&2\nexit 1\n")
		_, err := gkeKubeconfig(t.Context(), testGKE)
		var login *GCloudLoginRequired
		if err == nil || errors.As(err, &login) {
			t.Fatalf("permission error: %v", err)
		}
		assertGKECleanup(t, capture)
	})
	t.Run("missing CLI", func(t *testing.T) {
		t.Setenv("PATH", t.TempDir())
		if _, err := gkeKubeconfig(t.Context(), testGKE); err == nil || !strings.Contains(err.Error(), "install the Google Cloud CLI") {
			t.Fatalf("missing CLI: %v", err)
		}
	})
	for _, content := range []string{"", "[broken", "current-context: missing\n"} {
		t.Run("invalid kubeconfig "+content, func(t *testing.T) {
			capture, fixture := fakeGcloud(t, copyGKEFixture)
			if err := os.WriteFile(fixture, []byte(content), 0o600); err != nil {
				t.Fatal(err)
			}
			if _, err := gkeKubeconfig(t.Context(), testGKE); err == nil || !strings.Contains(err.Error(), "generated kubeconfig") {
				t.Fatalf("invalid kubeconfig: %v", err)
			}
			assertGKECleanup(t, capture)
		})
	}
	t.Run("cancel running command", func(t *testing.T) {
		capture, _ := fakeGcloud(t, "exec /bin/sleep 30\n")
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		done := make(chan error, 1)
		go func() { _, err := gkeKubeconfig(ctx, testGKE); done <- err }()
		deadline := time.After(5 * time.Second)
		for {
			if b, err := os.ReadFile(capture); err == nil && strings.Contains(string(b), "--quiet") {
				break
			}
			select {
			case <-deadline:
				t.Fatal("gcloud did not start")
			case err := <-done:
				t.Fatalf("gcloud exited early: %v", err)
			case <-time.After(10 * time.Millisecond):
			}
		}
		cancel()
		select {
		case err := <-done:
			if !errors.Is(err, context.Canceled) {
				t.Fatalf("cancellation: %v", err)
			}
		case <-time.After(3 * time.Second):
			t.Fatal("gcloud was not canceled")
		}
		assertGKECleanup(t, capture)
	})
}

func TestResolveGKESeedAndRefresh(t *testing.T) {
	capture, fixture := fakeGcloud(t, copyGKEFixture)
	r, f, reg := testResolver(t)
	r.Config.Gardens[0].Alias = "alias"
	r.UnmanagedSeeds = []config.SeedMapping{{Garden: "live", Seed: "gke", GKE: &testGKE}}
	f.add(shoots, "garden-foo", "bar", shootObj("shoot--foo--bar", "gke"))
	cp, err := r.Resolve(t.Context(), Target{Garden: "alias", Namespace: "garden-foo", Shoot: "bar", ControlPlane: true})
	if err != nil {
		t.Fatal(err)
	}
	seed, err := r.Resolve(t.Context(), Target{Garden: "live", Seed: "gke"})
	if err != nil || cp.Cluster != seed.Cluster || cp.Namespace != "shoot--foo--bar" || seed.Namespace != "" || seed.Seed != (Seed{Name: "gke", Known: true}) {
		t.Fatalf("control plane %+v, seed %+v: %v", cp, seed, err)
	}
	key := "seed:live/gke"
	raw := reg[key]
	if raw.CurrentContext != "live/seed--gke" || raw.Contexts[raw.CurrentContext].Namespace != "" || raw.AuthInfos["gke"].Exec.Command != "gke-gcloud-auth-plugin" {
		t.Fatalf("seed kubeconfig: %+v", raw)
	}
	for _, call := range f.calls {
		if strings.Contains(call, " secrets ") {
			t.Fatalf("mapped seed looked up a secret: %s", call)
		}
	}
	if err := os.WriteFile(fixture, []byte(strings.ReplaceAll(gkeFixture, "gke.example", "new.example")), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := r.Refresh(t.Context(), key); err != nil || reg[key].Clusters["gke"].Server != "https://new.example" || r.register(key, reg[key])+"/"+reg[key].CurrentContext != seed.Cluster {
		t.Fatalf("refresh: %v", err)
	}
	assertGKECleanup(t, capture)
	// A configured provider failure must not fall back to a different identity
	// from a login secret or discard the last usable kubeconfig.
	_, _ = fakeGcloud(t, "echo 'Please run: gcloud auth login' >&2\nexit 1\n")
	raw = reg[key]
	f.calls = nil
	if err := r.Refresh(t.Context(), key); err == nil || !strings.Contains(err.Error(), "gcloud auth login") || reg[key] != raw {
		t.Fatalf("failed refresh: %v", err)
	}
	if len(f.calls) != 1 || strings.Contains(f.calls[0], "secrets") {
		t.Fatalf("provider error fell back: %v", f.calls)
	}
}

func TestGKESeedMappingScope(t *testing.T) {
	for _, garden := range []string{"live", "elsewhere"} {
		t.Run(garden, func(t *testing.T) {
			capture, _ := fakeGcloud(t, "echo 'must not run' >&2\nexit 1\n")
			r, f, _ := testResolver(t)
			r.UnmanagedSeeds = []config.SeedMapping{{Garden: garden, Seed: "soil", GKE: &testGKE}}
			if garden == "live" {
				f.add(managedSeeds, "garden", "soil", map[string]any{"spec": map[string]any{"shoot": map[string]any{"name": "soil-shoot"}}})
				f.add(shoots, "garden", "soil-shoot", shootObj("shoot--garden--soil", "root"))
				f.add("configmaps", "garden", "soil-shoot.ca-cluster", ca())
				if o, err := r.Resolve(t.Context(), Target{Garden: "live", Seed: "soil"}); err != nil || !o.Seed.Managed {
					t.Fatalf("managed seed: %+v %v", o, err)
				}
			} else if _, err := r.Resolve(t.Context(), Target{Garden: "live", Seed: "soil"}); err == nil || !strings.Contains(err.Error(), "no login secret") {
				t.Fatalf("unmapped garden: %v", err)
			}
			if _, err := r.Resolve(t.Context(), Target{Garden: "live", Seed: "other-seed"}); err == nil || !strings.Contains(err.Error(), "no login secret") {
				t.Fatalf("unmapped seed: %v", err)
			}
			if _, err := os.Stat(capture); !os.IsNotExist(err) {
				t.Fatalf("gcloud ran for an unmapped or managed seed: %v", err)
			}
		})
	}
}
