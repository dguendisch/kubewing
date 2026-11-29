package source

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"

	authorizationv1 "k8s.io/api/authorization/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/rest"
)

func TestReviewAccessUsesExistingIdentityAndOnlyCreatesAReview(t *testing.T) {
	attrs := authorizationv1.ResourceAttributes{Version: "v1", Resource: "pods", Subresource: "exec", Namespace: "payments", Name: "api-7d4", Verb: "create"}
	want := authorizationv1.SubjectAccessReviewStatus{Allowed: true, Reason: "RBAC: allowed by binding", EvaluationError: "another authorizer failed"}
	calls := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if r.Method != "POST" || r.URL.Path != "/apis/authorization.k8s.io/v1/selfsubjectaccessreviews" {
			t.Errorf("unexpected request (must not read bindings or execute the action): %s %s", r.Method, r.URL.Path)
		}
		if r.Header.Get("Authorization") != "Bearer test-token" || r.Header.Get("Impersonate-User") != "configured-user" || r.Header.Get("Impersonate-Group") != "configured-group" {
			t.Error("the configured connection identity was not preserved")
		}
		var review authorizationv1.SelfSubjectAccessReview
		if err := json.NewDecoder(r.Body).Decode(&review); err != nil {
			t.Error(err)
		}
		if review.Spec.ResourceAttributes == nil || !reflect.DeepEqual(*review.Spec.ResourceAttributes, attrs) || review.Spec.NonResourceAttributes != nil {
			t.Errorf("wrong review: %+v", review.Spec)
		}
		w.Header().Set("Content-Type", "application/json")
		review.Status = want
		_ = json.NewEncoder(w).Encode(review)
	}))
	defer srv.Close()
	cfg := &rest.Config{Host: srv.URL, BearerToken: "test-token", Impersonate: rest.ImpersonationConfig{UserName: "configured-user", Groups: []string{"configured-group"}}}
	cfg.ContentType = "application/json"
	hc, err := rest.HTTPClientFor(cfg)
	if err != nil {
		t.Fatal(err)
	}
	c := &Cluster{Config: cfg, http: hc}
	got, err := c.ReviewAccess(context.Background(), attrs, nil)
	if err != nil || !reflect.DeepEqual(got, want) || calls != 1 {
		t.Fatalf("got %+v, err %v, calls %d", got, err, calls)
	}
}

func TestReviewAccessFailureAndCancellationAreNotDenials(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusForbidden)
		_ = json.NewEncoder(w).Encode(metav1.Status{TypeMeta: metav1.TypeMeta{Kind: "Status", APIVersion: "v1"}, Status: "Failure", Reason: metav1.StatusReasonForbidden, Message: "cannot create selfsubjectaccessreviews", Code: 403})
	}))
	defer srv.Close()
	c := &Cluster{Config: &rest.Config{Host: srv.URL}, http: srv.Client()}
	got, err := c.ReviewAccess(context.Background(), authorizationv1.ResourceAttributes{Resource: "secrets", Verb: "get"}, nil)
	if !apierrors.IsForbidden(err) || got.Allowed || got.Denied {
		t.Fatalf("review failure became a decision: %+v %v", got, err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := c.ReviewAccess(ctx, authorizationv1.ResourceAttributes{Resource: "pods", Verb: "delete"}, nil); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancellation lost: %v", err)
	}
}

func TestReviewOtherIdentityUsesBodyAndPreservesCaller(t *testing.T) {
	attrs := authorizationv1.ResourceAttributes{Group: "apps", Version: "v1", Resource: "deployments", Subresource: "scale", Namespace: "payments", Name: "api", Verb: "patch"}
	for _, groups := range [][]string{nil, {"team:operators", "system:authenticated"}} {
		calls := 0
		subject := &AccessSubject{User: "alice", Groups: groups}
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			calls++
			if r.Method != "POST" || r.URL.Path != "/apis/authorization.k8s.io/v1/subjectaccessreviews" {
				t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
			}
			if r.Header.Get("Authorization") != "Bearer caller-token" || r.Header.Get("Impersonate-User") != "configured-user" || r.Header.Get("Impersonate-Group") != "configured-group" {
				t.Error("caller credentials changed")
			}
			var review authorizationv1.SubjectAccessReview
			if err := json.NewDecoder(r.Body).Decode(&review); err != nil {
				t.Error(err)
			}
			if review.Spec.User != subject.User || !reflect.DeepEqual(review.Spec.Groups, groups) || !reflect.DeepEqual(review.Spec.ResourceAttributes, &attrs) || review.Spec.NonResourceAttributes != nil || len(review.Spec.Extra) != 0 || review.Spec.UID != "" {
				t.Errorf("wrong subject review: %+v", review.Spec)
			}
			review.Status = authorizationv1.SubjectAccessReviewStatus{Denied: true, Reason: "test denial"}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(review)
		}))
		cfg := &rest.Config{Host: srv.URL, BearerToken: "caller-token", Impersonate: rest.ImpersonationConfig{UserName: "configured-user", Groups: []string{"configured-group"}}}
		cfg.ContentType = "application/json"
		hc, err := rest.HTTPClientFor(cfg)
		if err != nil {
			t.Fatal(err)
		}
		c := &Cluster{Config: cfg, http: hc}
		got, err := c.ReviewAccess(context.Background(), attrs, subject)
		srv.Close()
		if err != nil || !got.Denied || got.Reason != "test denial" || calls != 1 {
			t.Fatalf("result: %+v %v, calls %d", got, err, calls)
		}
	}
}

func TestAccessServiceAccountsBoundedMetadataOnly(t *testing.T) {
	calls := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if r.Method != "GET" || r.URL.Path != "/api/v1/namespaces/shop/serviceaccounts" || r.URL.Query().Get("limit") != "200" || r.URL.Query().Get("includeObject") != "Metadata" {
			t.Errorf("unexpected completion read: %s %s", r.Method, r.URL)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"apiVersion":"v1","kind":"ServiceAccountList","metadata":{"continue":"next-page"},"items":[{"metadata":{"name":"worker","namespace":"shop"}},{"metadata":{"name":"default","namespace":"shop"}}]}`))
	}))
	defer srv.Close()
	c := &Cluster{Config: &rest.Config{Host: srv.URL}, http: srv.Client()}
	got, err := c.listAccessServiceAccounts(context.Background(), "shop")
	if err != nil || !reflect.DeepEqual(got.Names, []string{"default", "worker"}) || !got.More || calls != 1 {
		t.Fatalf("completion: %+v %v, calls %d", got, err, calls)
	}
}
