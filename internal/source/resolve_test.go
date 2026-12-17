package source

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"

	"k8s.io/apimachinery/pkg/api/meta"
	"k8s.io/client-go/rest"
)

// Discovery's shortcut expander ignores errors and tries again through the
// mapper. A failed connection must reach the pane after the first timeout.
func TestResolveDiscoveryFailureReturnsWithoutRetry(t *testing.T) {
	for _, resource := range []string{"pods", "po", "deployments.apps", "deployments.v1.apps"} {
		t.Run(resource, func(t *testing.T) {
			var dials atomic.Int32
			timeout := &net.OpError{Op: "dial", Net: "tcp", Addr: &net.TCPAddr{IP: net.IPv4(192, 0, 2, 1), Port: 443}, Err: os.ErrDeadlineExceeded}
			c, err := newCluster("", "offline", &rest.Config{
				Host: "https://192.0.2.1", Proxy: http.ProxyURL(nil),
				Dial: func(context.Context, string, string) (net.Conn, error) {
					dials.Add(1)
					return nil, timeout
				},
			}, nil)
			if err != nil {
				t.Fatal(err)
			}
			defer c.http.CloseIdleConnections()
			o := &ClusterOpener{clusters: map[string]*Cluster{"offline": c}}
			sub, err := NewRegistry(o).Subscribe(Key{Cluster: "offline", Resource: resource})
			if sub != nil {
				sub.Close()
				t.Fatal("opened a watch despite failed discovery")
			}
			if !errors.Is(err, timeout) || !strings.Contains(err.Error(), "192.0.2.1:443: i/o timeout") {
				t.Fatalf("lost the discovery failure: %v", err)
			}
			if got := dials.Load(); got != 1 {
				t.Fatalf("%d connection attempts before returning the error, want 1", got)
			}
		})
	}
}

// A discovery failure in an unrelated API group must not prevent opening
// healthy resources. Only a missing resource triggers a discovery refresh.
func TestResolvePartialDiscoveryAndNewResource(t *testing.T) {
	var added atomic.Bool
	var discoveries atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api":
			discoveries.Add(1)
			fmt.Fprint(w, `{"kind":"APIVersions","versions":["v1"]}`)
		case "/apis":
			fmt.Fprint(w, `{"kind":"APIGroupList","groups":[
				{"name":"example.test","versions":[{"groupVersion":"example.test/v1","version":"v1"}],"preferredVersion":{"groupVersion":"example.test/v1","version":"v1"}},
				{"name":"unavailable.test","versions":[{"groupVersion":"unavailable.test/v1","version":"v1"}],"preferredVersion":{"groupVersion":"unavailable.test/v1","version":"v1"}}]}`)
		case "/api/v1":
			fmt.Fprint(w, `{"kind":"APIResourceList","groupVersion":"v1","resources":[{"name":"pods","singularName":"pod","kind":"Pod","namespaced":true,"shortNames":["po"],"verbs":["get","list","watch"]}]}`)
		case "/apis/example.test/v1":
			resources := `[]`
			if added.Load() {
				resources = `[{"name":"widgets","singularName":"widget","kind":"Widget","namespaced":true,"shortNames":["wi"],"verbs":["get","list","watch"]}]`
			}
			fmt.Fprintf(w, `{"kind":"APIResourceList","groupVersion":"example.test/v1","resources":%s}`, resources)
		case "/apis/unavailable.test/v1":
			w.WriteHeader(http.StatusForbidden)
			fmt.Fprint(w, `{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Forbidden","message":"discovery forbidden","code":403}`)
		default:
			t.Errorf("unexpected discovery request: %s", r.URL)
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	c, err := newCluster("", "test", &rest.Config{Host: srv.URL}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer c.http.CloseIdleConnections()
	for _, resource := range []string{"pods", "po", "Pod"} {
		res, err := c.Resolve(resource)
		if err != nil || res.GVR.Resource != "pods" || res.Kind != "Pod" || !res.Namespaced {
			t.Fatalf("resolve %q with partial discovery: %+v, %v", resource, res, err)
		}
	}
	if got := discoveries.Load(); got != 1 {
		t.Fatalf("healthy resources rediscovered %d times, want 1", got)
	}
	added.Store(true)
	for _, resource := range []string{"wi", "widgets.v1.example.test", "widgets.example.test"} {
		res, err := c.Resolve(resource)
		if err != nil || res.GVR.Resource != "widgets" || res.GVR.Group != "example.test" || res.Kind != "Widget" {
			t.Fatalf("resolve newly added %q: %+v, %v", resource, res, err)
		}
	}
	if got := discoveries.Load(); got != 2 {
		t.Fatalf("discoveries after a new resource: %d, want 2", got)
	}
	if _, err := c.Resolve("unknown"); !meta.IsNoMatchError(err) {
		t.Fatalf("unknown resource: %v", err)
	}
	if got := discoveries.Load(); got != 3 {
		t.Fatalf("discoveries after an unknown resource: %d, want 3", got)
	}
}
