package bridge

import (
	"encoding/base64"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"

	"github.com/dguendisch/kubewing/internal/config"
	"github.com/dguendisch/kubewing/internal/gardener"
	"github.com/dguendisch/kubewing/internal/relations"
	"github.com/dguendisch/kubewing/internal/source"
	"github.com/dguendisch/kubewing/internal/tape"
)

type fixedClock struct{ t time.Time }

func (c fixedClock) Now() time.Time { return c.t }

func TestClusterLimitReload(t *testing.T) {
	dir := t.TempDir()
	if err := config.WriteFile(dir, config.File, "clusters: {recentLimit: 150}\n"); err != nil {
		t.Fatal(err)
	}
	svc := New(source.NewRegistry(&tape.Opener{}), &eventLog{events: map[string][]any{}}, Options{
		ConfigDir: dir, Clusters: config.OpenClusters(dir, 150),
	})
	for i := range 155 {
		if err := svc.opts.Clusters.Add(config.Cluster{Context: fmt.Sprint("c", i)}); err != nil {
			t.Fatal(err)
		}
	}
	if got := svc.Clusters().Recent; len(got) != 150 || got[0].Context != "c154" || got[149].Context != "c5" {
		t.Fatalf("initial limit: %+v", got)
	}
	if cfg, err := svc.SaveConfig(config.File, "clusters: {recentLimit: 2}\n"); err != nil || len(cfg.Errors) != 0 {
		t.Fatalf("save: %v %v", err, cfg.Errors)
	}
	if got := svc.Clusters().Recent; len(got) != 2 || got[0].Context != "c154" || got[1].Context != "c153" {
		t.Fatalf("lowered limit: %+v", got)
	}
	if got := config.OpenClusters(dir, 150).List(); len(got) != 2 {
		t.Fatalf("saved after reload: %d entries", len(got))
	}
	if cfg, err := svc.SaveConfig(config.File, "clusters: {recentLimit: 3}\n"); err != nil || len(cfg.Errors) != 0 {
		t.Fatalf("save: %v %v", err, cfg.Errors)
	}
	if err := svc.opts.Clusters.Add(config.Cluster{Context: "new"}); err != nil {
		t.Fatal(err)
	}
	if got := svc.Clusters().Recent; len(got) != 3 || got[0].Context != "new" || got[2].Context != "c153" {
		t.Fatalf("raised limit: %+v", got)
	}
}

