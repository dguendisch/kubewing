package gardener

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"k8s.io/client-go/tools/clientcmd"
	clientcmdapi "k8s.io/client-go/tools/clientcmd/api"

	"github.com/dguendisch/kubewing/internal/config"
	"github.com/dguendisch/kubewing/internal/credentialexec"
)

// GCloudLoginRequired marks a failed provider lookup that gcloud explicitly
// says needs a CLI login. The frontend offers an interactive login and may
// retry the lookup once; other provider errors retain their normal handling.
type GCloudLoginRequired struct{ Err error }

func (e *GCloudLoginRequired) Error() string { return "[gcloud-login-required] " + e.Err.Error() }
func (e *GCloudLoginRequired) Unwrap() error { return e.Err }

// gkeKubeconfig delegates both cluster discovery and login integration to the
// Cloud SDK. Go's default GCP authentication uses ADC, a separate credential
// store from `gcloud auth login`. Keep the generated exec plugin for automatic
// token refresh, subject to the same trust review as every other kubeconfig.
func gkeKubeconfig(ctx context.Context, g config.GKECluster) (*clientcmdapi.Config, error) {
	if err := g.Validate(); err != nil {
		return nil, err
	}
	command, err := exec.LookPath("gcloud")
	if err != nil {
		return nil, fmt.Errorf("GKE cluster %s: install the Google Cloud CLI and make gcloud available on kubewing's PATH: %w", g.Cluster, err)
	}
	// Never merge into the user's kubeconfig or change its current context.
	// MkdirTemp creates a private (0700) directory, removed on every exit path.
	dir, err := os.MkdirTemp("", "kubewing-gke-")
	if err != nil {
		return nil, fmt.Errorf("GKE kubeconfig: %w", err)
	}
	defer os.RemoveAll(dir)
	file := filepath.Join(dir, "config")
	cmd := exec.CommandContext(ctx, command, "container", "clusters", "get-credentials", g.Cluster, "--region="+g.Region, "--project="+g.Project, "--quiet")
	cmd.Env = append(os.Environ(),
		"KUBECONFIG="+file,
		"CLOUDSDK_CORE_DISABLE_PROMPTS=1",
		"CLOUDSDK_CONTAINER_USE_APPLICATION_DEFAULT_CREDENTIALS=false",
		"CLOUDSDK_CONTAINER_USE_CLIENT_CERTIFICATE=false",
		"USE_GKE_GCLOUD_AUTH_PLUGIN=True",
	)
	cmd.WaitDelay = time.Second
	// Stdout is discarded; stderr carries gcloud's actionable login errors.
	var diagnostic bytes.Buffer
	cmd.Stderr = &diagnostic
	if err := cmd.Run(); err != nil {
		if ctx.Err() != nil {
			err = ctx.Err()
		}
		failure := fmt.Errorf("GKE cluster %s (project %s, region %s): gcloud get-credentials: %w\n%s", g.Cluster, g.Project, g.Region, err, strings.TrimSpace(diagnostic.String()))
		if ctx.Err() == nil && credentialexec.GCloudLoginNeeded(diagnostic.String()) {
			return nil, &GCloudLoginRequired{Err: failure}
		}
		return nil, failure
	}
	raw, err := clientcmd.LoadFromFile(file)
	if err == nil {
		err = clientcmd.Validate(*raw)
	}
	if err != nil {
		return nil, fmt.Errorf("GKE cluster %s: generated kubeconfig: %w", g.Cluster, err)
	}
	return raw, nil
}
