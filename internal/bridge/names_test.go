package bridge

import (
	"testing"
	"time"

	"github.com/dguendisch/kubewing/internal/catalog"
)

func TestObjectNamesOnlyForTrackedContexts(t *testing.T) {
	svc, op := relSetup(t)
	cat := catalog.New(op, catalog.Options{Debounce: time.Millisecond})
	defer cat.Close()
	svc.opts.Catalog = cat
	defer svc.Shutdown()

	// completing never connects: a context nothing opened yet answers nothing
	if n := svc.ObjectNames("", "rel-pods", "shop"); n.Loading || len(n.Names) != 0 || n.Error == "" {
		t.Fatalf("untracked: %+v", n)
	}
	cat.Track("")
	names := func(ns string) ObjectNames {
		t.Helper()
		deadline := time.Now().Add(2 * time.Second)
		for {
			n := svc.ObjectNames("", "rel-pods", ns)
			if !n.Loading {
				return n
			}
			if time.Now().After(deadline) {
				t.Fatal("names never loaded")
			}
			time.Sleep(5 * time.Millisecond)
		}
	}
	shop := names("shop")
	if shop.Error != "" || len(shop.Names) == 0 {
		t.Fatalf("shop: %+v", shop)
	}
	for _, n := range shop.Names {
		if n.Namespace != "shop" {
			t.Fatalf("a name from another namespace: %+v", n)
		}
	}
	all := names("")
	var sawLab bool
	for i, n := range all.Names {
		sawLab = sawLab || n.Namespace == "lab"
		if i > 0 {
			p := all.Names[i-1]
			if p.Namespace > n.Namespace || (p.Namespace == n.Namespace && p.Name > n.Name) {
				t.Fatalf("not sorted: %+v before %+v", p, n)
			}
		}
	}
	if !sawLab || len(all.Names) <= len(shop.Names) {
		t.Fatalf("all namespaces: %+v", all)
	}
	if n := svc.ObjectNames("", "", ""); len(n.Names) != 0 || n.Error != "" {
		t.Fatalf("no resource: %+v", n)
	}
}
