package bridge

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/pem"
	"errors"
	"fmt"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/dguendisch/kubewing/internal/config"
	"github.com/dguendisch/kubewing/internal/gardener"
	"github.com/dguendisch/kubewing/internal/source"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/tools/clientcmd"
	clientcmdapi "k8s.io/client-go/tools/clientcmd/api"
)

type reconnectGarden struct {
	login []byte
	err   error
}

func (g *reconnectGarden) GetObject(_ context.Context, _, resource, namespace, name string) (*unstructured.Unstructured, error) {
	if g.err != nil {
		return nil, g.err
	}
	if resource == "secrets" && namespace == "garden" && name == "soil.login" {
		return &unstructured.Unstructured{Object: map[string]any{"data": map[string]any{"kubeconfig": base64.StdEncoding.EncodeToString(g.login)}}}, nil
	}
	return nil, apierrors.NewNotFound(schema.GroupResource{Resource: resource}, name)
}

func (*reconnectGarden) ListObjects(context.Context, string, string, string, string) ([]*unstructured.Unstructured, error) {
	return nil, errors.New("unexpected garden list")
}

// Independent certificates ensure this exercises CA rotation as well as the
// endpoint and credentials: the old CA cannot authenticate the new server.
func reconnectAPIServer(t *testing.T, name string) (*httptest.Server, []byte) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	cert := &x509.Certificate{
		SerialNumber: big.NewInt(1), NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour),
		IPAddresses: []net.IP{net.ParseIP("127.0.0.1"), net.ParseIP("::1")},
		KeyUsage:    x509.KeyUsageDigitalSignature | x509.KeyUsageCertSign,
		ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}, IsCA: true, BasicConstraintsValid: true,
	}
	der, err := x509.CreateCertificate(rand.Reader, cert, cert, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/namespaces" || r.Header.Get("Authorization") != "Bearer "+name {
			t.Errorf("unexpected request: %s, authorization %q", r.URL.Path, r.Header.Get("Authorization"))
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"apiVersion":"meta.k8s.io/v1","kind":"PartialObjectMetadataList","items":[{"metadata":{"name":%q}}]}`, name)
	}))
	srv.TLS = &tls.Config{Certificates: []tls.Certificate{{Certificate: [][]byte{der}, PrivateKey: key}}}
	srv.StartTLS()
	t.Cleanup(srv.Close)
	return srv, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
}

func TestReconnectRefreshesGardenerKubeconfig(t *testing.T) {
	previous := source.KubeconfigTrust
	source.KubeconfigTrust = source.NewTrustStore("")
	t.Cleanup(func() { source.KubeconfigTrust = previous })
	oldServer, oldCA := reconnectAPIServer(t, "old")
	newServer, newCA := reconnectAPIServer(t, "new")
	raw := clientcmdapi.NewConfig()
	raw.CurrentContext = "native"
	raw.Contexts["native"] = &clientcmdapi.Context{Cluster: "c", AuthInfo: "u"}
	raw.Clusters["c"] = &clientcmdapi.Cluster{Server: oldServer.URL, CertificateAuthorityData: oldCA}
	raw.AuthInfos["u"] = &clientcmdapi.AuthInfo{Token: "old"}
	garden := &reconnectGarden{}
	setLogin := func() {
		t.Helper()
		var err error
		garden.login, err = clientcmd.Write(*raw)
		if err != nil {
			t.Fatal(err)
		}
	}
	setLogin()
	dir := t.TempDir()
	kc, gc := filepath.Join(dir, "kubeconfig"), filepath.Join(dir, "gardenctl-v2.yaml")
	if err := clientcmd.WriteToFile(*raw, kc); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(gc, fmt.Appendf(nil, "gardens:\n- identity: %s\n  kubeconfig: %q\n", t.Name(), kc), 0o600); err != nil {
		t.Fatal(err)
	}
	opener := source.NewClusterOpener()
	svc := New(source.NewRegistry(opener), &recorder{}, Options{Gardener: &Gardener{Paths: gardener.Paths{Config: gc}, Lookup: garden}})
	review := func(err error) source.TrustReview {
		t.Helper()
		var required *source.TrustRequired
		if !errors.As(err, &required) {
			t.Fatalf("want trust review, got %v", err)
		}
		r, err := source.KubeconfigTrust.Review(required.ID)
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	approve := func(r source.TrustReview) {
		t.Helper()
		if err := source.KubeconfigTrust.Approve(r.ID, false); err != nil {
			t.Fatal(err)
		}
	}
	entry := ClusterEntry{Cluster: config.Cluster{Garden: t.Name(), Seed: "soil"}}
	_, err := svc.OpenCluster(entry)
	oldReview := review(err)
	approve(oldReview)
	o, err := svc.OpenCluster(entry)
	if err != nil {
		t.Fatal(err)
	}
	ref, _ := source.SplitCluster(o.Cluster)
	check := func(want string) {
		t.Helper()
		ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
		defer cancel()
		for _, cluster := range []string{ref + "/", o.Cluster} {
			names, err := opener.Namespaces(ctx, cluster)
			if err != nil || !slices.Equal(names, []string{want}) {
				t.Fatalf("Namespaces(%q) = %v, %v; want [%s]", cluster, names, err, want)
			}
		}
	}
	check("old")
	raw.Clusters["c"].Server, raw.Clusters["c"].CertificateAuthorityData = newServer.URL, newCA
	raw.AuthInfos["u"].Token = "new"
	setLogin()
	_, err = svc.Reconnect(o.Cluster)
	newReview := review(err)
	if newReview.Server != newServer.URL || newReview.CAFingerprint == oldReview.CAFingerprint {
		t.Fatalf("refresh did not review the new endpoint and CA: %+v", newReview)
	}
	check("old") // Waiting for approval (or cancelling it) keeps the old client.
	approve(newReview)
	if _, err := svc.Reconnect(o.Cluster); err != nil {
		t.Fatal(err)
	}
	check("new")
	garden.err = errors.New("garden is unavailable")
	// an unreachable garden: reconnect with the kubeconfig it has, and say why
	if r, err := svc.Reconnect(o.Cluster); err != nil || !strings.Contains(r.Warning, garden.err.Error()) {
		t.Fatalf("refresh error lost: %+v, %v", r, err)
	}
	check("new") // Failed lookups must not discard a working connection.
}
