package bridge

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"

	"github.com/dguendisch/kubewing/internal/tape"
)

func TestManagerRelationsCandidatesAcrossNamespaces(t *testing.T) {
	svc, _ := relSetup(t)
	p := openSynced(t, svc, "source: {resource: rel-pods, namespace: shop}", 5)
	r, err := svc.ManagerRelations(p.Pane, "rp-web-a", []string{"web", "api"})
	if err != nil {
		t.Fatal(err)
	}
	if !r.Candidates || r.Scan || r.Name != "web, api" {
		t.Fatalf("header: %+v", r)
	}
	var got []string
	for _, item := range r.Items {
		if item.Target == nil {
			continue // tapes without a kind explicitly report incomplete lookups
		}
		got = append(got, item.Label)
		if item.Note == "" || item.Target.Namespace == "" || !strings.Contains(item.Target.Filter, "o.metadata.uid == ") {
			t.Errorf("candidate needs evidence and an identity scoped to its namespace: %+v", item)
		}
	}
	want := []string{"deployment shop/api", "deployment shop/web", "replicaset shop/web-7d9f", "pod lab/web-other", "pod shop/web-7d9f-a", "pod shop/web-7d9f-b", "pod shop/web-stray"}
	if !slices.Equal(got, want) {
		t.Fatalf("candidates = %v, want %v", got, want)
	}
	// api is scaled to zero. Its old ReplicaSet references the UID of a
	// deleted Deployment, so it must not be attributed to the replacement.
	for _, manager := range []string{"we", "web-7d9f-a-other", "kubectl-client-side-apply"} {
		r, err := svc.ManagerRelations(p.Pane, "rp-web-a", []string{manager})
		if err != nil || r.Items[0].ID != "manager:none" {
			t.Errorf("%s: %+v, %v", manager, r, err)
		}
	}
	for _, managers := range [][]string{nil, {""}, {strings.Repeat("x", 129)}, make([]string, 17)} {
		if _, err := svc.ManagerRelations(p.Pane, "rp-web-a", managers); err == nil {
			t.Errorf("accepted invalid managers %v", managers)
		}
	}
}

func TestManagerFamiliesUseControllerIdentity(t *testing.T) {
	makeObject := func(kind, name, uid string) managerObject {
		u := &unstructured.Unstructured{}
		u.SetName(name)
		u.SetNamespace("system")
		u.SetUID(types.UID(uid))
		return managerObject{obj: u, kind: kind, version: "apps/v1"}
	}
	deployment := makeObject("Deployment", "arbitrary", "deployment")
	rs := makeObject("ReplicaSet", "arbitrary-abc", "rs")
	pod := makeObject("Pod", "arbitrary-abc-xyz", "pod")
	controller := true
	rs.obj.SetOwnerReferences([]metav1.OwnerReference{{APIVersion: "apps/v1", Kind: "Deployment", Name: "arbitrary", UID: "deployment", Controller: &controller}})
	pod.obj.SetOwnerReferences([]metav1.OwnerReference{{APIVersion: "apps/v1", Kind: "ReplicaSet", Name: "arbitrary-abc", UID: "rs", Controller: &controller}})
	pod.obj.SetLabels(map[string]string{"component": "kube-controller-manager"})
	pod.reason = managerMatch(pod.obj, []string{"kube-controller-manager"})
	if pod.reason != "label component=kube-controller-manager" {
		t.Fatal(pod.reason)
	}
	for _, change := range []string{"none", "uid", "namespace", "name", "kind", "group", "not-controller"} {
		t.Run(change, func(t *testing.T) {
			parent := deployment
			parent.obj = deployment.obj.DeepCopy()
			child := rs
			child.obj = rs.obj.DeepCopy()
			switch change {
			case "uid":
				parent.obj.SetUID("replacement")
			case "namespace":
				parent.obj.SetNamespace("another")
			case "name":
				parent.obj.SetName("another")
			case "kind":
				parent.kind = "Other"
			case "group":
				parent.version = "other/v1"
			case "not-controller":
				refs := child.obj.GetOwnerReferences()
				refs[0].Controller = nil
				child.obj.SetOwnerReferences(refs)
			}
			objects := []managerObject{parent, child, pod}
			matchManagerFamilies(objects)
			if (objects[0].reason != "") != (change == "none") || objects[1].reason != "controller of pod arbitrary-abc-xyz" {
				t.Fatalf("wrong controller family: %+v", objects)
			}
		})
	}
}

type managerForbiddenPods struct{ *tape.Opener }

func (a managerForbiddenPods) ListMetadata(ctx context.Context, cluster, resource, namespace, label, field string) ([]*unstructured.Unstructured, error) {
	if resource == "rel-pods" {
		return nil, apierrors.NewForbidden(schema.GroupResource{Resource: "pods"}, "", errors.New("test RBAC"))
	}
	return a.Opener.ListMetadata(ctx, cluster, resource, namespace, label, field)
}

func TestManagerRelationsKeepsPartialResults(t *testing.T) {
	svc, op := relSetup(t)
	svc.opts.Actor = managerForbiddenPods{op}
	p := openSynced(t, svc, "source: {resource: rel-deployments}", 2)
	r, err := svc.ManagerRelations(p.Pane, "rd-web", []string{"web"})
	if err != nil {
		t.Fatal(err)
	}
	m := byID(r.Items)
	if m["manager:rel-deployments/shop/web"].Target == nil || !strings.Contains(m["manager:error:Pod"].Gone, "forbidden") {
		t.Fatalf("partial results: %+v", r.Items)
	}
}
