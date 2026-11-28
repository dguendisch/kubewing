package bridge

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/dguendisch/kubewing/internal/catalog"
	"github.com/dguendisch/kubewing/internal/config"
	"github.com/dguendisch/kubewing/internal/source"
)

// catalogOpener resolves only "pods" and records which clusters the
// catalog asked about.
type catalogOpener struct {
	stormOpener
	mu    sync.Mutex
	asked map[string]int
}

func (o *catalogOpener) Resolve(_, resource string) (source.Resolved, error) {
	if resource != "pods" {
		return source.Resolved{}, errors.New("the server doesn't have a resource type")
	}
	return source.Resolved{Kind: "Pod", Namespaced: true}, nil
}

func (o *catalogOpener) ResourceTypes(_ context.Context, cluster string, _ bool) ([]source.ResourceType, error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.asked[cluster]++
	return []source.ResourceType{{Name: "pods", Version: "v1", Namespaced: true}}, nil
}

func (o *catalogOpener) Namespaces(context.Context, string) ([]string, error) {
	return []string{"ns"}, nil
}

func (o *catalogOpener) Changes(ctx context.Context, _ string, _ chan<- source.Change) { <-ctx.Done() }

func (o *catalogOpener) count(cluster string) int {
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.asked[cluster]
}

func TestCatalogOnlyForOpenedContexts(t *testing.T) {
	op := &catalogOpener{stormOpener: stormOpener{n: 1}, asked: map[string]int{}}
	cat := catalog.New(op, catalog.Options{Debounce: time.Millisecond})
	defer cat.Close()
	svc := New(source.NewRegistry(op), &recorder{}, Options{Catalog: cat})

	// asking about a context must not connect to it (no background logins)
	if s := svc.Catalog("prod"); s.Loading || len(s.Resources) != 0 {
		t.Fatalf("untouched context: %+v", s)
	}
	res, err := svc.Open("source: {cluster: dev, resource: pods, namespace: ns}")
	if err != nil {
		t.Fatal(err)
	}
	defer svc.Close(res.Pane)
	deadline := time.Now().Add(2 * time.Second)
	for s := svc.Catalog("dev"); s.Loading || len(s.Resources) == 0; s = svc.Catalog("dev") {
		if time.Now().After(deadline) {
			t.Fatalf("catalog for opened context never loaded: %+v", s)
		}
		time.Sleep(5 * time.Millisecond)
	}

	// a resolve miss (maybe a new CRD) refetches resource types
	before := op.count("dev")
	if _, err := svc.Open("source: {cluster: dev, resource: shoots}"); err == nil {
		t.Fatal("want resolve error")
	}
	for op.count("dev") == before {
		if time.Now().After(deadline) {
			t.Fatal("resolve miss did not refetch resource types")
		}
		time.Sleep(5 * time.Millisecond)
	}
	if op.count("prod") != 0 {
		t.Fatal("catalog connected to a context nobody opened")
	}
}

func TestCatalogAfterExplicitClusterOpen(t *testing.T) {
	const text = `apiVersion: v1
kind: Config
current-context: first
clusters: [{name: c, cluster: {server: "https://completion.example"}}]
contexts:
- {name: first, context: {cluster: c}}
- {name: second, context: {cluster: c}}
`
	for _, kind := range []string{"file", "recent", "clipboard"} {
		t.Run(kind, func(t *testing.T) {
			previous := source.KubeconfigTrust
			source.KubeconfigTrust = source.NewTrustStore("")
			t.Cleanup(func() { source.KubeconfigTrust = previous })
			op := &catalogOpener{asked: map[string]int{}}
			cat := catalog.New(op, catalog.Options{})
			defer cat.Close()
			// Real trust checks, with discovery served by the fake catalog.
			svc := New(source.NewRegistry(source.NewClusterOpener()), &recorder{}, Options{Catalog: cat})
			path := filepath.Join(t.TempDir(), "kubeconfig")
			if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
				t.Fatal(err)
			}
			ref := source.RegisterKubeconfig([]string{path})
			want, untouched := ref+"/first", ref+"/second"
			entry := ClusterEntry{Cluster: config.Cluster{Kubeconfig: []string{path}}}
			open := func() (ClusterOpen, error) { return svc.OpenCluster(entry) }
			switch kind {
			case "recent":
				entry.Context = "second"
				if err := svc.opts.Clusters.Add(entry.Cluster); err != nil {
					t.Fatal(err)
				}
				entry = svc.Clusters().Recent[0]
				want, untouched = untouched, want
			case "clipboard":
				var err error
				want, _, err = source.ImportKubeconfig(text)
				if err != nil {
					t.Fatal(err)
				}
				ref, _ = source.SplitCluster(want)
				untouched = ref + "/second"
				open = func() (ClusterOpen, error) { return svc.ImportKubeconfig(text) }
			}
			_, err := open()
			var required *source.TrustRequired
			if !errors.As(err, &required) {
				t.Fatalf("want trust review, got %v", err)
			}
			if snap := svc.Catalog(want); snap.Gen != 0 {
				t.Fatalf("discovery started before approval: %+v", snap)
			}
			if err := source.KubeconfigTrust.Approve(required.ID, false); err != nil {
				t.Fatal(err)
			}
			opened, err := open()
			if err != nil || opened.Cluster != want {
				t.Fatalf("open: %+v %v, want %q", opened, err, want)
			}
			if snap := svc.Catalog(want); snap.Gen == 0 {
				t.Fatal("explicit cluster open did not start completion before a resource was listed")
			}
			deadline := time.Now().Add(2 * time.Second)
			for snap := svc.Catalog(want); snap.Loading || len(snap.Resources) != 1 || len(snap.Namespaces) != 1; snap = svc.Catalog(want) {
				if time.Now().After(deadline) {
					t.Fatalf("completion never loaded: %+v", snap)
				}
				time.Sleep(5 * time.Millisecond)
			}
			if snap := svc.Catalog(untouched); snap.Gen != 0 || op.count(untouched) != 0 {
				t.Fatalf("discovery started for another context: %+v", snap)
			}
		})
	}
}
