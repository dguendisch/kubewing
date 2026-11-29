package bridge

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/dguendisch/kubewing/internal/relations"
	"github.com/dguendisch/kubewing/internal/tape"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
)

func treeGroup(t *testing.T, n RelationshipNode, id string) RelationshipGroup {
	t.Helper()
	for _, g := range n.Groups {
		if g.ID == id {
			return g
		}
	}
	t.Fatalf("no group %s in %+v", id, n.Groups)
	return RelationshipGroup{}
}
func treeBranch(t *testing.T, s *Service, pane string, g RelationshipGroup) RelationshipPage {
	t.Helper()
	p, err := s.RelationshipBranch(pane, g, "", t.Name())
	if err != nil {
		t.Fatal(err)
	}
	return p
}

func TestRelationshipTreeDirectEdges(t *testing.T) {
	s, _ := relSetup(t)
	p := openSynced(t, s, "source: {resource: rel-deployments}", 2)
	root, err := s.RelationshipRoot(p.Pane, "rd-web")
	if err != nil {
		t.Fatal(err)
	}
	owns := treeGroup(t, root, "owns:ReplicaSet")
	if owns.Target.Filter != relations.OwnedFilter("rd-web") {
		t.Fatal(owns)
	}
	children := treeBranch(t, s, p.Pane, owns)
	if len(children.Items) != 1 || children.Items[0].Object.Kind != "ReplicaSet" {
		t.Fatal(children)
	}
	pods := treeBranch(t, s, p.Pane, treeGroup(t, children.Items[0], "owns:Pod"))
	if len(pods.Items) != 2 {
		t.Fatal(pods)
	}
	selected := treeBranch(t, s, p.Pane, treeGroup(t, root, "selects:Pod"))
	if len(selected.Items) != 3 {
		t.Fatalf("selector must include unowned stray, but stay in namespace: %+v", selected)
	}
	owner := treeBranch(t, s, p.Pane, treeGroup(t, pods.Items[0], "owners"))
	if len(owner.Items) != 1 || owner.Items[0].Object.Kind != "ReplicaSet" {
		t.Fatal(owner)
	}
	// The next owner is another explicit expansion, never a flattened Deployment edge.
	grandparent := treeBranch(t, s, p.Pane, treeGroup(t, owner.Items[0], "owners"))
	if len(grandparent.Items) != 1 || grandparent.Items[0].Object.UID != root.Object.UID {
		t.Fatal(grandparent)
	}
}

func TestRelationshipTreeServiceSelectors(t *testing.T) {
	s, op := relSetup(t)
	p := openSynced(t, s, "source: {resource: rel-services}", 4)
	root, err := s.RelationshipRoot(p.Pane, "rs-web")
	if err != nil {
		t.Fatal(err)
	}
	g := treeGroup(t, root, "selects:Pod")
	if g.Target.Namespace != "shop" || g.Target.LabelSelector != "app=web" || g.Target.Filter != "" {
		t.Fatal(g)
	}
	page := treeBranch(t, s, p.Pane, g)
	if len(page.Items) != 3 {
		t.Fatal(page)
	}
	jumps, err := s.Relations(p.Pane, "rs-web")
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, r := range jumps.Items {
		if r.Target != nil && r.Target.LabelSelector == "app=web" {
			found = true
			if r.Section != relations.SectionReference {
				t.Fatal("selection shown as ownership")
			}
		}
	}
	if !found {
		t.Fatal(jumps)
	}
	obj, _ := op.GetObject(context.Background(), "", "rel-services", "shop", "web")
	for _, typ := range []string{"missing", "empty", "ExternalName"} {
		o := obj.DeepCopy()
		switch typ {
		case "missing":
			unstructured.RemoveNestedField(o.Object, "spec", "selector")
		case "empty":
			_ = unstructured.SetNestedStringMap(o.Object, map[string]string{}, "spec", "selector")
		case "ExternalName":
			_ = unstructured.SetNestedField(o.Object, "ExternalName", "spec", "type")
		}
		if _, ok := relations.ServicePods(o); ok {
			t.Fatal(typ + " selected all pods")
		}
	}
}

