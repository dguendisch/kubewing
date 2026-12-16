package source

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"k8s.io/client-go/discovery"
	"k8s.io/client-go/discovery/cached/memory"
	"k8s.io/client-go/rest"
)

// metricsServer fakes discovery listing the metrics.k8s.io versions in
// listed, and serves pod metrics for those in served. It records the
// metrics paths requested (not discovery's).
func metricsServer(t *testing.T, listed, served []string) (*Cluster, func() []string) {
	t.Helper()
	var mu sync.Mutex
	var paths []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.URL.Path == "/api":
			fmt.Fprint(w, `{"kind":"APIVersions","versions":["v1"]}`)
		case r.URL.Path == "/apis":
			var vs []string
			for _, v := range listed {
				vs = append(vs, fmt.Sprintf(`{"groupVersion":"metrics.k8s.io/%s","version":%q}`, v, v))
			}
			groups := ""
			if len(vs) > 0 {
				groups = fmt.Sprintf(`{"name":"metrics.k8s.io","versions":[%s],"preferredVersion":%s}`, strings.Join(vs, ","), vs[len(vs)-1])
			}
			fmt.Fprintf(w, `{"kind":"APIGroupList","apiVersion":"v1","groups":[%s]}`, groups)
		case strings.Count(r.URL.Path, "/") == 3 && strings.HasPrefix(r.URL.Path, "/apis/metrics.k8s.io/"):
			// A version's resource list: the discovery cache filling.
			v := strings.Split(r.URL.Path, "/")[3]
			fmt.Fprintf(w, `{"kind":"APIResourceList","groupVersion":"metrics.k8s.io/%s","resources":[{"name":"pods","namespaced":true,"kind":"PodMetrics","verbs":["get","list"]}]}`, v)
		case strings.HasPrefix(r.URL.Path, "/apis/metrics.k8s.io/"):
			mu.Lock()
			paths = append(paths, r.URL.Path)
			mu.Unlock()
			v := strings.Split(r.URL.Path, "/")[3]
			for _, s := range served {
				if s == v {
					fmt.Fprintf(w, `{"kind":"PodMetricsList","apiVersion":"metrics.k8s.io/%s","items":[{"metadata":{"name":"p","namespace":"ns"},"containers":[{"usage":{"cpu":"250m","memory":"1Mi"}}]}]}`, v)
					return
				}
			}
			w.WriteHeader(http.StatusNotFound)
			fmt.Fprint(w, `{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"NotFound","code":404,"message":"the server could not find the requested resource"}`)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)
	cfg := &rest.Config{Host: srv.URL}
	dc, err := discovery.NewDiscoveryClientForConfigAndClient(cfg, srv.Client())
	if err != nil {
		t.Fatal(err)
	}
	c := &Cluster{Config: cfg, http: srv.Client(), disco: memory.NewMemCacheClient(dc)}
	return c, func() []string {
		mu.Lock()
		defer mu.Unlock()
		return append([]string(nil), paths...)
	}
}

func TestUsageMetricsVersion(t *testing.T) {
	for _, tc := range []struct {
		name           string
		listed, served []string
		want           []string // metrics paths requested
		noMetrics      bool
	}{
		{"both: v1", []string{"v1beta1", "v1"}, []string{"v1beta1", "v1"}, []string{"/apis/metrics.k8s.io/v1/namespaces/ns/pods"}, false},
		{"an older metrics-server: v1beta1 only", []string{"v1beta1"}, []string{"v1beta1"}, []string{"/apis/metrics.k8s.io/v1beta1/namespaces/ns/pods"}, false},
		{"stale discovery: v1 gone, falls back", []string{"v1"}, []string{"v1beta1"},
			[]string{"/apis/metrics.k8s.io/v1/namespaces/ns/pods", "/apis/metrics.k8s.io/v1beta1/namespaces/ns/pods"}, false},
		{"no metrics-server", nil, nil,
			[]string{"/apis/metrics.k8s.io/v1/namespaces/ns/pods", "/apis/metrics.k8s.io/v1beta1/namespaces/ns/pods"}, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c, paths := metricsServer(t, tc.listed, tc.served)
			got, err := c.Usage(context.Background(), "Pod", "ns", "")
			if tc.noMetrics {
				if !errors.Is(err, ErrNoMetrics) {
					t.Fatalf("err = %v, want ErrNoMetrics", err)
				}
			} else if err != nil {
				t.Fatal(err)
			} else if u := got["ns/p"]; u.CPU != 250 || u.Memory != 1<<20 {
				t.Errorf("usage = %+v", got)
			}
			if p := paths(); strings.Join(p, " ") != strings.Join(tc.want, " ") {
				t.Errorf("requested %v, want %v", p, tc.want)
			}
		})
	}
}
