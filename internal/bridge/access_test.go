package bridge

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/dguendisch/kubewing/internal/tape"
	authorizationv1 "k8s.io/api/authorization/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

type accessActor struct {
	*tape.Opener
	review func(context.Context, string, authorizationv1.ResourceAttributes) (authorizationv1.SubjectAccessReviewStatus, error)
}

func (a accessActor) ReviewAccess(ctx context.Context, cluster string, attrs authorizationv1.ResourceAttributes) (authorizationv1.SubjectAccessReviewStatus, error) {
	return a.review(ctx, cluster, attrs)
}

func (a accessActor) GetObject(context.Context, string, string, string, string) (*unstructured.Unstructured, error) {
	panic("an access review must not read its target or RBAC objects")
}

func TestAccessTargetAndReviewScope(t *testing.T) {
	s, op := relSetup(t)
	p := openSynced(t, s, "source: {cluster: selected-cluster, resource: rel-pods, namespace: shop}", 5)
	var got authorizationv1.ResourceAttributes
	s.opts.Actor = accessActor{Opener: op, review: func(_ context.Context, cluster string, attrs authorizationv1.ResourceAttributes) (authorizationv1.SubjectAccessReviewStatus, error) {
		if cluster != "selected-cluster" {
			t.Fatalf("wrong connection: %s", cluster)
		}
		got = attrs
		return authorizationv1.SubjectAccessReviewStatus{Allowed: true, Reason: "test decision", EvaluationError: "partial evaluation"}, nil
	}}
	target, err := s.AccessTarget(p.Pane, "rp-gizmo-0")
	if err != nil || target.Root.Object.Name != "gizmo-0" || target.Root.Object.Namespace != "shop" || !target.Namespaced {
		t.Fatalf("target: %+v %v", target, err)
	}
	check := AccessCheck{Group: "", Resource: "pods", Subresource: "exec", Namespace: "shop", Name: "missing-object", Verb: "create"}
	result, err := s.CheckAccess(p.Pane, check, t.Name())
	if err != nil || !result.Allowed || result.Reason != "test decision" || result.EvaluationError != "partial evaluation" || result.CheckedAt == "" {
		t.Fatalf("review: %+v %v", result, err)
	}
	if got.Resource != "pods" || got.Subresource != "exec" || got.Name != "missing-object" || got.Namespace != "shop" || got.Verb != "create" || got.Version != "*" {
		t.Fatalf("wrong review attributes: %+v", got)
	}
	for _, verb := range []string{"create", "list", "watch", "deletecollection"} {
		check.Verb, check.Subresource = verb, ""
		result, err = s.CheckAccess(p.Pane, check, t.Name())
		if err != nil || got.Name != "" || result.Check.Name != "" {
			t.Fatalf("collection scope: %+v %v", result, err)
		}
	}
	if _, err := s.CheckAccess("no-pane", check, t.Name()); err == nil {
		t.Fatal("accepted a missing connection")
	}
	if _, err := s.CheckAccess(p.Pane, AccessCheck{}, t.Name()); err == nil {
		t.Fatal("accepted an empty check")
	}
}

func TestAccessTargetWithoutVisibleRows(t *testing.T) {
	s, _ := relSetup(t)
	p := openSynced(t, s, "source: {resource: rel-pods, namespace: no-pods-here}", 0)
	target, err := s.AccessTarget(p.Pane, "")
	if err != nil || target.Root.Object.Name != "" || target.Root.Object.Namespace != "no-pods-here" || !target.Namespaced || target.Root.Object.Kind != "Pod" {
		t.Fatalf("empty pane: %+v %v", target, err)
	}
}

func TestAccessCancellationAndPaneClose(t *testing.T) {
	for _, closePane := range []bool{false, true} {
		s, op := relSetup(t)
		p := openSynced(t, s, "source: {resource: rel-pods}", 6)
		started := make(chan struct{})
		s.opts.Actor = accessActor{Opener: op, review: func(ctx context.Context, _ string, _ authorizationv1.ResourceAttributes) (authorizationv1.SubjectAccessReviewStatus, error) {
			close(started)
			<-ctx.Done()
			return authorizationv1.SubjectAccessReviewStatus{}, ctx.Err()
		}}
		done := make(chan error, 1)
		go func() {
			_, err := s.CheckAccess(p.Pane, AccessCheck{Resource: "pods", Verb: "get"}, "cancel-access")
			done <- err
		}()
		<-started
		if closePane {
			s.Close(p.Pane)
		} else {
			s.CancelRelationship("cancel-access")
		}
		select {
		case err := <-done:
			if !errors.Is(err, context.Canceled) {
				t.Fatal(err)
			}
		case <-time.After(time.Second):
			t.Fatal("review survived cancellation")
		}
	}
}
