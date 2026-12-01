package source

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/rest"
)

func TestDeleteSendsUIDPrecondition(t *testing.T) {
	var got metav1.DeleteOptions
	var path, method string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		method, path, got = r.Method, r.URL.Path, metav1.DeleteOptions{}
		b, _ := io.ReadAll(r.Body)
		if err := json.Unmarshal(b, &got); err != nil {
			t.Errorf("body %s: %v", b, err)
		}
		if got.Preconditions != nil && *got.Preconditions.UID != "u1" {
			w.WriteHeader(http.StatusConflict)
			io.WriteString(w, `{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Conflict","message":"Precondition failed: UID in precondition: u2, UID in object meta: u1","code":409}`)
			return
		}
		io.WriteString(w, `{"kind":"Status","apiVersion":"v1","status":"Success"}`)
	}))
	defer srv.Close()
	c := &Cluster{Config: &rest.Config{Host: srv.URL}, http: srv.Client()}
	res := Resolved{GVR: schema.GroupVersionResource{Version: "v1", Resource: "pods"}, Namespaced: true}

	if err := c.Delete(context.Background(), res, "ns", "a", "u1", DeleteOptions{}); err != nil {
		t.Fatal(err)
	}
	if method != http.MethodDelete || path != "/api/v1/namespaces/ns/pods/a" {
		t.Errorf("%s %s", method, path)
	}
	if got.Preconditions == nil || *got.Preconditions.UID != "u1" || *got.PropagationPolicy != metav1.DeletePropagationBackground || got.GracePeriodSeconds != nil {
		t.Errorf("options: %+v", got)
	}

	// recreated under the same name: the stale UID must not delete the new object
	err := c.Delete(context.Background(), res, "ns", "a", "u2", DeleteOptions{})
	if err == nil || !strings.Contains(err.Error(), "Precondition failed") || !apierrors.IsConflict(err) {
		t.Errorf("stale uid: %v", err)
	}

	cs := Resolved{GVR: schema.GroupVersionResource{Group: "rbac.authorization.k8s.io", Version: "v1", Resource: "clusterroles"}}
	if err := c.Delete(context.Background(), cs, "ignored", "r", "", DeleteOptions{}); err != nil {
		t.Fatal(err)
	}
	if path != "/apis/rbac.authorization.k8s.io/v1/clusterroles/r" || got.Preconditions != nil {
		t.Errorf("cluster-scoped: %s %+v", path, got)
	}

	// kubectl delete --cascade=foreground --force
	if err := c.Delete(context.Background(), res, "ns", "a", "u1", DeleteOptions{Cascade: "foreground", Force: true}); err != nil {
		t.Fatal(err)
	}
	if *got.PropagationPolicy != metav1.DeletePropagationForeground || got.GracePeriodSeconds == nil || *got.GracePeriodSeconds != 0 {
		t.Errorf("foreground, force: %+v", got)
	}
	if err := c.Delete(context.Background(), res, "ns", "a", "u1", DeleteOptions{Cascade: "orphan"}); err != nil || *got.PropagationPolicy != metav1.DeletePropagationOrphan {
		t.Errorf("orphan: %v %+v", err, got)
	}
	method = ""
	if err := c.Delete(context.Background(), res, "ns", "a", "u1", DeleteOptions{Cascade: "true"}); err == nil || method != "" {
		t.Errorf("unknown cascade must fail before a request: %v (%s)", err, method)
	}
}

func TestScalePatchesTheScaleSubresource(t *testing.T) {
	var path, method, ctype, body string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		method, path, ctype, body = r.Method, r.URL.Path, r.Header.Get("Content-Type"), string(b)
		io.WriteString(w, `{"kind":"Scale","apiVersion":"autoscaling/v1","spec":{"replicas":5}}`)
	}))
	defer srv.Close()
	c := &Cluster{Config: &rest.Config{Host: srv.URL}, http: srv.Client()}
	res := Resolved{GVR: schema.GroupVersionResource{Group: "apps", Version: "v1", Resource: "deployments"}, Namespaced: true}
	if err := c.Scale(context.Background(), res, "ns", "web", 5); err != nil {
		t.Fatal(err)
	}
	if method != http.MethodPatch || path != "/apis/apps/v1/namespaces/ns/deployments/web/scale" || ctype != "application/merge-patch+json" || body != `{"spec":{"replicas":5}}` {
		t.Errorf("%s %s (%s) %s", method, path, ctype, body)
	}
}
