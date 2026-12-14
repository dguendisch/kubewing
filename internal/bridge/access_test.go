package bridge

import (
	"context"
	"errors"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/dguendisch/kubewing/internal/source"
	"github.com/dguendisch/kubewing/internal/tape"
	authorizationv1 "k8s.io/api/authorization/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
)

type accessActor struct {
	*tape.Opener
	review func(context.Context, string, authorizationv1.ResourceAttributes, *source.AccessSubject) (authorizationv1.SubjectAccessReviewStatus, error)
}

func (a accessActor) ReviewAccess(ctx context.Context, cluster string, attrs authorizationv1.ResourceAttributes, subject *source.AccessSubject) (authorizationv1.SubjectAccessReviewStatus, error) {
	return a.review(ctx, cluster, attrs, subject)
}

func (a accessActor) GetObject(context.Context, string, string, string, string) (*unstructured.Unstructured, error) {
	panic("an access review must not read its target or RBAC objects")
}

func TestAccessTargetAndReviewScope(t *testing.T) {
	s, op := relSetup(t)
	p := openSynced(t, s, "source: {cluster: selected-cluster, resource: rel-pods, namespace: shop}", 5)
	var got authorizationv1.ResourceAttributes
	s.opts.Actor = accessActor{Opener: op, review: func(_ context.Context, cluster string, attrs authorizationv1.ResourceAttributes, subject *source.AccessSubject) (authorizationv1.SubjectAccessReviewStatus, error) {
		if cluster != "selected-cluster" {
			t.Fatalf("wrong connection: %s", cluster)
		}
		if subject != nil {
			t.Fatal("current-connection review had another subject")
		}
		got = attrs
		return authorizationv1.SubjectAccessReviewStatus{Allowed: true, Reason: "test decision", EvaluationError: "partial evaluation"}, nil
	}}
	target, err := s.AccessTarget(p.Pane, "rp-gizmo-0")
	if err != nil || target.Root.Object.Name != "gizmo-0" || target.Root.Object.Namespace != "shop" || !target.Namespaced {
		t.Fatalf("target: %+v %v", target, err)
	}
	check := AccessCheck{Group: "", Resource: "pods", Subresource: "exec", Namespace: "shop", Name: "missing-object", Verb: "create"}
	result, err := s.CheckAccess(p.Pane, check, AccessIdentity{Kind: "self"}, t.Name())
	if err != nil || !result.Allowed || result.Reason != "test decision" || result.EvaluationError != "partial evaluation" || result.CheckedAt == "" {
		t.Fatalf("review: %+v %v", result, err)
	}
	if got.Resource != "pods" || got.Subresource != "exec" || got.Name != "missing-object" || got.Namespace != "shop" || got.Verb != "create" || got.Version != "*" {
		t.Fatalf("wrong review attributes: %+v", got)
	}
	for _, verb := range []string{"create", "list", "watch", "deletecollection"} {
		check.Verb, check.Subresource = verb, ""
		result, err = s.CheckAccess(p.Pane, check, AccessIdentity{Kind: "self"}, t.Name())
		if err != nil || got.Name != "" || result.Check.Name != "" {
			t.Fatalf("collection scope: %+v %v", result, err)
		}
	}
	// a cluster-scoped resource: its namespace is dropped, the review can't count RoleBindings there
	if result, err = s.CheckAccess(p.Pane, AccessCheck{Resource: "rel-nodes", Namespace: "shop", Verb: "delete"}, AccessIdentity{Kind: "self"}, t.Name()); err != nil || got.Namespace != "" || result.Check.Namespace != "" {
		t.Fatalf("cluster-scoped: %+v %+v %v", got, result, err)
	}
	if _, err := s.CheckAccess("no-pane", check, AccessIdentity{Kind: "self"}, t.Name()); err == nil {
		t.Fatal("accepted a missing connection")
	}
	if _, err := s.CheckAccess(p.Pane, AccessCheck{}, AccessIdentity{Kind: "self"}, t.Name()); err == nil {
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

func TestAccessOtherIdentity(t *testing.T) {
	s, op := relSetup(t)
	p := openSynced(t, s, "source: {resource: rel-pods, namespace: shop}", 5)
	check := AccessCheck{Resource: "pods", Namespace: "target-ns", Verb: "delete"}
	var got *source.AccessSubject
	calls := 0
	var failure error
	s.opts.Actor = accessActor{Opener: op, review: func(_ context.Context, _ string, attrs authorizationv1.ResourceAttributes, subject *source.AccessSubject) (authorizationv1.SubjectAccessReviewStatus, error) {
		calls++
		got = subject
		if attrs.Namespace != "target-ns" {
			t.Fatalf("identity changed target namespace: %+v", attrs)
		}
		return authorizationv1.SubjectAccessReviewStatus{Denied: true}, failure
	}}
	result, err := s.CheckAccess(p.Pane, check, AccessIdentity{Kind: "serviceAccount", Namespace: " identity-ns ", Name: " worker "}, t.Name())
	want := &source.AccessSubject{User: "system:serviceaccount:identity-ns:worker", Groups: []string{"system:authenticated", "system:serviceaccounts", "system:serviceaccounts:identity-ns"}}
	if err != nil || !result.Denied || !reflect.DeepEqual(got, want) || result.Identity.Namespace != "identity-ns" {
		t.Fatalf("service account: %+v %+v %v", got, result, err)
	}
	for _, groups := range [][]string{nil, {" team:readers ", "team:readers", "system:authenticated"}} {
		result, err = s.CheckAccess(p.Pane, check, AccessIdentity{Kind: "user", User: " alice ", Groups: groups}, t.Name())
		expected := []string{}
		if len(groups) != 0 {
			expected = []string{"team:readers", "system:authenticated"}
		}
		if err != nil || got.User != "alice" || !reflect.DeepEqual(got.Groups, expected) || !reflect.DeepEqual(result.Identity.Groups, expected) {
			t.Fatalf("explicit groups: %+v %+v %v", got, result, err)
		}
	}
	before := calls
	for _, identity := range []AccessIdentity{{}, {Kind: "unknown"}, {Kind: "self", User: "alice"}, {Kind: "user"}, {Kind: "user", User: "alice", Groups: []string{" "}}, {Kind: "serviceAccount", Name: "worker"}, {Kind: "serviceAccount", Namespace: "shop", Name: "bad:name"}, {Kind: "serviceAccount", Namespace: "shop", Name: "worker", Groups: []string{"system:masters"}}} {
		if _, err := s.CheckAccess(p.Pane, check, identity, t.Name()); err == nil {
			t.Fatalf("accepted malformed identity: %+v", identity)
		}
	}
	if calls != before {
		t.Fatal("invalid identity reached reviewer")
	}
	failure = apierrors.NewForbidden(schema.GroupResource{Group: "authorization.k8s.io", Resource: "subjectaccessreviews"}, "", errors.New("forbidden"))
	result, err = s.CheckAccess(p.Pane, check, AccessIdentity{Kind: "user", User: "alice"}, t.Name())
	if !apierrors.IsForbidden(err) || !strings.Contains(err.Error(), "current connection cannot check other identities") || result.Denied {
		t.Fatalf("review forbidden became a denial: %+v %v", result, err)
	}
	failure = nil
	if _, err := s.CheckAccess(p.Pane, check, AccessIdentity{Kind: "self"}, t.Name()); err != nil || got != nil {
		t.Fatalf("could not return to self: %+v %v", got, err)
	}
}

func TestAccessServiceAccountCompletionScope(t *testing.T) {
	s, _ := relSetup(t)
	p := openSynced(t, s, "source: {resource: rel-pods}", 6)
	accounts, err := s.AccessServiceAccounts(p.Pane, "shop", t.Name())
	if err != nil || !reflect.DeepEqual(accounts.Names, []string{"gizmo"}) {
		t.Fatalf("completion: %+v %v", accounts, err)
	}
	accounts, err = s.AccessServiceAccounts(p.Pane, "elsewhere", t.Name())
	if err != nil || len(accounts.Names) != 0 {
		t.Fatalf("namespace scope: %+v %v", accounts, err)
	}
	if _, err = s.AccessServiceAccounts(p.Pane, "", t.Name()); err == nil {
		t.Fatal("listed service accounts across all namespaces")
	}
}

func TestAccessCancellationAndPaneClose(t *testing.T) {
	for _, closePane := range []bool{false, true} {
		s, op := relSetup(t)
		p := openSynced(t, s, "source: {resource: rel-pods}", 6)
		started := make(chan struct{})
		s.opts.Actor = accessActor{Opener: op, review: func(ctx context.Context, _ string, _ authorizationv1.ResourceAttributes, _ *source.AccessSubject) (authorizationv1.SubjectAccessReviewStatus, error) {
			close(started)
			<-ctx.Done()
			return authorizationv1.SubjectAccessReviewStatus{}, ctx.Err()
		}}
		done := make(chan error, 1)
		go func() {
			_, err := s.CheckAccess(p.Pane, AccessCheck{Resource: "pods", Verb: "get"}, AccessIdentity{Kind: "user", User: "alice"}, "cancel-access")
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