type treeActor struct {
	*tape.Opener
	get  func(context.Context, string, string, string, string) (*unstructured.Unstructured, error)
	page func(context.Context, string, string, string, string, string, string, int) ([]*unstructured.Unstructured, string, error)
}

func (a treeActor) GetObject(ctx context.Context, c, r, ns, n string) (*unstructured.Unstructured, error) {
	return a.get(ctx, c, r, ns, n)
}

func (a treeActor) ListRelationPage(ctx context.Context, c, r, ns, ls, fs, cursor string, limit int) ([]*unstructured.Unstructured, string, error) {
	if a.page != nil {
		return a.page(ctx, c, r, ns, ls, fs, cursor, limit)
	}
	return a.Opener.ListRelationPage(ctx, c, r, ns, ls, fs, cursor, limit)
}

func TestRelationshipTreeMissingForbiddenAndRecreated(t *testing.T) {
	s, op := relSetup(t)
	p := openSynced(t, s, "source: {resource: rel-replicasets}", 2)
	root, err := s.RelationshipRoot(p.Pane, "rr-api-1a2b")
	if err != nil {
		t.Fatal(err)
	}
	page := treeBranch(t, s, p.Pane, treeGroup(t, root, "owners"))
	if len(page.Items) != 1 || page.Items[0].Status != "Recreated" || len(page.Items[0].Groups) != 0 {
		t.Fatal(page)
	}
	g := RelationshipGroup{References: []RelationshipReference{{Object: RelationshipIdentity{Resource: "rel-secrets", Kind: "Secret", APIVersion: "v1", Namespace: "shop", Name: "absent"}}}}
	page = treeBranch(t, s, p.Pane, g)
	if page.Items[0].Status != "Missing" {
		t.Fatal(page)
	}
	s.opts.Actor = treeActor{Opener: op, get: func(context.Context, string, string, string, string) (*unstructured.Unstructured, error) {
		return nil, apierrors.NewForbidden(schema.GroupResource{Resource: "secrets"}, "absent", errors.New("denied"))
	}}
	page = treeBranch(t, s, p.Pane, g)
	if page.Items[0].Status != "Forbidden" || page.Items[0].Error == "" {
		t.Fatal(page)
	}
}

func TestRelationshipTreePagingAndCancellation(t *testing.T) {
	s, op := relSetup(t)
	p := openSynced(t, s, "source: {resource: rel-services}", 4)
	// More than one page of references, all preserved, even missing targets.
	g := RelationshipGroup{}
	for i := 0; i < 53; i++ {
		g.References = append(g.References, RelationshipReference{Object: RelationshipIdentity{Resource: "rel-secrets", Kind: "Secret", APIVersion: "v1", Name: fmt.Sprintf("s-%03d", i), Namespace: "shop"}})
	}
	page := treeBranch(t, s, p.Pane, g)
	if len(page.Items) != 50 || page.Next == "" {
		t.Fatal(page)
	}
	end, err := s.RelationshipBranch(p.Pane, g, page.Next, "last")
	if err != nil || len(end.Items) != 3 || end.Next != "" {
		t.Fatalf("%+v %v", end, err)
	}
	started := make(chan struct{})
	s.opts.Actor = treeActor{Opener: op, get: func(ctx context.Context, _, _, _, _ string) (*unstructured.Unstructured, error) {
		close(started)
		<-ctx.Done()
		return nil, ctx.Err()
	}}
	done := make(chan error, 1)
	go func() {
		_, err := s.RelationshipBranch(p.Pane, RelationshipGroup{References: g.References[:1]}, "", "cancel-me")
		done <- err
	}()
	<-started
	s.CancelRelationship("cancel-me")
	select {
	case err := <-done:
		if !errors.Is(err, context.Canceled) {
			t.Fatal(err)
		}
	case <-time.After(time.Second):
		t.Fatal("request survived cancellation")
	}
}