func TestClusterLimitAfterMergingAndPairing(t *testing.T) {
	root, _ := filepath.Abs("../..")
	t.Chdir(root)
	at := time.Date(2026, 11, 2, 10, 0, 0, 0, time.UTC)
	sessions, err := gardener.PrepareSessions(filepath.Join(t.TempDir(), "garden", "sessions"))
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"newest", "oldest"} {
		target := filepath.Join(sessions, name, "target.yaml")
		if err := os.MkdirAll(filepath.Dir(target), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(target, []byte("garden: tape-garden\nproject: foo\nshoot: "+name+"\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		used := at.Add(time.Minute)
		if name == "oldest" {
			used = at.Add(-3 * time.Minute)
		}
		if err := os.Chtimes(target, used, used); err != nil {
			t.Fatal(err)
		}
	}
	cfg := config.Defaults("")
	cfg.Config.Clusters.RecentLimit = 3
	svc := New(source.NewRegistry(&tape.Opener{}), &eventLog{events: map[string][]any{}}, Options{
		Config: &cfg, Gardener: &Gardener{Paths: gardener.Paths{Config: "testdata/garden/gardenctl-v2.yaml", Sessions: sessions}},
	})
	for _, c := range []config.Cluster{
		{Context: "context", Used: at.Add(-2 * time.Minute)},
		{Garden: "tape-garden", Project: "foo", Shoot: "paired", ControlPlane: true, Used: at.Add(-time.Minute)},
		{Garden: "tape-garden", Project: "foo", Shoot: "paired", Used: at},
	} {
		if err := svc.opts.Clusters.Add(c); err != nil {
			t.Fatal(err)
		}
	}
	l := svc.Clusters()
	if len(l.Errors) != 0 || len(l.Recent) != 3 || len(l.Gardens) != 2 {
		t.Fatalf("list: %+v", l)
	}
	if l.Recent[0].Shoot != "newest" || l.Recent[0].From != "gardenctl" || l.Recent[1].Shoot != "paired" || l.Recent[2].Context != "context" {
		t.Fatalf("recency and limit after pairing: %+v", l.Recent)
	}
	if alt := l.Recent[1].Alt; alt == nil || !alt.ControlPlane || !alt.Used.Equal(at.Add(-time.Minute)) {
		t.Fatalf("paired control plane: %+v", alt)
	}
}

// The clusters dialog's backend on the test garden (testdata/garden, its
// objects in the tapes): a dashboard URL matches, resolves to a shoot
// kubeconfig of its own and is remembered; a gardenctl session's target is
// listed until it is opened.
func TestClusters(t *testing.T) {
	root, _ := filepath.Abs("../..")
	t.Chdir(root) // the test garden's kubeconfig path is relative to the repository
	op := &tape.Opener{Tapes: map[string]*tape.Tape{}}
	for _, n := range []string{"garden-shoots", "garden-projects", "garden-cas", "e2e-static"} {
		tp, err := tape.Load("testdata/tapes/" + n + ".yaml")
		if err != nil {
			t.Fatal(err)
		}
		op.Tapes[n] = tp
		op.Tapes[tp.Pipeline.Source.Resource] = tp
	}
	cfg := config.Defaults("")
	cfg.Config.Contexts = []config.ContextRule{{Match: "tape-garden/*", Label: "TG", ReadOnly: true}}
	at := time.Date(2026, 11, 2, 10, 0, 0, 0, time.UTC)
	state := t.TempDir()
	// a session's target is as old as its file: a copy set before the clock, not
	// whenever the checkout wrote testdata (later than opening a cluster, on CI)
	b, err := os.ReadFile("testdata/garden/sessions/term1/target.yaml")
	if err != nil {
		t.Fatal(err)
	}
	sessions, err := gardener.PrepareSessions(filepath.Join(t.TempDir(), "garden", "sessions"))
	if err != nil {
		t.Fatal(err)
	}
	target := filepath.Join(sessions, "term1", "target.yaml")
	if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(target, b, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(target, at.Add(-time.Minute), at.Add(-time.Minute)); err != nil {
		t.Fatal(err)
	}
	svc := New(source.NewRegistry(op), &eventLog{events: map[string][]any{}}, Options{
		Actor: op, Config: &cfg, Clock: fixedClock{at},
		Clusters: config.OpenClusters(state, config.DefaultRecentClusters),
		Gardener: &Gardener{Paths: gardener.Paths{Config: "testdata/garden/gardenctl-v2.yaml", Sessions: sessions}, Lookup: op},
	})

	l := svc.Clusters()
	if len(l.Errors) != 0 || len(l.Gardens) != 2 || l.Gardens[1].Disabled == "" {
		t.Fatalf("gardens: %+v %v", l.Gardens, l.Errors)
	}
	if len(l.Recent) != 1 || l.Recent[0].From != "gardenctl" || l.Recent[0].Shoot != "old" || l.Recent[0].Name != "tape-garden/shoot--foo--old" || l.Recent[0].Rule.Label != "TG" {
		t.Fatalf("recent: %+v", l.Recent)
	}
	// a shoot is one entry: its control plane, never used, is its alt
	if a := l.Recent[0].Alt; a == nil || !a.ControlPlane || a.Shoot != "old" || !a.Used.IsZero() || a.From != "gardenctl" {
		t.Fatalf("recent alt: %+v", a)
	}

	m, err := svc.MatchTarget("https://dashboard.tape.example/namespace/garden-foo/shoots/bar")
	if err != nil || len(m) != 1 || m[0].Name != "tape-garden/shoot--foo--bar" || m[0].Alt == nil || !m[0].Alt.ControlPlane || m[0].Rule.Label != "TG" {
		t.Fatalf("match: %+v %v", m, err)
	}
	// and its Shoot object in the garden: the project's namespace, on the shoots narrowed to it
	if g := m[0].InGarden; g == nil || g.Garden != "tape-garden" || g.Shoot != "" || g.Namespace != "garden-foo" || g.Name != "tape-garden" || g.Land == nil || g.Land.Resource != "shoots" || g.Land.Filter != relations.NameFilter("bar") {
		t.Fatalf("in garden: %+v", g)
	}
	if m, _ := svc.MatchTarget("missing/x"); len(m) != 1 || !strings.Contains(m[0].Disabled, "not found") || m[0].Alt == nil || m[0].Alt.Disabled == "" {
		t.Errorf("missing kubeconfig: %+v", m)
	}
	o, err := svc.OpenCluster(m[0])
	if err != nil {
		t.Fatal(err)
	}
	if ref, ctx := source.SplitCluster(o.Cluster); ref == "" || ctx != "tape-garden/shoot--foo--bar" || o.Namespace != "" {
		t.Fatalf("opened: %+v", o)
	}
	l = svc.Clusters()
	if len(l.Recent) != 2 || l.Recent[0].From != "recent" || l.Recent[0].Shoot != "bar" || l.Recent[0].Name != "tape-garden/shoot--foo--bar" || !l.Recent[0].Used.Equal(at) {
		t.Fatalf("recorded: %+v", l.Recent)
	}
	if b, _ := os.ReadFile(filepath.Join(state, config.ClustersFile)); !strings.Contains(string(b), "shoot: bar") {
		t.Errorf("clusters.yaml: %s", b)
	}
	// a shoot's control plane: its seed isn't in the tapes
	if _, err := svc.OpenCluster(*m[0].Alt); err == nil || !strings.Contains(err.Error(), "soil") {
		t.Errorf("control plane: %v", err)
	}
	// ⌘⇧P on the shoot's pane: its control plane, resolved as a pick (the seed isn't in the tapes either)
	if _, err := svc.OtherPlane(o.Cluster, "kube-system"); err == nil || !strings.Contains(err.Error(), "soil") {
		t.Errorf("other plane: %v", err)
	}
	if _, err := svc.OtherPlane("@99/elsewhere", ""); err == nil || !strings.Contains(err.Error(), "⌘⇧O") {
		t.Errorf("other plane of a cluster ⌘⇧O didn't open: %v", err)
	}
	// both planes opened: one entry at the latest one's place, the other its alt; forgotten together
	_ = svc.opts.Clusters.Add(config.Cluster{Garden: "tape-garden", Namespace: "garden-foo", Shoot: "bar", ControlPlane: true, Used: at.Add(-time.Hour)})
	l = svc.Clusters()
	if len(l.Recent) != 2 || l.Recent[0].ControlPlane || l.Recent[0].Alt == nil || !l.Recent[0].Alt.ControlPlane || !l.Recent[0].Alt.Used.Equal(at.Add(-time.Hour)) {
		t.Fatalf("paired: %+v", l.Recent)
	}
	if err := svc.ForgetCluster(l.Recent[0]); err != nil || len(svc.Clusters().Recent) != 1 || len(svc.opts.Clusters.List()) != 0 {
		t.Errorf("forget: %v %+v", err, svc.Clusters().Recent)
	}

	// a kubeconfig file: registered, remembered once a pane opened on it
	kc := filepath.Join(t.TempDir(), "kc")
	if err := os.WriteFile(kc, []byte("apiVersion: v1\nkind: Config\ncurrent-context: a\nclusters: [{name: c, cluster: {server: \"https://127.0.0.1:1\"}}]\nusers: [{name: u, user: {}}]\ncontexts: [{name: a, context: {cluster: c, user: u, namespace: ns-a}}]\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	o, err = svc.OpenCluster(ClusterEntry{Cluster: config.Cluster{Kubeconfig: []string{kc}}})
	if err != nil || !strings.HasSuffix(o.Cluster, "/a") || o.Namespace != "ns-a" {
		t.Fatalf("kubeconfig: %+v %v", o, err)
	}
	svc.recordCluster(o.Cluster, "a")
	if r := svc.Clusters().Recent[0]; r.Context != "a" || len(r.Kubeconfig) != 1 || r.Kubeconfig[0] != kc {
		t.Errorf("kubeconfig recorded: %+v", r)
	}
	if _, err := svc.OpenCluster(ClusterEntry{Cluster: config.Cluster{Kubeconfig: []string{kc}, Context: "nope"}}); err == nil {
		t.Error("unknown context opened")
	}
	if _, err := svc.OpenCluster(ClusterEntry{Cluster: config.Cluster{Kubeconfig: []string{"relative"}}}); err == nil {
		t.Error("relative path opened")
	}
}

// The clusters dialog's favorites (favorites.yaml in the config directory):
// a starred line is marked where it's listed (a shoot's plane either way, a
// garden among the gardens, a pattern's match), one neither recent nor a
// garden is listed of its own; a pane's cluster gets a form to fill: its
// favorite's, else where the pane is.
func TestFavorites(t *testing.T) {
	root, _ := filepath.Abs("../..")
	t.Chdir(root)
	op := &tape.Opener{Tapes: map[string]*tape.Tape{}}
	for _, n := range []string{"garden-shoots", "garden-projects", "garden-cas", "e2e-static"} {
		tp, err := tape.Load("testdata/tapes/" + n + ".yaml")
		if err != nil {
			t.Fatal(err)
		}
		op.Tapes[n] = tp
		op.Tapes[tp.Pipeline.Source.Resource] = tp
	}
	cfg := config.Defaults("")
	at := time.Date(2026, 11, 2, 10, 0, 0, 0, time.UTC)
	dir := t.TempDir()
	svc := New(source.NewRegistry(op), &eventLog{events: map[string][]any{}}, Options{
		Actor: op, Config: &cfg, Clock: fixedClock{at},
		Clusters:  config.OpenClusters("", config.DefaultRecentClusters),
		Favorites: config.OpenFavorites(dir),
		Gardener:  &Gardener{Paths: gardener.Paths{Config: "testdata/garden/gardenctl-v2.yaml"}, Lookup: op},
	})
	m, err := svc.MatchTarget("https://dashboard.tape.example/namespace/garden-foo/shoots/bar")
	if err != nil || len(m) != 1 || m[0].Favorite {
		t.Fatalf("match: %+v %v", m, err)
	}
	// starring a control plane stars its shoot's line
	if err := svc.SaveFavorite(*m[0].Alt, "fb", config.Start{}); err != nil {
		t.Fatal(err)
	}
	if m, _ := svc.MatchTarget("https://dashboard.tape.example/namespace/garden-foo/shoots/bar"); !m[0].Favorite || m[0].Nickname != "fb" || !m[0].Alt.Favorite {
		t.Fatalf("match starred: %+v", m)
	}
	l := svc.Clusters()
	if len(l.Errors) != 0 || len(l.Recent) != 0 || len(l.Favorites) != 1 || l.Favorites[0].From != "favorite" || l.Favorites[0].Shoot != "bar" || l.Favorites[0].Nickname != "fb" {
		t.Fatalf("a favorite not opened yet: %+v", l)
	}
	if a := l.Favorites[0].Alt; a == nil || !a.ControlPlane || !a.Favorite {
		t.Fatalf("a favorite shoot toggles: %+v", a)
	}
	// opened: on its recent line, not listed again; a garden stays among the gardens
	o, err := svc.OpenCluster(m[0])
	if err != nil {
		t.Fatal(err)
	}
	if err := svc.SaveFavorite(l.Gardens[0], "", config.Start{}); err != nil {
		t.Fatal(err)
	}
	l = svc.Clusters()
	if len(l.Favorites) != 0 || len(l.Recent) != 1 || !l.Recent[0].Favorite || l.Recent[0].Nickname != "fb" || !l.Gardens[0].Favorite || l.Gardens[1].Favorite {
		t.Fatalf("starred where listed: %+v", l)
	}
	// the shoot's pane: already starred, its form is its favorite's nickname with where the pane is
	if e, err := svc.PaneFavorite(o.Cluster, "", "kube-system", "pods"); err != nil || !e.Favorite || e.Nickname != "fb" || e.Start == nil || *e.Start != (config.Start{Namespace: "kube-system", Resource: "pods"}) || e.Alt == nil {
		t.Fatalf("pane of a favorite: %+v %v", e, err)
	}
	if err := svc.UnfavoriteCluster(l.Recent[0]); err != nil {
		t.Fatal(err)
	}
	// not starred: where the pane is, proposed, nothing written
	e, err := svc.PaneFavorite(o.Cluster, "", "kube-system", "pods")
	if err != nil || e.Favorite || e.From != "pane" || e.Shoot != "bar" || e.Start == nil || *e.Start != (config.Start{Namespace: "kube-system", Resource: "pods"}) {
		t.Fatalf("pane of a shoot: %+v %v", e, err)
	}
	if favs, _ := svc.opts.Favorites.List(); len(favs) != 1 {
		t.Fatalf("proposing wrote: %+v", favs)
	}
	if err := svc.SaveFavorite(e, "", *e.Start); err != nil {
		t.Fatal(err)
	}

	// a kubeconfig's context: its namespace also where it starts anyway, "*" for all
	kc := filepath.Join(t.TempDir(), "kc")
	if err := os.WriteFile(kc, []byte("apiVersion: v1\nkind: Config\ncurrent-context: a\nclusters: [{name: c, cluster: {server: \"https://127.0.0.1:2\"}}]\nusers: [{name: u, user: {}}]\ncontexts: [{name: a, context: {cluster: c, user: u, namespace: ns-a}}, {name: b, context: {cluster: c, user: u, namespace: ns-b}}]\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	a, err := svc.OpenCluster(ClusterEntry{Cluster: config.Cluster{Kubeconfig: []string{kc}, Context: "a"}})
	if err != nil {
		t.Fatal(err)
	}
	if e, err := svc.PaneFavorite(a.Cluster, "", "ns-a", "deploy"); err != nil || e.Context != "a" || len(e.Kubeconfig) != 1 || e.Kubeconfig[0] != kc || *e.Start != (config.Start{Namespace: "ns-a", Resource: "deploy"}) {
		t.Fatalf("pane of a context: %+v %v", e, err)
	} else if err := svc.SaveFavorite(e, "a", *e.Start); err != nil {
		t.Fatal(err)
	}
	b, err := svc.OpenCluster(ClusterEntry{Cluster: config.Cluster{Kubeconfig: []string{kc}, Context: "b"}})
	if err != nil {
		t.Fatal(err)
	}
	if e, err := svc.PaneFavorite(b.Cluster, "", "", ""); err != nil || *e.Start != (config.Start{Namespace: "*"}) {
		t.Fatalf("pane in all namespaces: %+v %v", e, err)
	} else if err := svc.SaveFavorite(e, "b", *e.Start); err != nil {
		t.Fatal(err)
	}
	if err := svc.SaveFavorite(ClusterEntry{}, "x", config.Start{}); err == nil {
		t.Error("starred no cluster")
	}
	if favs, problems := svc.opts.Favorites.List(); len(problems) != 0 || len(favs) != 4 {
		t.Fatalf("favorites.yaml: %+v %v", favs, problems)
	}
	if b, _ := os.ReadFile(filepath.Join(dir, config.FavoritesFile)); !strings.Contains(string(b), "start: {namespace: '*'}") {
		t.Errorf("favorites.yaml:\n%s", b)
	}
}

// ⌘J's clusters: a shoot row of a garden ⌘⇧O opened leads to the shoot and
// its control plane, a seed row to the seed (a managed one: its shoot's
// kubeconfig, which is also the control planes' connection there) and its
// shoot's control plane, as a managed seed row does. Rows of other clusters and
// kinds have none.
func TestClusterJumps(t *testing.T) {
	root, _ := filepath.Abs("../..")
	t.Chdir(root)
	op := &tape.Opener{Tapes: map[string]*tape.Tape{}}
	for _, n := range []string{"garden-shoots", "garden-projects", "garden-cas", "garden-seeds", "garden-managedseeds", "e2e-static", "e2e-managedresources"} {
		tp, err := tape.Load("testdata/tapes/" + n + ".yaml")
		if err != nil {
			t.Fatal(err)
		}
		op.Tapes[n] = tp
		op.Tapes[tp.Pipeline.Source.Resource] = tp
	}
	cfg := config.Defaults("")
	cfg.Config.Contexts = []config.ContextRule{{Match: "tape-garden/*", Label: "TG"}}
	svc := New(source.NewRegistry(op), &eventLog{events: map[string][]any{}}, Options{
		Actor: op, Config: &cfg, Clock: fixedClock{time.Date(2026, 11, 2, 10, 0, 0, 0, time.UTC)},
		Clusters: config.OpenClusters("", config.DefaultRecentClusters),
		Gardener: &Gardener{Paths: gardener.Paths{Config: "testdata/garden/gardenctl-v2.yaml"}, Lookup: op},
	})
	g, err := svc.OpenCluster(ClusterEntry{Cluster: config.Cluster{Garden: "tape-garden"}})
	if err != nil {
		t.Fatal(err)
	}
	jumps := func(resource, key string, n int) []ClusterJump {
		t.Helper()
		res := openSynced(t, svc, "source: {cluster: \""+g.Cluster+"\", resource: "+resource+"}", n)
		rel, err := svc.Relations(res.Pane, key)
		if err != nil {
			t.Fatal(err)
		}
		return rel.Clusters
	}

	// Offer both destinations before the seed has ever been opened.
	seed := jumps("seeds", "seed-loam", 2)
	if len(seed) != 2 || seed[0].Label != "seed loam" || seed[0].Type != "seed" || seed[0].Entry.Seed != "loam" || seed[0].Entry.Name != "tape-garden/seed--loam" ||
		seed[1].ID != "cluster:controlPlane" || seed[1].Label != "control plane of shoot loam" || seed[1].Type != "control plane" || seed[1].Entry.Shoot != "loam" || seed[1].Entry.Namespace != "garden" || !seed[1].Entry.ControlPlane {
		t.Fatalf("seed: %+v", seed)
	}
	if _, err := svc.OpenCluster(seed[1].Entry); err == nil || !strings.Contains(err.Error(), "seed soil: no login secret") {
		t.Errorf("seed's control plane: %v", err)
	}
	unmanaged := jumps("seeds", "seed-soil", 2)
	if len(unmanaged) != 1 || unmanaged[0].Entry.Seed != "soil" {
		t.Fatalf("unmanaged seed: %+v", unmanaged)
	}

	shoot := jumps("shoots", "shoot-baz", 3)
	if len(shoot) != 2 || shoot[0].Label != "shoot baz" || shoot[0].Entry.Name != "tape-garden/shoot--foo--baz" || shoot[0].Entry.Rule.Label != "TG" || shoot[0].Entry.From != "jump" ||
		shoot[1].Label != "control plane of baz" || shoot[0].Type != "shoot" || shoot[1].Type != "control plane" || !shoot[1].Entry.ControlPlane || shoot[1].Entry.Namespace != "garden-foo" {
		t.Fatalf("shoot: %+v", shoot)
	}
	cp, err := svc.OpenCluster(shoot[1].Entry)
	if _, ctx := source.SplitCluster(cp.Cluster); err != nil || ctx != "tape-garden/seed--loam" || cp.Namespace != "shoot--foo--baz" {
		t.Fatalf("control plane: %+v %v", cp, err)
	}
	// the header's location: the control plane of baz on the managed seed loam (shoot garden/loam on soil)
	want := Location{Garden: "tape-garden", Plane: "controlPlane", Project: "foo", Shoot: "baz", Seed: "loam", SeedKind: "managed", SeedShoot: "loam", SeedHost: "soil"}
	if l := svc.Location(cp.Cluster, cp.Namespace); l != want {
		t.Errorf("location of the control plane: %+v", l)
	}
	// the same cluster in another namespace (or all): the seed
	for _, ns := range []string{"", "kube-system"} {
		if l := svc.Location(cp.Cluster, ns); l.Plane != "seed" || l.Seed != "loam" || l.SeedKind != "managed" || l.Shoot != "" {
			t.Errorf("location in %q: %+v", ns, l)
		}
	}
	// a row in a shoot's control plane namespace on the seed (another shoot's too): that Shoot in the garden
	mrs := openSynced(t, svc, "source: {cluster: \""+cp.Cluster+"\", namespace: shoot--foo--baz, resource: managedresources}", 4)
	rel, err := svc.Relations(mrs.Pane, "mr-ok")
	if err != nil {
		t.Fatal(err)
	}
	wantTarget := relations.Target{Resource: "shoots", Filter: `o.metadata.name == "bar"`}
	if c := rel.Clusters; len(c) != 1 || c[0].ID != "cluster:gardenShoot" || c[0].Label != "shoot foo/bar in the garden" || c[0].Type != "shoot" ||
		c[0].Entry.Garden != "tape-garden" || c[0].Entry.Project != "foo" || c[0].Entry.Shoot != "" || c[0].Entry.From != "jump" || c[0].Target == nil || *c[0].Target != wantTarget {
		t.Fatalf("garden shoot: %+v", c)
	}
	if o, err := svc.OpenCluster(rel.Clusters[0].Entry); err != nil || o.Cluster != g.Cluster || o.Namespace != "garden-foo" {
		t.Errorf("garden shoot opened: %+v %v", o, err)
	}
	// the namespace's own row too; not another namespace's, nor on the garden
	nsRow := func(name string) *unstructured.Unstructured {
		u := &unstructured.Unstructured{}
		u.SetAPIVersion("v1")
		u.SetKind("Namespace")
		u.SetName(name)
		return u
	}
	if j, ok := svc.gardenShootJump(cp.Cluster, "", nsRow("shoot--foo--baz"), "Namespace", ""); !ok || j.Target.Filter != `o.metadata.name == "baz"` {
		t.Errorf("namespace row: %+v %v", j, ok)
	}
	if _, ok := svc.gardenShootJump(cp.Cluster, "", nsRow("kube-system"), "Namespace", ""); ok {
		t.Error("another namespace's row")
	}
	if _, ok := svc.gardenShootJump(g.Cluster, "", nsRow("shoot--foo--baz"), "Namespace", ""); ok {
		t.Error("on the garden")
	}
	// ⌘⇧P works on what ⌘J opened, as on a ⌘⇧O pick
	o, err := svc.OtherPlane(cp.Cluster, cp.Namespace)
	if err != nil || !strings.HasSuffix(o.Cluster, "/tape-garden/shoot--foo--baz") {
		t.Errorf("other plane: %+v %v", o, err)
	}
	// the shoot: its seed, known as managed from opening its control plane
	if l := svc.Location(o.Cluster, ""); l != (Location{Garden: "tape-garden", Plane: "shoot", Project: "foo", Shoot: "baz", Seed: "loam", SeedKind: "managed", SeedShoot: "loam", SeedHost: "soil"}) {
		t.Errorf("location of the shoot: %+v", l)
	}
	// any row on the shoot's own cluster (a namespaced row, a node, a namespace): its Shoot in the garden
	pod := &unstructured.Unstructured{}
	pod.SetAPIVersion("v1")
	pod.SetKind("Pod")
	pod.SetNamespace("kube-system")
	pod.SetName("coredns")
	node := &unstructured.Unstructured{}
	node.SetAPIVersion("v1")
	node.SetKind("Node")
	node.SetName("worker-1")
	for _, row := range []*unstructured.Unstructured{pod, node, nsRow("kube-system")} {
		j, ok := svc.gardenShootJump(o.Cluster, "", row, row.GetKind(), "")
		if !ok || j.Label != "shoot foo/baz in the garden" || j.Entry.Garden != "tape-garden" || j.Entry.Project != "foo" || j.Entry.Shoot != "" ||
			j.Target == nil || *j.Target != (relations.Target{Resource: "shoots", Filter: `o.metadata.name == "baz"`}) {
			t.Errorf("shoot's %s: %+v %v", row.GetKind(), j, ok)
		}
	}
	if j, ok := svc.gardenShootJump(o.Cluster, "kube-system", pod, "Pod", ""); !ok {
		t.Error("shoot's pod in a namespace pane")
	} else if o, err := svc.OpenCluster(j.Entry); err != nil || o.Cluster != g.Cluster || o.Namespace != "garden-foo" {
		t.Errorf("shoot's Shoot opened: %+v %v", o, err)
	}
	// the garden: its project by the pane's namespace
	if l := svc.Location(g.Cluster, "garden-foo"); l != (Location{Garden: "tape-garden", Plane: "garden", Project: "foo"}) {
		t.Errorf("location of the garden: %+v", l)
	}
	if l := svc.Location(g.Cluster, "kube-system"); l != (Location{Garden: "tape-garden", Plane: "garden"}) {
		t.Errorf("location of the garden elsewhere: %+v", l)
	}
	// not Gardener: nothing
	if l := svc.Location("@99/elsewhere", ""); l != (Location{}) {
		t.Errorf("location elsewhere: %+v", l)
	}
	// the control plane's pane moved to another shoot's namespace on the seed: that shoot
	if _, err := svc.OtherPlane(cp.Cluster, "shoot--foo--bar"); err != nil {
		t.Errorf("other plane of another namespace: %v", err)
	}
	// no shoot's namespace (nodes, all namespaces): the control plane opened there last
	for _, ns := range []string{"", "kube-system"} {
		if o, err := svc.OtherPlane(cp.Cluster, ns); err != nil || !strings.HasSuffix(o.Cluster, "/tape-garden/shoot--foo--baz") {
			t.Errorf("other plane in %q: %+v %v", ns, o, err)
		}
	}

	o, err = svc.OpenCluster(seed[0].Entry)
	if err != nil || o.Cluster != cp.Cluster || o.Namespace != "" {
		t.Fatalf("seed opened: %+v %v (control plane %s)", o, err, cp.Cluster)
	}
	// remembered, and ⌘⇧O lists it by its name
	if l := svc.Clusters(); len(l.Recent) == 0 || l.Recent[0].Seed != "loam" || l.Recent[0].Name != "tape-garden/seed--loam" {
		t.Errorf("recent: %+v", l.Recent)
	}
	// Without a hosted shoot's namespace, switch to the managed seed's own
	// control plane (on soil, whose login secret is missing in these tapes).
	if _, err := svc.OtherPlane(o.Cluster, ""); err == nil || !strings.Contains(err.Error(), "seed soil: no login secret") {
		t.Errorf("other plane of a seed: %v", err)
	}
	if o, err := svc.OtherPlane(o.Cluster, "shoot--foo--baz"); err != nil || !strings.HasSuffix(o.Cluster, "/tape-garden/shoot--foo--baz") {
		t.Errorf("other plane on the seed's cluster: %+v %v", o, err)
	}
	if _, err := svc.OpenCluster(jumps("seeds", "seed-soil", 2)[0].Entry); err == nil || !strings.Contains(err.Error(), "no login secret") {
		t.Errorf("seed soil: %v", err)
	}

	ms := jumps("managedseeds", "ms-loam", 1)
	if len(ms) != 2 || ms[0].Entry.Seed != "loam" || ms[1].Label != "control plane of shoot loam" || ms[1].Entry.Shoot != "loam" || ms[1].Entry.Namespace != "garden" || !ms[1].Entry.ControlPlane {
		t.Fatalf("managed seed: %+v", ms)
	}
	// the managed seed's shoot: it is seed loam, and runs on soil
	ls, err := svc.OpenCluster(ClusterEntry{Cluster: config.Cluster{Garden: "tape-garden", Namespace: "garden", Shoot: "loam"}})
	if err != nil {
		t.Fatal(err)
	}
	if l := svc.Location(ls.Cluster, ""); l.Plane != "shoot" || l.Project != "garden" || l.Shoot != "loam" || l.IsSeed != "loam" || l.Seed != "soil" || l.SeedKind != "" {
		t.Errorf("location of the seed's shoot: %+v", l)
	}
	// on the managed seed's shoot: its own Shoot, but a hosted control plane's row still its shoot's
	if j, ok := svc.gardenShootJump(ls.Cluster, "", pod, "Pod", ""); !ok || j.Label != "shoot garden/loam in the garden" || j.Entry.Project != "garden" {
		t.Errorf("seed's shoot's row: %+v %v", j, ok)
	}
	if j, ok := svc.gardenShootJump(ls.Cluster, "", nsRow("shoot--foo--bar"), "Namespace", ""); !ok || j.Label != "shoot foo/bar in the garden" {
		t.Errorf("seed's shoot's control plane row: %+v %v", j, ok)
	}

	// not a garden: nothing (tape's own cluster), nor other kinds
	res := openSynced(t, svc, "source: {resource: managedresources}", 4)
	if rel, _ := svc.Relations(res.Pane, "mr-ok"); rel.Clusters != nil {
		t.Errorf("a shoot's namespace elsewhere: %+v", rel.Clusters)
	}
	res = openSynced(t, svc, "source: {resource: shoots}", 3)
	if rel, _ := svc.Relations(res.Pane, "shoot-baz"); rel.Clusters != nil {
		t.Errorf("not a garden: %+v", rel.Clusters)
	}
	res = openSynced(t, svc, "source: {cluster: \""+g.Cluster+"\", resource: projects}", 1)
	if rel, _ := svc.Relations(res.Pane, "project-foo"); rel.Clusters != nil {
		t.Errorf("a project: %+v", rel.Clusters)
	}
}

func TestManagedSeedNavigation(t *testing.T) {
	root, _ := filepath.Abs("../..")
	t.Chdir(root)
	op := &tape.Opener{Tapes: map[string]*tape.Tape{}}
	for _, n := range []string{"garden-shoots", "garden-projects", "garden-cas", "garden-managedseeds"} {
		tp, err := tape.Load("testdata/tapes/" + n + ".yaml")
		if err != nil {
			t.Fatal(err)
		}
		op.Tapes[tp.Pipeline.Source.Resource] = tp
	}
	// The registered seed name need not match its shoot's name.
	op.Tapes["managedseeds"].Initial[0].Object["metadata"].(map[string]any)["name"] = "registered-loam"
	login := "apiVersion: v1\nkind: Config\ncurrent-context: soil\nclusters: [{name: c, cluster: {server: https://soil.example}}]\ncontexts: [{name: soil, context: {cluster: c}}]\n"
	op.Tapes["secrets"] = &tape.Tape{LookupOnly: true, Initial: []tape.Object{{Object: map[string]any{
		"apiVersion": "v1", "kind": "Secret",
		"metadata": map[string]any{"name": "soil.login", "namespace": "garden"},
		"data":     map[string]any{"kubeconfig": base64.StdEncoding.EncodeToString([]byte(login))},
	}}}}
	newService := func() *Service {
		return New(source.NewRegistry(op), &recorder{}, Options{
			Clusters: config.OpenClusters("", config.DefaultRecentClusters),
			Gardener: &Gardener{Paths: gardener.Paths{Config: "testdata/garden/gardenctl-v2.yaml"}, Lookup: op},
		})
	}
	svc := newService()
	garden, err := svc.OpenCluster(ClusterEntry{Cluster: config.Cluster{Garden: "tape-garden"}})
	if err != nil {
		t.Fatal(err)
	}
	row := &unstructured.Unstructured{Object: map[string]any{
		"apiVersion": "core.gardener.cloud/v1beta1", "kind": "Seed",
		"metadata": map[string]any{"name": "registered-loam"},
	}}
	jumps := svc.clusterJumps(t.Context(), garden.Cluster, "", row, "Seed", "core.gardener.cloud")
	if len(jumps) != 2 || jumps[0].Entry.Seed != "registered-loam" || jumps[1].Entry.Shoot != "loam" || jumps[1].Entry.Namespace != "garden" || !jumps[1].Entry.ControlPlane {
		t.Fatalf("managed seed jumps: %+v", jumps)
	}
	if cp, err := svc.OpenCluster(jumps[1].Entry); err != nil || !strings.HasSuffix(cp.Cluster, "/tape-garden/seed--soil") || cp.Namespace != "shoot--garden--loam" {
		t.Fatalf("managed seed control plane jump: %+v %v", cp, err)
	}
	seed, err := svc.OpenCluster(jumps[0].Entry)
	if err != nil {
		t.Fatal(err)
	}
	// Both a seed opened here and one recognized from its kubeconfig can
	// switch immediately, with all namespaces or an ordinary seed namespace.
	for _, service := range []*Service{svc, newService()} {
		for _, ns := range []string{"", "kube-system"} {
			cp, err := service.OtherPlane(seed.Cluster, ns)
			if err != nil || !strings.HasSuffix(cp.Cluster, "/tape-garden/seed--soil") || cp.Namespace != "shoot--garden--loam" {
				t.Fatalf("managed seed in %q: %+v %v", ns, cp, err)
			}
			shoot, err := service.OtherPlane(cp.Cluster, cp.Namespace)
			if err != nil || !strings.HasSuffix(shoot.Cluster, "/tape-garden/shoot--garden--loam") || shoot.Namespace != "" {
				t.Fatalf("back to the seed's shoot: %+v %v", shoot, err)
			}
		}
		// A hosted shoot's namespace still takes precedence over the seed's shoot.
		if shoot, err := service.OtherPlane(seed.Cluster, "shoot--foo--baz"); err != nil || !strings.HasSuffix(shoot.Cluster, "/tape-garden/shoot--foo--baz") {
			t.Errorf("hosted shoot: %+v %v", shoot, err)
		}
	}
	// An unmanaged seed has no shoot of its own to switch to.
	soil, err := svc.OpenCluster(ClusterEntry{Cluster: config.Cluster{Garden: "tape-garden", Seed: "soil"}})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.OtherPlane(soil.Cluster, ""); err == nil || !strings.Contains(err.Error(), "shoot's namespace") {
		t.Errorf("unmanaged seed: %v", err)
	}
	withoutLookup := newService()
	withoutLookup.opts.Gardener.Lookup = nil
	if got := withoutLookup.clusterJumps(t.Context(), garden.Cluster, "", row, "Seed", "core.gardener.cloud"); len(got) != 1 || got[0].Entry.Seed != "registered-loam" {
		t.Errorf("seed without ManagedSeed lookup: %+v", got)
	}
}

func TestSameServer(t *testing.T) {
	for _, c := range [][2]string{{"https://api.x", "https://API.x/"}, {"https://api.x:443", "https://api.x"}} {
		if !sameServer(c[0], c[1]) {
			t.Errorf("%s ≠ %s", c[0], c[1])
		}
	}
	if sameServer("https://api.x", "https://api.y") {
		t.Error("api.x = api.y")
	}
}

// ⌘⇧P on clusters kubewing didn't resolve (a terminal's gardenctl
// kubeconfig, handed over at launch): the kubeconfig says what it is. A
// control plane's context (gardenlogin for the seed's shoot, the shoot's
// namespace) goes to the shoot of the pane's namespace, else the context's;
// a shoot's context to its control plane.
func TestOtherPlaneFromKubeconfig(t *testing.T) {
	root, _ := filepath.Abs("../..")
	t.Chdir(root)
	op := &tape.Opener{Tapes: map[string]*tape.Tape{}}
	for _, n := range []string{"garden-shoots", "garden-projects", "garden-cas", "garden-managedseeds", "e2e-static"} {
		tp, err := tape.Load("testdata/tapes/" + n + ".yaml")
		if err != nil {
			t.Fatal(err)
		}
		op.Tapes[n] = tp
		op.Tapes[tp.Pipeline.Source.Resource] = tp
	}
	cfg := config.Defaults("")
	cfg.Config.Contexts = []config.ContextRule{{Match: "tape-*", Label: "TG", ReadOnly: true}}
	svc := New(source.NewRegistry(op), &eventLog{events: map[string][]any{}}, Options{
		Actor: op, Config: &cfg, Clock: fixedClock{time.Date(2026, 11, 3, 10, 0, 0, 0, time.UTC)},
		Clusters: config.OpenClusters("", config.DefaultRecentClusters),
		Gardener: &Gardener{Paths: gardener.Paths{Config: "testdata/garden/gardenctl-v2.yaml"}, Lookup: op},
	})
	// as gardenctl writes them: gardenlogin with the cluster extension
	kubeconfig := func(ctx, ns, shootNs, shoot string) string {
		kc := filepath.Join(t.TempDir(), "kubeconfig.yaml")
		nsLine := ""
		if ns != "" {
			nsLine = ", namespace: " + ns
		}
		body := `apiVersion: v1
kind: Config
current-context: ` + ctx + `
clusters:
- name: c
  cluster:
    server: https://api.example
    extensions:
    - name: client.authentication.k8s.io/exec
      extension: {shootRef: {namespace: ` + shootNs + `, name: ` + shoot + `}, gardenClusterIdentity: tape-garden}
users: [{name: u, user: {exec: {command: kubectl-gardenlogin, args: [get-client-certificate], apiVersion: client.authentication.k8s.io/v1, provideClusterInfo: true}}}]
contexts: [{name: ` + ctx + `, context: {cluster: c, user: u` + nsLine + `}}]
`
		if err := os.WriteFile(kc, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
		return source.JoinCluster(source.RegisterKubeconfig([]string{kc}), ctx)
	}

	// in any namespace (the seed's kube-system, all, a cluster-scoped list): the context's is the shoot's
	cp := kubeconfig("garden--loam-external", "shoot--foo--baz", "garden", "loam")
	for _, ns := range []string{"shoot--foo--baz", "", "kube-system"} {
		o, err := svc.OtherPlane(cp, ns)
		if err != nil || !strings.HasSuffix(o.Cluster, "/tape-garden/shoot--foo--baz") {
			t.Errorf("control plane in %q: %+v %v", ns, o, err)
		}
	}

	// the header: a control plane in the shoot's namespace, the seed (by its shoot's name, unknown kind) elsewhere
	if l := svc.Location(cp, "shoot--foo--baz"); l != (Location{Garden: "tape-garden", Plane: "controlPlane", Project: "foo", Shoot: "baz", Seed: "loam"}) {
		t.Errorf("location of the control plane: %+v", l)
	}
	if l := svc.Location(cp, ""); l.Plane != "seed" {
		t.Errorf("location of the seed: %+v", l)
	}

	shoot := kubeconfig("shoot--foo--baz", "", "garden-foo", "baz")
	// gardenctl's context names say nothing of the landscape: its rule (tape-*, matching tape-garden) applies by the kubeconfig's
	for _, c := range [][2]string{{cp, "garden--loam-external"}, {shoot, "shoot--foo--baz"}} {
		if r := svc.ClusterRule(c[0], c[1]); r.Label != "TG" || !r.ReadOnly {
			t.Errorf("rule of %s: %+v", c[1], r)
		}
	}
	if r := svc.ContextRule("shoot--foo--baz"); r.Label != "" {
		t.Errorf("by the name alone: %+v", r)
	}
	if l := svc.Location(shoot, "kube-system"); l != (Location{Garden: "tape-garden", Plane: "shoot", Project: "foo", Shoot: "baz"}) {
		t.Errorf("location of the shoot: %+v", l)
	}
	if o, err := svc.OtherPlane(shoot, "kube-system"); err != nil || !strings.HasSuffix(o.Cluster, "/tape-garden/seed--loam") || o.Namespace != "shoot--foo--baz" {
		t.Errorf("shoot: %+v %v", o, err)
	}

	// a seed by kubewing's name for it (a login secret's kubeconfig has no gardenlogin)
	plain := filepath.Join(t.TempDir(), "kc")
	if err := os.WriteFile(plain, []byte("apiVersion: v1\nkind: Config\ncurrent-context: tape-garden/seed--soil\nclusters: [{name: c, cluster: {server: \"https://127.0.0.1:1\"}}]\nusers: [{name: u, user: {}}]\ncontexts: [{name: tape-garden/seed--soil, context: {cluster: c, user: u}}, {name: other, context: {cluster: c, user: u}}]\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	ref := source.RegisterKubeconfig([]string{plain})
	if o, err := svc.OtherPlane(source.JoinCluster(ref, "tape-garden/seed--soil"), "shoot--foo--bar"); err != nil || !strings.HasSuffix(o.Cluster, "/tape-garden/shoot--foo--bar") {
		t.Errorf("seed by name: %+v %v", o, err)
	}
	if _, err := svc.OtherPlane(source.JoinCluster(ref, "tape-garden/seed--soil"), "kube-system"); err == nil || !strings.Contains(err.Error(), "shoot's namespace") {
		t.Errorf("seed, no shoot's namespace: %v", err)
	}
	// a managed seed as kubewing builds it: gardenlogin for its shoot garden/loam, named for the seed
	ms := kubeconfig("tape-garden/seed--loam", "", "garden", "loam")
	if o, err := svc.OtherPlane(ms, "shoot--foo--baz"); err != nil || !strings.HasSuffix(o.Cluster, "/tape-garden/shoot--foo--baz") {
		t.Errorf("managed seed by name: %+v %v", o, err)
	}
	if _, err := svc.OtherPlane(source.JoinCluster(ref, "other"), "shoot--foo--bar"); err == nil || !strings.Contains(err.Error(), "gardenlogin") {
		t.Errorf("not Gardener: %v", err)
	}
}

// A local terminal's gardenctl target: the pane's Gardener cluster as
// `gardenctl target` would name it, found as ⌘⇧P finds it; a terminal on
// another cluster gets a session of its own without one.
func TestTerminalGardenctlTarget(t *testing.T) {
	root, _ := filepath.Abs("../..")
	t.Chdir(root)
	op := &tape.Opener{Tapes: map[string]*tape.Tape{}}
	for _, n := range []string{"garden-shoots", "garden-projects", "garden-cas", "e2e-static"} {
		tp, err := tape.Load("testdata/tapes/" + n + ".yaml")
		if err != nil {
			t.Fatal(err)
		}
		op.Tapes[n] = tp
		op.Tapes[tp.Pipeline.Source.Resource] = tp
	}
	sessions, err := gardener.PrepareSessions(filepath.Join(t.TempDir(), "garden", "sessions"))
	if err != nil {
		t.Fatal(err)
	}
	op.Sessions = sessions
	cfg := config.Defaults("")
	log := &eventLog{events: map[string][]any{}}
	svc := New(source.NewRegistry(op), log, Options{
		Actor: op, Config: &cfg, Clock: fixedClock{time.Date(2026, 11, 4, 10, 0, 0, 0, time.UTC)},
		Clusters: config.OpenClusters("", config.DefaultRecentClusters),
		Gardener: &Gardener{Paths: gardener.Paths{Config: "testdata/garden/gardenctl-v2.yaml"}, Lookup: op, ShellSessions: sessions},
	})
	o, err := svc.OpenCluster(ClusterEntry{Cluster: config.Cluster{Garden: "tape-garden", Project: "foo", Shoot: "bar"}})
	if err != nil {
		t.Fatal(err)
	}
	gk, err := svc.OpenCluster(ClusterEntry{Cluster: config.Cluster{Garden: "tape-garden"}})
	if err != nil {
		t.Fatal(err)
	}
	seed := filepath.Join(t.TempDir(), "kc")
	if err := os.WriteFile(seed, []byte("apiVersion: v1\nkind: Config\ncurrent-context: tape-garden/seed--soil\nclusters: [{name: c, cluster: {server: \"https://127.0.0.1:2\"}}]\nusers: [{name: u, user: {}}]\ncontexts: [{name: tape-garden/seed--soil, context: {cluster: c, user: u}}, {name: other, context: {cluster: c, user: u}}]\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	ref := source.RegisterKubeconfig([]string{seed})

	for _, c := range []struct{ name, cluster, namespace, want string }{
		{"shoot", o.Cluster, "kube-system", "garden: tape-garden project: foo shoot: bar"},
		{"seed, a shoot's namespace", source.JoinCluster(ref, "tape-garden/seed--soil"), "shoot--foo--bar", "controlPlane: true garden: tape-garden project: foo seed: soil shoot: bar"},
		{"seed", source.JoinCluster(ref, "tape-garden/seed--soil"), "", "garden: tape-garden seed: soil"},
		{"garden, a project's namespace", gk.Cluster, "garden-foo", "garden: tape-garden project: foo"},
		{"garden", gk.Cluster, "", "garden: tape-garden"},
		{"not Gardener", source.JoinCluster(ref, "other"), "", ""},
	} {
		p, err := svc.PrepareTerminal(c.cluster, c.namespace)
		if err != nil {
			t.Fatal(c.name, err)
		}
		tr, err := svc.TerminalStart(p.Token, 80, 24)
		if err != nil {
			t.Fatal(c.name, err)
		}
		out, _ := waitOutput(t, log, tr.Session, func(out, _ string) bool { return strings.HasSuffix(out, "$ ") })
		got := ""
		if _, rest, ok := strings.Cut(out, "gardenctl target: "); ok {
			got, _, _ = strings.Cut(rest, "\r\n")
		}
		if got != c.want {
			t.Errorf("%s: target %q, want %q", c.name, got, c.want)
		}
		input(t, svc, tr.Session, "exit\r")
		waitOutput(t, log, tr.Session, func(_, exit string) bool { return exit != "" })
	}
	// each shell's session is removed when it ends
	deadline := time.Now().Add(3 * time.Second)
	for {
		left, _ := os.ReadDir(sessions)
		if len(left) == 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("sessions left: %v", left)
		}
		time.Sleep(10 * time.Millisecond)
	}
}
