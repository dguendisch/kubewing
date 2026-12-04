package bridge

import (
	"cmp"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/dguendisch/kubewing/internal/config"
	"github.com/dguendisch/kubewing/internal/gardener"
	"github.com/dguendisch/kubewing/internal/source"
	"github.com/dguendisch/kubewing/internal/tape"
)

// ⌘J's Observability Links: a garden's shoot row lists its own UIs, then
// its managed seed's ("Seed …"); one on an unmanaged seed only its own. A
// pane on the shoot (or its control plane) offers them on any row, the
// shoot read in the garden; rows of other clusters have none.
func TestObservabilityLinks(t *testing.T) {
	root, _ := filepath.Abs("../..")
	t.Chdir(root)
	op := &tape.Opener{Tapes: map[string]*tape.Tape{}}
	for _, n := range []string{"garden-shoots", "garden-projects", "garden-cas", "garden-seeds", "garden-managedseeds", "e2e-static"} {
		tp, err := tape.Load("testdata/tapes/" + n + ".yaml")
		if err != nil {
			t.Fatal(err)
		}
		op.Tapes[n] = tp
		op.Tapes[tp.Pipeline.Source.Resource] = tp
	}
	svc := New(source.NewRegistry(op), &eventLog{events: map[string][]any{}}, Options{
		Actor: op, Clusters: config.OpenClusters("", config.DefaultRecentClusters),
		Gardener: &Gardener{Paths: gardener.Paths{Config: "testdata/garden/gardenctl-v2.yaml"}, Lookup: op},
	})
	g, err := svc.OpenCluster(ClusterEntry{Cluster: config.Cluster{Garden: "tape-garden"}})
	if err != nil {
		t.Fatal(err)
	}
	baz := []gardener.Dashboard{
		{Label: "Plutono", URL: "https://plutono-foo--baz.ingress.loam.tape.example"},
		{Label: "VictoriaLogs", URL: "https://victoria-logs-foo--baz.ingress.loam.tape.example"},
		{Label: "Prometheus", URL: "https://prometheus-foo--baz.ingress.loam.tape.example"},
		{Label: "Plutono", URL: "https://plutono-garden--loam.ingress.soil.tape.example"},
		{Label: "Prometheus", URL: "https://prometheus-garden--loam.ingress.soil.tape.example"},
	}

	shoots := openSynced(t, svc, "source: {cluster: \""+g.Cluster+"\", resource: shoots}", 3)
	if rel, err := svc.Relations(shoots.Pane, "shoot-baz"); err != nil || !rel.Observability {
		t.Fatalf("shoot row offers none: %+v %v", rel, err)
	}
	if got, err := svc.ObservabilityLinks(shoots.Pane, "shoot-baz"); err != nil || !reflect.DeepEqual(flat(got), baz) ||
		!reflect.DeepEqual(outline(got), []string{"Shoot links · shoot foo/baz", "  Plutono", "  VictoriaLogs", "  Prometheus", "Seed links · seed loam", "  Plutono", "  Prometheus"}) {
		t.Errorf("shoot baz: %+v %v", got, err)
	}
	// bar runs on soil, an unmanaged seed, and advertises no UI: the menu says why
	if got, err := svc.ObservabilityLinks(shoots.Pane, "shoot-bar"); err != nil || got.Groups[0].Links == nil ||
		!reflect.DeepEqual(outline(got), []string{"Shoot links · shoot foo/bar advertises none", "Seed links · seed soil isn't a managed seed"}) {
		t.Errorf("shoot bar: %+v %v", got, err)
	}
	// the managed seed's shoot: its own UIs, its seed soil unmanaged
	if got, err := svc.ObservabilityLinks(shoots.Pane, "shoot-loam"); err != nil ||
		!reflect.DeepEqual(outline(got), []string{"Shoot links · shoot garden/loam", "  Plutono", "  Prometheus", "Seed links · seed soil isn't a managed seed"}) {
		t.Errorf("shoot loam: %+v %v", got, err)
	}

	// any row of a pane on the shoot: the shoot read in the garden
	o, err := svc.OpenCluster(ClusterEntry{Cluster: config.Cluster{Garden: "tape-garden", Namespace: "garden-foo", Shoot: "baz"}})
	if err != nil {
		t.Fatal(err)
	}
	pods := openSynced(t, svc, "source: {cluster: \""+o.Cluster+"\", resource: e2e-static}", 8)
	if rel, err := svc.Relations(pods.Pane, "s-web-0"); err != nil || !rel.Observability {
		t.Fatalf("pod on the shoot offers none: %+v %v", rel, err)
	}
	if got, err := svc.ObservabilityLinks(pods.Pane, "s-web-0"); err != nil || !reflect.DeepEqual(flat(got), baz) {
		t.Errorf("pod on shoot baz: %+v %v", got, err)
	}
	// its control plane: the same shoot
	cp, err := svc.OpenCluster(ClusterEntry{Cluster: config.Cluster{Garden: "tape-garden", Namespace: "garden-foo", Shoot: "baz", ControlPlane: true}})
	if err != nil {
		t.Fatal(err)
	}
	if st, ok := svc.shootTarget(cp.Cluster, cp.Namespace); !ok || st != (gardener.Target{Garden: "tape-garden", Project: "foo", Namespace: "garden-foo", Shoot: "baz"}) {
		t.Errorf("control plane: %+v %v", st, ok)
	}
	// the seed itself (another namespace there) is no shoot
	if _, ok := svc.shootTarget(cp.Cluster, "kube-system"); ok {
		t.Error("the seed is on a shoot")
	}
	// its own shoot's namespace is no namespaced shoot (its links are the pane's), another one's is
	if _, ok := svc.namespacedShoot(cp.Cluster, cp.Namespace, "shoot--foo--baz"); ok {
		t.Error("the control plane's own shoot is namespaced")
	}
	if nt, ok := svc.namespacedShoot(cp.Cluster, "", "shoot--foo--bar"); !ok || nt != (gardener.Target{Garden: "tape-garden", Project: "foo", Shoot: "bar"}) {
		t.Errorf("a row of another control plane on the seed: %+v %v", nt, ok)
	}

	// the managed seed's shoot (seed loam's cluster), on baz's control plane namespace:
	// baz's links first, then loam's own, its seed soil unmanaged
	ls, err := svc.OpenCluster(ClusterEntry{Cluster: config.Cluster{Garden: "tape-garden", Namespace: "garden", Shoot: "loam"}})
	if err != nil {
		t.Fatal(err)
	}
	onSeed := openSynced(t, svc, "source: {cluster: \""+ls.Cluster+"\", namespace: shoot--foo--baz, resource: e2e-static}", 8)
	if rel, err := svc.Relations(onSeed.Pane, "s-web-0"); err != nil || !rel.Observability {
		t.Fatalf("on the managed seed's shoot: %+v %v", rel, err)
	}
	if got, err := svc.ObservabilityLinks(onSeed.Pane, "s-web-0"); err != nil || !reflect.DeepEqual(flat(got), baz) || !reflect.DeepEqual(outline(got), []string{
		"Namespaced Shoot links · shoot foo/baz", "  Plutono", "  VictoriaLogs", "  Prometheus",
		"Shoot links · shoot garden/loam", "  Plutono", "  Prometheus",
		"Seed links · seed soil isn't a managed seed",
	}) {
		t.Errorf("on the managed seed's shoot: %+v %v", got, err)
	}
	// a shoot gone from the garden: why, the cluster's own still listed
	gone := openSynced(t, svc, "source: {cluster: \""+ls.Cluster+"\", namespace: shoot--foo--gone, resource: e2e-static}", 8)
	if got, err := svc.ObservabilityLinks(gone.Pane, "s-web-0"); err != nil || len(flat(got)) != 2 || !strings.HasPrefix(got.Groups[0].Note, "shoot foo/gone: ") {
		t.Errorf("a gone namespaced shoot: %+v %v", got, err)
	}

	// neither a shoot nor on one: nothing offered, nothing to list
	other := openSynced(t, svc, "source: {resource: e2e-static}", 8)
	if rel, err := svc.Relations(other.Pane, "s-web-0"); err != nil || rel.Observability {
		t.Errorf("elsewhere: %+v %v", rel, err)
	}
	if _, err := svc.ObservabilityLinks(other.Pane, "s-web-0"); err == nil {
		t.Error("links elsewhere")
	}
}

// flat is every group's links, in order.
func flat(r ObservabilityLinksResult) []gardener.Dashboard {
	var out []gardener.Dashboard
	for _, g := range r.Groups {
		out = append(out, g.Links...)
	}
	return out
}

// outline is the submenu as shown: each group's header with its note (else what it's of), then its links.
func outline(r ObservabilityLinksResult) []string {
	var out []string
	for _, g := range r.Groups {
		out = append(out, g.Label+" · "+cmp.Or(g.Note, g.Of))
		for _, l := range g.Links {
			out = append(out, "  "+l.Label)
		}
	}
	return out
}