func TestRelationshipTreeReferencesKeepIntermediateStorage(t *testing.T) {
	s, _ := relSetup(t)
	p := openSynced(t, s, "source: {resource: rel-pvcs}", 7)
	root, err := s.RelationshipRoot(p.Pane, "rpvc-data-0")
	if err != nil {
		t.Fatal(err)
	}
	page := treeBranch(t, s, p.Pane, treeGroup(t, root, "references"))
	if len(page.Items) != 1 || page.Items[0].Object.Kind != "PersistentVolume" {
		t.Fatal(page)
	}
	back := treeBranch(t, s, p.Pane, treeGroup(t, page.Items[0], "references"))
	if len(back.Items) != 1 || back.Items[0].Object.UID != root.Object.UID {
		t.Fatal(back)
	}
}

func TestRelationshipTreeProvenanceAndSharedReferences(t *testing.T) {
	s, _ := relSetup(t)
	p := openSynced(t, s, "source: {resource: rel-pods}", 6)
	root, err := s.RelationshipRoot(p.Pane, "rp-gizmo-0")
	if err != nil {
		t.Fatal(err)
	}
	refs := treeGroup(t, root, "references")
	found := false
	for _, r := range refs.References {
		if r.Object.Name == "db" && r.Object.Kind == "Secret" {
			found = true
			if len(r.Reasons) != 2 {
				t.Fatal(r)
			}
			for _, path := range r.Reasons {
				if !strings.HasPrefix(path, "spec.") {
					t.Fatalf("not a concrete field path: %s", path)
				}
			}
		}
	}
	if !found {
		t.Fatal(refs)
	}
}

func TestRelationshipTreeEmptyFilteredPageStillContinues(t *testing.T) {
	s, op := relSetup(t)
	p := openSynced(t, s, "source: {resource: rel-services}", 4)
	s.opts.Actor = treeActor{Opener: op, page: func(_ context.Context, _, _, _, _, _, cursor string, limit int) ([]*unstructured.Unstructured, string, error) {
		if limit != 50 {
			t.Errorf("unbounded page: %d", limit)
		}
		name, next := "unrelated", "next"
		if cursor == "next" {
			name, next = "wanted", ""
		}
		return []*unstructured.Unstructured{{Object: map[string]any{"apiVersion": "v1", "kind": "Pod", "metadata": map[string]any{"name": name, "namespace": "shop", "uid": name}}}}, next, nil
	}}
	g := RelationshipGroup{Target: &relations.Target{Resource: "rel-pods", Namespace: "shop", Filter: relations.NameFilter("wanted")}}
	first := treeBranch(t, s, p.Pane, g)
	if len(first.Items) != 0 || first.Next != "next" {
		t.Fatal(first)
	}
	last, err := s.RelationshipBranch(p.Pane, g, first.Next, "last")
	if err != nil || len(last.Items) != 1 || last.Next != "" {
		t.Fatalf("%+v %v", last, err)
	}
}

func TestRelationshipTreePaneCloseCancelsReads(t *testing.T) {
	s, op := relSetup(t)
	p := openSynced(t, s, "source: {resource: rel-services}", 4)
	started := make(chan struct{})
	s.opts.Actor = treeActor{Opener: op, get: func(ctx context.Context, _, _, _, _ string) (*unstructured.Unstructured, error) {
		close(started)
		<-ctx.Done()
		return nil, ctx.Err()
	}}
	done := make(chan error, 1)
	go func() {
		_, err := s.RelationshipBranch(p.Pane, RelationshipGroup{References: []RelationshipReference{{Object: RelationshipIdentity{Resource: "rel-secrets", Name: "x"}}}}, "", "closing")
		done <- err
	}()
	<-started
	_ = s.Close(p.Pane)
	select {
	case err := <-done:
		if !errors.Is(err, context.Canceled) {
			t.Fatal(err)
		}
	case <-time.After(time.Second):
		t.Fatal("read survived pane closure")
	}
}
